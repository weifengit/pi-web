"use strict";
/* eslint-disable @typescript-eslint/no-require-imports */

// Desktop orb helper: a transparent, always-on-top Electron window owned by the
// Pi Web server. It loads the server's own /desktop-orb page (the same React
// chat UI and APIs), and only owns the native window: geometry, dragging,
// pinning, the context menu and opening the main app in the browser.
//
// Spawned by lib/desktop-orb-host.ts with:
//   PI_WEB_DESKTOP_ORB_URL           loopback Pi Web origin
//   PI_WEB_DESKTOP_ORB_DATA_DIR      state + Electron userData folder
//   PI_WEB_DESKTOP_ORB_COOKIE        Pi Web session cookie when a password is set
//   PI_WEB_DESKTOP_ORB_PARENT_PID    server process, so the orb exits with it

const { app, BrowserWindow, Menu, ipcMain, nativeTheme, screen, session, shell } = require("electron");
const { mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { homedir } = require("node:os");
const { join } = require("node:path");

const {
  BALL_SIZE,
  clampBallOrigin,
  collapsedWindowBounds,
  defaultBallOrigin,
  expandDirection,
  expandedWindowBounds,
  ballOriginFromWindowBounds,
  panelSizeFor,
} = require("./placement.cjs");

const COOKIE_NAME = "pi_web_session";
const rawBaseUrl = (process.env.PI_WEB_DESKTOP_ORB_URL || "").trim();
const dataDir = (process.env.PI_WEB_DESKTOP_ORB_DATA_DIR || "").trim()
  || join(homedir(), ".pi", "agent", "pi-web-desktop-orb");
const cookieToken = (process.env.PI_WEB_DESKTOP_ORB_COOKIE || "").trim();
const parentPid = Number(process.env.PI_WEB_DESKTOP_ORB_PARENT_PID);
const devTools = process.env.PI_WEB_DESKTOP_ORB_DEVTOOLS === "1";

function normalizeBaseUrl(raw) {
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") return null;
  const net = parsed.hostname.toLowerCase();
  return `${parsed.protocol}//${net}${parsed.port ? `:${parsed.port}` : ""}`;
}

const baseUrl = normalizeBaseUrl(rawBaseUrl);
if (!baseUrl) {
  console.error("desktop-orb: PI_WEB_DESKTOP_ORB_URL must be a loopback http(s) origin");
  app.quit();
}

mkdirSync(dataDir, { recursive: true });
const statePath = join(dataDir, "orb-state.json");
const userDataDir = join(dataDir, "electron-user-data");
mkdirSync(userDataDir, { recursive: true });
app.setPath("userData", userDataDir);
app.setName("Pi Web Desktop Orb");

const orbUrl = `${baseUrl || "http://127.0.0.1:30141"}/desktop-orb`;
const orbOrigin = baseUrl ? new URL(baseUrl).origin : "";

let win = null;
let ball = null;
let expanded = false;
let pinned = false;
let large = false;
let dragging = false;
let drag = null;
let direction = { horizontal: "left", vertical: "up" };
let loadRetryTimer = null;
let quitting = false;
let orbTheme = null;
let webActiveHidden = false;
let savedState = readSavedState();
const DARK_THEMES = new Set(["dark", "pine", "dusk", "ember", "slate", "contrast-dark", "zenburn"]);

function applyOrbTheme(theme) {
  if (typeof theme !== "string" || !theme) return;
  if (orbTheme === theme) return;
  orbTheme = theme;
  // Keep Chromium's native controls (scrollbars, form controls, caret) in the
  // same scheme as the resolved Pi Web palette on both macOS and Windows.
  try {
    nativeTheme.themeSource = DARK_THEMES.has(theme) ? "dark" : "light";
  } catch {
    // Older/tests without a native theme still get the CSS palette.
  }
  if (win && !win.isDestroyed()) {
    try {
      win.webContents.send("pi-orb:theme", theme);
    } catch {
      // Page may still be loading; the renderer also polls /api/desktop-orb.
    }
  }
}

function showOrbWindow() {
  if (!win || win.isDestroyed() || webActiveHidden) return;
  if (process.platform === "darwin") {
    // A macOS panel ordered out and back in must stay on every Space/fullscreen.
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    win.showInactive();
  } else {
    // Windows can drop the topmost z-order when a hidden window is shown again.
    win.setAlwaysOnTop(true, "screen-saver");
    win.showInactive();
  }
  pushState();
}

function setOrbHidden(hidden) {
  webActiveHidden = hidden === true;
  if (!win || win.isDestroyed()) return;
  if (webActiveHidden) {
    if (win.isVisible()) win.hide();
  } else if (!win.isVisible()) {
    showOrbWindow();
  }
}

async function fetchInitialServerState() {
  if (!baseUrl) return null;
  try {
    const headers = cookieToken ? { cookie: `${COOKIE_NAME}=${cookieToken}` } : {};
    const response = await fetch(`${baseUrl}/api/desktop-orb`, { headers });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

function readSavedState() {
  try {
    const parsed = JSON.parse(readFileSync(statePath, "utf8"));
    const savedBall = parsed && typeof parsed === "object" && parsed.ball
      && Number.isFinite(parsed.ball.x) && Number.isFinite(parsed.ball.y)
      ? { x: parsed.ball.x, y: parsed.ball.y }
      : null;
    return { ball: savedBall, large: parsed?.large === true };
  } catch {
    return { ball: null, large: false };
  }
}

function saveState() {
  try {
    writeFileSync(statePath, `${JSON.stringify({ ball, large })}\n`);
  } catch {
    // Position persistence is best-effort.
  }
}

function workAreaAt(point) {
  const display = screen.getDisplayNearestPoint({
    x: Math.round(point.x + BALL_SIZE / 2),
    y: Math.round(point.y + BALL_SIZE / 2),
  });
  return display.workArea;
}

function currentWorkArea() {
  return workAreaAt(ball);
}

function publicState() {
  return { expanded, pinned, large, platform: process.platform };
}

function pushState() {
  if (!win || win.isDestroyed()) return;
  try {
    win.webContents.send("pi-orb:state", publicState());
  } catch {
    // The page may still be loading or already gone.
  }
}

function recomputeBounds({ keepDirection = false } = {}) {
  const workArea = currentWorkArea();
  if (!expanded) {
    ball = clampBallOrigin(ball, workArea);
    return collapsedWindowBounds(ball);
  }
  const panel = panelSizeFor(workArea, large);
  if (!keepDirection) direction = expandDirection(ball, workArea, panel);
  const bounds = expandedWindowBounds(ball, direction, panel, workArea);
  // Clamping the window can pull the anchor inward; keep the stored ball origin
  // equal to where the ball actually sits so collapsing does not drift.
  ball = ballOriginFromWindowBounds(bounds, direction);
  return bounds;
}

function applyBounds(options) {
  if (!win || win.isDestroyed()) return;
  win.setBounds(recomputeBounds(options), false);
}

function setExpanded(next) {
  if (next === expanded) {
    pushState();
    return publicState();
  }
  expanded = next;
  applyBounds({ keepDirection: false });
  pushState();
  return publicState();
}

function collapse() {
  pinned = false;
  return setExpanded(false);
}

function fromOrb(event) {
  return Boolean(win && !win.isDestroyed() && event && event.sender === win.webContents);
}

function sanitizeLabel(value, fallback) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 60
    ? value.trim()
    : fallback;
}

function createWindow(initialBounds) {
  const created = new BrowserWindow({
    title: "Pi Web Desktop Orb",
    x: initialBounds.x,
    y: initialBounds.y,
    width: initialBounds.width,
    height: initialBounds.height,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    focusable: true,
    // macOS: the first click on an inactive orb panel should hit its button,
    // not only bring the panel to the front.
    acceptFirstMouse: true,
    show: false,
    backgroundColor: "#00000000",
    roundedCorners: false,
    ...process.platform === "win32" ? { thickFrame: false } : {},
    ...process.platform === "darwin" ? { type: "panel" } : {},
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  created.setAlwaysOnTop(true, "screen-saver");
  if (process.platform === "darwin") {
    created.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  }
  created.webContents.setWindowOpenHandler(({ url }) => {
    openExternalUrl(url);
    return { action: "deny" };
  });
  created.webContents.on("will-navigate", (event, url) => {
    if (url.startsWith(`${orbOrigin}/`) || url === orbOrigin) return;
    event.preventDefault();
    openExternalUrl(url);
  });
  created.webContents.on("did-fail-load", (_event, errorCode, _description, _url, isMainFrame) => {
    // -3 is ERR_ABORTED (a navigation superseded by another): not a failure.
    if (!isMainFrame || errorCode === -3) return;
    clearTimeout(loadRetryTimer);
    loadRetryTimer = setTimeout(() => {
      if (win && !win.isDestroyed()) void win.loadURL(orbUrl).catch(() => {});
    }, 1000);
  });
  created.webContents.on("render-process-gone", (_event, details) => {
    console.error(`desktop-orb: renderer gone (${details?.reason || "unknown"})`);
    process.exitCode = 1;
    app.quit();
  });
  created.webContents.on("dom-ready", () => {
    // In `next dev` the Next.js dev indicator is a black "N" badge in the
    // window's corner; on a 72px ball window it would cover the ball itself.
    // Hide its whole container: hiding only the inner mark leaves the badge's
    // black root pill collapsed to a 4×36 vertical bar. Keep the error overlay
    // working (it shares the portal, not the indicator container).
    void created.webContents.executeJavaScript(`(() => {
      const styleId = "pi-orb-hide-next-indicator";
      const apply = (root) => {
        if (!root || root.querySelector("style[data-" + styleId + "]")) return;
        const style = document.createElement("style");
        style.setAttribute("data-" + styleId, "");
        style.textContent = "#devtools-indicator, [data-next-badge-root], #next-logo, [data-nextjs-dev-tools-button] { display: none !important; }";
        root.appendChild(style);
      };
      const existing = document.querySelector("nextjs-portal");
      if (existing && existing.shadowRoot) { apply(existing.shadowRoot); return; }
      if (window.__piOrbIndicatorObserver) return;
      const observer = new MutationObserver(() => {
        const host = document.querySelector("nextjs-portal");
        if (!host || !host.shadowRoot) return;
        apply(host.shadowRoot);
        observer.disconnect();
        window.__piOrbIndicatorObserver = null;
      });
      window.__piOrbIndicatorObserver = observer;
      observer.observe(document.documentElement, { childList: true, subtree: true });
      setTimeout(() => { observer.disconnect(); window.__piOrbIndicatorObserver = null; }, 10000);
    })();`).catch(() => {});
  });
  created.webContents.on("context-menu", (event, params) => {
    if (!params.isEditable && !params.hasSelection) return;
    event.preventDefault();
    Menu.buildFromTemplate([
      { role: "cut", enabled: params.editFlags.canCut },
      { role: "copy", enabled: params.editFlags.canCopy },
      { role: "paste", enabled: params.editFlags.canPaste },
      { role: "selectAll", enabled: params.editFlags.canSelectAll },
    ]).popup({ window: created });
  });
  created.on("closed", () => {
    win = null;
    if (!quitting) app.quit();
  });
  created.once("ready-to-show", () => {
    if (created.isDestroyed()) return;
    if (!webActiveHidden) showOrbWindow();
    // The host watches stdout for this line to flip its status to running.
    process.stdout.write("PI_WEB_DESKTOP_ORB_READY\n");
  });
  return created;
}

function openExternalUrl(value) {
  if (typeof value !== "string" || value.length > 4000) return;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
  void shell.openExternal(parsed.toString());
}

function openAppInBrowser() {
  if (orbOrigin) void shell.openExternal(orbOrigin);
}

function showMenu(labels) {
  if (!win || win.isDestroyed()) return;
  const l = labels && typeof labels === "object" ? labels : {};
  Menu.buildFromTemplate([
    {
      label: sanitizeLabel(l.open, "Open Pi Web"),
      click: () => openAppInBrowser(),
    },
    {
      label: sanitizeLabel(l.newChat, "New chat"),
      click: () => win?.webContents.send("pi-orb:command", "new"),
    },
    { type: "separator" },
    {
      label: sanitizeLabel(l.collapse, "Collapse orb"),
      click: () => { collapse(); },
    },
    {
      label: sanitizeLabel(l.quit, "Quit desktop orb"),
      click: () => app.quit(),
    },
  ]).popup({ window: win });
}

ipcMain.handle("pi-orb:state", (event) => (fromOrb(event) ? publicState() : null));

ipcMain.on("pi-orb:initial-theme", (event) => {
  event.returnValue = fromOrb(event) && orbTheme ? orbTheme : null;
});

ipcMain.handle("pi-orb:hover", (event, active) => {
  if (!fromOrb(event)) return null;
  if (active === true) {
    if (!expanded) setExpanded(true);
  } else if (!pinned && !dragging && expanded) {
    setExpanded(false);
  }
  return publicState();
});

ipcMain.handle("pi-orb:pin", (event, value) => {
  if (!fromOrb(event)) return null;
  pinned = value === true;
  if (pinned && !expanded) setExpanded(true);
  pushState();
  return publicState();
});

ipcMain.handle("pi-orb:collapse", (event) => (fromOrb(event) ? collapse() : null));

// The Pi Web browser page is focused/visible: hide the whole orb window until
// the user leaves Pi Web (the host pushes this, and the renderer polls too).
ipcMain.handle("pi-orb:hidden", (event, hidden) => {
  if (!fromOrb(event)) return;
  setOrbHidden(hidden === true);
});

// The host forwards presence and theme over the Node IPC channel; hiding here
// avoids waiting for the renderer's poll and works while the window is hidden.
process.on("message", (message) => {
  if (!message || typeof message !== "object") return;
  if (message.type === "orb-theme") applyOrbTheme(message.theme);
  else if (message.type === "orb-web-active") setOrbHidden(message.active === true);
});

ipcMain.handle("pi-orb:large", (event, value) => {
  if (!fromOrb(event)) return null;
  large = value === true;
  applyBounds({ keepDirection: true });
  saveState();
  pushState();
  return publicState();
});

ipcMain.on("pi-orb:drag-press", (event) => {
  if (!fromOrb(event) || !ball) return;
  const cursor = screen.getCursorScreenPoint();
  drag = { grabX: cursor.x - ball.x, grabY: cursor.y - ball.y };
  dragging = true;
});

ipcMain.on("pi-orb:drag-move", (event) => {
  if (!fromOrb(event) || !drag || !win || win.isDestroyed()) return;
  const cursor = screen.getCursorScreenPoint();
  const candidate = { x: cursor.x - drag.grabX, y: cursor.y - drag.grabY };
  const workArea = workAreaAt(candidate);
  const panel = panelSizeFor(workArea, large);
  if (!expanded) {
    ball = clampBallOrigin(candidate, workArea);
    win.setBounds(collapsedWindowBounds(ball), false);
  } else {
    const bounds = expandedWindowBounds(candidate, direction, panel, workArea);
    ball = ballOriginFromWindowBounds(bounds, direction);
    win.setBounds(bounds, false);
  }
});

ipcMain.handle("pi-orb:drag-end", (event) => {
  if (!fromOrb(event)) return null;
  drag = null;
  dragging = false;
  applyBounds({ keepDirection: expanded });
  saveState();
  pushState();
  return publicState();
});

ipcMain.on("pi-orb:menu", (event, labels) => {
  if (!fromOrb(event)) return;
  showMenu(labels);
});

ipcMain.on("pi-orb:open-external", (event, value) => {
  if (!fromOrb(event)) return;
  if (typeof value !== "string") return;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return;
  }
  if (parsed.origin !== orbOrigin) return;
  openExternalUrl(parsed.toString());
});

if (!app.requestSingleInstanceLock()) {
  // A second orb for the same data dir is not another window.
  process.exit(0);
}
app.on("second-instance", () => {
  if (win && !win.isDestroyed()) win.showInactive();
});

app.on("before-quit", () => {
  quitting = true;
  clearTimeout(loadRetryTimer);
});
app.on("window-all-closed", () => app.quit());

// The server spawned us with an IPC channel; when it goes away the channel
// closes. The parent-PID poll is the fallback when that channel is absent.
if (process.channel) {
  process.on("disconnect", () => app.quit());
}
if (Number.isInteger(parentPid) && parentPid > 0) {
  const timer = setInterval(() => {
    try {
      process.kill(parentPid, 0);
    } catch (error) {
      if (error && error.code === "ESRCH") {
        clearInterval(timer);
        app.quit();
      }
    }
  }, 1500);
  timer.unref?.();
}

async function setSessionCookie() {
  if (!cookieToken || !baseUrl) return;
  try {
    await session.defaultSession.cookies.set({
      url: baseUrl,
      name: COOKIE_NAME,
      value: cookieToken,
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: baseUrl.startsWith("https:"),
      expirationDate: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30,
    });
  } catch (error) {
    console.error(`desktop-orb: session cookie failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

app.whenReady().then(async () => {
  if (process.platform === "darwin") app.dock?.hide();
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(permission === "clipboard-read" || permission === "clipboard-sanitized-write");
  });
  await setSessionCookie();
  const serverState = await fetchInitialServerState();
  if (serverState && typeof serverState.theme === "string") applyOrbTheme(serverState.theme);
  webActiveHidden = serverState?.webActive === true;

  large = savedState.large === true;
  const primaryWorkArea = screen.getPrimaryDisplay().workArea;
  ball = savedState.ball
    ? clampBallOrigin(savedState.ball, workAreaAt(savedState.ball))
    : defaultBallOrigin(primaryWorkArea);
  const initialBounds = collapsedWindowBounds(ball);
  win = createWindow(initialBounds);
  try {
    await win.loadURL(orbUrl);
  } catch (error) {
    console.error(`desktop-orb: page load failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (devTools && win && !win.isDestroyed()) win.webContents.openDevTools({ mode: "detach" });
}).catch((error) => {
  console.error(`desktop-orb: startup failed: ${error instanceof Error ? error.message : String(error)}`);
  app.quit();
});
