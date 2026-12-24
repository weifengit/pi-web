# Sidebar: Files + Search + Source Control

The left sidebar no longer shows the native session list: the top bar's project controls (switch project, history, new session) replace it. `SessionSidebar` takes `filesOnly` and then renders three views in its own header: **Files** (the explorer, picker, actions), **Search** (full-text search and replace) and **Source Control**; the sessions panel, tabs, new button and session search stay out of the DOM. The old filename search in the explorer (`sidebar.searchFiles` / `#file-search-input`) is gone; `/api/file-index` remains only for the composer's `@` mentions. Without the prop the component keeps its old sessions/files markup (the tests and any other caller still see it).

## Search (`components/SearchPanel.tsx`)

VS Code style search view as the sidebar's middle tab, over `GET /api/search` and `POST /api/search/replace` (`lib/workspace-search.ts`):

- **Search box**: one input carries the expand-replace arrow and recent-search history button on its left, and the Match Case (`Aa`), Match Whole Word (`ab`), Regular Expression (`.*`) and filter funnel toggles on its right. Toggled buttons take the active accent state; the recent-search history lives in `localStorage` (`pi-web-workspace-search-history`) and opens under the box. Invalid patterns answer 400 (`Invalid regular expression`).
- **Replace**: hidden behind the arrow left of the search box; opening it reveals the replacement field and Replace All, literal by default (`$&` in a literal replacement stays literal) or regex capture expansion (`$1`) in regex mode. Every matched file is re-read inside pi's per-file mutation queue before `replaceFileContentsSync` writes it, and binary files are skipped.
- **Filters**: the funnel toggle reveals the include and exclude fields, comma-separated globs (`src`, `*.rs`, `docs/**`, `.ts`; patterns without `/` match a path segment or the basename), the same rules as VS Code's include/exclude boxes.
- **Results**: grouped per file (name, directory, match count) with expandable rows; each row shows the line preview with highlighted match ranges and the line number. Clicking a row opens the file at that line through `handleOpenFile`'s `target.lines` (source view). Results are capped (200 files / 5000 matches) and report `truncated`; files over 2 MB and binary files are skipped.
- **Candidates**: `listSearchableFiles()` uses `git ls-files --cached --others --exclude-standard -z` (read-only git environment), falling back to a bounded directory walk outside Git. Every access check goes through `cwdAccessRefusal()` / the allowed roots, and replace re-authorizes each path with `resolveManagedEntry()`.

## Source Control (`components/GitPanel.tsx`)

VS Code style, inside the Files/Source Control sidebar:

- **Branch header**: current branch (or detached HEAD), upstream ahead/behind counts, branch menu (switch with `switchBranch`, inline "New branch…" with `createBranch`), and a sync button that reads "Publish Branch" without an upstream and "Sync Changes ↓behind ↑ahead" with one (`sync`: fetch → pull --ff-only → push, pushing `-u <origin|first remote> <branch>` when no upstream exists yet).
- **Commit box**: message box (`⌘/Ctrl+Enter` commits), Commit button; when nothing is staged but working changes exist it stages everything first (`stage` then `commit`).
- **Changes**: staged (`暂存的更改`) and unstaged (`更改`) lists from `GET /api/git/status`, each row showing the status letter (M/A/D/R/U/C), the path relative to the cwd, a stage/unstage action (`POST /api/git/ops` with `paths`), and opening the file's diff in the right panel (`onOpenFile` with `modeHint: "diff"`). Stage all / unstage all / refresh sit in the section header.
- **Commits**: the recent history from `GET /api/git/overview` (hash, subject, decoration pills such as `main`, `origin/main`, relative time) with a dot/line rail. Each commit row is expandable: expanding fetches its changed files from `GET /api/git/commit?cwd=&hash=` (status letter, path, `+N -M` line counts) and clicking a file opens that commit's file diff in the right panel (`/api/git/diff?cwd=&path=&commit=<hash>`), a diff-only FileViewer tab that shows commit metadata (`shortHash · +adds -dels`) and keeps the working tree untouched; the tab returns to a normal source tab when the same file is opened from the explorer or changes list.
- **Errors** from git print inline under the commit button (first `fatal:`/`error:` line, `cleanGitError`).

## Server (`lib/git-source-control.ts`)

- `getGitOverview(cwd)`: repository root, branch, branches, upstream, remotes, `rev-list --left-right --count` behind/ahead, and the last 30 commits (`--pretty=format` with `%D` decorations). Reads run with `readOnlyGitEnvironment()`.
- `getGitCommit(cwd, hash)`: one commit's changed files from `git show --name-status -z -M` and `--numstat -z -M`, with rename old paths and safe absolute paths; hashes are validated by `isValidCommitHash()`. `getGitCommitFileDiff(cwd, filePath, commit)` in `lib/git-changes.ts` returns that commit's patch for one file (respecting renames and files deleted from the work tree since).
- `runGitOperation(cwd, action, { paths?, message?, name? })`: `stage`, `unstage`, `commit`, `switchBranch`, `createBranch`, `fetch`, `pull`, `push`, `sync`. Writes run with `projectGitEnvironment()` plus `GIT_TERMINAL_PROMPT=0` (a remote asking for credentials fails cleanly); timeouts 10 s reads / 60 s writes. Paths must be absolute inside the real repository root and never under `.git` (`repoRelativePath()` resolves the nearest existing ancestor, so `/var` vs `/private/var` symlinks match git's real root); branch names are checked by `isValidBranchName()` (no leading `-`, whitespace, ranges, `.lock`, etc.). Unstage falls back to `git rm --cached -r` on an unborn HEAD; push/sync pick `origin` else the first remote.
- Routes: `GET /api/git/overview?cwd=`, `GET /api/git/commit?cwd=&hash=`, `GET /api/git/diff?cwd=&path=&commit=`, and `POST /api/git/ops` (`isApiRequestAllowed`, JSON content type, `cwdAccessRefusal()` like `/api/git/status`); `GitOperationError` answers 409 with the cleaned message, bad commit hashes 400.

## Files

- `components/GitPanel.tsx`, `lib/git-source-control.ts`, `lib/git-changes.ts`, `lib/git-status.ts`, `lib/git-types.ts`, `app/api/git/overview/route.ts`, `app/api/git/commit/route.ts`, `app/api/git/diff/route.ts`, `app/api/git/ops/route.ts`, the commit-diff mode in `components/FileViewer.tsx`/`components/file-tab-state.ts`/`components/TabBar.tsx`, the `filesOnly` views in `components/SessionSidebar.tsx`, `filesOnly` passed from `components/AppShell.tsx`, the `git.*` messages in `lib/i18n/messages/`.
- `components/SearchPanel.tsx`, `lib/workspace-search.ts`, `app/api/search/route.ts`, `app/api/search/replace/route.ts`, the `search.*` and `sidebar.tabSearch` messages in `lib/i18n/messages/`.
