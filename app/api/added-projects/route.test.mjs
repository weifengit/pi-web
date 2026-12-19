import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const original = { agentDir: process.env.PI_CODING_AGENT_DIR };
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-added-projects-")));
process.env.PI_CODING_AGENT_DIR = path.join(base, "agent");
test.after(() => {
  if (original.agentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = original.agentDir;
  globalThis.__piAllowedRootsCache = undefined;
  globalThis.__piAdditionalAllowedRoots = undefined;
  fs.rmSync(base, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, moduleCache: false });
const route = await jiti.import("./route.ts");
const { getAllowedFileRoots } = await jiti.import("../../../lib/file-access.ts");
const { addedProjectsFilePath } = await jiti.import("../../../lib/added-projects-store.ts");
const { projectIdentityKey } = await jiti.import("../../../lib/project-identity.ts");

const project = path.join(base, "workspace");
fs.mkdirSync(project, { recursive: true });

function post(body) {
  return route.POST(new Request("http://localhost/api/added-projects", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }));
}

test("an added folder is saved in the agent dir and allowed for file access without a validation call", async () => {
  assert.deepEqual(await (await route.GET()).json(), { projects: [] });
  const added = await post({ action: "add", cwd: project });
  assert.equal(added.status, 200);
  const entry = (await added.json()).project;
  assert.equal(entry.cwd, project);
  assert.equal(entry.root, project);
  assert.equal(entry.key, projectIdentityKey(project));
  assert.equal(entry.name, "workspace");
  assert.equal(fs.existsSync(addedProjectsFilePath()), true);

  // A fresh allowed-roots build (as after a restart) includes it from the saved file.
  globalThis.__piAllowedRootsCache = undefined;
  const roots = await getAllowedFileRoots();
  assert.equal([...roots].some((root) => root.endsWith("/workspace")), true);

  const listed = await (await route.GET()).json();
  assert.deepEqual(listed.projects.map((item) => item.key), [entry.key]);

  // The same folder replaces its earlier entry instead of duplicating.
  assert.equal((await post({ action: "add", cwd: project })).status, 200);
  assert.equal((await (await route.GET()).json()).projects.length, 1);

  const removed = await post({ action: "remove", key: entry.key });
  assert.equal(removed.status, 200);
  assert.deepEqual(await (await route.GET()).json(), { projects: [] });
});

test("adding refuses missing folders and non-directories; removing needs a key", async () => {
  assert.equal((await post({ action: "add", cwd: path.join(base, "missing") })).status, 404);
  const file = path.join(base, "file.txt");
  fs.writeFileSync(file, "x");
  assert.equal((await post({ action: "add", cwd: file })).status, 400);
  assert.equal((await post({ action: "add" })).status, 400);
  assert.equal((await post({ action: "remove" })).status, 400);
  assert.equal((await post({ action: "nope" })).status, 400);
});
