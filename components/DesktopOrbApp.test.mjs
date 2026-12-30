import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./DesktopOrbApp.tsx", import.meta.url), "utf8");

test("the ball and expanded panel have no drop shadow", () => {
  for (const selector of [".orb-ball", ".orb-panel"]) {
    const escaped = selector.replace(/\./g, "\\.");
    const block = source.match(new RegExp(`${escaped} \\{([\\s\\S]*?)\\}`))?.[1] ?? "";
    assert.match(block, /box-shadow:\s*none;/, selector);
  }
});

test("hovering the ball waits 2s before expanding, while pressing to drag still starts at once", () => {
  const delay = source.match(/const HOVER_EXPAND_DELAY_MS = (\d+);/);
  assert.equal(Number(delay?.[1]), 2000, "ball hover expansion waits 2s");
  assert.match(source, /const onBallPointerEnter =[\s\S]*?HOVER_EXPAND_DELAY_MS/);
  assert.match(source, /const beginDrag =[\s\S]*?clearHoverTimer\(\);[\s\S]*?api\.dragPress\(\);/);
});

test("collapsing hides portaled overlays and closes them via an outside press", () => {
  assert.match(source, /document\.body\.dataset\.orbCollapsed = orb\.expanded \? "false" : "true";/);
  assert.match(source, /if \(!orb\.expanded\) \{[\s\S]*?replayOutsidePress\(document\);\s*document\.dispatchEvent\(new Event\(ORB_COLLAPSED_EVENT\)\);/);
  assert.match(source, /body\[data-orb-collapsed="true"\] > :not\(\[data-desktop-orb-root\]\) \{ display: none !important; \}/);
});

test("orb controls use aria-label only and never render a body tooltip layer", () => {
  assert.doesNotMatch(source, /orb-tooltip-layer/);
  assert.doesNotMatch(source, /document\.createElement\("div"\)/);
  assert.doesNotMatch(source, /\btitle=/);
});

test("expanding the orb focuses the composer once it is ready", () => {
  assert.match(source, /pendingInputFocusRef/);
  assert.match(source, /chatInputRef\.current\?\.focus\(\)/);
  assert.match(source, /if \(orb\.expanded && !wasExpandedRef\.current\) pendingInputFocusRef\.current = true;/);
});

test("leaving the orb and restoring the small panel collapse to the ball after 2s, cancelled on re-entry", () => {
  const delay = source.match(/const AUTO_COLLAPSE_DELAY_MS = (\d+);/);
  assert.equal(Number(delay?.[1]), 2000, "auto collapse waits 2s");
  assert.match(source, /const scheduleAutoCollapse =/);
  assert.match(source, /if \(!options\.evenIfHovered && root\?\.matches\(":hover"\)\) return;/);
  assert.match(source, /onPointerEnter=\{onRootPointerEnter\}/);
  assert.match(source, /onPointerLeave=\{onRootPointerLeave\}/);
  assert.match(source, /if \(orbRef\.current\.expanded && !orbRef\.current\.pinned && !draggingRef\.current\) scheduleAutoCollapse\(\);/);
  assert.match(source, /if \(!nextLarge && next && !next\.pinned\) scheduleAutoCollapse\(\{ evenIfHovered: true \}\);/);
});

test("collapsing the orb closes the stats popover and hides any portaled copy", () => {
  assert.match(source, /import \{ ORB_COLLAPSED_EVENT \} from "@\/lib\/desktop-orb-events";/);
  assert.match(source, /document\.dispatchEvent\(new Event\(ORB_COLLAPSED_EVENT\)\);/);
  assert.match(source, /body\[data-orb-collapsed="true"\] \.composer-stats-popover \{ display: none !important; \}/);
});
