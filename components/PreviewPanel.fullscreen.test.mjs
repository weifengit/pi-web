import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("./PreviewPanel.tsx", import.meta.url), "utf8");

test("the preview iframe delegates fullscreen and autoplay to the project page", () => {
  assert.match(source, /allow="fullscreen; autoplay"/);
});

test("an active preview without an address keeps probing until a dev server answers", () => {
  assert.match(source, /const DETECT_INTERVAL_MS = 2_000/);
  assert.match(source, /fetch\(`\/api\/preview\?cwd=\$\{encodeURIComponent\(tab\.cwd as string\)\}`/);
  assert.match(source, /setTimeout\(\(\) => \{ void check\(\); \}, DETECT_INTERVAL_MS\)/);
  assert.match(source, /t\("preview\.waiting"\)/);
  assert.match(source, /t\("preview\.waitingHint"\)/);
  assert.doesNotMatch(source, /t\("preview\.empty"\)/);
});

test("hidden kept-alive previews do not poll until they are active again", () => {
  assert.match(source, /active = true/);
  assert.match(source, /if \(!active \|\| tab\.url \|\| blocked \|\| !tab\.cwd\) return;/);
  assert.match(source, /\}, \[active, blocked, onUrlChange, remoteHost, tab\.cwd, tab\.id, tab\.url\]\);/);
});
