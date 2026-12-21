import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const cloneRoute = await jiti.import("./route.ts");
const statusRoute = await jiti.import("../clone-status/route.ts");
const { resetCloneTasks } = await jiti.import("../../../../lib/github-clone.ts");

const base = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-github-clone-route-"));
const parentDir = path.join(base, "workspace");
const binDir = path.join(base, "bin");
fs.mkdirSync(parentDir, { recursive: true });
fs.mkdirSync(binDir, { recursive: true });

const originalPath = process.env.PATH;
const originalGithubToken = process.env.GITHUB_TOKEN;
const originalGhToken = process.env.GH_TOKEN;

if (process.platform !== "win32") {
  const gitPath = path.join(binDir, "git");
  fs.writeFileSync(gitPath, `#!/bin/sh
for last; do :; done
mkdir -p "$last" && echo hello > "$last/README.md"
echo "Receiving objects:  100%" >&2
exit 0
`, { mode: 0o755 });
  process.env.PATH = `${binDir}${path.delimiter}${process.env.PATH ?? ""}`;
  // Keep the token lookup away from a real `gh` on the test machine.
  delete process.env.GITHUB_TOKEN;
  delete process.env.GH_TOKEN;
}

test.after(() => {
  resetCloneTasks();
  if (originalPath === undefined) delete process.env.PATH;
  else process.env.PATH = originalPath;
  for (const [key, value] of [["GITHUB_TOKEN", originalGithubToken], ["GH_TOKEN", originalGhToken]]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(base, { recursive: true, force: true });
});

const trustedHeaders = {
  Host: "127.0.0.1:30141",
  Origin: "http://127.0.0.1:30141",
  "Sec-Fetch-Site": "same-origin",
  "Content-Type": "application/json",
};

function postClone(body, headers = trustedHeaders) {
  return cloneRoute.POST(new Request("http://127.0.0.1:30141/api/github/clone", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  }));
}

function getStatus(taskId) {
  const query = taskId === undefined ? "" : `?taskId=${encodeURIComponent(taskId)}`;
  return statusRoute.GET(new Request(`http://127.0.0.1:30141/api/github/clone-status${query}`));
}

test("the clone route refuses untrusted or non-JSON requests", async () => {
  const crossSite = await postClone({ parent: parentDir, url: "https://github.com/user/repo.git" }, {
    ...trustedHeaders,
    Origin: "http://evil.example",
    "Sec-Fetch-Site": "cross-site",
  });
  assert.equal(crossSite.status, 403);

  const plain = await postClone({ parent: parentDir, url: "https://github.com/user/repo.git" }, {
    ...trustedHeaders,
    "Content-Type": "text/plain",
  });
  assert.equal(plain.status, 415);

  const notObject = await cloneRoute.POST(new Request("http://127.0.0.1:30141/api/github/clone", {
    method: "POST",
    headers: trustedHeaders,
    body: "[]",
  }));
  assert.equal(notObject.status, 400);
});

test("the clone route reports validation refusals with their status codes", async () => {
  assert.equal((await postClone({ parent: "relative", url: "https://github.com/user/repo.git" })).status, 400);
  assert.equal((await postClone({ parent: path.join(base, "missing"), url: "https://github.com/user/repo.git" })).status, 404);
  assert.equal((await postClone({ parent: parentDir, url: "http://github.com/user/repo.git" })).status, 400);
  assert.equal((await postClone({ parent: parentDir, url: "https://github.com/user/repo.git", name: "a/b" })).status, 400);
});

test("cloning starts a task whose status can be polled through the status route", async (t) => {
  if (process.platform === "win32") return t.skip("fake git is a shell script");
  const started = await postClone({ parent: parentDir, url: "https://github.com/user/api-repo.git" });
  assert.equal(started.status, 200);
  const body = await started.json();
  assert.equal(body.name, "api-repo");
  assert.equal(body.path, path.join(parentDir, "api-repo"));
  assert.ok(body.taskId, "task id");

  let status;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const response = await getStatus(body.taskId);
    assert.equal(response.status, 200);
    status = await response.json();
    if (status.state !== "running") break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(status.state, "done");
  assert.equal(status.path, path.join(parentDir, "api-repo"));

  assert.equal((await getStatus()).status, 400);
  assert.equal((await getStatus("no-such-task")).status, 404);
});
