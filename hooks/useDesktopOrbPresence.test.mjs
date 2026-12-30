import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./useDesktopOrbPresence.ts", import.meta.url), "utf8");

test("focus is tracked from events instead of polling document.hasFocus()", () => {
  assert.match(source, /let focused = document\.hasFocus\(\);/);
  assert.match(source, /let visible = document\.visibilityState === "visible";/);
  assert.match(source, /const onFocus = \(\) => \{\s*focused = true;\s*report\(\);\s*\};/);
  assert.match(source, /const onBlur = \(\) => \{\s*focused = false;\s*report\(\);\s*\};/);
  assert.match(source, /const onVisibility = \(\) => \{\s*visible = document\.visibilityState === "visible";\s*report\(\);\s*\};/);
  assert.doesNotMatch(source, /const isActive = \(\) => document\.visibilityState === "visible" && document\.hasFocus\(\)/);
});

test("returning to Pi Web by click or key also reports the page active", () => {
  assert.match(source, /window\.addEventListener\("pointerdown", onInteract, true\)/);
  assert.match(source, /window\.addEventListener\("keydown", onInteract, true\)/);
  assert.match(source, /if \(focused\) return;\s*focused = true;\s*report\(\);/);
});
