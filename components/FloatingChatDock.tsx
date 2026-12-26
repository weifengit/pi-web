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
const BALL_MENU_WIDTH = 152;
const BALL_MENU_GAP = 8;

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
  /** A press on the collapsed ball: below a small move it is a click that opens its options. */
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
 * The ball stays visible in the centered chat too: hovering it (or focusing it)
 * opens the actions for the current view — Close ball + Project preview in the
 * center chat, Close ball + Main / Small / Large chat over a preview.
 * The chat itself is never mounted twice: collapsing hides it rather than
 * unmounting, so scroll position and the running turn stay put.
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
  const [ballMenuOpen, setBallMenuOpen] = useState(false);
  // Closing the ball hides it until the next main-chat / preview switch.
  const [ballDismissed, setBallDismissed] = useState(false);
  const closeMenuTimerRef = useRef<number | undefined>(undefined);

  const clearMenuCloseTimer = () => {
    if (closeMenuTimerRef.current === undefined) return;
    window.clearTimeout(closeMenuTimerRef.current);
    closeMenuTimerRef.current = undefined;
  };

  const closeBallMenu = () => {
    clearMenuCloseTimer();
    setBallMenuOpen(false);
  };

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

  useEffect(() => () => {
    if (closeMenuTimerRef.current !== undefined) window.clearTimeout(closeMenuTimerRef.current);
  }, []);

  // A main-chat / preview switch brings a dismissed ball back.
  useEffect(() => {
    setBallDismissed(false);
    setBallMenuOpen(false);
    if (closeMenuTimerRef.current !== undefined) {
      window.clearTimeout(closeMenuTimerRef.current);
      closeMenuTimerRef.current = undefined;
    }
  }, [floating]);

  // An outside pointer press closes the touch-opened menu too.
  useEffect(() => {
    if (!ballMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const layer = ballLayerRef.current;
      if (layer && event.composedPath().includes(layer)) return;
      setBallMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [ballMenuOpen]);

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
    closeBallMenu();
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
    setBallMenuOpen(false);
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
    setBallMenuOpen(false);
  }, [floating, collapseToBall]);

  const endDrag = (activateBall: boolean) => {
    const drag = dragRef.current;
    dragRef.current = null;
    setDragging(false);
    if (!drag) return;
    if (activateBall && drag.ball && !drag.moved) {
      if (lastBallPointerTypeRef.current === "touch") {
        setBallMenuOpen((open) => !open);
      } else {
        clearMenuCloseTimer();
        setBallMenuOpen(true);
      }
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
      if (drag.ball) closeBallMenu();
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
  const menuItemStyle: CSSProperties = {
    display: "flex",
    alignItems: "center",
    gap: 8,
    width: "100%",
    padding: "8px 10px",
    border: "none",
    borderRadius: 6,
    background: "transparent",
    color: "var(--text)",
    cursor: "pointer",
    fontSize: 12.5,
    textAlign: "left",
    whiteSpace: "nowrap",
  };
  const menuOpenRight = ballX - BALL_MENU_GAP - BALL_MENU_WIDTH < EDGE
    && ballX + BALL_SIZE + BALL_MENU_GAP + BALL_MENU_WIDTH <= viewportWidth - EDGE;
  const menuRawLeft = menuOpenRight
    ? ballX + BALL_SIZE + BALL_MENU_GAP
    : ballX - BALL_MENU_GAP - BALL_MENU_WIDTH;
  const menuLeft = Math.max(EDGE, Math.min(menuRawLeft, Math.max(EDGE, viewportWidth - EDGE - BALL_MENU_WIDTH)));
  const menuOpenUp = ballY > viewportHeight / 2;
  const menuStyle: CSSProperties = {
    position: "fixed",
    zIndex: 320,
    left: menuLeft,
    width: Math.min(BALL_MENU_WIDTH, Math.max(120, viewportWidth - EDGE * 2)),
    ...(menuOpenUp
      ? { bottom: Math.max(EDGE, viewportHeight - (ballY + BALL_SIZE)), maxHeight: Math.max(120, ballY + BALL_SIZE - EDGE) }
      : { top: Math.max(EDGE, ballY), maxHeight: Math.max(120, viewportHeight - ballY - EDGE) }),
    display: "flex",
    flexDirection: "column",
    gap: 2,
    padding: 4,
    overflowY: "auto",
    border: "1px solid var(--border)",
    borderRadius: 10,
    background: "var(--bg-panel)",
    boxShadow: "0 10px 28px rgba(0, 0, 0, 0.22)",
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
    ...(!ballVisible ? { pointerEvents: "none" } : {}),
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
    closeBallMenu();
    setBallDismissed(true);
  };

  const menuItems: Array<{
    key: string;
    label: string;
    icon: ReactNode;
    onClick: () => void;
    returnToCenter?: boolean;
  }> = [
    {
      key: "close",
      label: t("chat.floatingCloseBall"),
      icon: (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      ),
      onClick: dismissBall,
    },
    ...(floating ? [
      ...(onReturnToCenter ? [{
        key: "main",
        label: t("chat.floatingMainChat"),
        returnToCenter: true,
        icon: (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="5" width="18" height="14" rx="2" />
            <path d="M8 12H3M16 12h5" />
            <polyline points="10 9 7 12 10 15" />
            <polyline points="14 9 17 12 14 15" />
          </svg>
        ),
        onClick: () => {
          closeBallMenu();
          onReturnToCenter();
        },
      }] : []),
      {
        key: "small",
        label: t("chat.floatingSmallChat"),
        icon: (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
          </svg>
        ),
        onClick: () => {
          closeBallMenu();
          expandFromBall();
        },
      },
      {
        key: "large",
        label: t("chat.floatingLargeChat"),
        icon: (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5M3 3l6 6m12-6-6 6M3 21l6-6m12 6-6-6" />
          </svg>
        ),
        onClick: () => {
          closeBallMenu();
          expandLargeFromBall();
        },
      },
    ] : onOpenPreview ? [{
      key: "preview",
      label: t("chat.floatingProjectPreview"),
      icon: (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="M10 9.5 15 12l-5 2.5z" fill="currentColor" stroke="none" />
        </svg>
      ),
      onClick: () => {
        closeBallMenu();
        onOpenPreview();
      },
    }] : []),
  ];

  const ballLayer = ballVisible ? (
    <div
      ref={ballLayerRef}
      data-floating-chat-ball-layer="true"
      data-floating-chat-menu-open={ballMenuOpen ? "true" : undefined}
      style={{
        position: floating ? "relative" : "fixed",
        ...(floating ? {} : { left: ballX, top: ballY, zIndex: 300 }),
        width: BALL_SIZE,
        height: BALL_SIZE,
        touchAction: "none",
      }}
      onPointerEnter={(event) => {
        if (event.pointerType !== "mouse") return;
        clearMenuCloseTimer();
        setBallMenuOpen(true);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType !== "mouse") return;
        clearMenuCloseTimer();
        closeMenuTimerRef.current = window.setTimeout(() => {
          closeMenuTimerRef.current = undefined;
          setBallMenuOpen(false);
        }, 160);
      }}
      onFocusCapture={(event) => {
        const target = event.target as HTMLElement;
        // Keyboard focus opens the menu; a mouse/touch press focuses the button
        // too and must not leave a hover menu stuck open on touch.
        if (target.matches?.(":focus-visible")) {
          clearMenuCloseTimer();
          setBallMenuOpen(true);
        }
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setBallMenuOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !ballMenuOpen) return;
        event.preventDefault();
        event.stopPropagation();
        closeBallMenu();
      }}
    >
      <button
        type="button"
        data-floating-chat-ball="true"
        onPointerDown={handleBallPointerDown}
        onPointerMove={handleDragMove}
        onPointerUp={handleDragEnd}
        onPointerCancel={handleDragCancel}
        onClick={(event) => {
          // Keyboard activation has no pointerup: open the menu directly.
          if (event.detail === 0) setBallMenuOpen(true);
        }}
        title={t("chat.floatingBallMenu")}
        aria-label={t("chat.floatingBallMenu")}
        aria-haspopup="menu"
        aria-expanded={ballMenuOpen}
        style={{ ...ballButtonStyle, position: "relative" }}
      >
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        </svg>
        {running && (
          <span aria-hidden="true" style={{ position: "absolute", top: 5, right: 5, width: 9, height: 9, borderRadius: "50%", background: "var(--accent)", border: "2px solid var(--bg-panel)" }} />
        )}
      </button>
      {ballMenuOpen && (
        <div
          data-floating-chat-menu="true"
          role="menu"
          aria-label={t("chat.floatingBallMenu")}
          className={menuOpenUp ? "motion-open-up" : "motion-open-down"}
          style={menuStyle}
          onPointerEnter={(event) => {
            if (event.pointerType === "mouse") clearMenuCloseTimer();
          }}
        >
          {menuItems.map((item) => (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              data-floating-chat-action={item.key}
              data-floating-chat-return={item.returnToCenter ? "true" : undefined}
              onClick={item.onClick}
              title={item.label}
              aria-label={item.label}
              style={menuItemStyle}
              onMouseEnter={(event) => { event.currentTarget.style.background = "var(--bg-hover)"; }}
              onMouseLeave={(event) => { event.currentTarget.style.background = "transparent"; }}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      )}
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
      {floating && collapsed && ballLayer}
    </div>
    {!floating && ballLayer && typeof document !== "undefined"
      ? createPortal(ballLayer, document.body)
      : null}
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
