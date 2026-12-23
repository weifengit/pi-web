import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { detectPreview, detectPreviewForHost, packageHasUiScript, previewUrlFromPackageText, probePreviewUrl, readDeclaredPreviewUrl } = await jiti.import("./preview-probe.ts");

test("a package.json declaration wins: previewUrl, else an explicit port in a dev script", () => {
  assert.equal(previewUrlFromPackageText(JSON.stringify({ previewUrl: "https://example.test/app" })), "https://example.test/app");
  assert.equal(previewUrlFromPackageText(JSON.stringify({ scripts: { dev: "vite --port 4100" } })), "http://localhost:4100/");
  assert.equal(previewUrlFromPackageText(JSON.stringify({ scripts: { start: "next dev -p 3005" } })), "http://localhost:3005/");
  assert.equal(previewUrlFromPackageText(JSON.stringify({ scripts: { dev: "PORT=5200 node server.js" } })), "http://localhost:5200/");
  assert.equal(previewUrlFromPackageText(JSON.stringify({ scripts: { dev: "vite" } })), null);
  assert.equal(previewUrlFromPackageText(JSON.stringify({ previewUrl: "javascript:alert(1)" })), null);
  assert.equal(previewUrlFromPackageText("not json"), null);
});

test("a live declared dev server is detected for the project folder", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-preview-probe-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const port = server.address().port;
  const url = `http://localhost:${port}/`;
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ previewUrl: url }));

  assert.equal(await readDeclaredPreviewUrl(dir), url);
  assert.equal(await probePreviewUrl(url), true);
  assert.equal(await probePreviewUrl("http://localhost:1/"), false);
  assert.deepEqual(await detectPreview(dir), { url, candidates: [url] });
  assert.deepEqual(await detectPreview(path.join(dir, "missing")), { url: null, candidates: [] });

  // The same computer: the loopback address as it is.
  assert.deepEqual(await detectPreviewForHost(dir, "127.0.0.1"), { url, candidates: [url], loopbackOnly: null });
  assert.deepEqual(await detectPreviewForHost(dir, "localhost"), { url, candidates: [url], loopbackOnly: null });
  // Another device: a server bound to loopback alone is reported, not handed over.
  assert.deepEqual(await detectPreviewForHost(dir, "192.0.2.10"), { url: null, candidates: [], loopbackOnly: url });
  assert.deepEqual(await detectPreviewForHost(path.join(dir, "missing"), "192.0.2.10"), { url: null, candidates: [], loopbackOnly: null });
});

test("a dev server listening on all interfaces loads on another device at its LAN address", async (t) => {
  const lan = Object.values(os.networkInterfaces()).flat().find((entry) => entry && entry.family === "IPv4" && !entry.internal)?.address;
  if (!lan) {
    t.skip("no non-loopback IPv4 interface");
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-preview-lan-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "0.0.0.0", resolve));
  t.after(() => server.close());
  const port = server.address().port;
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ previewUrl: `http://localhost:${port}/` }));
  const expected = `http://${lan}:${port}/`;
  assert.deepEqual(await detectPreviewForHost(dir, lan), { url: expected, candidates: [expected], loopbackOnly: null });
});


test("a folder without a UI/dev script never picks up an unrelated dev server", async (t) => {
  assert.equal(packageHasUiScript(JSON.stringify({ scripts: { build: "tsc" } })), false);
  assert.equal(packageHasUiScript(JSON.stringify({ scripts: { dev: "vite" } })), true);
  assert.equal(packageHasUiScript("not json"), false);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-preview-noui-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ scripts: { build: "tsc" } }));
  assert.deepEqual(await detectPreview(dir), { url: null, candidates: [] });
});
