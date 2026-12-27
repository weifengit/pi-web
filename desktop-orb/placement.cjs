"use strict";

// Geometry for the desktop orb window: a 48px ball in a 72px transparent
// window, and a panel (small/large) in a window with 12px transparent chrome.
// Kept free of Electron so the placement rules can be tested in plain Node.

const BALL_SIZE = 48;
const CHROME_INSET = 12;
const COLLAPSED_SIZE = BALL_SIZE + 2 * CHROME_INSET;
const PANEL_SMALL = Object.freeze({ width: 400, height: 560 });
const PANEL_LARGE = Object.freeze({ width: 560, height: 720 });
// Matches the reference floating ball's resting offset below the screen center.
const BELOW_CENTER = 0.08;

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function panelSizeFor(workArea, large) {
  const desired = large ? PANEL_LARGE : PANEL_SMALL;
  return {
    width: Math.max(BALL_SIZE, Math.min(desired.width, workArea.width - 2 * CHROME_INSET)),
    height: Math.max(BALL_SIZE, Math.min(desired.height, workArea.height - 2 * CHROME_INSET)),
  };
}

function clampBallOrigin(ball, workArea) {
  return {
    x: clamp(
      Math.round(ball.x),
      workArea.x + CHROME_INSET,
      workArea.x + workArea.width - BALL_SIZE - CHROME_INSET,
    ),
    y: clamp(
      Math.round(ball.y),
      workArea.y + CHROME_INSET,
      workArea.y + workArea.height - BALL_SIZE - CHROME_INSET,
    ),
  };
}

function defaultBallOrigin(workArea) {
  return clampBallOrigin({
    x: workArea.x + workArea.width - BALL_SIZE - CHROME_INSET,
    y: Math.round(workArea.y + (workArea.height - BALL_SIZE) / 2 + workArea.height * BELOW_CENTER),
  }, workArea);
}

function collapsedWindowBounds(ball) {
  return {
    x: ball.x - CHROME_INSET,
    y: ball.y - CHROME_INSET,
    width: COLLAPSED_SIZE,
    height: COLLAPSED_SIZE,
  };
}

/**
 * Which side the panel grows from the ball. It prefers a side with enough
 * room for the panel's extra width/height, otherwise the roomier side.
 */
function expandDirection(ball, workArea, panel) {
  const leftSpace = ball.x - workArea.x;
  const rightSpace = workArea.x + workArea.width - (ball.x + BALL_SIZE);
  const topSpace = ball.y - workArea.y;
  const bottomSpace = workArea.y + workArea.height - (ball.y + BALL_SIZE);
  const needX = panel.width - BALL_SIZE;
  const needY = panel.height - BALL_SIZE;
  const centerX = ball.x + BALL_SIZE / 2;
  const centerY = ball.y + BALL_SIZE / 2;

  const horizontal = leftSpace >= needX && leftSpace >= rightSpace
    ? "left"
    : rightSpace >= needX && rightSpace > leftSpace
      ? "right"
      : centerX > workArea.x + workArea.width / 2
        ? "left"
        : "right";
  const vertical = topSpace >= needY && topSpace >= bottomSpace
    ? "up"
    : bottomSpace >= needY && bottomSpace > topSpace
      ? "down"
      : centerY > workArea.y + workArea.height / 2
        ? "up"
        : "down";
  return { horizontal, vertical };
}

const DIRECTIONS = new Set([
  "left:up",
  "left:down",
  "right:up",
  "right:down",
]);

function normalizeDirection(direction) {
  if (!direction) return { horizontal: "left", vertical: "up" };
  const horizontal = direction.horizontal === "left" ? "left" : "right";
  const vertical = direction.vertical === "up" ? "up" : "down";
  return DIRECTIONS.has(`${horizontal}:${vertical}`) ? { horizontal, vertical } : { horizontal: "left", vertical: "up" };
}

/**
 * Expanded window keeping the ball anchored at the corner named by `direction`.
 * The window is clamped inside the work area; callers recover the ball's real
 * screen origin with {@link ballOriginFromWindowBounds}.
 */
function expandedWindowBounds(ball, direction, panel, workArea) {
  const dir = normalizeDirection(direction);
  const width = panel.width + 2 * CHROME_INSET;
  const height = panel.height + 2 * CHROME_INSET;
  const rawX = dir.horizontal === "left"
    ? ball.x + BALL_SIZE - panel.width - CHROME_INSET
    : ball.x - CHROME_INSET;
  const rawY = dir.vertical === "up"
    ? ball.y + BALL_SIZE - panel.height - CHROME_INSET
    : ball.y - CHROME_INSET;
  return {
    x: clamp(Math.round(rawX), workArea.x, workArea.x + workArea.width - width),
    y: clamp(Math.round(rawY), workArea.y, workArea.y + workArea.height - height),
    width,
    height,
  };
}

function ballOriginFromWindowBounds(bounds, direction) {
  const dir = normalizeDirection(direction);
  return {
    x: dir.horizontal === "left"
      ? bounds.x + bounds.width - CHROME_INSET - BALL_SIZE
      : bounds.x + CHROME_INSET,
    y: dir.vertical === "up"
      ? bounds.y + bounds.height - CHROME_INSET - BALL_SIZE
      : bounds.y + CHROME_INSET,
  };
}

module.exports = {
  BALL_SIZE,
  CHROME_INSET,
  COLLAPSED_SIZE,
  PANEL_SMALL,
  PANEL_LARGE,
  clamp,
  panelSizeFor,
  clampBallOrigin,
  defaultBallOrigin,
  collapsedWindowBounds,
  expandDirection,
  normalizeDirection,
  expandedWindowBounds,
  ballOriginFromWindowBounds,
};
