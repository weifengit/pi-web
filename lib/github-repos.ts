import { execFile } from "node:child_process";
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
export async function listUserRepos(): Promise<{ items: GitHubRepoItem[]; error: string }> {
  const gh = resolveGh();
  if (!gh) return { items: [], error: "GitHub CLI (gh) was not found; type a repository URL instead" };
  const now = Date.now();
  if (reposCache && reposCache.cmd === gh && now - reposCache.at < REPOS_CACHE_TTL_MS) {
    return { items: reposCache.items, error: reposCache.error };
  }

  let items: GitHubRepoItem[] = [];
  let error = "";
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
  } catch (cause) {
    error = ghFailureMessage(cause);
  }
  items.sort((a, b) => (b.pushedAt || "").localeCompare(a.pushedAt || ""));
  reposCache = { at: now, cmd: gh, items, error };
  return { items, error };
}

/** Tests: clear the cached repository list. */
export function resetRepoCache(): void {
  reposCache = null;
}
