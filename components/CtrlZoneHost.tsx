"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ctrlZoneFloatFrameUrl, ctrlZonePipHostScriptUrl } from "@/lib/ctrlzone-preview-url";
import {
  clampFloatPosition,
  collapsedFloatLayout,
  CTRLZONE_FLOAT_POS_KEY,
  CTRLZONE_SOURCE_KEY,
  defaultFloatPosition,
  expandedFloatLayout,
  FLOAT_PANEL_DEFAULT_HEIGHT,
  rememberCtrlZoneSource,
  restoreFloatPosition,
  serializeFloatPosition,
  type FloatFrameLayout,
  type FloatPosition,
} from "./ctrlzone-music-float-state";

interface Props {
  /** Live preview-tab addresses; one starting with `/api/intel/web` identifies Ctrl-Zone's console. */
  previewUrls: string[];
}

interface FloatFrameMessage {
  __ctrlZoneFloatFrame?: string;
  visible?: boolean;
  panelH?: number;
  dx?: number;
  dy?: number;
}

interface PipHostApi {
  mount(options?: { sourceOrigin?: string }): void;
}

const FLOAT_Z_INDEX = 350;

/**
 * Pi Web's top-level page is the host for two Ctrl-Zone surfaces that must survive
 * the project-preview tab being collapsed or closed:
 *
 * - the floating music ball, in a same-origin-to-Ctrl-Zone transparent iframe. Its
 *   iframe is only as big as the ball (plus shadow padding) while collapsed and
 *   grows around the 268px panel when it opens, so it never blocks Pi Web's UI.
 * - the video PiP proxy script, which opens a Document Picture-in-Picture window
 *   directly from a console click (cross-origin clicks still carry user activation
 *   into this top-level message handler), so no temporary `about:blank` popup row.
 *
 * The preview iframe gets `?piwebHost=1` so its own fallback does not mount a second
 * copy of either surface.
 */
export function CtrlZoneHost({ previewUrls }: Props) {
  const previewKey = previewUrls.join("\n");
  const [sourceUrl, setSourceUrl] = useState<string | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [position, setPosition] = useState<FloatPosition | null>(null);
  const positionRef = useRef<FloatPosition | null>(null);
  const [visible, setVisible] = useState(false);
  const [expanded, setExpanded] = useState<{ panelHeight: number } | null>(null);
  const [frameLoaded, setFrameLoaded] = useState(false);
  const [frameSwapping, setFrameSwapping] = useState(false);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const dragOriginRef = useRef<FloatPosition | null>(null);
  const expandedRef = useRef<{ panelHeight: number } | null>(null);
  const collapseTimerRef = useRef<number | null>(null);
  const swapTimerRef = useRef<number | null>(null);

  const setExpandedState = useCallback((next: { panelHeight: number } | null) => {
    expandedRef.current = next;
    setExpanded(next);
  }, []);

  const clearCollapseTimer = useCallback(() => {
    if (collapseTimerRef.current !== null) {
      window.clearTimeout(collapseTimerRef.current);
      collapseTimerRef.current = null;
    }
  }, []);

  const clearSwapTimer = useCallback(() => {
    if (swapTimerRef.current !== null) {
      window.clearTimeout(swapTimerRef.current);
      swapTimerRef.current = null;
    }
  }, []);

  /**
   * A geometry change moves the iframe's left/top while the ball stays at the same
   * screen spot (the child needs to move its own ball offset). Hide for the single
   * postMessage round trip so the ball never flashes at the wrong spot; the child's
   * `layout-applied` ack shows the frame at the new rect immediately.
   */
  const swapLayout = useCallback((apply: () => void) => {
    clearSwapTimer();
    setFrameSwapping(true);
    apply();
    swapTimerRef.current = window.setTimeout(() => {
      swapTimerRef.current = null;
      setFrameSwapping(false);
    }, 150);
  }, [clearSwapTimer]);

  useEffect(() => () => {
    clearCollapseTimer();
    clearSwapTimer();
  }, [clearCollapseTimer, clearSwapTimer]);

  const frameUrl = sourceUrl ? ctrlZoneFloatFrameUrl(sourceUrl) : null;
  const frameOrigin = useMemo(() => {
    if (!sourceUrl) return "";
    try {
      return new URL(sourceUrl).origin;
    } catch {
      return "";
    }
  }, [sourceUrl]);

  // Remember the last Ctrl-Zone preview address: closing the preview tab must not
  // remove the music ball (the ball iframe keeps its own saved track/queue).
  useEffect(() => {
    let saved: string | null = null;
    try {
      saved = window.localStorage.getItem(CTRLZONE_SOURCE_KEY);
    } catch { /* storage is optional */ }
    const urls = previewKey ? previewKey.split("\n") : [];
    const next = rememberCtrlZoneSource(saved, urls);
    if (next && next !== saved) {
      try {
        window.localStorage.setItem(CTRLZONE_SOURCE_KEY, next);
      } catch { /* storage is optional */ }
    }
    setSourceUrl((current) => current === next ? current : next);
  }, [previewKey]);

  // Mount the video PiP proxy in this top-level page once Ctrl-Zone's origin is known.
  useEffect(() => {
    if (!sourceUrl) return;
    const scriptUrl = ctrlZonePipHostScriptUrl(sourceUrl);
    if (!scriptUrl) return;
    const origin = new URL(sourceUrl).origin;
    const mount = () => {
      const api = (window as unknown as { __CtrlZonePipHost?: PipHostApi }).__CtrlZonePipHost;
      api?.mount?.({ sourceOrigin: origin });
    };
    if ((window as unknown as { __CtrlZonePipHost?: PipHostApi }).__CtrlZonePipHost) {
      mount();
      return;
    }
    const existing = Array.from(document.querySelectorAll<HTMLScriptElement>("script[data-ctrlzone-pip-host]"))
      .find((script) => script.dataset.ctrlzonePipHost === origin);
    if (existing) {
      existing.addEventListener("load", mount);
      return () => existing.removeEventListener("load", mount);
    }
    const script = document.createElement("script");
    script.src = scriptUrl;
    script.async = true;
    script.dataset.ctrlzonePipHost = origin;
    script.addEventListener("load", mount);
    document.head.appendChild(script);
    return () => script.removeEventListener("load", mount);
  }, [sourceUrl]);

  useEffect(() => {
    const update = () => {
      const width = window.innerWidth;
      const height = window.innerHeight;
      setViewport((current) => current.width === width && current.height === height ? current : { width, height });
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  useEffect(() => {
    if (viewport.width <= 0) return;
    let saved: FloatPosition | null = null;
    try {
      saved = restoreFloatPosition(window.localStorage.getItem(CTRLZONE_FLOAT_POS_KEY));
    } catch { /* storage is optional */ }
    const base = positionRef.current ?? saved ?? defaultFloatPosition(viewport);
    const next = clampFloatPosition(base, viewport);
    if (!positionRef.current || next.x !== positionRef.current.x || next.y !== positionRef.current.y) {
      positionRef.current = next;
      setPosition(next);
    }
  }, [viewport]);

  useEffect(() => {
    clearCollapseTimer();
    clearSwapTimer();
    setFrameSwapping(false);
    setVisible(false);
    setExpandedState(null);
    dragOriginRef.current = null;
    setFrameLoaded(false);
  }, [frameUrl, clearCollapseTimer, clearSwapTimer, setExpandedState]);

  const rememberPosition = useCallback((next: FloatPosition) => {
    positionRef.current = next;
    setPosition(next);
  }, []);

  const savePosition = useCallback(() => {
    const current = positionRef.current;
    if (!current) return;
    try {
      window.localStorage.setItem(CTRLZONE_FLOAT_POS_KEY, serializeFloatPosition(current));
    } catch { /* storage is optional */ }
  }, []);

  const layout: FloatFrameLayout | null = useMemo(() => {
    if (!position || !frameUrl || viewport.width <= 0) return null;
    return expanded
      ? expandedFloatLayout(position, viewport, expanded.panelHeight)
      : collapsedFloatLayout(position);
  }, [position, frameUrl, viewport, expanded]);

  const postLayout = useCallback(() => {
    const win = frameRef.current?.contentWindow;
    if (!win || !layout || !frameOrigin) return;
    win.postMessage({
      __ctrlZoneFloatHost: "layout",
      layout: {
        w: layout.width,
        h: layout.height,
        bx: layout.bx,
        by: layout.by,
        side: layout.side,
        valign: layout.valign,
        open: layout.open,
      },
    }, frameOrigin);
  }, [layout, frameOrigin]);

  useEffect(() => {
    if (frameLoaded) postLayout();
  }, [frameLoaded, postLayout]);

  useEffect(() => {
    if (!frameOrigin) return;
    const onMessage = (event: MessageEvent) => {
      const frameWindow = frameRef.current?.contentWindow;
      if (!frameWindow || event.source !== frameWindow) return;
      if (event.origin !== frameOrigin) return;
      const data = event.data as FloatFrameMessage | null;
      if (!data || typeof data !== "object" || data.__ctrlZoneFloatFrame === undefined) return;
      const kind = data.__ctrlZoneFloatFrame;
      if (kind === "layout-applied") {
        clearSwapTimer();
        setFrameSwapping(false);
        return;
      }
      if (kind === "visibility") {
        const nextVisible = data.visible === true;
        setVisible(nextVisible);
        if (!nextVisible) {
          clearCollapseTimer();
          clearSwapTimer();
          setFrameSwapping(false);
          setExpandedState(null);
          dragOriginRef.current = null;
        }
        return;
      }
      if (kind === "expand") {
        clearCollapseTimer();
        const panelHeight = Number(data.panelH);
        const next = { panelHeight: panelHeight > 0 ? panelHeight : FLOAT_PANEL_DEFAULT_HEIGHT };
        if (expandedRef.current) {
          // Re-hovered during the close fade: geometry has not changed yet.
          setExpandedState(next);
        } else {
          swapLayout(() => setExpandedState(next));
        }
        return;
      }
      if (kind === "collapse") {
        if (!expandedRef.current) return;
        clearCollapseTimer();
        // Let the child's 180ms panel fade finish inside the still-expanded frame
        // first; shrinking the iframe earlier clips the panel and looks like a jump.
        collapseTimerRef.current = window.setTimeout(() => {
          collapseTimerRef.current = null;
          swapLayout(() => setExpandedState(null));
        }, 190);
        return;
      }
      if (kind === "drag-start") {
        clearCollapseTimer();
        clearSwapTimer();
        setFrameSwapping(false);
        setExpandedState(null);
        dragOriginRef.current = positionRef.current;
        return;
      }
      if (kind === "drag-move") {
        const origin = dragOriginRef.current ?? positionRef.current;
        if (!origin) return;
        const next = clampFloatPosition(
          { x: origin.x + (Number(data.dx) || 0), y: origin.y + (Number(data.dy) || 0) },
          { width: window.innerWidth, height: window.innerHeight },
        );
        rememberPosition(next);
        return;
      }
      if (kind === "drag-end") {
        dragOriginRef.current = null;
        savePosition();
        return;
      }
      if (kind === "nudge") {
        clearCollapseTimer();
        clearSwapTimer();
        setFrameSwapping(false);
        setExpandedState(null);
        const current = positionRef.current;
        if (!current) return;
        const next = clampFloatPosition(
          { x: current.x + (Number(data.dx) || 0), y: current.y + (Number(data.dy) || 0) },
          { width: window.innerWidth, height: window.innerHeight },
        );
        rememberPosition(next);
        savePosition();
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [frameOrigin, rememberPosition, savePosition, clearCollapseTimer, clearSwapTimer, setExpandedState, swapLayout]);

  // A pinned panel must close when the click lands outside the iframe; the iframe's
  // own document never sees parent-page clicks.
  useEffect(() => {
    if (!expanded || !frameOrigin) return;
    const onPointerDown = () => {
      frameRef.current?.contentWindow?.postMessage({ __ctrlZoneFloatHost: "dismiss" }, frameOrigin);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [expanded, frameOrigin]);

  if (!frameUrl || !layout) return null;

  const frameStyle: CSSProperties = {
    position: "fixed",
    left: layout.left,
    top: layout.top,
    width: layout.width,
    height: layout.height,
    border: "none",
    background: "transparent",
    overflow: "hidden",
    zIndex: FLOAT_Z_INDEX,
    visibility: frameSwapping ? "hidden" : "visible",
    pointerEvents: visible && !frameSwapping ? "auto" : "none",
    colorScheme: "normal",
  };

  return (
    <iframe
      ref={frameRef}
      src={frameUrl}
      title="Ctrl Zone 音乐悬浮球"
      allow="autoplay"
      onLoad={() => {
        setFrameLoaded(true);
        postLayout();
      }}
      style={frameStyle}
    />
  );
}
