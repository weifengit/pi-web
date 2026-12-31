# Pi Web

[中文文档](./docs/README.zh-CN.md) | [日本語](./docs/README.ja.md) | [Русский](./docs/README.ru.md)

> This npm package is an unofficial modified fork of [agegr/pi-web](https://github.com/agegr/pi-web). Desktop app downloads and the website below are the upstream project's.

Local browser UI for the [pi coding agent](https://github.com/earendil-works/pi). Pi Web uses the same local configuration and session files as pi, so you can browse and resume conversations, run agent turns, configure models and resources, and inspect project files from a browser.

<a href="https://agegr.github.io/pi-web/"><img src="https://raw.githubusercontent.com/agegr/pi-web/main/docs/website.svg" height="56" alt="Pi Web website: agegr.github.io/pi-web"></a>

![Pi Web displaying a pi session with structured Markdown, tool calls, and project navigation](https://raw.githubusercontent.com/agegr/pi-web/main/docs/screenshot2.png)

## Features

- **Session workspace**: browse, resume, rename, export, and delete conversations grouped by project, with running state, context usage, cost, and compaction details. The token usage area breaks costs down by uncached input, cache read and output with unit prices and cost shares, syncs live prices from models.dev across vendors (with a refresh button), keeps DeepSeek V4.1 Flash's official CNY peak/off-peak list, and scores the conversation 0–100 with a suggestion when it is time to switch chats.
- **Two ways to branch**: **New session** creates an independent session file from an earlier message; **Edit from here** creates a branch inside the current session.
- **Reference another session**: type `#` in the composer, choose a conversation, and include its bounded transcript as historical context in your message.
- **Sound settings**: the composer's speaker key opens volume, separate completion/interruption sounds with preview, duration (once / 1 minute / until stopped / custom) and a stop key.
- **Project file tools**: browse, upload and create files, inspect Git diffs, and preview source, Markdown, images, audio, PDFs, and DOCX files with automatic refresh.
- **Project preview**: an iframe on the project's dev server in the center area with the chat in a floating, draggable panel (or corner ball) over it; the monitor button detects the server from the project scripts or common ports, keeps checking while it is waiting, and loads the page as soon as a dev server answers.
- **Desktop orb**: Settings › General › Desktop orb opens an always-on-top floating ball over every app, with the full Pi Web chat (same sessions, streaming, history and new chat) in its expanded panel. The helper is a pinned Electron runtime downloaded once on first use; the ball is draggable, expands after a two-second hover with the composer focused, pins, resizes to a large panel, collapses a few seconds after the pointer leaves and opens Pi Web in the browser from its menu. It hides while any Pi Web browser page is active and follows the app's selected theme, and its button hints float inside the orb panel.
- **Project switch**: one top-bar button holds every project and its sessions (new session and add/remove project included), with breathing lights and status count badges for running, interrupted/failed and unseen completed work, and a one-click Continue for interrupted sessions. Add project opens the folder picker, whose **Clone from GitHub…** key clones a public or private repository into the listed folder with live progress (private ones through the local `gh` sign-in) and adds it to the project list, or picks one of the signed-in user's repositories with **My repositories**.
- **Conversation search**: search every conversation or just the open one; questions, reply paragraphs and file names all match. The all-conversations page also totals the filtered conversations' tokens and costs (per-item cost shares, peak/off-peak totals, cache stats and conversations ranked by spend). Results group as session → turn → paragraph, with scope and date/turn filters (the last 14 days and latest 30 turns by default), click to jump to the paragraph and highlight the matched words. `Ctrl/Cmd+Alt+Q` opens the all-conversations page, `Ctrl/Cmd+Alt+K` (or `Ctrl/Cmd+F` outside files and editors) searches the open chat; recent searches and filters persist in the browser.
- **Search, Files and Source Control**: the left sidebar holds Files, a full-text Search view (keyword or regular expression, case/whole-word flags, include/exclude filters, matches grouped per file with line jumps and Replace All) and a VS Code style Source Control view: branch switch/create, sync with ahead/behind counts, staged and unstaged changes (stage, unstage, open diff), a commit message box, the commit history, and a per-project Git guard toggle (pull before edits, check/commit/push to your own repository before the reply; off by default).
- **Git worktrees**: switch checkouts from the sidebar while keeping sessions from the same repository grouped together.
- **Web-based configuration**: manage provider login and API keys, models, model tests, plugin packages, and skills without leaving Pi Web. Skills show as a directory tree of packages (bundles switch as one, never split apart), with purpose categories and one-click presets: All on, All off, Minimal (only `repo-git`, `work-with-user` and `requirement-scout`), Slides, Reports, Video, Research. The same preset buttons sit above the composer, always visible before and during a chat. Folders shared with assemble's 技能广场 switch by moving their folder, so both managers show the same state. A change applies at once to every open session (idle ones reload immediately, a running turn reloads as soon as it settles).
- **English, Simplified Chinese, Traditional Chinese, Korean, Russian, and Arabic UI**: Pi Web follows the browser language initially. Change it under Settings → General → Language.

## Quick Start

### Desktop App

| | Download | Requires |
| --- | --- | --- |
| **Mac** | [Apple silicon](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-macos-arm64.zip) · [Intel](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-macos-x64.zip) | macOS 13.5 or later |
| **Windows** | [x64](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-windows-x64.zip) · [Arm64](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-windows-arm64.zip) | Windows 10 or 11 |

- **Mac**: open the zip, drag **Pi Web** into Applications and open it. The first time, click **Open Anyway** in System Settings → Privacy & Security. See [Pi Web for Mac](./docs/macos-app.md).
- **Windows**: extract the zip to a folder you keep (not Program Files) and run **Pi Web.exe**. If SmartScreen says "Windows protected your PC", click **More info**, then **Run anyway**, once. See [Pi Web for Windows](./docs/windows-app.md).

### From npm

Pi Web requires Node.js 22.19.0 or newer. Check your version with `node --version`, then run:

```bash
npx @weifengit/pi-web@latest
```

If no browser opens, go to [http://127.0.0.1:30141](http://127.0.0.1:30141).

To install the `pi-web` command globally:

```bash
npm install -g @weifengit/pi-web@latest
pi-web
```

Commands:

```bash
pi-web version          # print the installed version
pi-web status           # list running servers
pi-web stop [--port N]  # stop a running server
pi-web open [--port N]  # open a running server in the browser
pi-web update [--check] # update a global npm install
```

To update, run `pi-web stop`, then `pi-web update`. To uninstall, run `npm uninstall -g @weifengit/pi-web`.

## Configuration

Options of the `pi-web` command. A command-line option overrides its environment variable.

| Option or environment variable | Purpose | Default |
| --- | --- | --- |
| `--help`, `-h` | Print startup options and exit | — |
| `--port <port>`, `-p <port>`, or `PORT` | Server port | `30141` |
| `--hostname <host>`, `-H <host>`, or `PI_WEB_HOSTNAME` | Bind hostname; overrides the one saved in Settings | `127.0.0.1` |
| `--no-open` or `PI_WEB_NO_OPEN=1` | Do not open a browser automatically | Browser opens |
| `PI_WEB_APP_NAME` | Name of the installed PWA | `Pi Web` |
| `PI_WEB_SKIP_VERSION_CHECK=1` | Disable Pi Web update checks | Unset |
| `PI_WEB_ALLOWED_HOSTS` | Other hostnames Pi Web answers to, such as a reverse proxy's, comma-separated | Unset |
| `PI_WEB_FRAME_ANCESTORS` | Origins allowed to embed Pi Web in an iframe, comma-separated | Same origin only |
| `PI_WEB_WORKTREE_BASE_SUFFIX` | Suffix of the folder new worktrees are created in | `-worktrees` |
| `PI_WEB_PASSWORD` | Password to sign in with; overrides the one saved in Settings. API clients use Basic Auth with username `pi` | No password |
| `PI_WEB_IDLE_TIMEOUT_MS` | Milliseconds before an idle session closes; `0` keeps it open | `600000` (10 min) |
| `PI_WEB_SHUTDOWN_DEADLINE_MS` | Milliseconds extensions get to handle `session_shutdown` | `5000` (5 s) |
| `PI_CODEMODE_MAX_WORKERS` | Codemode scripts running at once, across all sessions; each may use up to 256 MB | `8` |

Relay server (`pi-web-relay`) options: `--port`/`PI_WEB_RELAY_PORT` (default `8787`), `--host`/`PI_WEB_RELAY_HOST` (default `0.0.0.0`), and `--secret`/`PI_WEB_RELAY_SECRET` (required; `--token`/`PI_WEB_RELAY_TOKEN` is accepted as an older alias).

For example:

```bash
pi-web -p 8080 --no-open
PI_WEB_APP_NAME='Work Pi' pi-web
```

Settings › General › Web access sets a sign-in password and turns LAN access on or off. Both are saved in `pi-web.json` in the pi agent directory (`~/.pi/agent`, or `PI_CODING_AGENT_DIR`): the password applies immediately, while the LAN bind takes effect after `pi-web` restarts. With LAN access on, the panel shows a QR code for each address another device can use, including EasyTier and other VPN tunnels; the list refreshes while Settings stays open as a tunnel connects, and EasyTier/VPN adapters carry a badge. `PI_WEB_PASSWORD` and `PI_WEB_HOSTNAME` override the saved values.

### Remote Access

Anyone who can reach Pi Web can run commands on your computer through the agent. In the desktop app, choose **Allow Access from Other Devices** in its menu and set a password. From npm, use Settings › General › Web access (turn LAN access on with a password saved, then restart `pi-web`), or bind to a non-loopback address with a long random password, only on a network you trust:

```bash
PI_WEB_PASSWORD='a-long-random-password' pi-web --hostname 0.0.0.0
```

The password does not encrypt the connection. Over the internet, use the desktop app's **Phone Access from Anywhere** (beta; [Mac](./docs/macos-app.md#phone-access-from-anywhere), [Windows](./docs/windows-app.md#phone-access-from-anywhere)), HTTPS through a reverse proxy, or a VPN; add the proxy's hostname to `PI_WEB_ALLOWED_HOSTS`.

### Cross-network relay

A device that cannot reach the Pi Web computer directly (no VPN, behind home or mobile NAT) can connect through a relay server you run on a machine with a public address. The Pi Web computer opens an outbound WebSocket to the relay; browsers open the relay's address, and the relay streams every request to Pi Web and back without writing anything to disk. The relay binary ships with Pi Web as `pi-web-relay`:

```bash
node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"   # choose a server secret once
pi-web-relay --secret '<server-secret>' --port 8787
```

Terminate TLS in front of the relay (Caddy, nginx) and use the `https://` address. Then in Pi Web open Settings › General › Relay access, enter the relay server address (`https://relay.example.com`) and the same server secret, and turn the switch on. The server secret stays fixed on the relay; Pi Web generates the browser access link itself and can change that link's expiry or regenerate it from Settings at any time — no relay server edit or restart. The relay requires a sign-in password to be set first; saving applies immediately and the panel shows the public link, expiry and QR code. Each person running Pi Web uses their own relay server address and server secret.

Over plain HTTP the browser opens at most six connections, so many open chats, terminals or previews make requests wait; see [Serving Pi Web over HTTP/2](./docs/http2.md).

### Docker

Each release publishes an image to `ghcr.io/agegr/pi-web`. See [Running Pi Web in Docker](./docs/docker.md).

### HTTP Proxy

Model requests go through the proxy in `HTTP_PROXY`, `HTTPS_PROXY` and `NO_PROXY`.

On macOS or Linux:

```bash
HTTP_PROXY=http://127.0.0.1:7890 \
HTTPS_PROXY=http://127.0.0.1:7890 \
NO_PROXY=localhost,127.0.0.1 \
npx @weifengit/pi-web@latest
```

On Windows PowerShell:

```powershell
$env:HTTP_PROXY = "http://127.0.0.1:7890"
$env:HTTPS_PROXY = "http://127.0.0.1:7890"
$env:NO_PROXY = "localhost,127.0.0.1"
npx @weifengit/pi-web@latest
```

## Notes

- **Shared with pi**: Pi Web uses pi's `~/.pi/agent` (or `PI_CODING_AGENT_DIR`), so sessions, models, settings and sign-ins are the same in both. To share sessions, run Pi Web where pi runs: the same machine, container or WSL.
- **File access**: the file browser shows only the project folders Pi Web knows about, not the whole disk.
- **Git worktrees**: see [Worktrees in Pi Web](./docs/worktrees.md).
- **Web cards for extensions**: a pi extension can draw its tool calls and commands as cards in the chat or a side tab, and keeps its TUI in the pi CLI. Try the two examples, then start a new session; it tells you what to run:

  ```bash
  pi install npm:@agegr/pi-ask-user
  pi install npm:@agegr/pi-tic-tac-toe
  ```

  `/ask-user-demo` has the agent ask you multiple-choice questions in a card; `/tic-tac-toe` opens a board you play against the agent. Writing your own: [Integration Hooks](./docs/integrations.md#web-cards-for-extension-tools-and-commands).
- **pi plugins**: plugins written for the pi CLI work as they are. How to install them, where they show up, and what differs from the terminal: [Using pi Plugins in Pi Web](./docs/extensions.md).
- **Integration hooks**: apps that embed Pi Web can replace the session row's context menu, and server-side pi extensions can keep a session from idle shutdown; see [Integration Hooks](./docs/integrations.md).

## Development

```bash
npm install
npm run dev
```

The development server runs at [http://127.0.0.1:30141](http://127.0.0.1:30141). Run the common checks with:

```bash
npm test
node_modules/.bin/tsc --noEmit
npm run lint
```

Do not run `next build` or `npm run build` during normal development. It writes to `.next/` and can interfere with the development server; leave builds for release work.

Before starting on a feature, read [Contributing](./CONTRIBUTING.md) for what is in scope and the pull request checklist.

Contributor guides: [Internationalization](./docs/i18n.md) and [Release process](./docs/release.md).

## Repository Layout

```text
app/             Next.js UI and API routes
components/      React UI components
hooks/           Client state and interaction hooks
lib/             Session, agent, model, file, Git, and security logic
public/          Static assets and PWA files
bin/             npm CLI entrypoint and launch option parsing
packaging/       Desktop apps for macOS and Windows
docs/            Focused user and contributor guides
demo/            Static browser demo published to GitHub Pages (see demo/README.md)
```

See [AGENTS.md](./AGENTS.md) for the development notes and the topic notes in `docs/agents/`.

## License

[MIT](./LICENSE)
