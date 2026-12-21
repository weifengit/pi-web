/** Where the floating chat dock sits when the right panel fills the window. */
export interface FloatingChatPosition {
  /** Left edge in CSS pixels; null before the first drag, when the dock anchors bottom-right. */
  x: number | null;
  y: number | null;
}

export const FLOATING_CHAT_KEY = "pi-web:floating-chat";

const EDGE_MARGIN = 8;

/** Reads the saved spot; partial or broken storage falls back to the default bottom-right anchor. */
export function restoreFloatingChat(raw: string | null): FloatingChatPosition {
  try {
    const saved = JSON.parse(raw ?? "null");
    const x = typeof saved?.x === "number" && Number.isFinite(saved.x) ? Math.round(saved.x) : null;
    const y = typeof saved?.y === "number" && Number.isFinite(saved.y) ? Math.round(saved.y) : null;
    return x === null || y === null ? { x: null, y: null } : { x, y };
  } catch {
    return { x: null, y: null };
  }
}

export function serializeFloatingChat(position: FloatingChatPosition): string {
  return JSON.stringify({ x: position.x, y: position.y });
}

/** Keeps the floating dock fully inside the viewport with a small margin on every edge. */
export function clampFloatingChatPosition(
  position: { x: number; y: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = EDGE_MARGIN,
): { x: number; y: number } {
  const maxX = Math.max(margin, viewport.width - size.width - margin);
  const maxY = Math.max(margin, viewport.height - size.height - margin);
  return {
    x: Math.min(Math.max(position.x, margin), maxX),
    y: Math.min(Math.max(position.y, margin), maxY),
  };
}

/** Which edge the large (maximized) floating chat window docks to. */
export type FloatingChatSide = "left" | "right";

export const FLOATING_CHAT_SIDE_KEY = "pi-web:floating-chat-side";

/** Reads the saved large-dock side; a missing or broken value defaults to the right edge. */
export function restoreFloatingChatSide(raw: string | null): FloatingChatSide {
  try {
    const saved = JSON.parse(raw ?? "null");
    return saved?.side === "left" ? "left" : "right";
  } catch {
    return "right";
  }
}

export function serializeFloatingChatSide(side: FloatingChatSide): string {
  return JSON.stringify({ side });
}
