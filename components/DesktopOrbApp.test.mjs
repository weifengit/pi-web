import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./DesktopOrbApp.tsx", import.meta.url), "utf8");

test("the collapsed ball has no drop shadow", () => {
  const ballCss = source.match(/\.orb-ball \{([\s\S]*?)\}/)?.[1] ?? "";
  assert.match(ballCss, /box-shadow:\s*none;/);
});

test("expanding the orb focuses the composer once it is ready", () => {
  assert.match(source, /pendingInputFocusRef/);
  assert.match(source, /chatInputRef\.current\?\.focus\(\)/);
  assert.match(source, /if \(orb\.expanded && !wasExpandedRef\.current\) pendingInputFocusRef\.current = true;/);
});

test("leaving the orb and restoring the small panel collapse after a grace delay, cancelled on re-entry", () => {
  const delay = source.match(/const AUTO_COLLAPSE_DELAY_MS = (\d+);/);
  assert.ok(delay && Number(delay[1]) >= 2000, "auto collapse waits a few seconds");
  assert.match(source, /const scheduleAutoCollapse =/);
  assert.match(source, /if \(root\?\.matches\(":hover"\)\) return;/);
  assert.match(source, /onPointerEnter=\{onRootPointerEnter\}/);
  assert.match(source, /onPointerLeave=\{onRootPointerLeave\}/);
  assert.match(source, /if \(orbRef\.current\.expanded && !orbRef\.current\.pinned && !draggingRef\.current\) scheduleAutoCollapse\(\);/);
  assert.match(source, /if \(!nextLarge && next && !next\.pinned\) scheduleAutoCollapse\(\);/);
});
