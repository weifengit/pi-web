import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-search-route-")));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
const previousRoots = globalThis.__piAllowedRootsCache;
process.env.PI_CODING_AGENT_DIR = path.join(base, "agent");
test.after(() => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  globalThis.__piAllowedRootsCache = previousRoots;
  fs.rmSync(base, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const { GET } = await jiti.import("./route.ts");
const { POST } = await jiti.import("./replace/route.ts");
const { NextRequest } = await jiti.import("next/server");

function fixture() {
  const root = fs.mkdtempSync(path.join(base, "project-"));
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src", "a.txt"), "hello world\nhello again\n");
  fs.writeFileSync(path.join(root, "b.md"), "hello docs\n");
  globalThis.__piAllowedRootsCache = { roots: new Set([root]), expiresAt: Date.now() + 60_000 };
  return root;
}

test("GET returns grouped matches and rejects bad input or outside folders", async () => {
  const root = fixture();
  const ok = await GET(new NextRequest(`http://localhost/api/search?cwd=${encodeURIComponent(root)}&q=hello&include=src`));
  assert.equal(ok.status, 200);
  const data = await ok.json();
  assert.equal(data.totalFiles, 1);
  assert.equal(data.totalMatches, 2);
  assert.equal(data.files[0].path, "src/a.txt");

  const missing = await GET(new NextRequest(`http://localhost/api/search?cwd=${encodeURIComponent(root)}&q=`));
  assert.equal(missing.status, 400);

  const badRegex = await GET(new NextRequest(`http://localhost/api/search?cwd=${encodeURIComponent(root)}&q=(&regex=1`));
  assert.equal(badRegex.status, 400);

  const outside = await GET(new NextRequest(`http://localhost/api/search?cwd=${encodeURIComponent(base)}&q=hello`));
  assert.equal(outside.status, 403);
});

test("POST replaces matches and reports counts", async () => {
  const root = fixture();
  const response = await POST(new NextRequest("http://localhost/api/search/replace", {
    method: "POST",
    headers: { host: "localhost", "content-type": "application/json" },
    body: JSON.stringify({ cwd: root, query: "hello", replacement: "hi", matchCase: false }),
  }));
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.replacedMatches, 3);
  assert.deepEqual([...data.replacedFiles].sort(), ["b.md", "src/a.txt"]);
  assert.equal(fs.readFileSync(path.join(root, "src", "a.txt"), "utf8"), "hi world\nhi again\n");

  const untrusted = await POST(new NextRequest("http://localhost/api/search/replace", {
    method: "POST",
    headers: { host: "localhost", "content-type": "application/json", origin: "https://evil.example" },
    body: JSON.stringify({ cwd: root, query: "hi", replacement: "x" }),
  }));
  assert.equal(untrusted.status, 403);
});
