import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { normalizePreviewUrl, previewTabLabel } = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./preview-url.ts");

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
