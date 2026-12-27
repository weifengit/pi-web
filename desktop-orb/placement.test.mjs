import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const {
  BALL_SIZE,
  CHROME_INSET,
  COLLAPSED_SIZE,
  PANEL_SMALL,
  PANEL_LARGE,
  clampBallOrigin,
  defaultBallOrigin,
  collapsedWindowBounds,
  expandDirection,
  expandedWindowBounds,
  ballOriginFromWindowBounds,
  panelSizeFor,
} = require("./placement.cjs");

const WORK_AREA = { x: 0, y: 25, width: 1440, height: 875 };

test("the default ball rests near the right edge, inside the work area", () => {
  const ball = defaultBallOrigin(WORK_AREA);
  assert.ok(ball.x >= WORK_AREA.x + CHROME_INSET);
  assert.ok(ball.x + BALL_SIZE <= WORK_AREA.x + WORK_AREA.width - CHROME_INSET);
  assert.ok(ball.y >= WORK_AREA.y + CHROME_INSET);
  assert.ok(ball.y + BALL_SIZE <= WORK_AREA.y + WORK_AREA.height - CHROME_INSET);
  assert.ok(ball.x > WORK_AREA.x + WORK_AREA.width / 2);
});

test("clamping keeps the whole transparent ball window inside the work area", () => {
  const ball = clampBallOrigin({ x: -1000, y: 9999 }, WORK_AREA);
  const bounds = collapsedWindowBounds(ball);
  assert.equal(bounds.width, COLLAPSED_SIZE);
  assert.equal(bounds.height, COLLAPSED_SIZE);
  assert.ok(bounds.x >= WORK_AREA.x);
  assert.ok(bounds.y >= WORK_AREA.y);
  assert.ok(bounds.x + bounds.width <= WORK_AREA.x + WORK_AREA.width);
  assert.ok(bounds.y + bounds.height <= WORK_AREA.y + WORK_AREA.height);
});

test("the panel grows toward the roomier side of the ball", () => {
  const right = defaultBallOrigin(WORK_AREA);
  assert.equal(expandDirection(right, WORK_AREA, PANEL_SMALL).horizontal, "left");

  const left = clampBallOrigin({ x: 12, y: 400 }, WORK_AREA);
  assert.equal(expandDirection(left, WORK_AREA, PANEL_SMALL).horizontal, "right");

  const top = clampBallOrigin({ x: 700, y: WORK_AREA.y + 12 }, WORK_AREA);
  assert.equal(expandDirection(top, WORK_AREA, PANEL_SMALL).vertical, "down");

  const bottom = clampBallOrigin({ x: 700, y: WORK_AREA.y + WORK_AREA.height - BALL_SIZE - 12 }, WORK_AREA);
  assert.equal(expandDirection(bottom, WORK_AREA, PANEL_SMALL).vertical, "up");
});

test("the expanded window keeps the ball anchored at the same screen spot", () => {
  // A work area tall and wide enough that every direction fits without clamping.
  const roomy = { x: 0, y: 25, width: 1600, height: 1400 };
  const ball = clampBallOrigin({ x: 800, y: 600 }, roomy);
  const panel = panelSizeFor(roomy, false);
  assert.deepEqual(panel, PANEL_SMALL);
  for (const direction of [
    { horizontal: "left", vertical: "up" },
    { horizontal: "left", vertical: "down" },
    { horizontal: "right", vertical: "up" },
    { horizontal: "right", vertical: "down" },
  ]) {
    const bounds = expandedWindowBounds(ball, direction, panel, roomy);
    assert.equal(bounds.width, PANEL_SMALL.width + 2 * CHROME_INSET);
    assert.equal(bounds.height, PANEL_SMALL.height + 2 * CHROME_INSET);
    const recovered = ballOriginFromWindowBounds(bounds, direction);
    assert.deepEqual(recovered, ball);
  }
});

test("clamping an expanded window at a screen corner reports the clamped ball origin", () => {
  const ball = clampBallOrigin({ x: WORK_AREA.x + 12, y: WORK_AREA.y + 12 }, WORK_AREA);
  const panel = panelSizeFor(WORK_AREA, false);
  const bounds = expandedWindowBounds(ball, { horizontal: "left", vertical: "up" }, panel, WORK_AREA);
  assert.ok(bounds.x >= WORK_AREA.x);
  assert.ok(bounds.y >= WORK_AREA.y);
  const recovered = ballOriginFromWindowBounds(bounds, { horizontal: "left", vertical: "up" });
  assert.ok(recovered.x >= WORK_AREA.x);
  assert.ok(recovered.y >= WORK_AREA.y);
  // Then clamping the recovered ball for the collapsed window keeps it on screen.
  const collapsed = collapsedWindowBounds(clampBallOrigin(recovered, WORK_AREA));
  assert.ok(collapsed.x >= WORK_AREA.x);
  assert.ok(collapsed.y >= WORK_AREA.y);
});

test("the large panel is capped to a small work area and the ball window still fits", () => {
  const tiny = { x: 0, y: 0, width: 500, height: 620 };
  const panel = panelSizeFor(tiny, true);
  assert.ok(panel.width <= tiny.width - 2 * CHROME_INSET);
  assert.ok(panel.height <= tiny.height - 2 * CHROME_INSET);
  assert.ok(panel.width <= PANEL_LARGE.width);
  const ball = clampBallOrigin({ x: 100, y: 100 }, tiny);
  const bounds = collapsedWindowBounds(ball);
  assert.ok(bounds.x + bounds.width <= tiny.width);
  assert.ok(bounds.y + bounds.height <= tiny.height);
});
