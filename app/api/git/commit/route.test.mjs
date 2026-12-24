import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-git-commit-route-")));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
const previousRootsCache = globalThis.__piAllowedRootsCache;
const previousAdditionalRoots = globalThis.__piAdditionalAllowedRoots;
delete globalThis.__piAllowedRootsCache;
delete globalThis.__piAdditionalAllowedRoots;
process.env.PI_CODING_AGENT_DIR = path.join(base, "agent");
fs.mkdirSync(process.env.PI_CODING_AGENT_DIR);
test.after(() => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  globalThis.__piAllowedRootsCache = previousRootsCache;
  globalThis.__piAdditionalAllowedRoots = previousAdditionalRoots;
  fs.rmSync(base, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() }, interopDefault: true, moduleCache: false,
});
const { GET } = await jiti.import("./route.ts");
const { allowFileRoot } = await jiti.import("../../../../lib/file-access.ts");
const { NextRequest } = await jiti.import("next/server");

function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
}

function fixture() {
  const root = fs.mkdtempSync(path.join(base, "repo-"));
  git(root, "init", "--quiet");
  git(root, "config", "user.name", "Test");
  git(root, "config", "user.email", "test@example.invalid");
  git(root, "config", "core.hooksPath", "/dev/null");
  allowFileRoot(root);
  return root;
}

function request(cwd, hash) {
  const url = new URL("http://localhost/api/git/commit");
  url.searchParams.set("cwd", cwd);
  if (hash !== undefined) url.searchParams.set("hash", hash);
  return GET(new NextRequest(url));
}

test("returns the files changed by a commit and rejects bad or unknown hashes", async () => {
  const root = fixture();
  fs.writeFileSync(path.join(root, "a.txt"), "one\n");
  git(root, "add", "a.txt");
  git(root, "commit", "--quiet", "-m", "base");
  fs.appendFileSync(path.join(root, "a.txt"), "two\n");
  fs.writeFileSync(path.join(root, "b.txt"), "new\n");
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "second");
  const hash = git(root, "rev-parse", "HEAD").trim();

  const response = await request(root, hash);
  assert.equal(response.status, 200);
  const detail = await response.json();
  assert.equal(detail.hash, hash);
  assert.deepEqual(detail.files.map((file) => [file.path, file.code, file.additions]).sort(), [
    ["a.txt", "M", 1],
    ["b.txt", "A", 1],
  ]);

  const missing = await request(root, undefined);
  assert.equal(missing.status, 400);
  assert.deepEqual(await missing.json(), { error: "Invalid commit hash" });

  const unknown = await request(root, "deadbeef");
  assert.equal(unknown.status, 409);
  assert.deepEqual(await unknown.json(), { error: "Unknown commit" });
});
