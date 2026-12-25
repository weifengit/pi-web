"use strict";
/* eslint-disable @typescript-eslint/no-require-imports */

// Next's file tracer can expand a path built from the user's home folder into
// a glob over the whole profile. On Windows a large profile (a checkout on
// another drive, #2083) makes `next build` run out of memory and leaves no
// `.next` behind, so Windows builds run with a throwaway home that is removed
// when the build ends.
const { spawnSync } = require("node:child_process");
const { mkdirSync, mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

function createBuildEnv(platform, baseEnv, tempRoot) {
  if (platform !== "win32") return { env: baseEnv, cleanup() {} };
  const home = mkdtempSync(join(tempRoot, "pi-web-build-home-"));
  mkdirSync(join(home, ".pi", "agent"), { recursive: true });
  const env = { ...baseEnv, USERPROFILE: home, HOME: home };
  return {
    env,
    cleanup() {
      rmSync(home, { recursive: true, force: true });
    },
  };
}

function main() {
  const projectRoot = join(__dirname, "..");
  const nextCli = join(projectRoot, "node_modules", "next", "dist", "bin", "next");
  const { env, cleanup } = createBuildEnv(process.platform, process.env, tmpdir());
  process.once("exit", cleanup);
  try {
    const result = spawnSync(process.execPath, [nextCli, "build", "--webpack"], {
      cwd: projectRoot,
      env,
      stdio: "inherit",
    });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    cleanup();
  }
}

if (require.main === module) main();

module.exports = { createBuildEnv };
