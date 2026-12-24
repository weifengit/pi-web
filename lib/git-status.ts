import type { GitCommitFile, GitFileStatus, GitFileStatusKind } from "./git-types";

export interface GitPorcelainEntry {
  path: string;
  originalPath?: string;
  indexStatus: string;
  worktreeStatus: string;
}

function usesRenamePath(indexStatus: string, worktreeStatus: string): boolean {
  return indexStatus === "R" || indexStatus === "C" || worktreeStatus === "R" || worktreeStatus === "C";
}

export function parseGitPorcelainV1(output: string): GitPorcelainEntry[] {
  const records = output.split("\0");
  const entries: GitPorcelainEntry[] = [];

  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (!record || record.length < 4 || record[2] !== " ") continue;
    const indexStatus = record[0];
    const worktreeStatus = record[1];
    const entry: GitPorcelainEntry = {
      path: record.slice(3),
      indexStatus,
      worktreeStatus,
    };
    if (usesRenamePath(indexStatus, worktreeStatus)) {
      entry.originalPath = records[++i] || undefined;
    }
    entries.push(entry);
  }

  return entries;
}

const CONFLICT_STATUSES = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);

export function classifyGitStatus(entry: GitPorcelainEntry): Pick<GitFileStatus, "status" | "code"> {
  const pair = `${entry.indexStatus}${entry.worktreeStatus}`;
  if (pair === "??") return { status: "untracked", code: "U" };
  if (CONFLICT_STATUSES.has(pair) || pair.includes("U")) return { status: "conflict", code: "C" };
  if (pair.includes("D")) return { status: "deleted", code: "D" };
  if (pair.includes("R") || pair.includes("C")) return { status: "renamed", code: "R" };
  if (pair.includes("A")) return { status: "added", code: "A" };
  return { status: "modified", code: "M" };
}

export interface GitCommitEntry {
  path: string;
  originalPath?: string;
  status: string;
  code: GitCommitFile["code"];
}

function commitCode(status: string): GitCommitFile["code"] {
  switch (status[0]) {
    case "A": return "A";
    case "D": return "D";
    case "R": return "R";
    case "C": return "C";
    default: return "M";
  }
}

/** Parse `git show --name-status -z` records (renames carry old then new path). */
export function parseGitNameStatusZ(output: string): GitCommitEntry[] {
  const records = output.split("\0");
  const entries: GitCommitEntry[] = [];
  for (let index = 0; index < records.length;) {
    const status = records[index++];
    if (!status) continue;
    const renamed = status[0] === "R" || status[0] === "C";
    if (renamed) {
      const originalPath = records[index++];
      const path = records[index++];
      if (!path) continue;
      entries.push({ path, ...(originalPath ? { originalPath } : {}), status, code: commitCode(status) });
    } else {
      const path = records[index++];
      if (!path) continue;
      entries.push({ path, status, code: commitCode(status) });
    }
  }
  return entries;
}

export interface GitNumstatEntry {
  path: string;
  oldPath?: string;
  additions?: number;
  deletions?: number;
  binary?: boolean;
}

/** Parse `git show --numstat -z` records, keyed by each file's new path. */
export function parseGitNumstatZ(output: string): Map<string, GitNumstatEntry> {
  const records = output.split("\0");
  const entries = new Map<string, GitNumstatEntry>();
  for (let index = 0; index < records.length;) {
    const record = records[index++];
    if (!record) continue;
    const firstTab = record.indexOf("\t");
    const secondTab = firstTab < 0 ? -1 : record.indexOf("\t", firstTab + 1);
    if (firstTab < 0 || secondTab < 0) continue;
    const added = record.slice(0, firstTab);
    const deleted = record.slice(firstTab + 1, secondTab);
    const path = record.slice(secondTab + 1);
    const binary = added === "-" || deleted === "-";
    const additions = binary ? undefined : Number(added);
    const deletions = binary ? undefined : Number(deleted);
    let oldPath: string | undefined;
    let newPath = path;
    if (!newPath) {
      oldPath = records[index++] || undefined;
      newPath = records[index++] || "";
    }
    if (!newPath) continue;
    entries.set(newPath, {
      path: newPath,
      ...(oldPath ? { oldPath } : {}),
      ...(Number.isFinite(additions) ? { additions } : {}),
      ...(Number.isFinite(deletions) ? { deletions } : {}),
      ...(binary ? { binary: true } : {}),
    });
  }
  return entries;
}

export function commitFileStatus(code: GitCommitFile["code"]): GitFileStatusKind {
  switch (code) {
    case "A": return "added";
    case "D": return "deleted";
    case "R": return "renamed";
    case "C": return "renamed";
    default: return "modified";
  }
}
