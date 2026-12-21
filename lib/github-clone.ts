import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { isValidDirectoryName } from "./directory-browser";
import { resolveGh } from "./gh-cli";
import { deriveRepoName, isGitHubHttpsUrl, normalizeCloneUrl } from "./github-url";
import { sanitizeProjectCommandEnvironment } from "./project-command-env";

// Cloning a GitHub repository into a folder beside the user's projects.
//
// The clone can take a while, so it runs as a background task:
//   POST /api/github/clone        { parent, url, name? } -> { taskId, path, name, url }
//   GET  /api/github/clone-status ?taskId=...            -> { state, phase, percent, ... }
//
// Security rules (keep them when editing):
//   - git runs with an argument array and never a shell; the URL is checked
//     against the whitelist in `lib/github-url.ts` and placed after `--`.
//   - A GitHub token (private repositories) comes from GITHUB_TOKEN / GH_TOKEN
//     or `gh auth token`, and only reaches a github.com HTTPS clone: it is
//     passed through GIT_CONFIG_* variables scoped to that URL, never argv
//     (process listings would see it) and never to another host.
//   - The child inherits the host environment without Pi Web's own variables
//     (`PI_WEB_PASSWORD`, `PORT`, `NEXT_*`), and git never prompts.
//   - The target folder must be absent or empty, and one running task per
//     target folder.
//   - Tasks live in memory; a timeout kills the whole child process group.

export type CloneState = "running" | "done" | "error";

export interface CloneStatus {
  taskId: string;
  state: CloneState;
  phase: string;
  percent: number;
  message: string;
  path: string;
  lines: string[];
  startedAt: number;
  endedAt: number | null;
}

interface CloneTask {
  id: string;
  state: CloneState;
  phase: string;
  percent: number;
  message: string;
  dir: string;
  startedAt: number;
  endedAt: number | null;
  child: ChildProcess | null;
  /** Output lines not yet fetched by a status poll. */
  pending: string[];
  /** The most recent lines, kept for the failure message after pending was drained. */
  recent: string[];
}

const cloneTasks = new Map<string, CloneTask>();
const CLONE_TASK_KEEP = 20;
const CLONE_TIMEOUT_MS = 10 * 60_000;
const PENDING_LINE_LIMIT = 200;
const RECENT_LINE_LIMIT = 6;

/** A GitHub token for cloning private repositories; empty when none is available. */
export function githubToken(environment: NodeJS.ProcessEnv = process.env): string {
  for (const key of ["GITHUB_TOKEN", "GH_TOKEN"]) {
    const value = String(environment[key] ?? "").trim();
    if (value) return value;
  }
  const gh = resolveGh(environment);
  if (!gh) return "";
  try {
    return execFileSync(gh, ["auth", "token"], {
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...sanitizeProjectCommandEnvironment(environment), GH_PROMPT_DISABLED: "1" },
    }).trim();
  } catch {
    return "";
  }
}

/**
 * The environment of the `git clone` child: the host's without Pi Web's own
 * variables, plus the GitHub token as a URL-scoped header configuration.
 */
export function cloneEnvironment(
  url: string,
  token: string,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {
    ...sanitizeProjectCommandEnvironment(base),
    GIT_TERMINAL_PROMPT: "0",
    GH_PROMPT_DISABLED: "1",
    LC_ALL: "C",
  };
  if (token && isGitHubHttpsUrl(url)) {
    // `http.<origin>/.extraheader`, not a bare `http.extraheader`: the bare key
    // sends the header to every host a repository could redirect to.
    environment.GIT_CONFIG_COUNT = "1";
    environment.GIT_CONFIG_KEY_0 = `http.${new URL(url).origin}/.extraheader`;
    environment.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
  }
  return environment;
}

/** Recognize git's progress lines (LC_ALL=C) and map them to a phase code and percent. */
export function translateGitProgress(line: string): { phase: string; percent: number } | null {
  const percentMatch = /(\d+)%/.exec(line);
  const percent = percentMatch ? Math.min(100, Number(percentMatch[1])) : -1;
  if (/^Cloning into/.test(line)) return { phase: "preparing", percent: 0 };
  if (/remote: (Counting|Compressing|Enumerating)/.test(line)) return { phase: "server", percent };
  if (/^remote: Total/.test(line)) return { phase: "server", percent: 100 };
  if (/Receiving objects/.test(line)) return { phase: "objects", percent };
  if (/Resolving deltas/.test(line)) return { phase: "deltas", percent };
  if (/Updating files/.test(line)) return { phase: "checkout", percent };
  return null;
}

function retireCloneTask(task: CloneTask): void {
  task.child = null;
  const finished = [...cloneTasks.values()].filter((entry) => entry.state !== "running");
  if (finished.length <= CLONE_TASK_KEEP) return;
  finished
    .sort((a, b) => (a.endedAt ?? 0) - (b.endedAt ?? 0))
    .slice(0, finished.length - CLONE_TASK_KEEP)
    .forEach((entry) => cloneTasks.delete(entry.id));
}

function failCloneTask(task: CloneTask, message: string): void {
  if (task.state !== "running") return;
  task.state = "error";
  task.message = message;
  task.endedAt = Date.now();
  const child = task.child;
  if (child?.pid) {
    try {
      // The child is its own process group on POSIX, so git's helpers
      // (`git-remote-https`) die with it.
      if (process.platform !== "win32") process.kill(-child.pid, "SIGTERM");
      else child.kill("SIGTERM");
    } catch {
      try { child.kill("SIGTERM"); } catch { /* already exited */ }
    }
  }
  retireCloneTask(task);
}

export type StartCloneResult =
  | { ok: true; taskId: string; path: string; name: string; url: string }
  | { ok: false; status: number; error: string };

/**
 * Validate the request and start `git clone --depth 1`. The clone writes into
 * an absent or empty folder under `parent`; the returned path is that folder.
 */
export async function startClone(input: { parent: unknown; url: unknown; name?: unknown }): Promise<StartCloneResult> {
  const parentRaw = typeof input.parent === "string" ? input.parent.trim() : "";
  if (!parentRaw || !isAbsolute(parentRaw)) {
    return { ok: false, status: 400, error: "Parent folder must be an absolute path" };
  }
  const parent = resolve(parentRaw);
  let parentStat;
  try {
    parentStat = statSync(parent);
  } catch {
    return { ok: false, status: 404, error: "Parent folder not found" };
  }
  if (!parentStat.isDirectory()) return { ok: false, status: 400, error: "Parent path is not a directory" };

  const normalized = normalizeCloneUrl(input.url);
  if ("error" in normalized) return { ok: false, status: 400, error: normalized.error };

  const name = typeof input.name === "string" && input.name.trim()
    ? input.name.trim()
    : deriveRepoName(normalized.url);
  if (!isValidDirectoryName(name)) {
    return { ok: false, status: 400, error: "Folder name must be a single folder name" };
  }
  const target = join(parent, name);

  if (existsSync(target)) {
    let empty = false;
    try {
      empty = statSync(target).isDirectory() && readdirSync(target).length === 0;
    } catch {
      empty = false;
    }
    if (!empty) return { ok: false, status: 409, error: "Target folder already exists and is not empty" };
  }
  for (const task of cloneTasks.values()) {
    if (task.state === "running" && task.dir === target) {
      return { ok: false, status: 409, error: "A clone is already running into this folder" };
    }
  }

  const token = isGitHubHttpsUrl(normalized.url) ? githubToken() : "";
  const environment = cloneEnvironment(normalized.url, token);
  const args = ["clone", "--depth", "1", "--progress", "--", normalized.url, target];
  const taskId = `clone-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  let child: ChildProcess;
  try {
    child = spawn("git", args, {
      env: environment,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return { ok: false, status: 500, error: "Could not start git; check that git is installed" };
  }

  const task: CloneTask = {
    id: taskId,
    state: "running",
    phase: "preparing",
    percent: 0,
    message: "",
    dir: target,
    startedAt: Date.now(),
    endedAt: null,
    child,
    pending: [],
    recent: [],
  };
  cloneTasks.set(taskId, task);

  const onData = (chunk: unknown) => {
    // Progress refreshes with `\r`; errors arrive with `\n`. Split on both.
    for (const rawLine of String(chunk).split(/[\r\n]+/)) {
      const line = rawLine.replace(/\s+$/, "");
      if (!line) continue;
      const progress = translateGitProgress(line);
      if (progress) {
        task.phase = progress.phase;
        if (progress.percent >= 0) task.percent = progress.percent;
      }
      task.pending.push(line);
      if (task.pending.length > PENDING_LINE_LIMIT) task.pending.shift();
      task.recent.push(line);
      if (task.recent.length > RECENT_LINE_LIMIT) task.recent.shift();
    }
  };
  child.stdout?.on("data", onData);
  child.stderr?.on("data", onData);

  const timer = setTimeout(() => failCloneTask(task, "Clone timed out after 10 minutes"), CLONE_TIMEOUT_MS);
  if (typeof timer.unref === "function") timer.unref();

  child.on("error", (error: NodeJS.ErrnoException) => {
    clearTimeout(timer);
    failCloneTask(task, error.code === "ENOENT"
      ? "git was not found; install git to clone repositories"
      : error.message || "Could not start git");
  });
  child.on("close", (code) => {
    clearTimeout(timer);
    if (task.state !== "running") return;
    if (code === 0) {
      task.state = "done";
      task.phase = "done";
      task.percent = 100;
      task.message = "";
    } else {
      const tail = task.recent.join(" / ");
      task.state = "error";
      task.message = `Clone failed (git exited with code ${code ?? "unknown"})${tail ? `: ${tail}` : ""}`;
    }
    task.endedAt = Date.now();
    retireCloneTask(task);
  });

  return { ok: true, taskId, path: target, name, url: normalized.url };
}

/** One task's state, with the output lines received since the previous poll. */
export function readCloneStatus(taskId: string): CloneStatus | null {
  const task = cloneTasks.get(taskId);
  if (!task) return null;
  const lines = task.pending.slice();
  task.pending.length = 0;
  return {
    taskId: task.id,
    state: task.state,
    phase: task.phase,
    percent: task.percent,
    message: task.message,
    path: task.dir,
    lines,
    startedAt: task.startedAt,
    endedAt: task.endedAt,
  };
}

/** Tests: forget every task and its child. */
export function resetCloneTasks(): void {
  for (const task of cloneTasks.values()) {
    if (task.state === "running" && task.child?.pid) {
      try {
        if (process.platform !== "win32") process.kill(-task.child.pid, "SIGTERM");
        else task.child.kill("SIGTERM");
      } catch { /* already exited */ }
    }
  }
  cloneTasks.clear();
}
