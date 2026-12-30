import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { resolveGh } from "./gh-cli";
import { sanitizeProjectCommandEnvironment } from "./project-command-env";

// The signed-in user's GitHub repositories, for the "My repositories" picker in
// the clone dialog. Read-only: `gh repo list` runs with the local gh sign-in;
// a failure leaves the dialog usable because the repository URL can be typed.

const execFileAsync = promisify(execFile);
const REPOS_LIMIT = 200;
const REPOS_TIMEOUT_MS = 15_000;
const REPOS_CACHE_TTL_MS = 60_000;

export interface GitHubRepoItem {
  /** owner/name */
  fullName: string;
  /** https clone URL */
  url: string;
  description: string;
  isPrivate: boolean;
  isFork: boolean;
  language: string;
  pushedAt: string;
}

let reposCache: { at: number; cmd: string; items: GitHubRepoItem[]; error: string } | null = null;

function ownerQuery(owner?: string): string {
  const trimmed = owner?.trim() ?? "";
  return /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(trimmed) ? trimmed : "";
}

/** owner from a github.com remote URL (https or ssh). */
export function githubOwnerFromRemoteUrl(url: string): string {
  return ownerQuery(url.match(/github\.com[:/]([^/]+)\//i)?.[1] ?? "");
}

/** The GitHub owner of a repository at `cwd`, from its origin remote. */
export async function inferGitHubOwnerFromCwd(cwd: string): Promise<string> {
  if (!path.isAbsolute(cwd)) return "";
  try {
    const { stdout } = await execFileAsync("git", ["-C", cwd, "config", "--get", "remote.origin.url"], {
      timeout: 3_000,
      maxBuffer: 64 * 1024,
      encoding: "utf8",
    });
    return githubOwnerFromRemoteUrl(stdout.trim());
  } catch {
    return "";
  }
}

/** A GitHub API token from the environment or gh's hosts.yml, for users without the gh binary. */
function githubToken(): string {
  const fromEnv = String(process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN ?? "").trim();
  if (fromEnv) return fromEnv;
  const candidates = [
    path.join(os.homedir(), ".config", "gh", "hosts.yml"),
    ...(process.env.APPDATA ? [path.join(process.env.APPDATA, "GitHub CLI", "hosts.yml")] : []),
  ];
  for (const file of candidates) {
    try {
      const text = fs.readFileSync(file, "utf8");
      const block = text.match(/github\.com:\s*([\s\S]*?)(?:\n\S|$)/)?.[1] ?? text;
      const token = block.match(/oauth_token:\s*(\S+)/)?.[1];
      if (token) return token;
    } catch {
      // No config file here.
    }
  }
  return "";
}

function mapApiRepo(entry: unknown): GitHubRepoItem | null {
  const record = entry as Record<string, unknown> | null;
  const fullName = String(record?.full_name ?? "");
  const url = String(record?.clone_url ?? record?.html_url ?? "");
  if (!fullName || !url) return null;
  return {
    fullName,
    url,
    description: String(record?.description ?? ""),
    isPrivate: Boolean(record?.private),
    isFork: Boolean(record?.fork),
    language: String(record?.language ?? ""),
    pushedAt: String(record?.pushed_at ?? ""),
  };
}

async function fetchApiRepos(url: string, token: string): Promise<{ items: GitHubRepoItem[]; error: string }> {
  try {
    const response = await fetch(url, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "pi-web",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      signal: AbortSignal.timeout(REPOS_TIMEOUT_MS),
    });
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) return { items: [], error: "GitHub authentication failed; sign in to GitHub again" };
      if (response.status === 404) return { items: [], error: "GitHub user or repositories were not found" };
      return { items: [], error: `Could not list GitHub repositories (HTTP ${response.status})` };
    }
    const parsed: unknown = await response.json();
    const items = Array.isArray(parsed)
      ? parsed.map(mapApiRepo).filter((entry): entry is GitHubRepoItem => entry !== null)
      : [];
    return { items, error: "" };
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    return { items: [], error: /abort|timed? ?out/i.test(message) ? "Listing GitHub repositories timed out" : "Could not list GitHub repositories; check the network" };
  }
}

function ghEnvironment(): NodeJS.ProcessEnv {
  return { ...sanitizeProjectCommandEnvironment(process.env), GH_PROMPT_DISABLED: "1" };
}

function ghFailureMessage(error: unknown): string {
  const record = error as { stderr?: unknown; message?: unknown; code?: unknown; killed?: unknown };
  const raw = String(record?.stderr ?? record?.message ?? "");
  if (/not logged|auth login|authentication/i.test(raw)) {
    return "GitHub CLI is not signed in; run gh auth login to list repositories";
  }
  if (record?.code === "ENOENT") return "GitHub CLI (gh) was not found; type a repository URL instead";
  if (record?.killed || /timed? ?out/i.test(raw)) return "Listing GitHub repositories timed out";
  return "Could not list GitHub repositories; check the network or gh sign-in";
}

/** The signed-in user's repositories, most recently pushed first, cached for a minute. */
export async function listUserRepos(owner?: string): Promise<{ items: GitHubRepoItem[]; error: string }> {
  const gh = resolveGh();
  const token = githubToken();
  const publicOwner = ownerQuery(owner);
  const cacheKey = `${gh ?? ""}|${token ? "token" : ""}|${publicOwner}`;
  const now = Date.now();
  if (reposCache && reposCache.cmd === cacheKey && now - reposCache.at < REPOS_CACHE_TTL_MS) {
    return { items: reposCache.items, error: reposCache.error };
  }

  let items: GitHubRepoItem[] = [];
  let error = "";
  let ghWorked = false;
  if (gh) {
    try {
      const { stdout } = await execFileAsync(gh, [
        "repo", "list",
        "--limit", String(REPOS_LIMIT),
        "--json", "nameWithOwner,description,isPrivate,isFork,pushedAt,primaryLanguage,url",
      ], {
        timeout: REPOS_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
        encoding: "utf8",
        env: ghEnvironment(),
      });
      const parsed: unknown = JSON.parse(stdout || "[]");
      if (Array.isArray(parsed)) {
        items = parsed
          .map((entry): GitHubRepoItem | null => {
            const record = entry as Record<string, unknown> | null;
            const fullName = String(record?.nameWithOwner ?? "");
            const url = String(record?.url ?? "");
            if (!fullName || !url) return null;
            const language = record?.primaryLanguage && typeof record.primaryLanguage === "object"
              ? String((record.primaryLanguage as { name?: unknown }).name ?? "")
              : "";
            return {
              fullName,
              url,
              description: String(record?.description ?? ""),
              isPrivate: Boolean(record?.isPrivate),
              isFork: Boolean(record?.isFork),
              language,
              pushedAt: String(record?.pushedAt ?? ""),
            };
          })
          .filter((entry): entry is GitHubRepoItem => entry !== null);
      }
      ghWorked = true;
    } catch (cause) {
      error = ghFailureMessage(cause);
    }
  } else {
    error = "GitHub CLI (gh) was not found; type a repository URL instead";
  }

  // Without a working gh sign-in, use a GitHub token (if any) or the public
  // repositories of the current project's GitHub owner.
  if (items.length === 0 && !ghWorked) {
    if (token) {
      const api = await fetchApiRepos(
        `https://api.github.com/user/repos?per_page=${REPOS_LIMIT}&sort=pushed&affiliation=owner,collaborator,organization_member`,
        token,
      );
      if (api.items.length > 0 || !publicOwner) {
        items = api.items;
        error = api.error;
      } else if (api.error) {
        error = api.error;
      }
    }
    if (items.length === 0 && publicOwner) {
      const api = await fetchApiRepos(`https://api.github.com/users/${publicOwner}/repos?per_page=${REPOS_LIMIT}&sort=pushed`, "");
      if (api.items.length > 0) {
        items = api.items;
        error = "";
      } else if (api.error) {
        error = api.error;
      }
    }
  }

  items.sort((a, b) => (b.pushedAt || "").localeCompare(a.pushedAt || ""));
  reposCache = { at: now, cmd: cacheKey, items, error };
  return { items, error };
}

/** Tests: clear the cached repository list. */
export function resetRepoCache(): void {
  reposCache = null;
}
