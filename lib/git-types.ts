export type GitFileStatusKind =
  | "modified"
  | "added"
  | "deleted"
  | "renamed"
  | "untracked"
  | "conflict";

export interface GitFileStatus {
  filePath: string;
  status: GitFileStatusKind;
  code: "M" | "A" | "D" | "R" | "U" | "C";
  indexStatus: string;
  worktreeStatus: string;
}

export interface GitStatusResponse {
  isGitRepository: boolean;
  repositoryRoot: string | null;
  files: GitFileStatus[];
  additions: number;
  deletions: number;
}

export interface GitFileDiffResponse {
  supported: boolean;
  status?: GitFileStatusKind;
  patch?: string;
  /** Short HEAD hash the working tree is compared with. */
  head?: string;
  /** Short parent hash a historical commit file diff is compared with. */
  parent?: string;
}

export interface GitCommitFile {
  /** Absolute path of the file's new name in the repository. */
  filePath: string;
  /** Absolute path of the old name when the commit renamed or copied the file. */
  oldFilePath?: string;
  /** Repo-relative path of the file's new name, as git printed it. */
  path: string;
  status: GitFileStatusKind;
  code: "M" | "A" | "D" | "R" | "C";
  additions?: number;
  deletions?: number;
  binary?: boolean;
}

export interface GitCommitDetail {
  hash: string;
  shortHash: string;
  files: GitCommitFile[];
}
