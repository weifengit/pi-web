import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  clampFloatPosition,
  collapsedFloatLayout,
  defaultFloatPosition,
  expandedFloatLayout,
  FLOAT_BALL,
  FLOAT_PAD,
  FLOAT_PANEL_WIDTH,
  rememberCtrlZoneSource,
  restoreFloatPosition,
  serializeFloatPosition,
} = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./ctrlzone-music-float-state.ts");

test("a saved music ball spot round-trips and broken storage falls back to the default", () => {
  assert.deepEqual(restoreFloatPosition(serializeFloatPosition({ x: 120.4, y: 80.6 })), { x: 120, y: 81 });
  assert.equal(restoreFloatPosition(null), null);
  assert.equal(restoreFloatPosition("{" ), null);
  assert.equal(restoreFloatPosition(JSON.stringify({ x: "1", y: 2 })), null);
  assert.deepEqual(defaultFloatPosition({ width: 1000, height: 700 }), { x: 924, y: 624 });
});

test("the ball is clamped inside the viewport", () => {
  const viewport = { width: 1000, height: 700 };
  assert.deepEqual(clampFloatPosition({ x: -20, y: -20 }, viewport), { x: 8, y: 8 });
  assert.deepEqual(clampFloatPosition({ x: 2000, y: 900 }, viewport), { x: 1000 - FLOAT_BALL - 8, y: 700 - FLOAT_BALL - 8 });
  assert.deepEqual(clampFloatPosition({ x: 300, y: 200 }, viewport), { x: 300, y: 200 });
});

test("collapsed iframe is only the ball plus shadow padding", () => {
  const layout = collapsedFloatLayout({ x: 500, y: 300 });
  assert.equal(layout.open, false);
  assert.equal(layout.left, 500 - FLOAT_PAD);
  assert.equal(layout.top, 300 - FLOAT_PAD);
  assert.equal(layout.width, FLOAT_BALL + FLOAT_PAD * 2);
  assert.equal(layout.height, FLOAT_BALL + FLOAT_PAD * 2);
  assert.equal(layout.left + layout.bx, 500);
  assert.equal(layout.top + layout.by, 300);
});

test("an expanded iframe opens the panel toward the roomier side while the ball stays put", () => {
  const viewport = { width: 1000, height: 800 };
  const panelHeight = 150;
  const leftEdge = expandedFloatLayout({ x: 20, y: 300 }, viewport, panelHeight);
  assert.equal(leftEdge.side, "right");
  assert.equal(leftEdge.valign, "up");
  assert.equal(leftEdge.left + leftEdge.bx, 20);
  assert.equal(leftEdge.top + leftEdge.by, 300);
  assert.equal(leftEdge.width, FLOAT_BALL + FLOAT_PAD * 2 + 10 + FLOAT_PANEL_WIDTH);
  // panel's right edge leaves the same shadow pad inside the iframe
  assert.equal(leftEdge.bx + FLOAT_BALL + 10 + FLOAT_PANEL_WIDTH + FLOAT_PAD, leftEdge.width);

  const rightEdge = expandedFloatLayout({ x: 900, y: 30 }, viewport, panelHeight);
  assert.equal(rightEdge.side, "left");
  assert.equal(rightEdge.valign, "down");
  assert.equal(rightEdge.left + rightEdge.bx, 900);
  assert.equal(rightEdge.top + rightEdge.by, 30);
  assert.equal(rightEdge.bx - 10 - FLOAT_PANEL_WIDTH, FLOAT_PAD);
});

test("the last Ctrl-Zone preview address is remembered after its tab closes", () => {
  const url = "http://127.0.0.1:3200/api/intel/web/";
  assert.equal(rememberCtrlZoneSource(null, ["http://127.0.0.1:5173/"]), null);
  assert.equal(rememberCtrlZoneSource(null, ["http://127.0.0.1:5173/", url]), url);
  assert.equal(rememberCtrlZoneSource(url, []), url);
  assert.equal(rememberCtrlZoneSource("http://127.0.0.1:5173/", []), null);
});
