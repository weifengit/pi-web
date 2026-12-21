// Pure repository-address helpers shared by the server clone task and the
// browser dialog. No Node imports here: the dialog bundles this module.

/** A repository address accepted for cloning: `https://host/owner/repo` or `git@host:owner/repo`. */
export function normalizeCloneUrl(raw: unknown): { url: string } | { error: string } {
  const url = typeof raw === "string" ? raw.trim() : "";
  if (!url) return { error: "Repository URL is required" };
  if (url.length > 2048) return { error: "Repository URL is too long" };
  // Control characters, whitespace, and a leading dash: git would read the
  // latter as an option if it ever reached argv ahead of `--`.
  if (/[\s\u0000-\u001f\u007f]/.test(url)) return { error: "Repository URL is invalid" };
  if (url.startsWith("-")) return { error: "Repository URL is invalid" };
  if (/^https:\/\/[^\s/]+\/.+$/.test(url)) return { url };
  if (/^git@[^\s/:]+:\S+$/.test(url)) return { url };
  return { error: "Only https:// or git@host:path repository addresses are supported" };
}

/** The default folder name for a repository: the last path segment without a `.git` suffix. */
export function deriveRepoName(url: string): string {
  const cleaned = url.trim().replace(/[#?].*$/, "").replace(/\/+$/, "");
  const tail = cleaned.split(/[/:]/).filter(Boolean).pop() ?? "";
  return tail.replace(/\.git$/i, "") || "repo";
}

/** True only for a GitHub HTTPS address: the one place a GitHub token may be sent. */
export function isGitHubHttpsUrl(url: string): boolean {
  return /^https:\/\/(www\.)?github\.com\//i.test(url);
}
