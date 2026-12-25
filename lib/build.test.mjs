import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const { createBuildEnv } = require("../bin/build.js");

test("Windows build env points HOME and USERPROFILE at a clean throwaway home", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pi-web-build-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const baseEnv = { USERPROFILE: "C:/real-home", HOME: "C:/real-home", PATH: "p" };
  const { env, cleanup } = createBuildEnv("win32", baseEnv, root);

  assert.equal(env.PATH, "p");
  assert.equal(env.USERPROFILE, env.HOME);
  assert.ok(env.HOME.startsWith(root));
  assert.notEqual(env.HOME, baseEnv.USERPROFILE);
  assert.ok(existsSync(join(env.HOME, ".pi", "agent")));
  assert.equal(baseEnv.USERPROFILE, "C:/real-home");

  cleanup();
  assert.equal(existsSync(env.HOME), false);
  assert.deepEqual(readdirSync(root), []);
});

test("other platforms keep the build env unchanged", () => {
  const baseEnv = { HOME: "/home/dev", PATH: "p" };
  const { env, cleanup } = createBuildEnv("linux", baseEnv, "/nonexistent-temp");
  assert.equal(env, baseEnv);
  cleanup();
});
