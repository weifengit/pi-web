/**
 * Electron runtime for the desktop orb helper. The helper is a plain Electron
 * app spawned by the Pi Web server; this module locates a hash-pinned official
 * Electron release, downloading it once into the agent folder when absent.
 *
 * The pins mirror the official Electron 44.0.0 SHASUMS256.txt (the same
 * release the reference desktop orb helper uses).
 */

import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createReadStream, createWriteStream, mkdirSync, readFileSync } from "node:fs";
import { access, chmod, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { writePrivateFileAtomicSync } from "./atomic-file";
import { webConfigAgentDir } from "./web-config";

export const DESKTOP_ORB_ELECTRON_VERSION = "44.0.0";

/** Official Electron 44.0.0 checksums; a download whose hash differs is rejected. */
export const DESKTOP_ORB_PINNED_SHA256: Readonly<Record<string, string>> = {
  "electron-v44.0.0-darwin-arm64.zip": "076d79742986e1b100b69ebecc691cb07368045e54c9087cef631b8622b76a80",
  "electron-v44.0.0-darwin-x64.zip": "28429e700ad68d9624aaa90b6543ffe891a48c14121fd904cd294e5edcee63ff",
  "electron-v44.0.0-linux-arm64.zip": "74b6f18bc29c0d52cf8e963c45d476800419097c6f3d53b27c5df335207e52bb",
  "electron-v44.0.0-linux-x64.zip": "d65286d812719f2b4c1a1b806a80f288a1058c89c7b058dae1e03ab25e499446",
  "electron-v44.0.0-win32-arm64.zip": "984c8f3b9ffaf3c0a3f3501c96277effc05a9f0df5a5d920b2610c09ebaf4368",
  "electron-v44.0.0-win32-x64.zip": "e61aa3bcea8152bc0730abd015e47c032d778a0ef10e2a1c78ba3c4ea47942f9",
};

export type DesktopOrbRuntimePhase = "downloading" | "extracting";
export type DesktopOrbRuntimeReport = (phase: DesktopOrbRuntimePhase, progress?: number) => void;

export interface ResolveDesktopOrbElectronOptions {
  agentDir?: string;
  env?: NodeJS.ProcessEnv;
  report?: DesktopOrbRuntimeReport;
  log?: (message: string) => void;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

export function desktopOrbAssetName(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  version = DESKTOP_ORB_ELECTRON_VERSION,
): string | null {
  const name = `electron-v${version}-${platform}-${arch}.zip`;
  return Object.hasOwn(DESKTOP_ORB_PINNED_SHA256, name) ? name : null;
}

export function desktopOrbPlatformSupported(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): boolean {
  return desktopOrbAssetName(platform, arch) !== null;
}

export function desktopOrbBinaryRelative(platform: NodeJS.Platform = process.platform): string {
  if (platform === "darwin") return join("Electron.app", "Contents", "MacOS", "Electron");
  if (platform === "win32") return "electron.exe";
  return "electron";
}

export function desktopOrbDataDir(agentDir = webConfigAgentDir()): string {
  return join(agentDir, "pi-web-desktop-orb");
}

/** Remembered user choice, shared by every browser talking to this Pi Web server. */
export function desktopOrbPreferencePath(agentDir = webConfigAgentDir()): string {
  return join(desktopOrbDataDir(agentDir), "preference.json");
}

export function readDesktopOrbEnabled(agentDir = webConfigAgentDir()): boolean {
  try {
    const parsed = JSON.parse(readFileSync(desktopOrbPreferencePath(agentDir), "utf8")) as { enabled?: unknown };
    return parsed?.enabled === true;
  } catch {
    return false;
  }
}

export function writeDesktopOrbEnabled(enabled: boolean, agentDir = webConfigAgentDir()): void {
  const dir = desktopOrbDataDir(agentDir);
  mkdirSync(dir, { recursive: true });
  writePrivateFileAtomicSync(desktopOrbPreferencePath(agentDir), `${JSON.stringify({ enabled }, null, 2)}\n`);
}

/**
 * The helper always talks to this machine's Pi Web server on loopback, even
 * when the browser reached Pi Web through a LAN address.
 */
export function loopbackDesktopOrbUrl(requestUrl: string | URL): string {
  const parsed = requestUrl instanceof URL ? requestUrl : new URL(requestUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Unsupported Pi Web URL protocol");
  }
  return `${parsed.protocol}//127.0.0.1${parsed.port ? `:${parsed.port}` : ""}`;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  // Stream the file to avoid loading a 150 MB zip into memory.
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(path);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve());
  });
  return hash.digest("hex");
}

function releaseUrls(assetName: string): string[] {
  return [
    `https://cdn.npmmirror.com/binaries/electron/v${DESKTOP_ORB_ELECTRON_VERSION}/${assetName}`,
    `https://github.com/electron/electron/releases/download/v${DESKTOP_ORB_ELECTRON_VERSION}/${assetName}`,
  ];
}

function runCommand(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, { stdio: ["ignore", "ignore", "pipe"] });
    } catch (error) {
      reject(error);
      return;
    }
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 4000) stderr += chunk.toString();
    });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} exited with ${code}: ${stderr.trim()}`));
    });
  });
}

async function extractZip(zipPath: string, targetDir: string): Promise<void> {
  const windowsSystemRoot = process.env.SystemRoot || process.env.WINDIR || "C:\\Windows";
  // On Windows, do not resolve `tar` through PATH: Git for Windows and MSYS
  // put GNU tar first, which cannot read zip files and exits non-zero. Use the
  // signed-in OS tar.exe at its fixed location, then .NET ZipFile directly
  // (the Expand-Archive module can pick up a mismatched PowerShell 7 copy).
  const powershellUnzip = `$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('${zipPath.replace(/'/g, "''")}', '${targetDir.replace(/'/g, "''")}')`;
  const attempts: Array<[string, string[]]> = process.platform === "win32"
    ? [
        [join(windowsSystemRoot, "System32", "tar.exe"), ["-xf", zipPath, "-C", targetDir]],
        ["powershell", ["-NoProfile", "-NonInteractive", "-Command", powershellUnzip]],
      ]
    : process.platform === "darwin"
      ? [
          ["unzip", ["-q", "-o", zipPath, "-d", targetDir]],
          ["ditto", ["-x", "-k", zipPath, targetDir]],
          ["tar", ["-xf", zipPath, "-C", targetDir]],
        ]
      : [
          ["unzip", ["-q", "-o", zipPath, "-d", targetDir]],
          ["tar", ["-xf", zipPath, "-C", targetDir]],
        ];
  let lastError: unknown = null;
  for (const [command, args] of attempts) {
    try {
      await runCommand(command, args);
      // A failed PowerShell command can still exit 0 when its error is not
      // terminating; an empty target means extraction did not happen.
      if ((await readdir(targetDir)).length > 0) return;
      throw new Error(`Extraction left ${targetDir} empty`);
    } catch (error) {
      lastError = error;
      await rm(targetDir, { recursive: true, force: true }).catch(() => undefined);
      await mkdir(targetDir, { recursive: true }).catch(() => undefined);
    }
  }
  throw new Error(`Could not extract Electron zip: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

async function downloadTo(
  url: string,
  destination: string,
  report: DesktopOrbRuntimeReport | undefined,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetchImpl(url, {
    redirect: "follow",
    headers: { "user-agent": "pi-web-desktop-orb" },
    signal,
  });
  if (!response.ok || !response.body) {
    throw new Error(`HTTP ${response.status} from ${url}`);
  }
  const total = Number(response.headers.get("content-length") || 0);
  let received = 0;
  let lastPercent = -1;
  let lastReported = 0;
  const source = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]);
  source.on("data", (chunk: Buffer) => {
    received += chunk.length;
    if (total <= 0) return;
    const percent = Math.min(100, Math.floor((received / total) * 100));
    const now = Date.now();
    if (percent !== lastPercent && (percent === 100 || now - lastReported >= 400)) {
      lastPercent = percent;
      lastReported = now;
      report?.("downloading", percent);
    }
  });
  await pipeline(source, createWriteStream(destination));
}

async function ensureZip(
  zipPath: string,
  assetName: string,
  report: DesktopOrbRuntimeReport | undefined,
  log: (message: string) => void,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const expected = DESKTOP_ORB_PINNED_SHA256[assetName];
  if (!expected) throw new Error(`No pinned Electron checksum for ${assetName}`);
  if (await exists(zipPath)) {
    if (await sha256File(zipPath) === expected) return;
    await rm(zipPath, { force: true }).catch(() => undefined);
  }
  const partial = `${zipPath}.download-${process.pid}`;
  let lastError: unknown = null;
  for (const url of releaseUrls(assetName)) {
    await rm(partial, { force: true }).catch(() => undefined);
    try {
      report?.("downloading", 0);
      log(`desktop-orb: downloading ${assetName} from ${new URL(url).host}`);
      await downloadTo(url, partial, report, fetchImpl, signal);
      signal?.throwIfAborted();
      const actual = await sha256File(partial);
      if (actual !== expected) {
        throw new Error(`checksum mismatch (${actual} != ${expected})`);
      }
      await rename(partial, zipPath);
      return;
    } catch (error) {
      lastError = error;
      await rm(partial, { force: true }).catch(() => undefined);
      if (signal?.aborted) throw error;
      log(`desktop-orb: download failed from ${new URL(url).host}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(`Could not download ${assetName}: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

/**
 * Resolve the helper executable, using `PI_WEB_DESKTOP_ORB_ELECTRON_PATH` when
 * set, else the cached official zip (downloading and checksum-verifying it once).
 */
export async function resolveDesktopOrbElectron({
  agentDir = webConfigAgentDir(),
  env = process.env,
  report,
  log = (message) => console.error(message),
  fetchImpl = fetch,
  signal,
}: ResolveDesktopOrbElectronOptions = {}): Promise<string> {
  signal?.throwIfAborted();
  const override = env.PI_WEB_DESKTOP_ORB_ELECTRON_PATH?.trim();
  if (override) {
    await access(override);
    return override;
  }
  const assetName = desktopOrbAssetName();
  if (!assetName) {
    throw new Error(`Desktop orb does not support ${process.platform} ${process.arch}`);
  }
  const runtimeRoot = join(desktopOrbDataDir(agentDir), "electron-runtime");
  const installDir = join(runtimeRoot, `${DESKTOP_ORB_ELECTRON_VERSION}-${process.platform}-${process.arch}`);
  const binary = join(installDir, desktopOrbBinaryRelative());
  const marker = join(installDir, `.complete-${DESKTOP_ORB_ELECTRON_VERSION}`);
  if (await exists(binary) && await exists(marker)) return binary;

  await mkdir(runtimeRoot, { recursive: true });
  const zipPath = join(runtimeRoot, assetName);
  await ensureZip(zipPath, assetName, report, log, fetchImpl, signal);
  signal?.throwIfAborted();
  report?.("extracting");
  log("desktop-orb: extracting Electron runtime");
  const staging = join(runtimeRoot, `.extract-${process.pid}-${Date.now()}`);
  await mkdir(staging, { recursive: true });
  try {
    await extractZip(zipPath, staging);
    signal?.throwIfAborted();
    const stagedBinary = join(staging, desktopOrbBinaryRelative());
    if (!await exists(stagedBinary)) {
      throw new Error(`Electron zip did not contain ${desktopOrbBinaryRelative()}`);
    }
    if (process.platform !== "win32") await chmod(stagedBinary, 0o755).catch(() => undefined);
    await writeFile(join(staging, `.complete-${DESKTOP_ORB_ELECTRON_VERSION}`), `${DESKTOP_ORB_ELECTRON_VERSION}\n`);
    await rm(installDir, { recursive: true, force: true }).catch(() => undefined);
    await rename(staging, installDir);
    await rm(zipPath, { force: true }).catch(() => undefined);
    return binary;
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

export async function desktopOrbElectronReady(agentDir = webConfigAgentDir(), env = process.env): Promise<boolean> {
  const override = env.PI_WEB_DESKTOP_ORB_ELECTRON_PATH?.trim();
  if (override) return exists(override);
  if (!desktopOrbPlatformSupported()) return false;
  const runtimeRoot = join(desktopOrbDataDir(agentDir), "electron-runtime");
  const installDir = join(runtimeRoot, `${DESKTOP_ORB_ELECTRON_VERSION}-${process.platform}-${process.arch}`);
  return await exists(join(installDir, desktopOrbBinaryRelative()))
    && await exists(join(installDir, `.complete-${DESKTOP_ORB_ELECTRON_VERSION}`));
}

