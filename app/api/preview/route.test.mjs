import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { NextRequest } from "next/server.js";
import { createJiti } from "jiti";

const original = { agentDir: process.env.PI_CODING_AGENT_DIR };
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-preview-route-")));
process.env.PI_CODING_AGENT_DIR = path.join(base, "agent");
test.after(() => {
  if (original.agentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = original.agentDir;
  fs.rmSync(base, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, moduleCache: false });
const route = await jiti.import("./route.ts");
const { allowFileRoot } = await jiti.import("../../../lib/allowed-roots.ts");

const project = path.join(base, "project");
fs.mkdirSync(project, { recursive: true });
allowFileRoot(project);

const server = net.createServer();
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
test.after(() => server.close());
const url = `http://localhost:${server.address().port}/`;
fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({ previewUrl: url }));

test("a project's live declared dev server is answered for its allowed folder", async () => {
  const response = await route.GET(new NextRequest(`http://localhost/api/preview?cwd=${encodeURIComponent(project)}`));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { url, candidates: [url], loopbackOnly: null });
});

test("another device gets the LAN URL, or the loopback-only notice when the dev server is bound to loopback", async () => {
  // The declared server answers on 127.0.0.1 only: a browser on another machine cannot reach it there.
  const remote = await route.GET(new NextRequest(`http://192.0.2.10:30141/api/preview?cwd=${encodeURIComponent(project)}`));
  assert.equal(remote.status, 200);
  assert.deepEqual(await remote.json(), { url: null, candidates: [], loopbackOnly: url });
});

test("a request without a folder or outside the allowed roots is refused", async () => {
  assert.equal((await route.GET(new NextRequest("http://localhost/api/preview"))).status, 400);
  const outside = path.join(base, "outside");
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, "package.json"), JSON.stringify({ previewUrl: url }));
  assert.equal((await route.GET(new NextRequest(`http://localhost/api/preview?cwd=${encodeURIComponent(outside)}`))).status, 403);
});
