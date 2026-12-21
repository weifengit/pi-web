import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("./CtrlZoneHost.tsx", import.meta.url), "utf8");

test("collapsing waits for the panel fade, then swaps the iframe while hidden", () => {
  assert.match(source, /collapseTimerRef\.current = window\.setTimeout\(\(\) => \{[\s\S]*?\}, 190\)/, "collapse waits for the 180ms fade");
  assert.match(source, /swapLayout\(\(\) => setExpandedState\(null\)\)/, "shrink through the hidden swap");
  assert.match(source, /setFrameSwapping\(true\)/, "hide the iframe during a geometry change");
  assert.match(source, /kind === "layout-applied"/, "show it again after the child confirms the new layout");
  assert.match(source, /visibility: frameSwapping \? "hidden" : "visible"/, "hidden only for the swap round trip");
});
