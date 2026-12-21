import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Locating the GitHub CLI (`gh`) for listing a user's repositories.
//
// `gh` is often installed somewhere the server process's PATH does not hold:
// the desktop app starts from Finder (a bare PATH, Homebrew's /opt/homebrew/bin
// missing), and on Windows the installer only writes PATH when asked to.
// `execFileSync("gh")` would fail those installs with ENOENT, so PATH is probed
// first and the known install locations after it. Probing only ever finds an
// existing executable; it never installs anything.

let cached: { key: string; cmd: string | null } | null = null;

function isExecutableFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/** Windows install locations checked after PATH: `GH_INSTALL_DIR`, Program Files, and per-user Programs. */
export function windowsGhCandidates(environment: NodeJS.ProcessEnv = process.env): string[] {
  const out: string[] = [];
  for (const key of ["GH_INSTALL_DIR", "ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"]) {
    const base = String(environment[key] ?? "").trim();
    if (!base) continue;
    if (key === "GH_INSTALL_DIR") out.push(path.join(base, "gh.exe"));
    else if (key === "LOCALAPPDATA") out.push(path.join(base, "Programs", "GitHub CLI", "gh.exe"));
    else out.push(path.join(base, "GitHub CLI", "gh.exe"));
  }
  const systemDrive = String(environment.SystemDrive || "C:").replace(/\\+$/, "");
  out.push(path.join(`${systemDrive}\\`, "Program Files", "GitHub CLI", "gh.exe"));
  out.push(path.join(`${systemDrive}\\`, "Program Files (x86)", "GitHub CLI", "gh.exe"));
  return out;
}

/** POSIX install locations checked after PATH. */
export function posixGhCandidates(home = os.homedir()): string[] {
  return [
    "/opt/homebrew/bin/gh",
    "/usr/local/bin/gh",
    "/usr/bin/gh",
    "/usr/local/opt/gh/bin/gh",
    path.join(home, ".local", "bin", "gh"),
  ];
}

function candidateList(environment: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const list = platform === "win32" ? windowsGhCandidates(environment) : posixGhCandidates();
  const custom = String(environment.GH_INSTALL_DIR ?? "").trim();
  if (custom) {
    list.unshift(platform === "win32" ? path.join(custom, "gh.exe") : path.join(custom, "bin", "gh"));
  }
  return list;
}

function runsVersion(cmd: string): boolean {
  try {
    execFileSync(cmd, ["--version"], {
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "ignore", "ignore"],
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * The `gh` executable to run (`gh` from PATH or an absolute path), or null when
 * none works. `PI_WEB_GH_PATH` overrides the search (tests, custom installs).
 */
export function resolveGh(environment: NodeJS.ProcessEnv = process.env): string | null {
  const override = String(environment.PI_WEB_GH_PATH ?? "").trim();
  const key = `override:${override}`;
  if (cached && cached.key === key) return cached.cmd;

  let found: string | null = null;
  if (override) {
    if (isExecutableFile(override) && runsVersion(override)) found = override;
    else console.warn(`[pi-web] PI_WEB_GH_PATH is not a working gh executable: ${override}`);
  } else {
    const name = process.platform === "win32" ? "gh.exe" : "gh";
    if (runsVersion(name)) {
      found = name;
    } else {
      for (const candidate of candidateList(environment, process.platform)) {
        if (!isExecutableFile(candidate)) continue;
        if (runsVersion(candidate)) {
          found = candidate;
          break;
        }
      }
    }
  }
  cached = { key, cmd: found };
  return found;
}

/** Tests: clear the probe cache after changing PATH or PI_WEB_GH_PATH. */
export function resetGhCache(): void {
  cached = null;
}
