"use client";

import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import {
  clampFloatingChatPosition,
  FLOATING_CHAT_KEY,
  restoreFloatingChat,
  serializeFloatingChat,
  type FloatingChatPosition,
} from "./floating-chat-state";

const PANEL_WIDTH = 400;
const PANEL_HEIGHT = 560;
const EDGE = 16;
const BALL_SIZE = 48;

interface Props {
  /** The right panel fills the window: the chat floats above it instead of hiding under it. */
  floating: boolean;
  /** The open session is running: the collapsed ball shows a dot. */
  running: boolean;
  /** The chat column: the top bar and the chat content, kept mounted through every dock state. */
  children: ReactNode;
}

interface DragState {
  pointerId: number;
  originX: number;
  originY: number;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
  /** A press on the collapsed ball: below a small move it is a click that expands it. */
  ball: boolean;
  moved: boolean;
}

/** Movement (px) that turns a press on the ball into a drag rather than a click. */
const DRAG_THRESHOLD = 4;

/**
 * The chat column, which docks as a floating window while the right panel fills
 * the window: a preview gets the whole screen and the same chat (same session,
 * same draft, same stream) stays one drag away. Collapsed it becomes a ball in
 * the corner. Dragging the header or the ball moves it; the spot is kept in localStorage.
 * The chat itself is never mounted twice: collapsing hides it rather than
 * unmounting, so scroll position and the running turn stay put.
 */
export function FloatingChatDock({ floating, running, children }: Props) {
  const { t } = useI18n();
  const dockRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const positionRef = useRef<FloatingChatPosition>({ x: null, y: null });
  const [position, setPosition] = useState<FloatingChatPosition>({ x: null, y: null });
  const [collapsed, setCollapsed] = useState(false);
  const [dragging, setDragging] = useState(false);

  const rememberPosition = () => {
    const current = positionRef.current;
    if (current.x === null || current.y === null) return;
    try {
      window.localStorage.setItem(FLOATING_CHAT_KEY, serializeFloatingChat(current));
    } catch { /* storage is optional */ }
  };

  useEffect(() => {
    try {
      const saved = restoreFloatingChat(window.localStorage.getItem(FLOATING_CHAT_KEY));
      positionRef.current = saved;
      setPosition(saved);
    } catch { /* storage is optional */ }
  }, []);

  // Every maximize starts with the chat open; collapsing is for the visit only.
  useEffect(() => {
    if (!floating) setCollapsed(false);
  }, [floating]);

  // Keep the remembered spot on screen after the window changes size or the dock starts floating.
  useEffect(() => {
    if (!floating) return;
    const clamp = () => {
      const current = positionRef.current;
      const dock = dockRef.current;
      if (!dock || current.x === null || current.y === null) return;
      const rect = dock.getBoundingClientRect();
      const next = clampFloatingChatPosition(
        { x: current.x, y: current.y },
        { width: rect.width, height: rect.height },
        { width: window.innerWidth, height: window.innerHeight },
      );
      if (next.x === current.x && next.y === current.y) return;
      positionRef.current = next;
      setPosition(next);
    };
    clamp();
    window.addEventListener("resize", clamp);
    return () => window.removeEventListener("resize", clamp);
  }, [floating, collapsed]);

  const beginDrag = (event: ReactPointerEvent<HTMLElement>, ball: boolean) => {
    if (event.button !== 0) return;
    const dock = dockRef.current;
    if (!dock) return;
    const rect = dock.getBoundingClientRect();
    dragRef.current = {
      pointerId: event.pointerId,
      originX: event.clientX,
      originY: event.clientY,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      width: rect.width,
      height: rect.height,
      ball,
      moved: !ball,
    };
    event.preventDefault();
    setDragging(true);
  };

  const handleDragStart = (event: ReactPointerEvent<HTMLDivElement>) => beginDrag(event, false);
  const handleBallPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => beginDrag(event, true);

  const endDrag = (activateBall: boolean) => {
    const drag = dragRef.current;
    dragRef.current = null;
    setDragging(false);
    if (!drag) return;
    if (activateBall && drag.ball && !drag.moved) {
      setCollapsed(false);
      return;
    }
    if (drag.moved) rememberPosition();
  };

  // Pointer capture does not survive crossing the preview iframe, so a
  // full-window shield receives the moves until the button is released.
  const handleDragMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if ((event.buttons & 1) === 0) {
      endDrag(false);
      return;
    }
    if (!drag.moved) {
      const distance = Math.hypot(event.clientX - drag.originX, event.clientY - drag.originY);
      if (distance < DRAG_THRESHOLD) return;
      drag.moved = true;
    }
    const next = clampFloatingChatPosition(
      { x: event.clientX - drag.offsetX, y: event.clientY - drag.offsetY },
      { width: drag.width, height: drag.height },
      { width: window.innerWidth, height: window.innerHeight },
    );
    positionRef.current = next;
    setPosition(next);
  };

  const handleDragEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    endDrag(true);
  };

  const handleDragCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    endDrag(false);
  };

  const anchored = position.x === null || position.y === null;
  const rootStyle: CSSProperties = !floating ? {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    minWidth: 0,
  } : collapsed ? {
    position: "fixed",
    zIndex: 300,
    right: anchored ? EDGE : undefined,
    bottom: anchored ? EDGE : undefined,
    ...(anchored ? {} : { left: position.x ?? 0, top: position.y ?? 0 }),
    width: BALL_SIZE,
    height: BALL_SIZE,
  } : {
    position: "fixed",
    zIndex: 300,
    right: anchored ? EDGE : undefined,
    bottom: anchored ? EDGE : undefined,
    ...(anchored ? {} : { left: position.x ?? 0, top: position.y ?? 0 }),
    width: PANEL_WIDTH,
    maxWidth: `calc(100vw - ${EDGE * 2}px)`,
    height: `min(${PANEL_HEIGHT}px, calc(100dvh - ${EDGE * 2}px))`,
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    background: "var(--bg)",
    border: "1px solid var(--border)",
    borderRadius: 12,
    boxShadow: "0 16px 48px rgba(0, 0, 0, 0.28)",
  };

  return (
    <>
    <div
      ref={dockRef}
      data-floating-chat={floating ? "true" : undefined}
      data-floating-chat-collapsed={floating && collapsed ? "true" : undefined}
      style={rootStyle}
    >
      {floating && !collapsed && (
        <div
          data-floating-chat-handle="true"
          onPointerDown={handleDragStart}
          onPointerMove={handleDragMove}
          onPointerUp={handleDragEnd}
          onPointerCancel={handleDragCancel}
          style={{
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
            gap: 8,
            height: 36,
            padding: "0 6px 0 12px",
            background: "var(--bg-panel)",
            borderBottom: "1px solid var(--border)",
            cursor: "grab",
            touchAction: "none",
            userSelect: "none",
          }}
        >
          <span style={{ flex: 1, minWidth: 0, fontSize: 12, color: "var(--text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {t("chat.floatingTitle")}
          </span>
          <button
            type="button"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => setCollapsed(true)}
            title={t("chat.floatingCollapse")}
            aria-label={t("chat.floatingCollapse")}
            style={{
              display: "grid",
              placeItems: "center",
              width: 26,
              height: 26,
              borderRadius: 6,
              border: "none",
              background: "transparent",
              color: "var(--text-muted)",
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 12h14" />
            </svg>
          </button>
        </div>
      )}
      <div style={{ display: floating && collapsed ? "none" : "flex", flex: 1, flexDirection: "column", minHeight: 0, minWidth: 0, overflow: "hidden" }}>
        {children}
      </div>
      {floating && collapsed && (
        <button
          type="button"
          onPointerDown={handleBallPointerDown}
          onClick={() => setCollapsed(false)}
          title={t("chat.floatingExpand")}
          aria-label={t("chat.floatingExpand")}
          style={{
            position: "relative",
            display: "grid",
            placeItems: "center",
            width: "100%",
            height: "100%",
            padding: 0,
            borderRadius: "50%",
            border: "1px solid var(--border)",
            background: "var(--bg-panel)",
            color: "var(--text)",
            cursor: "pointer",
            boxShadow: "0 8px 24px rgba(0, 0, 0, 0.28)",
          }}
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
          </svg>
          {running && (
            <span aria-hidden="true" style={{ position: "absolute", top: 5, right: 5, width: 9, height: 9, borderRadius: "50%", background: "var(--accent)", border: "2px solid var(--bg-panel)" }} />
          )}
        </button>
      )}
    </div>
    {floating && dragging && createPortal(
      <div
        data-floating-chat-shield="true"
        onPointerMove={handleDragMove}
        onPointerUp={handleDragEnd}
        onPointerCancel={handleDragCancel}
        style={{ position: "fixed", inset: 0, zIndex: 400, cursor: "grabbing", touchAction: "none" }}
      />,
      document.body,
    )}
    </>
  );
}
