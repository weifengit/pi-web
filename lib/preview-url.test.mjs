import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  isLoopbackPreviewHostname,
  normalizePreviewUrl,
  previewTabLabel,
  rewriteLoopbackPreviewUrl,
} = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./preview-url.ts");

test("preview URLs accept http and https, adding http:// to a bare address", () => {
  assert.equal(normalizePreviewUrl("http://localhost:5173"), "http://localhost:5173/");
  assert.equal(normalizePreviewUrl("https://example.test/app?x=1"), "https://example.test/app?x=1");
  assert.equal(normalizePreviewUrl("localhost:3000"), "http://localhost:3000/");
  assert.equal(normalizePreviewUrl("  127.0.0.1:8080/wiki  "), "http://127.0.0.1:8080/wiki");
});

test("preview URLs refuse other schemes and unparseable text", () => {
  for (const raw of ["", "   ", "javascript:alert(1)", "data:text/html,<script>1</script>", "http://", "http://:5173", "ftp://localhost:21"]) {
    assert.equal(normalizePreviewUrl(raw), null, raw);
  }
});

test("a preview tab's label is the address host and port", () => {
  assert.equal(previewTabLabel("http://localhost:5173/app"), "localhost:5173");
  assert.equal(previewTabLabel(""), "");
  assert.equal(previewTabLabel("not a url"), "");
});

test("a preview tab is named after its project folder, falling back to the address host", async () => {
  const { previewTabTitle } = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./preview-url.ts");
  assert.equal(previewTabTitle("/Users/sonoma/code/desk", "http://127.0.0.1:3200/"), "desk");
  assert.equal(previewTabTitle(null, "http://127.0.0.1:3200/"), "127.0.0.1:3200");
  assert.equal(previewTabTitle("", ""), "");
});

test("loopback preview hostnames are recognized", () => {
  for (const host of ["localhost", "LOCALHOST", "app.localhost", "127.0.0.1", "127.1.2.3", "0.0.0.0", "::1", "[::1]"]) {
    assert.equal(isLoopbackPreviewHostname(host), true, host);
  }
  for (const host of ["192.168.1.6", "10.8.0.2", "example.test", "128.0.0.1", ""]) {
    assert.equal(isLoopbackPreviewHostname(host), false, host);
  }
});

test("a loopback preview URL is rewritten to the host the browser reached Pi Web by", () => {
  assert.equal(rewriteLoopbackPreviewUrl("http://localhost:5173/app?x=1#top", "192.168.1.6"), "http://192.168.1.6:5173/app?x=1#top");
  assert.equal(rewriteLoopbackPreviewUrl("http://127.0.0.1:3000/", "10.8.0.2"), "http://10.8.0.2:3000/");
  assert.equal(rewriteLoopbackPreviewUrl("https://localhost:8443/", "192.168.1.6"), "https://192.168.1.6:8443/");
  // An IPv6 target keeps its brackets; a port-less URL stays port-less.
  assert.equal(rewriteLoopbackPreviewUrl("http://localhost:5173/", "fd00::1"), "http://[fd00::1]:5173/");
  assert.equal(rewriteLoopbackPreviewUrl("http://localhost/", "192.168.1.6"), "http://192.168.1.6/");
  // Not touched: a concrete remote host, or a browser already on the same computer.
  assert.equal(rewriteLoopbackPreviewUrl("http://192.168.1.6:5173/", "192.168.1.6"), "http://192.168.1.6:5173/");
  assert.equal(rewriteLoopbackPreviewUrl("http://localhost:5173/", "localhost"), "http://localhost:5173/");
  assert.equal(rewriteLoopbackPreviewUrl("http://localhost:5173/", "127.0.0.1"), "http://localhost:5173/");
});
