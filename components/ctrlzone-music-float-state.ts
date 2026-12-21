/** Geometry and persisted spots for the Ctrl-Zone music ball Pi Web hosts in its own page. */

import { isCtrlZonePreviewUrl } from "../lib/ctrlzone-preview-url";

export const CTRLZONE_SOURCE_KEY = "pi-web:ctrlzone-preview-url";
export const CTRLZONE_FLOAT_POS_KEY = "pi-web:ctrlzone-music-float-pos";

export const FLOAT_BALL = 54;
export const FLOAT_PAD = 18;
export const FLOAT_GAP = 10;
export const FLOAT_PANEL_WIDTH = 268;
export const FLOAT_PANEL_SPAN = FLOAT_BALL + FLOAT_GAP + FLOAT_PANEL_WIDTH;
export const FLOAT_PANEL_DEFAULT_HEIGHT = 152;

export interface FloatPosition {
  x: number;
  y: number;
}

export interface FloatFrameLayout {
  left: number;
  top: number;
  width: number;
  height: number;
  /** The ball's own top-left inside the iframe. */
  bx: number;
  by: number;
  side: "left" | "right";
  valign: "up" | "down";
  open: boolean;
}

export function rememberCtrlZoneSource(saved: string | null, previewUrls: string[]): string | null {
  const found = previewUrls.find(isCtrlZonePreviewUrl);
  if (found) return found;
  return saved && isCtrlZonePreviewUrl(saved) ? saved : null;
}

export function restoreFloatPosition(raw: string | null): FloatPosition | null {
  try {
    const saved = JSON.parse(raw ?? "null");
    if (typeof saved?.x === "number" && Number.isFinite(saved.x)
      && typeof saved?.y === "number" && Number.isFinite(saved.y)) {
      return { x: Math.round(saved.x), y: Math.round(saved.y) };
    }
  } catch {
    /* broken storage */
  }
  return null;
}

export function serializeFloatPosition(position: FloatPosition): string {
  return JSON.stringify({ x: Math.round(position.x), y: Math.round(position.y) });
}

export function clampFloatPosition(
  position: FloatPosition,
  viewport: { width: number; height: number },
  margin = 8,
): FloatPosition {
  const maxX = Math.max(margin, viewport.width - FLOAT_BALL - margin);
  const maxY = Math.max(margin, viewport.height - FLOAT_BALL - margin);
  return {
    x: Math.min(Math.max(Math.round(position.x), margin), maxX),
    y: Math.min(Math.max(Math.round(position.y), margin), maxY),
  };
}

export function defaultFloatPosition(viewport: { width: number; height: number }): FloatPosition {
  return clampFloatPosition(
    { x: viewport.width - 22 - FLOAT_BALL, y: viewport.height - 22 - FLOAT_BALL },
    viewport,
  );
}

/**
 * Collapsed: the iframe is just the ball plus a transparent pad for its shadow.
 * A larger transparent frame would intercept clicks on Pi Web's own UI.
 */
export function collapsedFloatLayout(position: FloatPosition): FloatFrameLayout {
  const side = FLOAT_BALL + FLOAT_PAD * 2;
  return {
    left: position.x - FLOAT_PAD,
    top: position.y - FLOAT_PAD,
    width: side,
    height: side,
    bx: FLOAT_PAD,
    by: FLOAT_PAD,
    side: "right",
    valign: "up",
    open: false,
  };
}

/**
 * Open: the iframe grows around the ball in the direction the panel opens, keeping
 * the ball at its exact screen spot. The mirror math lives in float-player.ts (CSS
 * positions the 268px panel 10px beside the ball, above/below the ball's edge).
 */
export function expandedFloatLayout(
  position: FloatPosition,
  viewport: { width: number; height: number },
  panelHeight: number,
): FloatFrameLayout {
  const height = Math.max(FLOAT_BALL, Number(panelHeight) > 0 ? Math.ceil(panelHeight) : FLOAT_PANEL_DEFAULT_HEIGHT);
  const width = FLOAT_PAD + FLOAT_BALL + FLOAT_GAP + FLOAT_PANEL_WIDTH + FLOAT_PAD;
  const frameHeight = height + FLOAT_PAD * 2;
  const roomRight = viewport.width - (position.x + FLOAT_BALL);
  const side: "left" | "right" = roomRight >= FLOAT_PANEL_SPAN || roomRight >= position.x ? "right" : "left";
  const valign: "up" | "down" = position.y < 176 ? "down" : "up";
  const bx = side === "right" ? FLOAT_PAD : width - FLOAT_PAD - FLOAT_BALL;
  const by = valign === "down" ? FLOAT_PAD : frameHeight - FLOAT_PAD - FLOAT_BALL;
  return {
    left: position.x - bx,
    top: position.y - by,
    width,
    height: frameHeight,
    bx,
    by,
    side,
    valign,
    open: true,
  };
}
