/**
 * Owns the desktop orb helper process for this Pi Web server: resolve/download
 * the pinned Electron runtime, spawn the helper, expose its status, and stop
 * it cleanly. One helper per server process; state lives on globalThis so a
 * Next dev module reload does not forget a running child.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createWebSessionToken } from "./web-auth";
import { resolveWebPassword, webConfigAgentDir } from "./web-config";
import type { ResolvedTheme } from "./theme";
import {
  DESKTOP_ORB_ELECTRON_VERSION,
  desktopOrbDataDir,
  desktopOrbPlatformSupported,
  readDesktopOrbEnabled,
  resolveDesktopOrbElectron,
  writeDesktopOrbEnabled,
  type DesktopOrbRuntimePhase,
} from "./desktop-orb-runtime";

export type DesktopOrbStatusValue = "stopped" | "downloading" | "extracting" | "starting" | "running" | "error";

export interface DesktopOrbState {
  status: DesktopOrbStatusValue;
  phase?: DesktopOrbRuntimePhase;
  progress?: number;
  error?: string;
  pid?: number;
  supported: boolean;
  platform: NodeJS.Platform;
  electronVersion: string;
  enabled: boolean;
  webActive: boolean;
  theme?: ResolvedTheme;
}

interface DesktopOrbRuntime {
  status: DesktopOrbStatusValue;
  phase?: DesktopOrbRuntimePhase;
  progress?: number;
  error?: string;
  child: ChildProcess | null;
  starting: Promise<void> | null;
  cancel: AbortController | null;
  webPages: Map<string, number>;
  theme: ResolvedTheme | null;
  runToken: number;
  stopRequested: boolean;
  hooksInstalled: boolean;
}

export const DESKTOP_ORB_WEB_ACTIVE_TTL_MS = 8000;

const RUNTIME_KEY = Symbol.for("pi-web:desktop-orb-host");

function runtime(): DesktopOrbRuntime {
  const store = globalThis as Record<PropertyKey, unknown>;
  let state = store[RUNTIME_KEY] as DesktopOrbRuntime | undefined;
  if (!state) {
    state = {
      status: "stopped",
      child: null,
      starting: null,
      cancel: null,
      webPages: new Map(),
      theme: null,
      runToken: 0,
      stopRequested: false,
      hooksInstalled: false,
    };
    store[RUNTIME_KEY] = state;
  }
  return state;
}

function desktopOrbWebActive(state: DesktopOrbRuntime, now = Date.now()): boolean {
  let active = false;
  for (const [pageId, seenAt] of state.webPages) {
    if (now - seenAt > DESKTOP_ORB_WEB_ACTIVE_TTL_MS) state.webPages.delete(pageId);
    else active = true;
  }
  return active;
}

function sendToHelper(state: DesktopOrbRuntime, message: Record<string, unknown>): void {
  const child = state.child;
  if (!child || !child.connected || child.exitCode !== null) return;
  try {
    child.send(message);
  } catch {
    // The helper may be closing between the connected check and send.
  }
}

function pushHelperState(state: DesktopOrbRuntime): void {
  sendToHelper(state, { type: "orb-web-active", active: desktopOrbWebActive(state) });
  if (state.theme) sendToHelper(state, { type: "orb-theme", theme: state.theme });
}

/** Mark one Pi Web page as focused/visible (true) or not (false); each page has its own id. */
export function setDesktopOrbWebActive(active: boolean, pageId: string): DesktopOrbState {
  const state = runtime();
  const wasActive = desktopOrbWebActive(state);
  if (active) state.webPages.set(pageId, Date.now());
  else state.webPages.delete(pageId);
  const nowActive = desktopOrbWebActive(state);
  if (nowActive !== wasActive) sendToHelper(state, { type: "orb-web-active", active: nowActive });
  return getDesktopOrbState();
}

/** The main Pi Web page's resolved theme, forwarded to the orb window at once. */
export function setDesktopOrbTheme(theme: ResolvedTheme): DesktopOrbState {
  const state = runtime();
  if (state.theme !== theme) {
    state.theme = theme;
    sendToHelper(state, { type: "orb-theme", theme });
  }
  return getDesktopOrbState();
}

export function getDesktopOrbState(): DesktopOrbState {
  const state = runtime();
  return {
    status: state.status,
    ...(state.phase ? { phase: state.phase } : {}),
    ...(typeof state.progress === "number" ? { progress: state.progress } : {}),
    ...(state.error ? { error: state.error } : {}),
    ...(state.child?.pid ? { pid: state.child.pid } : {}),
    supported: desktopOrbPlatformSupported(),
    platform: process.platform,
    electronVersion: DESKTOP_ORB_ELECTRON_VERSION,
    enabled: readDesktopOrbEnabled(),
    webActive: desktopOrbWebActive(state),
    ...(state.theme ? { theme: state.theme } : {}),
  };
}

function helperEnvironment(baseUrl: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.PI_WEB_PASSWORD;
  delete env.PI_WEB_LAUNCHER_IPC;
  delete env.NODE_OPTIONS;
  delete env.ELECTRON_RUN_AS_NODE;
  for (const key of Object.keys(env)) {
    if (key.startsWith("NEXT_")) delete env[key];
  }
  const password = resolveWebPassword();
  env.PI_WEB_DESKTOP_ORB_URL = baseUrl;
  env.PI_WEB_DESKTOP_ORB_DATA_DIR = desktopOrbDataDir(webConfigAgentDir());
  env.PI_WEB_DESKTOP_ORB_PARENT_PID = String(process.pid);
  env.PI_WEB_DESKTOP_ORB_COOKIE = password ? createWebSessionToken(password) : "";
  return env;
}

function helperMainPath(): string {
  const path = join(process.cwd(), "desktop-orb", "main.cjs");
  if (!existsSync(path)) throw new Error(`Desktop orb helper not found at ${path}`);
  return path;
}

function installExitHook(state: DesktopOrbRuntime): void {
  if (state.hooksInstalled) return;
  state.hooksInstalled = true;
  process.once("exit", () => {
    const child = state.child;
    if (!child) return;
    try {
      child.kill();
    } catch {
      // Already gone.
    }
  });
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    child.once("exit", finish);
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Already gone.
      }
      finish();
    }, timeoutMs);
  });
}

function failState(state: DesktopOrbRuntime, error: unknown): void {
  state.status = "error";
  state.phase = undefined;
  state.progress = undefined;
  state.error = error instanceof Error ? error.message : String(error);
  console.error(`desktop-orb: ${state.error}`);
}

export function startDesktopOrb(baseUrl: string): DesktopOrbState {
  const state = runtime();
  if (state.child && (state.status === "running" || state.status === "starting")) return getDesktopOrbState();
  if (state.starting) return getDesktopOrbState();
  if (!desktopOrbPlatformSupported()) {
    state.status = "error";
    state.error = `Desktop orb does not support ${process.platform} ${process.arch}`;
    return getDesktopOrbState();
  }

  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    state.status = "error";
    state.error = "Invalid Pi Web URL";
    return getDesktopOrbState();
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") {
    state.status = "error";
    state.error = "Desktop orb needs a loopback Pi Web address";
    return getDesktopOrbState();
  }

  const token = ++state.runToken;
  writeDesktopOrbEnabled(true);
  state.stopRequested = false;
  state.error = undefined;
  state.phase = undefined;
  state.progress = undefined;
  state.status = "starting";
  installExitHook(state);
  state.cancel?.abort();
  const controller = new AbortController();
  state.cancel = controller;

  const launch = async () => {
    try {
      const electron = await resolveDesktopOrbElectron({
        report: (phase, progress) => {
          if (token !== state.runToken) return;
          state.status = phase;
          state.phase = phase;
          state.progress = progress;
        },
        signal: controller.signal,
      });
      if (token !== state.runToken || state.stopRequested) return;
      state.status = "starting";
      state.phase = undefined;
      state.progress = undefined;
      const child = spawn(electron, [helperMainPath()], {
        cwd: process.cwd(),
        env: helperEnvironment(baseUrl),
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        windowsHide: true,
      });
      state.child = child;
      child.on("spawn", () => {
        if (state.child === child) pushHelperState(state);
      });
      let stdoutBuffer = "";
      child.stdout?.on("data", (chunk: Buffer) => {
        stdoutBuffer += chunk.toString();
        if (state.child !== child) return;
        if (stdoutBuffer.includes("PI_WEB_DESKTOP_ORB_READY")) {
          stdoutBuffer = "";
          state.status = "running";
          state.phase = undefined;
          state.progress = undefined;
          state.error = undefined;
          pushHelperState(state);
        }
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        const text = chunk.toString().trim();
        if (text) console.error(`[desktop-orb] ${text}`);
      });
      child.on("error", (error) => {
        if (state.child !== child) return;
        state.child = null;
        failState(state, error);
      });
      child.on("exit", (code, signal) => {
        if (state.child !== child) return;
        state.child = null;
        if (state.stopRequested || code === 0) {
          state.status = "stopped";
          state.error = undefined;
          // Quit from the orb's own menu is the user saying stop: remember it so
          // the next page load does not bring the orb back.
          if (!state.stopRequested && code === 0) writeDesktopOrbEnabled(false);
        } else {
          state.status = "error";
          state.error = `Desktop orb closed unexpectedly (${signal ?? `exit ${code}`})`;
        }
        state.phase = undefined;
        state.progress = undefined;
        state.stopRequested = false;
      });
    } catch (error) {
      if (token !== state.runToken || state.stopRequested || controller.signal.aborted) return;
      failState(state, error);
    } finally {
      if (state.cancel === controller) state.cancel = null;
      if (token === state.runToken) state.starting = null;
    }
  };

  state.starting = launch();
  return getDesktopOrbState();
}

export async function stopDesktopOrb(): Promise<DesktopOrbState> {
  const state = runtime();
  state.stopRequested = true;
  state.runToken += 1;
  state.starting = null;
  state.cancel?.abort();
  state.cancel = null;
  writeDesktopOrbEnabled(false);
  const child = state.child;
  state.child = null;
  state.status = "stopped";
  state.phase = undefined;
  state.progress = undefined;
  state.error = undefined;
  if (child) {
    try {
      child.kill();
    } catch {
      // Already gone.
    }
    await waitForExit(child, 2500);
  }
  state.stopRequested = false;
  return getDesktopOrbState();
}
