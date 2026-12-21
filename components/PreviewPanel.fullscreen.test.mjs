import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("./PreviewPanel.tsx", import.meta.url), "utf8");

test("the preview iframe delegates fullscreen and autoplay to the project page", () => {
  assert.match(source, /allow="fullscreen; autoplay"/);
});
