import net from "node:net";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { isLoopbackPreviewHostname, isLoopbackPreviewUrl, normalizePreviewUrl, rewriteLoopbackPreviewUrl } from "./preview-url";

/**
 * Ports a dev server commonly listens on when the project names none. Only a
 * port that actually answers is offered, so a guess never opens an empty page.
 */
export const PREVIEW_DEFAULT_PORTS = [3000, 5173, 5174, 8080, 8000, 4321, 4000, 3001, 4200, 9000, 5500];

const SCRIPT_NAMES = ["dev", "start", "serve", "preview"];
const PROBE_TIMEOUT_MS = 350;

/**
 * The URL a package.json declares: its `previewUrl` field (full http(s) URL),
 * else an explicit port in its dev/start/serve/preview scripts (`--port 3000`,
 * `-p 5173`, `PORT=3000`). No framework defaults are guessed here: the port
 * probe covers those honestly.
 */
export function previewUrlFromPackageText(text: string): string | null {
  let pkg: unknown;
  try {
    pkg = JSON.parse(text);
  } catch {
    return null;
  }
  if (!pkg || typeof pkg !== "object" || Array.isArray(pkg)) return null;
  const record = pkg as Record<string, unknown>;
  if (typeof record.previewUrl === "string" && record.previewUrl.trim()) {
    const declared = normalizePreviewUrl(record.previewUrl);
    if (declared) return declared;
  }
  const scripts = record.scripts;
  if (!scripts || typeof scripts !== "object" || Array.isArray(scripts)) return null;
  const scriptRecord = scripts as Record<string, unknown>;
  const command = SCRIPT_NAMES
    .map((name) => (typeof scriptRecord[name] === "string" ? scriptRecord[name] as string : ""))
    .join(" ");
  const match = /(?:--port(?:=|\s+)|-p\s+|PORT=)(\d{2,5})(?!\d)/.exec(command);
  if (!match) return null;
  const port = Number(match[1]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return `http://localhost:${port}/`;
}

/** True when the package.json carries a UI server script (dev/start/serve/preview). */
export function packageHasUiScript(text: string): boolean {
  let pkg: unknown;
  try {
    pkg = JSON.parse(text);
  } catch {
    return false;
  }
  if (!pkg || typeof pkg !== "object" || Array.isArray(pkg)) return false;
  const scripts = (pkg as { scripts?: unknown }).scripts;
  if (!scripts || typeof scripts !== "object" || Array.isArray(scripts)) return false;
  const record = scripts as Record<string, unknown>;
  return SCRIPT_NAMES.some((name) => typeof record[name] === "string" && (record[name] as string).trim() !== "");
}

async function readPackageText(cwd: string): Promise<string | null> {
  try {
    return await readFile(path.join(cwd, "package.json"), "utf8");
  } catch {
    return null;
  }
}

/** The URL a project folder declares in its package.json, if any. */
export async function readDeclaredPreviewUrl(cwd: string): Promise<string | null> {
  const text = await readPackageText(cwd);
  return text === null ? null : previewUrlFromPackageText(text);
}

/** True when something listens at that URL's host and port (a TCP connect, not a request). */
export function probePreviewUrl(url: string, timeoutMs = PROBE_TIMEOUT_MS): Promise<boolean> {
  return new Promise((resolve) => {
    let host = "127.0.0.1";
    let port = 0;
    try {
      const parsed = new URL(url);
      host = parsed.hostname === "localhost" ? "127.0.0.1" : parsed.hostname;
      port = Number(parsed.port) || (parsed.protocol === "https:" ? 443 : 80);
    } catch {
      resolve(false);
      return;
    }
    if (!host || !port) {
      resolve(false);
      return;
    }
    let settled = false;
    const socket = new net.Socket();
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
    try {
      socket.connect(port, host);
    } catch {
      finish(false);
    }
  });
}

/**
 * Where a project's dev server is: the declared URL when it answers, else the
 * first common port that does. `url` is the one to load; `candidates` every
 * live address found, declared first.
 */
export async function detectPreview(cwd: string): Promise<{ url: string | null; candidates: string[] }> {
  const declared = await readDeclaredPreviewUrl(cwd);
  if (declared && await probePreviewUrl(declared)) {
    return { url: declared, candidates: [declared] };
  }
  // No folder, no port scan: only a real project folder asks about dev ports.
  try {
    if (!(await stat(cwd)).isDirectory()) return { url: null, candidates: [] };
  } catch {
    return { url: null, candidates: [] };
  }
  // A folder without a UI/dev script is not a project with a preview UI: do not
  // pick up some unrelated dev server that happens to listen on a common port.
  const packageText = await readPackageText(cwd);
  if (packageText === null || !packageHasUiScript(packageText)) {
    return { url: null, candidates: [] };
  }
  const urls = PREVIEW_DEFAULT_PORTS.map((port) => `http://localhost:${port}/`);
  const live = await Promise.all(urls.map(async (url) => (await probePreviewUrl(url)) ? url : null));
  const candidates = live.filter((url): url is string => url !== null);
  return { url: candidates[0] ?? null, candidates };
}

export interface PreviewDetection {
  url: string | null;
  candidates: string[];
  /**
   * The loopback address of a dev server that answers only on this computer:
   * a browser on another device cannot reach it at that address, and must be
   * told to expose the dev server instead. Null when a candidate works for the
   * requester or nothing answers.
   */
  loopbackOnly: string | null;
}

/**
 * The preview a browser that reached Pi Web as `hostname` can load. A loopback
 * candidate (`http://localhost:5173/`) is first pointed at `hostname` and
 * probed there: a dev server listening on all interfaces then loads on the
 * phone, while one bound to loopback alone is reported as `loopbackOnly` for
 * the panel to explain. A loopback requester (same computer) gets the plain
 * detection.
 */
export async function detectPreviewForHost(cwd: string, hostname: string | null): Promise<PreviewDetection> {
  const detected = await detectPreview(cwd);
  if (!hostname || isLoopbackPreviewHostname(hostname)) {
    return { ...detected, loopbackOnly: null };
  }
  const reachable: string[] = [];
  let loopbackOnly: string | null = null;
  for (const candidate of detected.candidates) {
    if (!isLoopbackPreviewUrl(candidate)) {
      reachable.push(candidate);
      continue;
    }
    const rewritten = rewriteLoopbackPreviewUrl(candidate, hostname);
    if (await probePreviewUrl(rewritten)) reachable.push(rewritten);
    else loopbackOnly ??= candidate;
  }
  return {
    url: reachable[0] ?? null,
    candidates: reachable,
    loopbackOnly: reachable.length > 0 ? null : loopbackOnly,
  };
}
