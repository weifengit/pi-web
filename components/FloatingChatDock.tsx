"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import { FloatingSmallChatContext } from "./floating-chat-context";
import {
  clampFloatingChatPosition,
  FLOATING_CHAT_KEY,
  FLOATING_CHAT_SIDE_KEY,
  restoreFloatingChat,
  restoreFloatingChatSide,
  serializeFloatingChat,
  serializeFloatingChatSide,
  type FloatingChatPosition,
  type FloatingChatSide,
} from "./floating-chat-state";

const PANEL_WIDTH = 400;
const PANEL_HEIGHT = 560;
const LARGE_MARGIN = 12;
const EDGE = 16;
const BALL_SIZE = 48;
const ACTION_GAP = 8;

interface Props {
  /** The right panel fills the window: the chat floats above it instead of hiding under it. */
  floating: boolean;
  /** The open session is running: the collapsed ball shows a dot. */
  running: boolean;
  /** Whether the centered chat has a chat/project to show the ball for. */
  showBall?: boolean;
  /** Exit floating mode: leave the center preview / full-width panel and put the chat back in the center. */
  onReturnToCenter?: () => void;
  /** Open the current project's preview from the main-chat ball. */
  onOpenPreview?: () => void;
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
  /** A press on the ball: below a small move it is a tap that opens/activates its options. */
  ball: boolean;
  moved: boolean;
}

/** Movement (px) that turns a press on the ball into a drag rather than a click. */
const DRAG_THRESHOLD = 4;

/**
 * The chat column, which docks as a floating window while the right panel fills
 * the window: a preview gets the whole screen and the same chat (same session,
 * same draft, same stream) stays one drag away. Collapsed it becomes a ball in
 * the corner; the same ball stays visible in the centered chat too, and hovering
 * (or focusing) it expands a row of circular actions for the current view:
 * Close ball + Project preview in the center chat, Close ball + Main / Small /
 * Large chat over a preview. Dragging the header or the ball moves it; the spot
 * is kept in localStorage. The chat itself is never mounted twice: collapsing
 * hides it rather than unmounting, so scroll position and the running turn stay put.
 */
export function FloatingChatDock({ floating, running, showBall = true, onReturnToCenter, onOpenPreview, children }: Props) {
  const { t } = useI18n();
  const dockRef = useRef<HTMLDivElement>(null);
  const ballLayerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const endDragRef = useRef<(activateBall: boolean) => void>(() => {});
  const lastBallPointerTypeRef = useRef<string>("mouse");
  const positionRef = useRef<FloatingChatPosition>({ x: null, y: null });
  const [position, setPosition] = useState<FloatingChatPosition>({ x: null, y: null });
  // Where the ball sits while collapsed: the window's bottom-right corner at the
  // moment it was minimized, so it stays where the chat was. A dragged ball moves
  // the spot a re-expanded window opens at.
  const ballPositionRef = useRef<{ x: number; y: number } | null>(null);
  const [ballPosition, setBallPosition] = useState<{ x: number; y: number } | null>(null);
  const ballDraggedRef = useRef(false);
  const [collapsed, setCollapsed] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [largeSide, setLargeSide] = useState<FloatingChatSide>("right");
  const [dragging, setDragging] = useState(false);
  const [ballActionsOpen, setBallActionsOpen] = useState(false);
  // Closing the ball hides it until the next main-chat / preview switch.
  const [ballDismissed, setBallDismissed] = useState(false);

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
    try {
      setLargeSide(restoreFloatingChatSide(window.localStorage.getItem(FLOATING_CHAT_SIDE_KEY)));
    } catch { /* storage is optional */ }
  }, []);

  // A main-chat / preview switch brings a dismissed ball back.
  useEffect(() => {
    setBallDismissed(false);
    setBallActionsOpen(false);
  }, [floating]);

  // An outside pointer press closes the touch-opened action row too.
  useEffect(() => {
    if (!ballActionsOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const layer = ballLayerRef.current;
      if (layer && event.composedPath().includes(layer)) return;
      setBallActionsOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [ballActionsOpen]);

  const toggleLargeSide = useCallback(() => {
    setLargeSide((side) => {
      const next: FloatingChatSide = side === "left" ? "right" : "left";
      try {
        window.localStorage.setItem(FLOATING_CHAT_SIDE_KEY, serializeFloatingChatSide(next));
      } catch { /* storage is optional */ }
      return next;
    });
  }, []);

  // Keep the remembered spot on screen after the window changes size or the dock starts floating.
  useEffect(() => {
    const clamp = () => {
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      if (!floating || collapsed) {
        const current = ballPositionRef.current;
        if (!current) return;
        const next = clampFloatingChatPosition(current, { width: BALL_SIZE, height: BALL_SIZE }, viewport);
        if (next.x === current.x && next.y === current.y) return;
        ballPositionRef.current = next;
        setBallPosition(next);
        return;
      }
      if (!floating || maximized) return;
      const current = positionRef.current;
      const dock = dockRef.current;
      if (!dock || current.x === null || current.y === null) return;
      const rect = dock.getBoundingClientRect();
      const next = clampFloatingChatPosition(
        { x: current.x, y: current.y },
        { width: rect.width, height: rect.height },
        viewport,
      );
      if (next.x === current.x && next.y === current.y) return;
      positionRef.current = next;
      setPosition(next);
    };
    clamp();
    window.addEventListener("resize", clamp);
    return () => window.removeEventListener("resize", clamp);
  }, [floating, collapsed, maximized]);

  const beginDrag = (event: ReactPointerEvent<HTMLElement>, ball: boolean) => {
    if (event.button !== 0 || maximized) return;
    const dock = dockRef.current;
    if (!dock) return;
    const rect = (ball ? event.currentTarget : dock).getBoundingClientRect();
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

  const handleDragStart = (event: ReactPointerEvent<HTMLElement>) => beginDrag(event, false);
  const handleBallPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    lastBallPointerTypeRef.current = event.pointerType || "mouse";
    beginDrag(event, true);
  };

  const openWindowFromBall = (large: boolean) => {
    const ball = ballPositionRef.current;
    if (ballDraggedRef.current && ball) {
      const height = Math.min(PANEL_HEIGHT, Math.max(BALL_SIZE, window.innerHeight - EDGE * 2));
      const next = clampFloatingChatPosition(
        ball,
        { width: PANEL_WIDTH, height },
        { width: window.innerWidth, height: window.innerHeight },
      );
      positionRef.current = next;
      setPosition(next);
      rememberPosition();
      ballDraggedRef.current = false;
    }
    setMaximized(large);
    setCollapsed(false);
    setBallActionsOpen(false);
  };
  const expandFromBall = () => openWindowFromBall(false);
  const expandLargeFromBall = () => openWindowFromBall(true);

  // Minimize to a ball at the window's bottom-right corner, not at its top-left:
  // the ball stays where the chat just was, and re-expanding without dragging it
  // puts the chat back exactly where it was.
  const collapseToBall = useCallback(() => {
    const rect = dockRef.current?.getBoundingClientRect();
    const raw = rect
      ? { x: rect.right - BALL_SIZE, y: rect.bottom - BALL_SIZE }
      : { x: window.innerWidth - EDGE - BALL_SIZE, y: window.innerHeight - EDGE - BALL_SIZE };
    const next = clampFloatingChatPosition(
      raw,
      { width: BALL_SIZE, height: BALL_SIZE },
      { width: window.innerWidth, height: window.innerHeight },
    );
    ballPositionRef.current = next;
    setBallPosition(next);
    ballDraggedRef.current = false;
    setMaximized(false);
    setCollapsed(true);
    setBallActionsOpen(false);
  }, []);

  // Every full-width visit (the monitor button or the panel's full-width toggle)
  // enters with the chat already minimized to its ball, not as a small dialog.
  // Leaving full-width (or the next visit) resets the local dock state.
  useEffect(() => {
    if (floating) {
      collapseToBall();
      return;
    }
    setCollapsed(false);
    setMaximized(false);
    ballPositionRef.current = null;
    ballDraggedRef.current = false;
    setBallPosition(null);
    setBallActionsOpen(false);
  }, [floating, collapseToBall]);

  const activateBallAction = () => {
    setBallActionsOpen(false);
    if (floating) {
      onReturnToCenter?.();
      return;
    }
    onOpenPreview?.();
  };

  const endDrag = (activateBall: boolean) => {
    const drag = dragRef.current;
    dragRef.current = null;
    setDragging(false);
    if (!drag) return;
    if (activateBall && drag.ball && !drag.moved) {
      if (lastBallPointerTypeRef.current === "touch" && !ballActionsOpen) {
        setBallActionsOpen(true);
        return;
      }
      activateBallAction();
      return;
    }
    if (drag.moved && !drag.ball) rememberPosition();
  };
  endDragRef.current = endDrag;

  // Touch pointers keep their capture on the button they started on, even once
  // the full-window shield is mounted, so a release outside the shield still has
  // to end the drag; otherwise the shield would stay over the whole page.
  useEffect(() => {
    if (!dragging) return;
    const finish = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      endDragRef.current(true);
    };
    const cancel = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      endDragRef.current(false);
    };
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancel);
    return () => {
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
    };
  }, [dragging]);

  // Pointer capture does not survive crossing the preview iframe, so a
  // full-window shield receives the moves until the button is released.
  const handleDragMove = (event: ReactPointerEvent<HTMLElement>) => {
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
      if (drag.ball) setBallActionsOpen(false);
    }
    const next = clampFloatingChatPosition(
      { x: event.clientX - drag.offsetX, y: event.clientY - drag.offsetY },
      { width: drag.width, height: drag.height },
      { width: window.innerWidth, height: window.innerHeight },
    );
    if (drag.ball) {
      ballPositionRef.current = next;
      setBallPosition(next);
      ballDraggedRef.current = true;
    } else {
      positionRef.current = next;
      setPosition(next);
    }
  };

  const handleDragEnd = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    endDrag(true);
  };

  const handleDragCancel = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    endDrag(false);
  };

  const anchored = position.x === null || position.y === null;
  const floatingSmall = floating && !collapsed && !maximized;
  const viewportWidth = typeof window !== "undefined" ? window.innerWidth : 1024;
  const viewportHeight = typeof window !== "undefined" ? window.innerHeight : 768;
  const ballX = ballPosition?.x ?? viewportWidth - EDGE - BALL_SIZE;
  const ballY = ballPosition?.y ?? viewportHeight - EDGE - BALL_SIZE;
  const ballVisible = !ballDismissed && showBall && (floating ? collapsed : true);
  // Docked: Close, Large and Small circles beside the ball (Main chat stays on the ball);
  // centered: the Close circle beside the ball (Project preview stays on the ball).
  const extraActionCount = floating ? 3 : 1;
  const actionSlots = 1 + (ballActionsOpen ? extraActionCount : 0);
  const actionRowWidth = actionSlots * BALL_SIZE + (actionSlots - 1) * ACTION_GAP;
  const actionExtraWidth = actionRowWidth - BALL_SIZE;
  const expandActionsRight = ballX < actionExtraWidth + EDGE;
  const headerButtonStyle: CSSProperties = {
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
  };
  const ballButtonStyle: CSSProperties = {
    flexShrink: 0,
    display: "grid",
    placeItems: "center",
    width: BALL_SIZE,
    height: BALL_SIZE,
    padding: 0,
    borderRadius: "50%",
    border: "1px solid var(--border)",
    background: "var(--bg-panel)",
    color: "var(--text)",
    cursor: "pointer",
    boxShadow: "0 8px 24px rgba(0, 0, 0, 0.28)",
    touchAction: "none",
    userSelect: "none",
  };
  const rootStyle: CSSProperties = !floating ? {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    minWidth: 0,
  } : collapsed ? {
    position: "fixed",
    zIndex: 300,
    ...(ballPosition
      ? { left: ballPosition.x, top: ballPosition.y }
      : { right: EDGE, bottom: EDGE }),
    width: BALL_SIZE,
    height: BALL_SIZE,
    // The interactive ball/action row is a fixed child; this placeholder stays click-through.
    pointerEvents: "none",
  } : maximized ? {
    position: "fixed",
    zIndex: 300,
    // Below the top bar / right panel's tab bar, so its controls stay reachable.
    top: `calc(var(--top-bar-height) + env(safe-area-inset-top, 0px) + ${LARGE_MARGIN}px)`,
    bottom: LARGE_MARGIN,
    ...(largeSide === "left" ? { left: LARGE_MARGIN } : { right: LARGE_MARGIN }),
    width: "40vw",
    maxWidth: `calc(100vw - ${LARGE_MARGIN * 2}px)`,
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    background: "var(--bg)",
    border: "1px solid var(--border)",
    borderRadius: 12,
    boxShadow: "0 16px 48px rgba(0, 0, 0, 0.28)",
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

  const dismissBall = () => {
    setBallActionsOpen(false);
    setBallDismissed(true);
  };

  const ballShowsPreview = !floating && ballActionsOpen;
  const ballShowsMain = floating && ballActionsOpen;
  const ballTitle = ballShowsPreview
    ? t("chat.floatingProjectPreview")
    : ballShowsMain
      ? t("chat.floatingMainChat")
      : t("chat.floatingBallMenu");
  const ballLayerStyle: CSSProperties = ballActionsOpen ? {
    position: "fixed",
    zIndex: 300,
    left: expandActionsRight ? ballX : ballX - actionExtraWidth,
    top: ballY,
    width: actionRowWidth,
    height: BALL_SIZE,
    display: "flex",
    alignItems: "center",
    gap: ACTION_GAP,
    flexDirection: expandActionsRight ? "row-reverse" : "row",
    pointerEvents: "auto",
    touchAction: "none",
  } : {
    position: "fixed",
    zIndex: 300,
    left: ballX,
    top: ballY,
    width: BALL_SIZE,
    height: BALL_SIZE,
    pointerEvents: "auto",
    touchAction: "none",
  };

  const ballLayer = ballVisible ? (
    <div
      ref={ballLayerRef}
      data-floating-chat-ball-layer="true"
      data-floating-chat-ball-actions={ballActionsOpen ? "true" : undefined}
      style={ballLayerStyle}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") setBallActionsOpen(true);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") setBallActionsOpen(false);
      }}
      onFocusCapture={(event) => {
        const target = event.target as HTMLElement;
        // Keyboard focus opens the actions; a mouse/touch press focuses the
        // button too and must not leave the row stuck open on touch.
        if (target.matches?.(":focus-visible")) setBallActionsOpen(true);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setBallActionsOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !ballActionsOpen) return;
        event.preventDefault();
        event.stopPropagation();
        setBallActionsOpen(false);
      }}
    >
      {ballActionsOpen && (
        <button
          type="button"
          data-floating-chat-action="close"
          title={t("chat.floatingCloseBall")}
          aria-label={t("chat.floatingCloseBall")}
          onClick={dismissBall}
          style={ballButtonStyle}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      )}
      {ballActionsOpen && floating && (
        <button
          type="button"
          data-floating-chat-action="large"
          title={t("chat.floatingLargeChat")}
          aria-label={t("chat.floatingLargeChat")}
          onClick={() => {
            setBallActionsOpen(false);
            expandLargeFromBall();
          }}
          style={ballButtonStyle}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5M3 3l6 6m12-6-6 6M3 21l6-6m12 6-6-6" />
          </svg>
        </button>
      )}
      {ballActionsOpen && floating && (
        <button
          type="button"
          data-floating-chat-action="small"
          title={t("chat.floatingSmallChat")}
          aria-label={t("chat.floatingSmallChat")}
          onClick={() => {
            setBallActionsOpen(false);
            expandFromBall();
          }}
          style={ballButtonStyle}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
          </svg>
        </button>
      )}
      <button
        type="button"
        data-floating-chat-ball="true"
        data-floating-chat-return={ballShowsMain ? "true" : undefined}
        data-floating-chat-action={ballShowsPreview ? "preview" : ballShowsMain ? "main" : "ball"}
        onPointerDown={handleBallPointerDown}
        onPointerMove={handleDragMove}
        onPointerUp={handleDragEnd}
        onPointerCancel={handleDragCancel}
        onClick={(event) => {
          // Pointer taps go through endDrag; keyboard activation has detail 0.
          if (event.detail !== 0) return;
          if (ballActionsOpen) activateBallAction();
          else setBallActionsOpen(true);
        }}
        title={ballTitle}
        aria-label={ballTitle}
        aria-haspopup={ballActionsOpen ? undefined : "menu"}
        aria-expanded={ballActionsOpen}
        style={{ ...ballButtonStyle, position: "relative" }}
      >
        {ballShowsPreview ? (
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="5" width="18" height="14" rx="2" />
            <path d="M10 9.5 15 12l-5 2.5z" fill="currentColor" stroke="none" />
          </svg>
        ) : ballShowsMain ? (
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="5" width="18" height="14" rx="2" />
            <path d="M8 12H3M16 12h5" />
            <polyline points="10 9 7 12 10 15" />
            <polyline points="14 9 17 12 14 15" />
          </svg>
        ) : (
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
          </svg>
        )}
        {running && !ballShowsPreview && !ballShowsMain && (
          <span aria-hidden="true" style={{ position: "absolute", top: 5, right: 5, width: 9, height: 9, borderRadius: "50%", background: "var(--accent)", border: "2px solid var(--bg-panel)" }} />
        )}
      </button>
    </div>
  ) : null;

  return (
    <>
    <div
      ref={dockRef}
      data-floating-chat={floating ? "true" : undefined}
      data-floating-chat-collapsed={floating && collapsed ? "true" : undefined}
      data-floating-chat-maximized={floating && maximized ? "true" : undefined}
      data-floating-chat-side={floating && maximized ? largeSide : undefined}
      style={rootStyle}
    >
      {floating && !collapsed && (
        <div
          data-floating-chat-handle="true"
          onPointerDown={maximized ? undefined : handleDragStart}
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
            cursor: maximized ? "default" : "grab",
            touchAction: "none",
            userSelect: "none",
          }}
        >
          <span style={{ flex: 1, minWidth: 0, fontSize: 12, color: "var(--text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {t("chat.floatingTitle")}
          </span>
          {onReturnToCenter && (
            <button
              type="button"
              data-floating-chat-return="true"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={onReturnToCenter}
              title={t("chat.floatingReturnToCenter")}
              aria-label={t("chat.floatingReturnToCenter")}
              style={headerButtonStyle}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="5" width="18" height="14" rx="2" />
                <path d="M8 12H3M16 12h5" />
                <polyline points="10 9 7 12 10 15" />
                <polyline points="14 9 17 12 14 15" />
              </svg>
            </button>
          )}
          {maximized && (
            <button
              type="button"
              data-floating-chat-side-toggle="true"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={toggleLargeSide}
              title={t(largeSide === "left" ? "chat.floatingMoveRight" : "chat.floatingMoveLeft")}
              aria-label={t(largeSide === "left" ? "chat.floatingMoveRight" : "chat.floatingMoveLeft")}
              style={headerButtonStyle}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                {largeSide === "left"
                  ? <polyline points="9 6 15 12 9 18" />
                  : <polyline points="15 6 9 12 15 18" />}
              </svg>
            </button>
          )}
          <button
            type="button"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => setMaximized((value) => !value)}
            title={t(maximized ? "chat.floatingRestore" : "chat.floatingMaximize")}
            aria-label={t(maximized ? "chat.floatingRestore" : "chat.floatingMaximize")}
            aria-pressed={maximized}
            style={headerButtonStyle}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d={maximized
                ? "M9 3v6H3m12-6v6h6M9 21v-6H3m12 6v-6h6M3 3l6 6m12-6-6 6M3 21l6-6m12 6-6-6"
                : "M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5M3 3l6 6m12-6-6 6M3 21l6-6m12 6-6-6"} />
            </svg>
          </button>
          <button
            type="button"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={collapseToBall}
            title={t("chat.floatingCollapse")}
            aria-label={t("chat.floatingCollapse")}
            style={headerButtonStyle}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 12h14" />
            </svg>
          </button>
        </div>
      )}
      <div style={{ display: floating && collapsed ? "none" : "flex", flex: 1, flexDirection: "column", minHeight: 0, minWidth: 0, overflow: "hidden" }}>
        <FloatingSmallChatContext.Provider value={floatingSmall}>
          {children}
        </FloatingSmallChatContext.Provider>
      </div>
      {ballLayer}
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
