# Sidebar: Files + Source Control

The left sidebar no longer shows the native session list: the top bar's project controls (switch project, history, new session) replace it. `SessionSidebar` takes `filesOnly` and then renders two views in its own header: **Files** (the existing explorer, picker, actions, search) and **Source Control**; the sessions panel, tabs, new button and session search stay out of the DOM. Without the prop the component keeps its old sessions/files markup (the tests and any other caller still see it).

## Source Control (`components/GitPanel.tsx`)

VS Code style, inside the Files/Source Control sidebar:

- **Branch header**: current branch (or detached HEAD), upstream ahead/behind counts, branch menu (switch with `switchBranch`, inline "New branch…" with `createBranch`), and a sync button that reads "Publish Branch" without an upstream and "Sync Changes ↓behind ↑ahead" with one (`sync`: fetch → pull --ff-only → push, pushing `-u <origin|first remote> <branch>` when no upstream exists yet).
- **Commit box**: message box (`⌘/Ctrl+Enter` commits), Commit button; when nothing is staged but working changes exist it stages everything first (`stage` then `commit`).
- **Changes**: staged (`暂存的更改`) and unstaged (`更改`) lists from `GET /api/git/status`, each row showing the status letter (M/A/D/R/U/C), the path relative to the cwd, a stage/unstage action (`POST /api/git/ops` with `paths`), and opening the file's diff in the right panel (`onOpenFile` with `modeHint: "diff"`). Stage all / unstage all / refresh sit in the section header.
- **Commits**: the recent history from `GET /api/git/overview` (hash, subject, decoration pills such as `main`, `origin/main`, relative time) with a simple dot/line rail.
- **Errors** from git print inline under the commit button (first `fatal:`/`error:` line, `cleanGitError`).

## Server (`lib/git-source-control.ts`)

- `getGitOverview(cwd)`: repository root, branch, branches, upstream, remotes, `rev-list --left-right --count` behind/ahead, and the last 30 commits (`--pretty=format` with `%D` decorations). Reads run with `readOnlyGitEnvironment()`.
- `runGitOperation(cwd, action, { paths?, message?, name? })`: `stage`, `unstage`, `commit`, `switchBranch`, `createBranch`, `fetch`, `pull`, `push`, `sync`. Writes run with `projectGitEnvironment()` plus `GIT_TERMINAL_PROMPT=0` (a remote asking for credentials fails cleanly); timeouts 10 s reads / 60 s writes. Paths must be absolute inside the real repository root and never under `.git` (`repoRelativePath()` resolves the nearest existing ancestor, so `/var` vs `/private/var` symlinks match git's real root); branch names are checked by `isValidBranchName()` (no leading `-`, whitespace, ranges, `.lock`, etc.). Unstage falls back to `git rm --cached -r` on an unborn HEAD; push/sync pick `origin` else the first remote.
- Routes: `GET /api/git/overview?cwd=` and `POST /api/git/ops` (`isApiRequestAllowed`, JSON content type, `cwdAccessRefusal()` like `/api/git/status`); `GitOperationError` answers 409 with the cleaned message.

## Files

- `components/GitPanel.tsx`, `lib/git-source-control.ts`, `app/api/git/overview/route.ts`, `app/api/git/ops/route.ts`, the `filesOnly` view in `components/SessionSidebar.tsx`, `filesOnly` passed from `components/AppShell.tsx`, the `git.*` messages in `lib/i18n/messages/`.
