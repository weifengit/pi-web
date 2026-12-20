import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { withFileMutationQueue } from "@earendil-works/pi-coding-agent";
import { isFilePathAllowed, getAllowedFileRoots } from "./file-access";
import { FileManageError, resolveManagedEntry } from "./file-manage";
import { replaceFileContentsSync } from "./file-upload";
import { isHiddenOutsideGit } from "./file-tree-visibility";
import { readOnlyGitEnvironment } from "./git-environment";

const execFileAsync = promisify(execFile);

/** Largest file scanned: source files are smaller, and giant assets only slow the search. */
export const MAX_SEARCH_FILE_BYTES = 2 * 1024 * 1024;
/** Results kept in one answer; more files or matches set `truncated`. */
export const MAX_SEARCH_FILES = 200;
export const MAX_SEARCH_MATCHES = 5000;
/** Candidate files listed from a project; past this the listing is truncated. */
const MAX_CANDIDATE_FILES = 50_000;
const MAX_WALK_DEPTH = 8;
const MAX_LINE_LENGTH = 500;
const MAX_RANGES_PER_LINE = 40;
const GIT_TIMEOUT_MS = 10_000;

export interface SearchOptions {
  matchCase?: boolean;
  wholeWord?: boolean;
  regex?: boolean;
  include?: string;
  exclude?: string;
}

export interface SearchRange {
  /** 0-based offset into the line preview's `text`. */
  start: number;
  end: number;
}

export interface SearchLineMatch {
  line: number;
  text: string;
  ranges: SearchRange[];
}

export interface SearchFileResult {
  /** Path relative to the searched folder, `/` separators. */
  path: string;
  matches: SearchLineMatch[];
}

export interface WorkspaceSearchResult {
  files: SearchFileResult[];
  totalFiles: number;
  totalMatches: number;
  truncated: boolean;
}

export interface ReplaceResult {
  replacedFiles: string[];
  replacedMatches: number;
}

export class SearchError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "SearchError";
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The pattern the search and replace both use. `global` turns on `g` so the
 * same expression finds every match and replaces them all.
 */
export function buildSearchRegExp(query: string, options: SearchOptions, global = true): RegExp {
  if (!query) throw new SearchError(400, "Search query required");
  if (query.length > 2000) throw new SearchError(400, "Search query is too long");
  const source = options.regex ? query : escapeRegExp(query);
  const wrapped = options.wholeWord ? `\\b(?:${source})\\b` : source;
  const flags = `${global ? "g" : ""}${options.matchCase ? "" : "i"}`;
  try {
    return new RegExp(wrapped, flags);
  } catch {
    throw new SearchError(400, "Invalid regular expression");
  }
}

function splitPatterns(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw.split(",").map((part) => part.trim()).filter(Boolean);
}

function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replaceAll("\\", "/").replace(/^\.\//, "").replace(/^\/+/, "");
  let source = "";
  for (let index = 0; index < normalized.length; index++) {
    const char = normalized[index];
    if (char === "*") {
      let stars = 1;
      while (normalized[index + 1] === "*") {
        stars += 1;
        index += 1;
      }
      if (stars > 1) {
        if (normalized[index + 1] === "/") {
          index += 1;
          source += "(?:.*/)?";
        } else {
          source += ".*";
        }
      } else {
        source += "[^/]*";
      }
    } else if (char === "?") {
      source += "[^/]";
    } else if (char === "{") {
      const close = normalized.indexOf("}", index);
      if (close > index) {
        const alternatives = normalized.slice(index + 1, close).split(",").map(escapeRegExp).join("|");
        source += `(?:${alternatives})`;
        index = close;
      } else {
        source += "\\{";
      }
    } else {
      source += escapeRegExp(char);
    }
  }
  return new RegExp(`^${source}$`);
}

/** Whether a relative file path matches one include/exclude entry (`src`, `*.rs`, `docs/**`). */
export function matchesFilePattern(relativePath: string, pattern: string): boolean {
  const normalized = pattern.replaceAll("\\", "/").replace(/^\.\//, "").replace(/^\/+/, "");
  if (!normalized) return false;
  const filePath = relativePath.replaceAll("\\", "/");
  const baseName = filePath.split("/").pop() ?? filePath;
  if (normalized.startsWith(".") && !normalized.includes("*") && !normalized.includes("/")) {
    return baseName.toLowerCase().endsWith(normalized.toLowerCase());
  }
  if (normalized.endsWith("/")) {
    const directory = normalized.replace(/\/+$/, "");
    const glob = globToRegExp(`${directory}/**`);
    return glob.test(filePath) || filePath.split("/").includes(directory);
  }
  if (!normalized.includes("/")) {
    if (!normalized.includes("*") && !normalized.includes("?")) {
      return baseName === normalized
        || filePath.split("/").includes(normalized)
        || filePath.startsWith(`${normalized}/`);
    }
    const glob = globToRegExp(normalized);
    return glob.test(baseName) || glob.test(filePath);
  }
  return globToRegExp(normalized).test(filePath);
}

export function fileMatchesFilters(relativePath: string, options: SearchOptions): boolean {
  const include = splitPatterns(options.include);
  const exclude = splitPatterns(options.exclude);
  if (include.length > 0 && !include.some((pattern) => matchesFilePattern(relativePath, pattern))) return false;
  if (exclude.some((pattern) => matchesFilePattern(relativePath, pattern))) return false;
  return true;
}

interface CandidateListing {
  files: string[];
  truncated: boolean;
}

function normalizeRelativePaths(paths: string[]): CandidateListing {
  const files: string[] = [];
  const seen = new Set<string>();
  let truncated = false;
  for (const raw of paths) {
    const normalized = raw.replaceAll("\\", "/").replace(/^\.\//, "");
    if (!normalized) continue;
    const segments = normalized.split("/");
    if (segments.some((segment) => segment === ".." || segment === "" || segment === ".")) continue;
    if (segments[0] === ".git") continue;
    if (seen.has(normalized)) continue;
    if (files.length >= MAX_CANDIDATE_FILES) {
      truncated = true;
      break;
    }
    seen.add(normalized);
    files.push(normalized);
  }
  return { files, truncated };
}

async function listWithGit(cwd: string): Promise<CandidateListing | null> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["-C", cwd, "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
      { timeout: GIT_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, env: readOnlyGitEnvironment() },
    );
    return normalizeRelativePaths(stdout.split("\0").filter(Boolean));
  } catch {
    return null;
  }
}

function listWithWalk(cwd: string): CandidateListing {
  const files: string[] = [];
  const queue: Array<{ abs: string; rel: string; depth: number }> = [{ abs: cwd, rel: "", depth: 0 }];
  let truncated = false;
  while (queue.length > 0) {
    const { abs, rel, depth } = queue.shift()!;
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const dirent of dirents) {
      if (isHiddenOutsideGit(dirent.name)) continue;
      const childRel = rel ? `${rel}/${dirent.name}` : dirent.name;
      if (dirent.isDirectory()) {
        if (depth + 1 <= MAX_WALK_DEPTH) queue.push({ abs: path.join(abs, dirent.name), rel: childRel, depth: depth + 1 });
      } else if (dirent.isFile()) {
        if (files.length >= MAX_CANDIDATE_FILES) {
          truncated = true;
          break;
        }
        files.push(childRel);
      }
    }
    if (truncated) break;
  }
  return { files, truncated };
}

/** Every file the search may look at: Git's tracked and untracked-but-not-ignored files, else a walk. */
export async function listSearchableFiles(cwd: string): Promise<CandidateListing> {
  return (await listWithGit(cwd)) ?? listWithWalk(cwd);
}

function isProbablyBinary(bytes: Buffer): boolean {
  return bytes.subarray(0, 8000).includes(0);
}

function collectRanges(line: string, regex: RegExp): SearchRange[] {
  const ranges: SearchRange[] = [];
  regex.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(line)) !== null) {
    if (match[0].length === 0) {
      regex.lastIndex += 1;
      if (regex.lastIndex > line.length) break;
      continue;
    }
    ranges.push({ start: match.index, end: match.index + match[0].length });
    if (ranges.length >= MAX_RANGES_PER_LINE) break;
  }
  return ranges;
}

function buildLinePreview(line: string, ranges: SearchRange[]): { text: string; ranges: SearchRange[] } {
  if (line.length <= MAX_LINE_LENGTH) return { text: line, ranges };
  const first = ranges[0] ?? { start: 0, end: 0 };
  let start = Math.max(0, first.start - 80);
  const end = Math.min(line.length, start + MAX_LINE_LENGTH);
  if (end - start < MAX_LINE_LENGTH) start = Math.max(0, end - MAX_LINE_LENGTH);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < line.length ? "…" : "";
  const offset = prefix.length - start;
  return {
    text: `${prefix}${line.slice(start, end)}${suffix}`,
    ranges: ranges
      .map((range) => ({ start: range.start + offset, end: range.end + offset }))
      .filter((range) => range.end > 0 && range.start < prefix.length + (end - start)),
  };
}

function countMatches(content: string, regex: RegExp): number {
  let count = 0;
  regex.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(content)) !== null) {
    if (match[0].length === 0) {
      regex.lastIndex += 1;
      if (regex.lastIndex > content.length) break;
      continue;
    }
    count += 1;
    if (count >= MAX_SEARCH_MATCHES) break;
  }
  return count;
}

function relativeCandidates(cwd: string, options: SearchOptions, listing: CandidateListing): string[] {
  return listing.files.filter((relative) => fileMatchesFilters(relative, options));
}

/** Searches file contents of `cwd` for the query, limited to the include/exclude globs. */
export async function searchWorkspace(
  cwd: string,
  query: string,
  options: SearchOptions = {},
): Promise<WorkspaceSearchResult> {
  const regex = buildSearchRegExp(query, options);
  const listing = await listSearchableFiles(cwd);
  const candidates = relativeCandidates(cwd, options, listing);
  const files: SearchFileResult[] = [];
  let totalMatches = 0;
  let truncated = listing.truncated;

  for (const relative of candidates) {
    if (files.length >= MAX_SEARCH_FILES || totalMatches >= MAX_SEARCH_MATCHES) {
      truncated = true;
      break;
    }
    const absolute = path.join(cwd, relative);
    let bytes: Buffer;
    try {
      const stat = await fs.promises.stat(absolute);
      if (!stat.isFile() || stat.size > MAX_SEARCH_FILE_BYTES) continue;
      bytes = await fs.promises.readFile(absolute);
    } catch {
      continue;
    }
    if (isProbablyBinary(bytes)) continue;
    const content = bytes.toString("utf8");
    const lines = content.split(/\r?\n/);
    const matches: SearchLineMatch[] = [];
    for (let index = 0; index < lines.length; index++) {
      const ranges = collectRanges(lines[index], regex);
      if (ranges.length === 0) continue;
      const preview = buildLinePreview(lines[index], ranges);
      matches.push({ line: index + 1, text: preview.text, ranges: preview.ranges });
      totalMatches += ranges.length;
      if (totalMatches >= MAX_SEARCH_MATCHES || matches.length >= MAX_SEARCH_MATCHES) {
        truncated = true;
        break;
      }
    }
    if (matches.length > 0) files.push({ path: relative, matches });
    if (totalMatches >= MAX_SEARCH_MATCHES) {
      truncated = true;
      break;
    }
  }

  const totalFiles = files.length;
  return { files, totalFiles, totalMatches, truncated };
}

/**
 * Replaces every match of the query in the matched files under `cwd`. Each
 * file is re-read inside pi's per-file mutation queue before writing, so an
 * edit the agent made meanwhile is not overwritten with the older bytes.
 */
export async function replaceInWorkspace(
  cwd: string,
  query: string,
  replacement: string,
  options: SearchOptions = {},
): Promise<ReplaceResult> {
  if (typeof replacement !== "string") throw new SearchError(400, "replacement must be a string");
  const regex = buildSearchRegExp(query, options);
  const allowedRoots = await getAllowedFileRoots();
  if (!isFilePathAllowed(cwd, allowedRoots)) throw new SearchError(403, "Access denied");
  const listing = await listSearchableFiles(cwd);
  const candidates = relativeCandidates(cwd, options, listing);
  const replacedFiles: string[] = [];
  let replacedMatches = 0;

  for (const relative of candidates) {
    if (replacedMatches >= MAX_SEARCH_MATCHES) break;
    const absolute = path.join(cwd, relative);
    let entry;
    try {
      entry = resolveManagedEntry(absolute, allowedRoots);
    } catch (error) {
      if (error instanceof FileManageError) continue;
      throw error;
    }
    if (!entry.stat.isFile() || entry.stat.size > MAX_SEARCH_FILE_BYTES) continue;
    const initial = await fs.promises.readFile(entry.path).catch(() => null);
    if (!initial || isProbablyBinary(initial)) continue;
    const initialMatches = countMatches(initial.toString("utf8"), regex);
    if (initialMatches === 0) continue;

    let writtenMatches = 0;
    await withFileMutationQueue(entry.path, async () => {
      const current = await fs.promises.readFile(entry.path);
      if (isProbablyBinary(current)) return;
      const content = current.toString("utf8");
      const matches = countMatches(content, regex);
      if (matches === 0) return;
      regex.lastIndex = 0;
      const next = options.regex
        ? content.replace(regex, replacement)
        : content.replace(regex, () => replacement);
      if (next === content) return;
      replaceFileContentsSync(entry.path, Buffer.from(next, "utf8"));
      writtenMatches = matches;
    });
    if (writtenMatches > 0) {
      replacedFiles.push(relative);
      replacedMatches += writtenMatches;
    }
  }

  return { replacedFiles, replacedMatches };
}

