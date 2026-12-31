import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
  getAgentDir,
  type ExecOptions,
  type ExecResult,
  type ExtensionAPI,
  type ExtensionContext,
  type InlineExtension,
} from "@earendil-works/pi-coding-agent";
import { writePrivateFileAtomicSync } from "./atomic-file";

/**
 * Project-level Git guard: pulls before edits, then checks, commits only the
 * paths changed since the run began, and pushes own repositories before the
 * reply settles. Ported from the former user-level git-repo-guard extension.
 * The switch lives in the Source Control header and is stored per repository.
 */

const GIT_SETTINGS_FILE = "pi-web-git-guard.json";
const PREPARE_TIMEOUT_MS = 60_000;
const FINISH_TIMEOUT_MS = 300_000;
const GIT_TIMEOUT_MS = 15_000;
const VERSION_FILES = ["package.json", "composer.json", "pyproject.toml", "Cargo.toml", "VERSION", "version.txt"];
const VERSION_COMMIT_TYPES = new Set(["feat", "fix", "perf"]);
const CONVENTIONAL_MESSAGE = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(?:\([A-Za-z0-9._/-]+\))?(!)?: (.+)$/;
const BANNED_COMMIT_SUBJECTS = new Set(["wip", "tmp", "update", "changes", "stuff", "fixup", "misc"]);

export type GuardExec = (command: string, args: string[], options?: ExecOptions) => Promise<ExecResult>;

// ---------------------------------------------------------------------------
// Per-repository switch
// ---------------------------------------------------------------------------

interface GuardSettings {
  repos: Record<string, boolean>;
}

function normalizeRepoKey(root: string): string {
  try {
    return realpathSync(root);
  } catch {
    return resolve(root);
  }
}

export function guardSettingsPath(agentDir = getAgentDir()): string {
  return join(agentDir, GIT_SETTINGS_FILE);
}

function readGuardSettings(agentDir = getAgentDir()): GuardSettings {
  try {
    const parsed = JSON.parse(readFileSync(guardSettingsPath(agentDir), "utf8")) as unknown;
    const repos = parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as { repos?: unknown }).repos
      : undefined;
    if (!repos || typeof repos !== "object" || Array.isArray(repos)) return { repos: {} };
    const clean: Record<string, boolean> = {};
    for (const [root, enabled] of Object.entries(repos)) {
      if (enabled === true) clean[root] = true;
    }
    return { repos: clean };
  } catch {
    return { repos: {} };
  }
}

export function isGitGuardEnabled(root: string, agentDir = getAgentDir()): boolean {
  return readGuardSettings(agentDir).repos[normalizeRepoKey(root)] === true;
}

export function setGitGuardEnabled(root: string, enabled: boolean, agentDir = getAgentDir()): boolean {
  const key = normalizeRepoKey(root);
  const settings = readGuardSettings(agentDir);
  if (enabled) settings.repos[key] = true;
  else delete settings.repos[key];
  const sorted: Record<string, boolean> = {};
  for (const path of Object.keys(settings.repos).sort()) sorted[path] = true;
  const file = guardSettingsPath(agentDir);
  mkdirSync(dirname(file), { recursive: true });
  writePrivateFileAtomicSync(file, `${JSON.stringify({ repos: sorted }, null, 2)}\n`);
  return enabled;
}

// ---------------------------------------------------------------------------
// Git helpers
// ---------------------------------------------------------------------------

interface StatusEntry {
  status: string;
  path: string;
}

function parsePorcelain(out: string): StatusEntry[] {
  const entries: StatusEntry[] = [];
  for (const line of out.split("\n")) {
    if (line.length < 4) continue;
    const status = line.slice(0, 2);
    let path = line.slice(3).trim();
    if (status.includes("R") || status.includes("C")) {
      const idx = path.lastIndexOf(" -> ");
      if (idx !== -1) path = path.slice(idx + 4);
    }
    if (path.startsWith('"') && path.endsWith('"')) path = path.slice(1, -1);
    if (path) entries.push({ status, path });
  }
  return entries;
}

function nearestExistingDir(target: string): string | null {
  let current = target;
  for (let i = 0; i < 12; i++) {
    if (existsSync(current)) {
      try {
        if (statSync(current).isDirectory()) return current;
        current = dirname(current);
        continue;
      } catch {
        return null;
      }
    }
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
  return null;
}

function expandPath(raw: string, base: string): string | null {
  const cleaned = raw.replace(/^["']|["']$/g, "").replace(/[),;|]+$/, "");
  if (!cleaned || cleaned.startsWith("-") || cleaned === "." || cleaned === "..") return null;
  if (cleaned === "~") return homedir();
  if (cleaned.startsWith("~/")) return join(homedir(), cleaned.slice(2));
  if (!cleaned.includes("/") && !existsSync(resolve(base, cleaned))) return null;
  return isAbsolute(cleaned) ? cleaned : resolve(base, cleaned);
}

/** Directories a bash command may touch: cd, git -C, and absolute paths. */
function candidateDirsFromCommand(command: string, baseCwd: string): string[] {
  const dirs = new Set<string>();
  let current = baseCwd;

  const push = (raw: string, base: string): string | null => {
    const expanded = expandPath(raw, base);
    if (expanded) dirs.add(expanded);
    return expanded;
  };

  for (const m of command.matchAll(/\bcd\s+(?:"([^"]+)"|'([^']+)'|([^\s&;|()]+))/g)) {
    const target = m[1] ?? m[2] ?? m[3];
    if (!target) continue;
    const expanded = push(target, current);
    if (expanded) current = expanded;
  }
  for (const m of command.matchAll(/\bgit\s+-C\s+(?:"([^"]+)"|'([^']+)'|([^\s&;|()]+))/g)) {
    const target = m[1] ?? m[2] ?? m[3];
    if (target) push(target, current);
  }
  for (const m of command.matchAll(
    /(?:^|[\s"'=(])((?:\/Users\/|\/home\/|\/workspace\/|\/srv\/|\/opt\/|\/var\/)[^\s"'`;|&)]*)/g,
  )) {
    push(m[1], baseCwd);
  }
  return [...dirs];
}

async function git(
  exec: GuardExec,
  root: string,
  args: string[],
  timeout = GIT_TIMEOUT_MS,
): Promise<ExecResult> {
  return exec("git", ["-C", root, ...args], { cwd: root, timeout });
}

function combinedOutput(result: ExecResult): string {
  return [result.stdout.trim(), result.stderr.trim()].filter(Boolean).join("\n");
}

function firstLines(text: string, max = 6): string {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, max)
    .join("\n");
}

export async function resolveGitRoot(exec: GuardExec, dir: string): Promise<string | null> {
  const cwd = nearestExistingDir(dir);
  if (!cwd) return null;
  const result = await git(exec, cwd, ["rev-parse", "--show-toplevel"]);
  const out = result.stdout.trim();
  return result.code === 0 && out ? out : null;
}

export async function dirtyMap(
  exec: GuardExec,
  root: string,
): Promise<{ map: Map<string, string>; unmerged: boolean }> {
  const result = await git(exec, root, ["status", "--porcelain", "-uall"]);
  if (result.code !== 0) return { map: new Map(), unmerged: false };
  const entries = parsePorcelain(result.stdout);
  const unmerged = entries.some((entry) => /^(DD|AU|UD|UA|DU|AA|UU)/.test(entry.status));
  const map = new Map<string, string>();
  await Promise.all(
    entries.map(async (entry) => {
      const hash = await git(exec, root, ["hash-object", "--", entry.path]);
      map.set(entry.path, hash.code === 0 ? hash.stdout.trim() : "<missing>");
    }),
  );
  return { map, unmerged };
}

export function inferCommitType(paths: string[]): "docs" | "test" | "chore" {
  const docs = paths.every(
    (path) => /(^|\/)(docs?|documentation)\//i.test(path) || /\.(md|mdx|rst|txt)$/i.test(path),
  );
  if (docs) return "docs";
  const tests = paths.every(
    (path) => /(^|\/)(tests?|__tests__|spec|e2e)\//i.test(path) || /\.(test|spec)\.[cm]?[jt]sx?$/i.test(path),
  );
  if (tests) return "test";
  return "chore";
}

export function buildAutoCommitMessage(paths: string[]): string {
  const clipped = paths.map((path) => (path.length > 48 ? `…${path.slice(-47)}` : path));
  const shown = clipped.slice(0, 3).join(", ");
  const extra = paths.length > 3 ? ` (+${paths.length - 3} more)` : "";
  return `${inferCommitType(paths)}: auto-commit ${shown}${extra}`;
}

/** "local" for a path/file:// remote, otherwise the repository owner segment. */
export function remoteOwner(url: string): "local" | string | null {
  const raw = url.trim();
  if (!raw) return null;
  if (
    raw.startsWith("file://") ||
    raw.startsWith("/") ||
    raw.startsWith("./") ||
    raw.startsWith("../") ||
    raw.startsWith("~/") ||
    /^[A-Za-z]:[\\/]/.test(raw) ||
    raw.startsWith("\\\\")
  ) {
    return "local";
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw)) {
    try {
      const parsed = new URL(raw);
      const segments = parsed.pathname.split("/").filter(Boolean);
      return segments[0] ?? null;
    } catch {
      return null;
    }
  }
  const scp = /^(?:[^@/]+@)?([^:]+):(.+)$/.exec(raw);
  if (scp) {
    const owner = scp[2].split("/").filter(Boolean)[0];
    return owner ?? null;
  }
  return null;
}

export function isOwnRemoteUrl(url: string, userName: string | null): boolean {
  const owner = remoteOwner(url);
  if (owner === "local") return true;
  if (!owner || !userName) return false;
  return owner.toLowerCase() === userName.trim().toLowerCase();
}

async function gitUserName(exec: GuardExec, root: string): Promise<string | null> {
  for (const envName of ["DSH_GIT_OWNER", "GIT_OWNER"]) {
    const fromEnv = process.env[envName]?.trim();
    if (fromEnv) return fromEnv;
  }
  const local = await git(exec, root, ["config", "user.name"]);
  if (local.code === 0 && local.stdout.trim()) return local.stdout.trim();
  const global = await git(exec, root, ["config", "--global", "user.name"]);
  if (global.code === 0 && global.stdout.trim()) return global.stdout.trim();
  return null;
}

async function originUrl(exec: GuardExec, root: string): Promise<string | null> {
  const result = await git(exec, root, ["remote", "get-url", "origin"]);
  const url = result.stdout.trim();
  return result.code === 0 && url ? url : null;
}

export async function isOwnRepository(exec: GuardExec, root: string): Promise<boolean> {
  const url = await originUrl(exec, root);
  if (!url) return false;
  return isOwnRemoteUrl(url, await gitUserName(exec, root));
}

async function headCommit(exec: GuardExec, root: string): Promise<string | null> {
  const result = await git(exec, root, ["rev-parse", "--verify", "HEAD"]);
  const out = result.stdout.trim();
  return result.code === 0 && out ? out : null;
}

async function tagNames(exec: GuardExec, root: string): Promise<Set<string>> {
  const result = await git(exec, root, ["tag", "--list"]);
  if (result.code !== 0) return new Set();
  return new Set(result.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
}

// ---------------------------------------------------------------------------
// Version iteration helpers
// ---------------------------------------------------------------------------

export function parseVersionFile(name: string, text: string): string | null {
  const lower = name.toLowerCase();
  if (lower.endsWith(".json")) {
    try {
      const data = JSON.parse(text) as { version?: unknown };
      return data && typeof data === "object" && data.version ? String(data.version) : null;
    } catch {
      return null;
    }
  }
  if (lower === "pyproject.toml" || lower === "cargo.toml") {
    const header = lower === "pyproject.toml" ? "project" : "package";
    const block = new RegExp(`^\\[${header}\\]\\s*([\\s\\S]*?)(?=^\\[|$)`, "m").exec(text);
    if (!block) return null;
    const version = /^\s*version\s*=\s*["']([^"']+)["']/m.exec(block[1]);
    return version?.[1] ?? null;
  }
  const firstLine = text.trim().split(/\r?\n/)[0]?.trim();
  return firstLine || null;
}

export function findVersionFile(root: string): string | null {
  for (const name of VERSION_FILES) {
    const file = join(root, name);
    if (!existsSync(file)) continue;
    try {
      if (!statSync(file).isFile()) continue;
      if (parseVersionFile(name, readFileSync(file, "utf8"))) return name;
    } catch {
      // Ignore unreadable files and try the next candidate.
    }
  }
  return null;
}

function workingVersion(root: string, relpath: string): string | null {
  try {
    return parseVersionFile(relpath, readFileSync(join(root, relpath), "utf8"));
  } catch {
    return null;
  }
}

async function committedVersion(exec: GuardExec, root: string, relpath: string): Promise<string | null> {
  const result = await git(exec, root, ["show", `HEAD:${relpath}`]);
  if (result.code !== 0) return null;
  return parseVersionFile(relpath, result.stdout);
}

function changelogPaths(root: string): Set<string> {
  const found = new Set<string>();
  const scan = (dir: string, prefix: string) => {
    try {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isFile() && entry.name.toLowerCase().includes("changelog")) {
          found.add(`${prefix}${entry.name}`);
        }
      }
    } catch {
      // A missing docs directory is fine.
    }
  };
  scan(root, "");
  scan(join(root, "docs"), "docs/");
  return found;
}

export interface CommitMessageInfo {
  problem: string | null;
  type: string;
  breaking: boolean;
}

export function validateCommitMessage(message: string): CommitMessageInfo {
  const text = message.trim();
  const firstLine = text.split(/\r?\n/)[0] ?? "";
  const match = CONVENTIONAL_MESSAGE.exec(firstLine);
  if (!match) {
    return { problem: "提交信息需符合 Conventional Commits", type: "", breaking: false };
  }
  const type = match[1];
  const subject = match[3].trim();
  if (BANNED_COMMIT_SUBJECTS.has(subject.toLowerCase()) || subject.length < 3) {
    return { problem: "提交标题过于笼统，请描述具体改动", type, breaking: false };
  }
  const breaking = Boolean(match[2]) || text.includes("BREAKING CHANGE");
  return { problem: null, type, breaking };
}

function versionNotes(
  root: string,
  message: string,
  stagedPaths: string[],
  versionFile: string | null,
): string[] {
  const notes: string[] = [];
  if (!versionFile) return notes;
  const parsed = validateCommitMessage(message);
  if (!parsed.type || (!VERSION_COMMIT_TYPES.has(parsed.type) && !parsed.breaking)) return notes;
  const changelogs = changelogPaths(root);
  const touched = stagedPaths.includes(versionFile) || stagedPaths.some((rel) => changelogs.has(rel));
  if (touched) return notes;
  const kind = parsed.breaking ? "breaking" : parsed.type;
  notes.push(
    `WARN: ${kind} commit 未更新 ${versionFile} 或 CHANGELOG；` +
      "若项目按语义化版本迭代，请同步升版（优先走项目发版脚本）",
  );
  return notes;
}

function versionAfterCommitNote(versionFile: string | null, previousVersion: string | null, root: string): string | null {
  if (!versionFile) return null;
  const current = workingVersion(root, versionFile);
  if (!current) return null;
  if (previousVersion && previousVersion !== current) return `version: ${previousVersion} -> ${current}`;
  if (previousVersion) return `version: ${current} (unchanged)`;
  return `version: ${current}`;
}

/** Warn when commits made by the model or a release script bump features without touching the version file or changelog. */
async function versionWarningForRange(
  exec: GuardExec,
  root: string,
  fromHead: string | null,
  toHead: string | null,
): Promise<string | null> {
  if (!fromHead || !toHead || fromHead === toHead) return null;
  const versionFile = findVersionFile(root);
  if (!versionFile) return null;
  const log = await git(exec, root, ["log", "--format=%s%x00%B%x1e", `${fromHead}..${toHead}`]);
  if (log.code !== 0) return null;
  let kind: string | null = null;
  for (const record of log.stdout.split("\x1e")) {
    const [subject = "", body = ""] = record.trim().split("\x00");
    const parsed = validateCommitMessage(`${subject}\n${body}`);
    if (!parsed.type) continue;
    if (parsed.breaking) {
      kind = "breaking";
      break;
    }
    if (VERSION_COMMIT_TYPES.has(parsed.type)) kind = parsed.type;
  }
  if (!kind) return null;
  const diff = await git(exec, root, ["diff", "--name-only", `${fromHead}..${toHead}`]);
  if (diff.code !== 0) return null;
  const paths = diff.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const changelogs = changelogPaths(root);
  const touched = paths.includes(versionFile) || paths.some((rel) => changelogs.has(rel));
  if (touched) return null;
  return `WARN: ${kind} commit 未更新 ${versionFile} 或 CHANGELOG；若项目按语义化版本迭代，请同步升版（优先走项目发版脚本）`;
}

let powerShellProbe: Promise<string | null> | null = null;

/** Find a PowerShell executable the first time a scripts/check.ps1 needs running. */
async function findPowerShell(exec: GuardExec): Promise<string | null> {
  if (!powerShellProbe) {
    const candidates = process.platform === "win32" ? ["powershell", "pwsh"] : ["pwsh"];
    powerShellProbe = (async () => {
      for (const candidate of candidates) {
        try {
          const probe = await exec(candidate, ["-NoProfile", "-Command", "exit 0"], { timeout: 15_000 });
          if (probe.code === 0) return candidate;
        } catch {
          // Missing executable; try the next candidate.
        }
      }
      return null;
    })();
  }
  return powerShellProbe;
}

function checkScriptArgs(script: string): string[] {
  return process.platform === "win32"
    ? ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script]
    : ["-NoProfile", "-File", script];
}

async function pushTags(exec: GuardExec, root: string, tags: string[]): Promise<GuardCommandResult> {
  const unique = [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))].sort();
  const lines: string[] = [];
  for (const tag of unique) {
    const pushed = await git(exec, root, ["push", "origin", `refs/tags/${tag}`], FINISH_TIMEOUT_MS);
    if (pushed.code !== 0) {
      return { code: 1, output: `TAG_PUSH_FAILED ${tag}\n${firstLines(combinedOutput(pushed))}` };
    }
    lines.push(`已推送标签 ${tag}`);
  }
  return { code: 0, output: lines.join("\n") };
}

// ---------------------------------------------------------------------------
// prepare / finish
// ---------------------------------------------------------------------------

export interface GuardCommandResult {
  code: number;
  output: string;
}

/** Fetch and, only when clean and fast-forwardable, pull the current branch. */
export async function prepareRepository(exec: GuardExec, root: string): Promise<GuardCommandResult> {
  const inside = await git(exec, root, ["rev-parse", "--is-inside-work-tree"]);
  if (inside.code !== 0) return { code: 1, output: `不是 Git 仓库：${root}` };

  const fetched = await git(exec, root, ["fetch", "--prune", "origin"], PREPARE_TIMEOUT_MS);
  if (fetched.code !== 0) {
    return { code: 0, output: `WARN 拉取远端失败，跳过同步：${firstLines(combinedOutput(fetched)) || "无输出"}` };
  }

  const upstream = await git(exec, root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  if (upstream.code !== 0 || !upstream.stdout.trim()) {
    return { code: 0, output: "INFO 无需同步（未设置上游分支）" };
  }

  const counts = await git(exec, root, ["rev-list", "--left-right", "--count", "HEAD...@{u}"]);
  if (counts.code !== 0) return { code: 1, output: `无法比较远端分支：${firstLines(combinedOutput(counts))}` };
  const [aheadText = "0", behindText = "0"] = counts.stdout.trim().split(/\s+/);
  const ahead = Number.parseInt(aheadText, 10) || 0;
  const behind = Number.parseInt(behindText, 10) || 0;
  if (behind === 0) {
    return { code: 0, output: ahead > 0 ? `INFO 已是最新（本地领先 ${ahead}）` : "INFO 已是最新" };
  }
  if (ahead > 0) {
    return { code: 1, output: `DIVERGED 本地领先 ${ahead}、落后远端 ${behind}，需手动处理分叉` };
  }

  const status = await git(exec, root, ["status", "--porcelain", "-uall"]);
  if (status.code === 0 && status.stdout.trim()) {
    return { code: 1, output: `DIRTY 落后远端 ${behind} 且工作区有未提交改动，无法安全快进` };
  }

  const pulled = await git(exec, root, ["pull", "--ff-only"], PREPARE_TIMEOUT_MS);
  if (pulled.code !== 0) {
    return { code: 1, output: `PULL_FAILED 快进拉取失败：\n${firstLines(combinedOutput(pulled))}` };
  }
  return { code: 0, output: `pulled ${firstLines(combinedOutput(pulled), 3)}`.trim() };
}

export interface FinishOptions {
  /** Defaults to an inferred `docs:` / `test:` / `chore:` auto-commit subject. */
  message?: string;
  /** Tags created during this run that should be pushed after an own-repository commit. */
  tags?: string[];
}

/**
 * Run the project check, commit the given paths, then fetch/rebase/push only
 * when origin belongs to the current git user (or is a local path remote).
 */
export async function finishRepository(
  exec: GuardExec,
  root: string,
  paths: string[],
  options: FinishOptions = {},
): Promise<GuardCommandResult> {
  if (paths.length === 0) return { code: 0, output: "INFO 本轮没有需要提交的改动" };

  const shCheck = join(root, "scripts", "check.sh");
  const ps1Check = join(root, "scripts", "check.ps1");
  let checkLabel: string | null = null;
  let checkCommand: [string, string[]] | null = null;
  if (existsSync(shCheck) && (statSync(shCheck).mode & 0o111) !== 0) {
    checkLabel = "scripts/check.sh";
    checkCommand = [shCheck, []];
  } else if (existsSync(ps1Check)) {
    const shell = await findPowerShell(exec);
    if (shell) {
      checkLabel = "scripts/check.ps1";
      checkCommand = [shell, checkScriptArgs(ps1Check)];
    }
  }
  if (checkLabel && checkCommand) {
    const checked = await exec(checkCommand[0], checkCommand[1], { cwd: root, timeout: FINISH_TIMEOUT_MS });
    if (checked.killed) return { code: 1, output: `CHECK_TIMEOUT ${checkLabel} 超时` };
    if (checked.code !== 0) {
      return { code: 1, output: `CHECK_FAILED ${checkLabel}\n${firstLines(combinedOutput(checked))}` };
    }
  }

  const message = options.message?.trim() || buildAutoCommitMessage(paths);
  const parsedMessage = validateCommitMessage(message);
  if (parsedMessage.problem) {
    return { code: 1, output: `COMMIT_MESSAGE_INVALID ${parsedMessage.problem}：${message}` };
  }

  const added = await git(exec, root, ["add", "-A", "--", ...paths], 120_000);
  if (added.code !== 0) return { code: 1, output: `STAGE_FAILED\n${firstLines(combinedOutput(added))}` };

  const staged = await git(exec, root, ["diff", "--cached", "--quiet"]);
  if (staged.code === 0) return { code: 0, output: "INFO 给定路径没有可提交的改动" };

  const versionFile = findVersionFile(root);
  const previousVersion = versionFile ? await committedVersion(exec, root, versionFile) : null;
  const stagedNames = (await git(exec, root, ["diff", "--cached", "--name-only"])).stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const notes = versionNotes(root, message, stagedNames, versionFile);

  const committed = await git(exec, root, ["commit", "-m", message], FINISH_TIMEOUT_MS);
  if (committed.code !== 0) {
    return { code: 1, output: `COMMIT_FAILED\n${firstLines(combinedOutput(committed))}` };
  }
  const afterNote = versionAfterCommitNote(versionFile, previousVersion, root);
  if (afterNote) notes.push(afterNote);

  const url = await originUrl(exec, root);
  const own = url !== null && isOwnRemoteUrl(url, await gitUserName(exec, root));
  if (!own) {
    const lines = [`已本地提交 ${message}（未推送：没有 origin 或不是自己的仓库）`, ...notes];
    return { code: 0, output: lines.join("\n") };
  }

  const lines: string[] = [...notes];
  const fetched = await git(exec, root, ["fetch", "--prune", "origin"], PREPARE_TIMEOUT_MS);
  if (fetched.code !== 0) {
    lines.push(`WARN 推送前拉取远端失败：${firstLines(combinedOutput(fetched))}`);
  }

  const upstream = await git(exec, root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  const hasUpstream = upstream.code === 0 && Boolean(upstream.stdout.trim());
  if (hasUpstream && fetched.code === 0) {
    const counts = await git(exec, root, ["rev-list", "--left-right", "--count", "HEAD...@{u}"]);
    const [, behindText = "0"] = counts.code === 0 ? counts.stdout.trim().split(/\s+/) : [];
    if ((Number.parseInt(behindText, 10) || 0) > 0) {
      const rebased = await git(exec, root, ["rebase", "@{u}"], PREPARE_TIMEOUT_MS);
      if (rebased.code !== 0) {
        await git(exec, root, ["rebase", "--abort"]);
        return { code: 1, output: `REBASE_FAILED\n${firstLines(combinedOutput(rebased))}` };
      }
    }
  }

  const pushed = await git(
    exec,
    root,
    hasUpstream ? ["push"] : ["push", "-u", "origin", "HEAD"],
    FINISH_TIMEOUT_MS,
  );
  if (pushed.code !== 0) {
    return { code: 1, output: `PUSH_FAILED\n${firstLines(combinedOutput(pushed))}` };
  }
  lines.push(`已提交并推送 ${message}`);
  const pushedOutput = firstLines(combinedOutput(pushed), 3);
  if (pushedOutput) lines.push(pushedOutput);
  if (options.tags && options.tags.length > 0) {
    const tagsResult = await pushTags(exec, root, options.tags);
    if (tagsResult.code !== 0) return { code: 1, output: [lines.join("\n"), tagsResult.output].filter(Boolean).join("\n") };
    if (tagsResult.output) lines.push(tagsResult.output);
  }
  return { code: 0, output: lines.join("\n") };
}

/**
 * Push commits and/or tags that the model or a release script created during
 * the run, when the working tree is already clean. Foreign repositories stay
 * local-only, exactly like the automatic commit path.
 */
export async function publishRepositoryUpdate(
  exec: GuardExec,
  root: string,
  fromHead: string | null,
  tags: string[] = [],
): Promise<GuardCommandResult> {
  const currentHead = await headCommit(exec, root);
  if (!currentHead) return { code: 0, output: "INFO 当前分支还没有提交" };
  const newTags = [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))].sort();
  if (fromHead === currentHead && newTags.length === 0) return { code: 0, output: "" };

  const url = await originUrl(exec, root);
  const own = url !== null && isOwnRemoteUrl(url, await gitUserName(exec, root));
  if (!own) {
    return { code: 0, output: "INFO 本轮提交/标签保留在本地（未推送：没有 origin 或不是自己的仓库）" };
  }
  const branch = (await git(exec, root, ["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim();
  if (!branch || branch === "HEAD") {
    return { code: 1, output: "DETACHED_HEAD 本地提交/标签保留，需切回分支后手动推送" };
  }

  const lines: string[] = [];
  const warning = await versionWarningForRange(exec, root, fromHead, currentHead);
  if (warning) lines.push(warning);

  const fetched = await git(exec, root, ["fetch", "--prune", "origin"], PREPARE_TIMEOUT_MS);
  if (fetched.code !== 0) {
    lines.push(`WARN 推送前拉取远端失败：${firstLines(combinedOutput(fetched))}`);
  }
  const upstream = await git(exec, root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  const hasUpstream = upstream.code === 0 && Boolean(upstream.stdout.trim());
  let ahead = 1;
  if (hasUpstream && fetched.code === 0) {
    const counts = await git(exec, root, ["rev-list", "--left-right", "--count", "HEAD...@{u}"]);
    const [aheadText = "0", behindText = "0"] = counts.code === 0 ? counts.stdout.trim().split(/\s+/) : [];
    ahead = Number.parseInt(aheadText, 10) || 0;
    const behind = Number.parseInt(behindText, 10) || 0;
    if (behind > 0) {
      if (newTags.length > 0) {
        return {
          code: 1,
          output: `TAG_REBASE_BLOCKED 本地有新标签 ${newTags.join(", ")} 且分支落后远端 ${behind}；不自动 rebase（会改写标签指向），请手动同步后再推送标签`,
        };
      }
      const rebased = await git(exec, root, ["rebase", "@{u}"], PREPARE_TIMEOUT_MS);
      if (rebased.code !== 0) {
        await git(exec, root, ["rebase", "--abort"]);
        return { code: 1, output: `REBASE_FAILED\n${firstLines(combinedOutput(rebased))}` };
      }
      ahead = 1;
    }
  }
  if (ahead === 0 && newTags.length === 0) {
    return { code: 0, output: warning ?? "" };
  }

  if (ahead > 0 || !hasUpstream) {
    const pushed = await git(
      exec,
      root,
      hasUpstream ? ["push"] : ["push", "-u", "origin", "HEAD"],
      FINISH_TIMEOUT_MS,
    );
    if (pushed.code !== 0) {
      return { code: 1, output: `PUSH_FAILED\n${firstLines(combinedOutput(pushed))}` };
    }
    const subject = (await git(exec, root, ["log", "-1", "--pretty=%s"])).stdout.trim();
    lines.push(subject ? `已推送本轮提交 ${subject}` : "已推送本轮提交");
  }
  if (newTags.length > 0) {
    const tagsResult = await pushTags(exec, root, newTags);
    if (tagsResult.code !== 0) return { code: 1, output: [lines.join("\n"), tagsResult.output].filter(Boolean).join("\n") };
    if (tagsResult.output) lines.push(tagsResult.output);
  }
  return { code: 0, output: lines.join("\n") };
}

// ---------------------------------------------------------------------------
// Pi extension hooks
// ---------------------------------------------------------------------------

interface RepoRun {
  baseline: Map<string, string>;
  prepare: GuardCommandResult | null;
  head: string | null;
  tags: Set<string>;
}

function notify(ctx: ExtensionContext, text: string, level: "info" | "warning" = "info"): void {
  if (ctx.hasUI) ctx.ui.notify(text, level);
}

export function createGitRepoGuardExtension(pi: ExtensionAPI): void {
  const exec: GuardExec = (command, args, options) => pi.exec(command, args, options);
  let repos: Map<string, RepoRun> | null = null;
  let initialized = false;
  let settleRan = false;
  let continuationCount = 0;
  const rootCache = new Map<string, string | null>();

  const resetRun = () => {
    initialized = false;
    repos = null;
    settleRan = false;
    continuationCount = 0;
    rootCache.clear();
  };

  const trackDir = async (target: string): Promise<string | null> => {
    if (!repos) return null;
    const cacheKey = nearestExistingDir(target) ?? target;
    let root: string | null;
    if (rootCache.has(cacheKey)) {
      root = rootCache.get(cacheKey) ?? null;
    } else {
      root = await resolveGitRoot(exec, target);
      rootCache.set(cacheKey, root);
    }
    if (!root) return null;
    // A repository whose switch is off is ignored completely, including commits.
    if (!isGitGuardEnabled(root)) return null;
    if (!repos.has(root)) {
      const snapshot = await dirtyMap(exec, root);
      const [head, tags] = await Promise.all([headCommit(exec, root), tagNames(exec, root)]);
      repos.set(root, { baseline: snapshot.map, prepare: null, head, tags });
    }
    return root;
  };

  const runPrepare = async (
    root: string,
    ctx: ExtensionContext,
  ): Promise<GuardCommandResult> => {
    const repo = repos?.get(root);
    if (!repo) return { code: 0, output: "" };
    if (!isGitGuardEnabled(root)) return { code: 0, output: "" };
    if (repo.prepare) return repo.prepare;
    const result = await prepareRepository(exec, root);
    const code = result.code;
    const output = firstLines(result.output);
    repo.prepare = { code, output };
    if (code === 0) {
      // A safe fast-forward pull is not a commit made during this run.
      repo.head = await headCommit(exec, root);
      repo.tags = await tagNames(exec, root);
    }
    if (code !== 0) {
      notify(ctx, output || `Git 守卫：${root} 未能同步到最新`, "warning");
    } else if (/pulled|WARN/i.test(output)) {
      notify(ctx, output);
    }
    return repo.prepare;
  };

  const finishRepos = async (ctx: ExtensionContext): Promise<{ failed: string[] }> => {
    const failed: string[] = [];
    if (!repos) return { failed };
    for (const [root, repo] of repos) {
      if (!isGitGuardEnabled(root)) continue;
      const current = await dirtyMap(exec, root);
      if (current.unmerged) {
        const message = `Git 守卫：${root} 有未解决的合并冲突，跳过自动提交`;
        notify(ctx, message, "warning");
        failed.push(message);
        continue;
      }
      const currentHead = await headCommit(exec, root);
      const currentTags = await tagNames(exec, root);
      const newTags = [...currentTags].filter((tag) => !repo.tags.has(tag)).sort();
      const headChanged = currentHead !== repo.head;

      const changed: string[] = [];
      for (const [path, hash] of current.map) {
        const before = repo.baseline.get(path);
        if (before === undefined || before !== hash) changed.push(path);
      }

      if (changed.length === 0) {
        if (!headChanged && newTags.length === 0) continue;
        const pushed = await publishRepositoryUpdate(exec, root, repo.head, newTags);
        if (pushed.code !== 0) {
          const text = firstLines(pushed.output) || "Git 守卫：本轮提交/标签未能推送";
          notify(ctx, text, "warning");
          failed.push(`${root}: ${text}`);
          continue;
        }
        if (pushed.output) notify(ctx, firstLines(pushed.output));
        continue;
      }

      const result = await finishRepository(exec, root, changed, { tags: newTags });
      if (result.code !== 0) {
        const text = firstLines(result.output) || "Git 守卫：自动收尾失败，改动尚未提交";
        notify(ctx, text, "warning");
        failed.push(`${root}: ${text}`);
        continue;
      }
      if (result.output) notify(ctx, firstLines(result.output));
    }
    return { failed };
  };

  pi.on("session_start", async () => {
    resetRun();
  });

  // A new user task: snapshot changed files, then fetch and safely fast-forward pull.
  pi.on("before_agent_start", async (event, ctx) => {
    if (event.messageType === "user" || !initialized) {
      resetRun();
      initialized = true;
      repos = new Map();
      const root = await trackDir(ctx.cwd);
      if (root) {
        const prepared = await runPrepare(root, ctx);
        if (prepared.code !== 0) {
          return {
            message: {
              customType: "repo-git",
              content:
                `Git 守卫：当前仓库 ${root} 未能同步到最新，在用户处理前不要修改代码。\n` +
                `${prepared.output}\n请先向用户说明情况并等待指示。`,
              display: false,
            },
          };
        }
      }
    }
    return;
  });

  pi.on("agent_start", async (_event, ctx) => {
    if (initialized) return;
    initialized = true;
    repos = new Map();
    await trackDir(ctx.cwd);
  });

  pi.on("tool_call", async (event, ctx) => {
    if (!initialized || !repos) return;
    const tool = (event as { toolName?: string }).toolName ?? "";
    const input = ((event as { input?: Record<string, unknown> }).input ?? {}) as Record<string, unknown>;
    if (tool === "edit" || tool === "write") {
      const raw = input.path ?? input.file_path;
      if (typeof raw === "string" && raw.trim()) {
        const abs = isAbsolute(raw) ? raw : resolve(ctx.cwd, raw);
        const root = await trackDir(dirname(abs));
        if (root) {
          const prepared = await runPrepare(root, ctx);
          if (prepared.code !== 0) {
            return {
              block: true,
              reason:
                `Git 守卫：${root} 未同步到最新，禁止编辑。\n` +
                `${prepared.output}\n请先解决同步问题（分叉/冲突/落后且工作区脏）再继续。`,
            };
          }
        }
      }
      return;
    }
    if (tool === "bash") {
      const command = typeof input.command === "string" ? input.command : "";
      for (const dir of candidateDirsFromCommand(command, ctx.cwd)) await trackDir(dir);
    }
  });

  pi.on("agent_before_settle", async (event, ctx) => {
    if (!initialized || !repos || settleRan) return;
    if (event.outcome !== "completed") {
      settleRan = true;
      return;
    }
    settleRan = true;
    const { failed } = await finishRepos(ctx);
    if (failed.length > 0 && continuationCount < 1) {
      continuationCount += 1;
      notify(ctx, "Git 守卫：收尾未通过，正在请求模型修复后重新收尾", "warning");
      return {
        entries: [
          ...event.entries,
          {
            type: "custom_message" as const,
            customType: "repo-git",
            content:
              "Git 守卫：收尾提交未通过，改动还没有完成提交/推送。\n" +
              `${failed.join("\n")}\n` +
              "请修复失败原因（例如项目检查、同步冲突），然后重新给出最终答复；系统会再次自动收尾提交。",
            display: false,
          },
        ],
        continue: true,
      };
    }
    return;
  });

  pi.on("agent_settled", async (event, ctx) => {
    try {
      if (event.aborted) return;
      if (!initialized || !repos) return;
      if (!settleRan) {
        settleRan = true;
        await finishRepos(ctx);
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      notify(ctx, `Git 守卫：自动收尾出错：${detail}`, "warning");
    } finally {
      resetRun();
    }
  });
}

export const gitRepoGuardExtension: InlineExtension = {
  name: "git-repo-guard",
  factory: createGitRepoGuardExtension,
};
