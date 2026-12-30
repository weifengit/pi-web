import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { projectGitEnvironment, readOnlyGitEnvironment } from "./git-environment";
import { commitFileStatus, parseGitNameStatusZ, parseGitNumstatZ, parseGitPorcelainV1 } from "./git-status";
import type { GitCommitDetail, GitCommitFile } from "./git-types";
import { resolveExistingPath } from "./paths";

const execFileAsync = promisify(execFile);
const READ_TIMEOUT_MS = 10_000;
const WRITE_TIMEOUT_MS = 60_000;
const MAX_BUFFER = 4 * 1024 * 1024;

export interface GitCommitSummary {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  date: string;
  /** Decoration string from git (`HEAD -> main, origin/main`), split into parts. */
  refs: string[];
}

export interface GitOverview {
  isGitRepository: boolean;
  repositoryRoot: string | null;
  branch: string | null;
  detached: boolean;
  branches: string[];
  upstream: string | null;
  remotes: string[];
  /** Configured remote URLs, used to infer the GitHub owner for repository listings. */
  remoteUrls: string[];
  ahead: number;
  behind: number;
  commits: GitCommitSummary[];
}

/** Git SHA-1/SHA-256 hex prefix; the range keeps `rev-parse` from seeing an option or revision suffix. */
export function isValidCommitHash(hash: string): boolean {
  return /^[0-9a-f]{4,64}$/i.test(hash);
}

export type GitOpAction = "stage" | "unstage" | "discard" | "commit" | "switchBranch" | "createBranch" | "fetch" | "pull" | "push" | "sync";

export interface GitOpResult {
  ok: true;
  message?: string;
}

export class GitOperationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GitOperationError";
  }
}

async function git(
  cwd: string,
  args: string[],
  { write = false, timeout = READ_TIMEOUT_MS }: { write?: boolean; timeout?: number } = {},
): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], {
    timeout,
    maxBuffer: MAX_BUFFER,
    env: write
      ? { ...projectGitEnvironment(), GIT_TERMINAL_PROMPT: "0" }
      : readOnlyGitEnvironment(),
  });
  return stdout.replace(/\r?\n$/, "");
}

/** git's most useful line for a refusal: the first `fatal:`/`error:` line, else the last non-empty line. */
export function cleanGitError(error: unknown): string {
  const stderr = typeof error === "object" && error !== null && "stderr" in error ? String((error as { stderr?: unknown }).stderr ?? "") : "";
  const lines = stderr.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const named = lines.find((line) => /^(fatal|error):/i.test(line));
  const raw = named ?? lines.at(-1) ?? (error instanceof Error ? error.message : String(error));
  return raw.replace(/^(fatal|error):\s*/i, "");
}

async function repositoryRoot(cwd: string): Promise<string | null> {
  try {
    return (await git(cwd, ["rev-parse", "--show-toplevel"])) || null;
  } catch {
    return null;
  }
}

/** A branch name git will take as an argument and not as an option or revision range. */
export function isValidBranchName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 200) return false;
  if (trimmed.startsWith("-") || trimmed === "HEAD") return false;
  if (/[\s~^:?*[\]\\]/.test(trimmed)) return false;
  if (trimmed.includes("..") || trimmed.includes("@{") || trimmed.includes("//")) return false;
  if (trimmed.startsWith("/") || trimmed.endsWith("/") || trimmed.endsWith(".") || trimmed.endsWith(".lock")) return false;
  return trimmed.split("/").every((part) => part.length > 0 && !part.startsWith(".") && !part.endsWith(".lock"));
}

/** A path git may stage/unstage: absolute, inside the repository, never inside `.git`. */
export function repoRelativePath(repositoryRoot: string, filePath: string): string | null {
  if (!path.isAbsolute(filePath)) return null;
  // git names the repository by its real path; a cwd or file path may reach it through a link (/tmp, /var).
  const relative = path.relative(path.resolve(resolveExistingPath(repositoryRoot)), path.resolve(resolveExistingPath(filePath)));
  if (!relative || relative.startsWith(`..${path.sep}`) || relative === ".." || path.isAbsolute(relative)) return null;
  const segments = relative.split(path.sep);
  if (segments[0] === ".git") return null;
  return segments.join("/");
}

export async function getGitOverview(cwd: string): Promise<GitOverview> {
  const root = await repositoryRoot(cwd);
  if (!root) {
    return { isGitRepository: false, repositoryRoot: null, branch: null, detached: false, branches: [], upstream: null, remotes: [], remoteUrls: [], ahead: 0, behind: 0, commits: [] };
  }
  const [symbolic, branches, upstreamRaw, remotesRaw, remoteUrlsRaw, commitsRaw] = await Promise.all([
    git(root, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => ""),
    git(root, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]).catch(() => ""),
    git(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).catch(() => ""),
    git(root, ["remote"]).catch(() => ""),
    git(root, ["config", "--get-regexp", "^remote\\..*\\.url$"]).catch(() => ""),
    git(root, ["log", "--max-count=30", "--pretty=format:%h%x1f%H%x1f%s%x1f%an%x1f%aI%x1f%D"]).catch(() => ""),
  ]);
  const detached = !symbolic || symbolic === "HEAD";
  const branch = detached ? null : symbolic;
  const upstream = upstreamRaw || null;
  const remotes = remotesRaw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const remoteUrls = remoteUrlsRaw
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^\S+\s+/, ""))
    .filter(Boolean);
  let ahead = 0;
  let behind = 0;
  if (upstream) {
    const counts = await git(root, ["rev-list", "--left-right", "--count", "@{u}...HEAD"]).catch(() => "");
    const [left, right] = counts.split(/\s+/).map((value) => Number(value));
    if (Number.isFinite(left) && Number.isFinite(right)) {
      behind = left;
      ahead = right;
    }
  }
  const commits: GitCommitSummary[] = [];
  for (const line of commitsRaw.split(/\r?\n/)) {
    if (!line) continue;
    const [shortHash, hash, subject, author, date, decoration] = line.split("\x1f");
    if (!hash) continue;
    commits.push({
      hash,
      shortHash: shortHash ?? hash.slice(0, 7),
      subject: subject ?? "",
      author: author ?? "",
      date: date ?? "",
      refs: (decoration ?? "").split(",").map((part) => part.trim()).filter(Boolean),
    });
  }
  const branchesList = branches.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return {
    isGitRepository: true,
    repositoryRoot: root,
    branch,
    detached,
    branches: branchesList,
    upstream,
    remotes,
    remoteUrls,
    ahead,
    behind,
    commits,
  };
}

async function requireRepo(cwd: string): Promise<string> {
  const root = await repositoryRoot(cwd);
  if (!root) throw new GitOperationError("Not a git repository");
  return root;
}

export interface GitChangeContext {
  /** Working tree root. */
  repositoryRoot: string;
  branch: string;
  /** The diff is against the index (`git diff --cached`), as the commit would use. */
  staged: boolean;
  /** `git status --porcelain=v1` lines, including untracked files. */
  status: string[];
  diffStat: string;
  diff: string;
  recentCommits: string[];
}

/** The changes a commit would record, for a commit-message model. */
export async function getGitChangeContext(cwd: string): Promise<GitChangeContext> {
  const root = await requireRepo(cwd);
  const [stagedNamesRaw, branchRaw, statusRaw, recentRaw] = await Promise.all([
    git(root, ["diff", "--cached", "--name-only"]).catch(() => ""),
    git(root, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => ""),
    git(root, ["status", "--porcelain=v1"]).catch(() => ""),
    git(root, ["log", "-8", "--pretty=%s"]).catch(() => ""),
  ]);
  const staged = stagedNamesRaw.trim().length > 0;
  const diffArgs = staged ? ["diff", "--cached", "--no-color"] : ["diff", "--no-color"];
  const statArgs = staged ? ["diff", "--cached", "--stat"] : ["diff", "--stat"];
  const [diffStat, diff] = await Promise.all([
    git(root, statArgs).catch(() => ""),
    git(root, diffArgs).catch(() => ""),
  ]);
  return {
    repositoryRoot: root,
    branch: branchRaw && branchRaw !== "HEAD" ? branchRaw : "",
    staged,
    status: statusRaw.split(/\r?\n/).map((line) => line.trimEnd()).filter(Boolean),
    diffStat,
    diff,
    recentCommits: recentRaw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
  };
}

/** Files changed by one commit (its first parent), with per-file line counts when git reports them. */
export async function getGitCommit(cwd: string, hash: string): Promise<GitCommitDetail> {
  const candidate = hash.trim();
  if (!isValidCommitHash(candidate)) throw new GitOperationError("Invalid commit hash");
  const root = await requireRepo(cwd);
  let fullHash: string;
  try {
    fullHash = (await git(root, ["rev-parse", "--verify", `${candidate}^{commit}`])).trim();
  } catch {
    throw new GitOperationError("Unknown commit");
  }
  const [statusRaw, numstatRaw] = await Promise.all([
    git(root, ["show", "--no-ext-diff", "--format=", "--name-status", "-z", "-M", fullHash]),
    git(root, ["show", "--no-ext-diff", "--format=", "--numstat", "-z", "-M", fullHash]),
  ]);
  const numstat = parseGitNumstatZ(numstatRaw);
  const files: GitCommitFile[] = parseGitNameStatusZ(statusRaw).map((entry) => {
    const stats = numstat.get(entry.path);
    return {
      filePath: path.join(root, entry.path),
      ...(entry.originalPath ? { oldFilePath: path.join(root, entry.originalPath) } : {}),
      path: entry.path,
      status: commitFileStatus(entry.code),
      code: entry.code,
      ...(stats?.additions === undefined ? {} : { additions: stats.additions }),
      ...(stats?.deletions === undefined ? {} : { deletions: stats.deletions }),
      ...(stats?.binary ? { binary: true } : {}),
    };
  });
  return { hash: fullHash, shortHash: fullHash.slice(0, 7), files };
}

async function statusPaths(root: string, repositoryRootDir: string, paths: readonly string[] | undefined): Promise<string[]> {
  if (!paths || paths.length === 0) return [];
  const relatives: string[] = [];
  for (const filePath of paths) {
    const relative = repoRelativePath(repositoryRootDir, filePath);
    if (!relative) throw new GitOperationError(`Path outside the repository: ${filePath}`);
    relatives.push(relative);
  }
  return relatives;
}

/**
 * Run one source-control operation in the repository at `cwd`. Writes use the
 * project git environment (no inherited secrets) and never prompt for
 * credentials (`GIT_TERMINAL_PROMPT=0`), so a remote that asks fails cleanly.
 */
export async function runGitOperation(
  cwd: string,
  action: GitOpAction,
  options: { paths?: string[]; message?: string; name?: string } = {},
): Promise<GitOpResult> {
  const root = await requireRepo(cwd);
  const runWrite = (args: string[]) => git(root, args, { write: true, timeout: WRITE_TIMEOUT_MS });
  try {
    switch (action) {
      case "stage": {
        const paths = await statusPaths(root, root, options.paths);
        await runWrite(paths.length > 0 ? ["add", "--", ...paths] : ["add", "-A"]);
        return { ok: true };
      }
      case "unstage": {
        const paths = await statusPaths(root, root, options.paths);
        try {
          await runWrite(paths.length > 0 ? ["restore", "--staged", "--", ...paths] : ["restore", "--staged", "--", "."]);
        } catch {
          // An unborn HEAD (no commit yet) cannot restore from HEAD: drop the index entries.
          await runWrite(paths.length > 0 ? ["rm", "--cached", "-r", "-q", "--", ...paths] : ["rm", "--cached", "-r", "-q", "--", "."]);
        }
        return { ok: true };
      }
      case "discard": {
        // Undo working tree changes (and the index entry): tracked files come back from HEAD,
        // untracked or newly added files are removed. Only paths inside the repo are accepted.
        const paths = await statusPaths(root, root, options.paths);
        if (paths.length === 0) throw new GitOperationError("No paths to discard");
        const entries = parseGitPorcelainV1(await git(root, ["status", "--porcelain=v1", "-z"]));
        const byPath = new Map<string, (typeof entries)[number]>();
        for (const entry of entries) {
          byPath.set(entry.path, entry);
          if (entry.originalPath) byPath.set(entry.originalPath, entry);
        }
        for (const relative of paths) {
          const entry = byPath.get(relative);
          if (!entry) continue;
          if (entry.indexStatus === "?" && entry.worktreeStatus === "?") {
            await runWrite(["clean", "-fd", "--", relative]);
            continue;
          }
          const related = entry.originalPath ? [entry.originalPath, relative] : [relative];
          try {
            await runWrite(["restore", "--source=HEAD", "--staged", "--worktree", "--", ...related]);
          } catch {
            // A file added since HEAD has nothing to restore: drop it from the index and remove it.
            await runWrite(["rm", "--cached", "-f", "-q", "--", ...related]).catch(() => { /* already gone from the index */ });
            await runWrite(["clean", "-fd", "--", relative]).catch(() => { /* untracked leftovers only */ });
          }
        }
        return { ok: true };
      }
      case "commit": {
        const message = (options.message ?? "").trim();
        if (!message) throw new GitOperationError("Enter a commit message");
        const output = await runWrite(["commit", "-m", message]);
        return { ok: true, message: output.split(/\r?\n/)[0] };
      }
      case "switchBranch": {
        const name = (options.name ?? "").trim();
        if (!isValidBranchName(name)) throw new GitOperationError("Invalid branch name");
        await runWrite(["checkout", name]);
        return { ok: true };
      }
      case "createBranch": {
        const name = (options.name ?? "").trim();
        if (!isValidBranchName(name)) throw new GitOperationError("Invalid branch name");
        await runWrite(["checkout", "-b", name]);
        return { ok: true };
      }
      case "fetch": {
        await runWrite(["fetch", "--prune"]);
        return { ok: true };
      }
      case "pull": {
        await runWrite(["pull", "--ff-only"]);
        return { ok: true };
      }
      case "push": {
        const branch = await git(root, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => "");
        const upstream = await git(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).catch(() => "");
        if (upstream) {
          await runWrite(["push"]);
        } else {
          const remote = await defaultRemote(root);
          if (!remote || !branch || branch === "HEAD") throw new GitOperationError("No upstream branch to push to");
          await runWrite(["push", "-u", remote, branch]);
        }
        return { ok: true };
      }
      case "sync": {
        const remote = await defaultRemote(root);
        if (!remote) throw new GitOperationError("No remote configured");
        await runWrite(["fetch", "--prune"]);
        const upstream = await git(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).catch(() => "");
        const branch = await git(root, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => "");
        if (upstream) {
          await runWrite(["pull", "--ff-only"]);
          await runWrite(["push"]);
        } else if (branch && branch !== "HEAD") {
          await runWrite(["push", "-u", remote, branch]);
        } else {
          throw new GitOperationError("No upstream branch to sync with");
        }
        return { ok: true };
      }
      default:
        throw new GitOperationError("Unknown git operation");
    }
  } catch (error) {
    if (error instanceof GitOperationError) throw error;
    throw new GitOperationError(cleanGitError(error));
  }
}

/** The remote to publish to: `origin` when present, else the first configured remote. */
async function defaultRemote(root: string): Promise<string | null> {
  const remotes = (await git(root, ["remote"]).catch(() => "")).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (remotes.length === 0) return null;
  return remotes.includes("origin") ? "origin" : remotes[0];
}
