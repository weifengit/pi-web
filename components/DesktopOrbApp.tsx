"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { ChatWindow } from "./ChatWindow";
import type { ChatInputHandle } from "./ChatInput";
import { FloatingSmallChatContext } from "./floating-chat-context";
import { clearDraft } from "@/lib/draft-store";
import { replayOutsidePress } from "@/lib/preview-popup-dismiss";
import { ORB_COLLAPSED_EVENT } from "@/lib/desktop-orb-events";
import type { SessionInfo } from "@/lib/types";
import { useI18n } from "@/hooks/useI18n";
import { useTheme } from "@/hooks/useTheme";
import { useFontPreferences } from "@/hooks/useFontPreferences";
import { useChatAppearance } from "@/hooks/useChatAppearance";
import { useViewportHeight } from "@/hooks/useViewportHeight";

const ORB_SESSION_KEY = "pi-web:desktop-orb-session";
const ORB_CWD_KEY = "pi-web:desktop-orb-cwd";
const REFRESH_RUNNING_MS = 2500;
const HOVER_EXPAND_DELAY_MS = 2000;
const AUTO_COLLAPSE_DELAY_MS = 2000;
const DRAG_THRESHOLD = 4;

interface BridgeState {
  expanded: boolean;
  pinned: boolean;
  large: boolean;
  platform?: string;
}

interface DesktopOrbBridge {
  platform: string;
  getState(): Promise<BridgeState | null>;
  hover(active: boolean): Promise<BridgeState | null>;
  pin(pinned: boolean): Promise<BridgeState | null>;
  collapse(): Promise<BridgeState | null>;
  setLarge(large: boolean): Promise<BridgeState | null>;
  dragPress(): void;
  dragMove(): void;
  dragEnd(): Promise<BridgeState | null>;
  openMenu(labels: { open?: string; newChat?: string; collapse?: string; quit?: string }): void;
  openExternal(url: string): void;
  setHidden(hidden: boolean): Promise<void> | void;
  onState(callback: (state: BridgeState | null) => void): () => void;
  onCommand(callback: (command: string) => void): () => void;
}

declare global {
  interface Window {
    piWebDesktopOrb?: DesktopOrbBridge;
  }
}

interface NewDraft {
  id: string;
  cwd: string;
  key: string;
}

interface DragGesture {
  pointerId: number;
  startX: number;
  startY: number;
  moved: boolean;
}

function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage is optional.
  }
}

function isTopLevelSession(session: SessionInfo): boolean {
  return session.relation?.kind !== "subagent" && session.relation?.kind !== "side";
}

function folderName(cwd: string | undefined): string {
  if (!cwd) return "";
  const parts = cwd.split(/[\\/]+/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : cwd;
}

function sessionTitle(session: SessionInfo, untitled: string): string {
  const named = session.name?.trim();
  if (named) return named;
  const first = session.firstMessage?.trim();
  if (first) return first.split(/\r?\n/)[0];
  return folderName(session.cwd) || untitled;
}

async function validateOrbCwd(candidate: string | null | undefined): Promise<string | null> {
  const cwd = candidate?.trim();
  if (!cwd) return null;
  try {
    const response = await fetch("/api/cwd/validate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd }),
    });
    if (!response.ok) return null;
    const data = await response.json() as { cwd?: string };
    return data.cwd?.trim() || null;
  } catch {
    return null;
  }
}

async function defaultOrbCwd(): Promise<string | null> {
  try {
    const response = await fetch("/api/default-cwd", { method: "POST" });
    if (!response.ok) return null;
    const data = await response.json() as { cwd?: string };
    return await validateOrbCwd(data.cwd);
  } catch {
    return null;
  }
}

const ORB_CSS = `
html, body { background: transparent !important; }
body { overflow: hidden !important; }
body[data-orb-collapsed="true"] > :not([data-desktop-orb-root]):not(.orb-tooltip-layer) { display: none !important; }
body[data-orb-collapsed="true"] .composer-stats-popover { display: none !important; }
[data-desktop-orb-root] {
  position: fixed; inset: 0; box-sizing: border-box;
  color: var(--text); font-family: var(--font-ui); font-weight: var(--font-ui-weight);
}
[data-desktop-orb-root][data-orb-expanded="false"] { display: flex; align-items: center; justify-content: center; }
.orb-ball {
  appearance: none; -webkit-appearance: none;
  width: 48px; height: 48px; padding: 0; box-sizing: border-box;
  display: grid; place-items: center; position: relative;
  border-radius: 50%; border: 1px solid var(--border);
  background: var(--bg-panel); color: var(--text);
  box-shadow: none;
  cursor: grab; touch-action: none; user-select: none;
}
.orb-ball:hover { background: var(--bg-hover); }
.orb-ball:active { cursor: grabbing; }
.orb-ball:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.orb-running-dot {
  position: absolute; top: 5px; right: 5px; width: 9px; height: 9px;
  border-radius: 50%; background: var(--accent); border: 2px solid var(--bg-panel);
}
.orb-panel {
  position: absolute; inset: 12px; box-sizing: border-box;
  display: flex; flex-direction: column; overflow: hidden;
  background: var(--bg); border: 1px solid var(--border); border-radius: 16px;
  box-shadow: none;
}
.orb-header {
  flex-shrink: 0; display: flex; align-items: center; gap: 4px;
  height: 42px; padding: 0 8px; box-sizing: border-box;
  background: var(--bg-panel); border-bottom: 1px solid var(--border);
  cursor: grab; user-select: none; touch-action: none;
}
.orb-header:active { cursor: grabbing; }
.orb-brand { flex-shrink: 0; display: grid; place-items: center; width: 24px; height: 24px; color: var(--accent); }
.orb-title {
  flex: 1; min-width: 0; padding: 0 4px;
  font-size: 12px; color: var(--text-muted);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.orb-icon-button {
  appearance: none; -webkit-appearance: none; flex-shrink: 0;
  display: grid; place-items: center; width: 26px; height: 26px; padding: 0;
  border: none; border-radius: 6px; background: transparent;
  color: var(--text-muted); cursor: pointer;
}
.orb-icon-button:hover { background: var(--bg-hover); color: var(--text); }
.orb-icon-button[aria-pressed="true"] { background: var(--bg-hover); color: var(--accent); }
.orb-icon-button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.orb-chat { flex: 1; min-height: 0; min-width: 0; display: flex; flex-direction: column; overflow: hidden; }
.orb-history { position: absolute; inset: 0; z-index: 10; display: flex; flex-direction: column; background: var(--bg); }
.orb-history-header {
  flex-shrink: 0; display: flex; align-items: center; gap: 6px; height: 40px;
  padding: 0 8px; box-sizing: border-box;
  background: var(--bg-panel); border-bottom: 1px solid var(--border);
}
.orb-history-title { flex: 1; min-width: 0; font-size: 12px; font-weight: 600; }
.orb-history-list { flex: 1; overflow-y: auto; padding: 6px; display: flex; flex-direction: column; gap: 4px; }
.orb-history-row {
  appearance: none; -webkit-appearance: none; width: 100%; box-sizing: border-box;
  display: flex; flex-direction: column; gap: 2px; text-align: left;
  padding: 8px 10px; border: 1px solid transparent; border-radius: 8px;
  background: transparent; color: var(--text); cursor: pointer;
}
.orb-history-row:hover { background: var(--bg-hover); }
.orb-history-row[data-selected="true"] { background: var(--bg-selected); border-color: var(--border); }
.orb-history-name { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 12px; font-weight: 600; }
.orb-history-name > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.orb-history-meta { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 11px; color: var(--text-dim); }
.orb-history-meta > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.orb-history-empty { padding: 24px 12px; text-align: center; font-size: 12px; color: var(--text-dim); }
.orb-history-running { flex-shrink: 0; width: 7px; height: 7px; border-radius: 50%; background: var(--accent); }
.orb-tooltip-layer {
  position: fixed; z-index: 60; box-sizing: border-box;
  max-width: min(220px, calc(100vw - 16px));
  padding: 4px 8px; border: 1px solid var(--border); border-radius: 6px;
  background: var(--bg-panel); color: var(--text);
  box-shadow: none;
  font-size: 11px; line-height: 1.35; white-space: normal; overflow-wrap: anywhere;
  transform: translateX(-50%); pointer-events: none;
}
`;

/**
 * The desktop orb window's page: the same chat UI as the in-page floating
 * chat, rendered inside a transparent always-on-top Electron window. Collapsed
 * it is just the ball (72×72 window); hovering asks the helper to expand into
 * the chat panel anchored at the ball, and leaving collapses it unless pinned.
 */
export function DesktopOrbApp() {
  const { t } = useI18n();
  useTheme();
  useFontPreferences();
  useChatAppearance();
  useViewportHeight();

  const [api, setApi] = useState<DesktopOrbBridge | null>(null);
  const [orb, setOrb] = useState<BridgeState>({ expanded: false, pinned: false, large: false });
  const orbRef = useRef(orb);
  orbRef.current = orb;

  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const sessionsRef = useRef<SessionInfo[]>([]);
  const setSessionList = useCallback((list: SessionInfo[]) => {
    sessionsRef.current = list;
    setSessions(list);
  }, []);
  const [runningIds, setRunningIds] = useState<Set<string>>(() => new Set());
  const [selected, setSelected] = useState<SessionInfo | null>(null);
  const selectedRef = useRef<SessionInfo | null>(null);
  selectedRef.current = selected;
  const [newDraft, setNewDraft] = useState<NewDraft | null>(null);
  const newDraftRef = useRef<NewDraft | null>(null);
  const [sessionKey, setSessionKey] = useState(0);
  const [view, setView] = useState<"chat" | "history">("chat");
  const [dragging, setDragging] = useState(false);
  const draggingRef = useRef(false);
  const chatInputRef = useRef<ChatInputHandle | null>(null);
  const initialisedRef = useRef(false);
  const hoverTimerRef = useRef<number | null>(null);
  const collapseTimerRef = useRef<number | null>(null);
  const dragRef = useRef<DragGesture | null>(null);
  const suppressClickRef = useRef(false);
  const newChatRequestRef = useRef(0);
  const pendingInputFocusRef = useRef(false);
  const wasExpandedRef = useRef(false);

  useEffect(() => {
    const bridge = typeof window !== "undefined" ? window.piWebDesktopOrb : undefined;
    if (!bridge) {
      // Opened in a browser for debugging: show the panel without native chrome.
      setOrb({ expanded: true, pinned: true, large: false });
      return;
    }
    setApi(bridge);
    const apply = (next: BridgeState | null) => {
      if (next) setOrb(next);
    };
    let cancelled = false;
    void bridge.getState().then((next) => {
      if (!cancelled) apply(next);
    }).catch(() => {});
    const offState = bridge.onState(apply);
    return () => {
      cancelled = true;
      offState?.();
    };
  }, []);

  useEffect(() => {
    if (!api) return;
    let hidden = false;
    let cancelled = false;
    const sync = async () => {
      try {
        const response = await fetch("/api/desktop-orb", { cache: "no-store" });
        if (!response.ok || cancelled) return;
        const data = await response.json() as { webActive?: boolean };
        const next = data.webActive === true;
        if (next === hidden) return;
        hidden = next;
        await api.setHidden(next);
      } catch {
        // Presence is best-effort; keep the orb visible when the status is unreachable.
      }
    };
    void sync();
    const timer = window.setInterval(() => { void sync(); }, 800);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [api]);

  // Native title tooltips are drawn by the OS and clipped by the small orb
  // window; show each title as an in-window tooltip instead (the attribute is
  // removed while hovered so the native one never appears).
  useEffect(() => {
    const root = document.querySelector<HTMLElement>("[data-desktop-orb-root]");
    if (!root) return;
    const layer = document.createElement("div");
    layer.className = "orb-tooltip-layer";
    layer.setAttribute("role", "tooltip");
    layer.style.display = "none";
    document.body.appendChild(layer);
    let active: { element: HTMLElement; title: string } | null = null;

    const clear = () => {
      if (!active) return;
      const { element, title } = active;
      active = null;
      layer.style.display = "none";
      layer.textContent = "";
      if (element.isConnected && !element.hasAttribute("title")) element.setAttribute("title", title);
    };

    const show = (target: EventTarget | null) => {
      const element = target instanceof Element ? target.closest<HTMLElement>("[title]") : null;
      if (!element || element === active?.element) return;
      const title = element.getAttribute("title")?.trim();
      clear();
      if (!title) return;
      element.removeAttribute("title");
      active = { element, title };
      const rect = element.getBoundingClientRect();
      const center = Math.min(Math.max(rect.left + rect.width / 2, 110), window.innerWidth - 110);
      layer.textContent = title;
      layer.style.left = `${center}px`;
      if (rect.bottom + 64 <= window.innerHeight) {
        layer.style.top = `${rect.bottom + 6}px`;
        layer.style.bottom = "";
      } else {
        layer.style.top = "";
        layer.style.bottom = `${window.innerHeight - rect.top + 6}px`;
      }
      layer.style.display = "block";
    };

    const onOver = (event: Event) => show(event.target);
    const onOut = (event: Event) => {
      if (!active) return;
      const related = (event as PointerEvent).relatedTarget as Node | null;
      if (related && active.element.contains(related)) return;
      clear();
    };
    const onBlur = () => clear();
    const onDown = () => clear();
    root.addEventListener("pointerover", onOver, true);
    root.addEventListener("pointerout", onOut, true);
    root.addEventListener("focusin", onOver, true);
    root.addEventListener("focusout", onOut, true);
    root.addEventListener("pointerdown", onDown, true);
    window.addEventListener("blur", onBlur);
    return () => {
      root.removeEventListener("pointerover", onOver, true);
      root.removeEventListener("pointerout", onOut, true);
      root.removeEventListener("focusin", onOver, true);
      root.removeEventListener("focusout", onOut, true);
      root.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("blur", onBlur);
      clear();
      layer.remove();
    };
  }, []);

  const refreshRunning = useCallback(async () => {
    try {
      const response = await fetch("/api/agent/running", { cache: "no-store" });
      if (!response.ok) return;
      const data = await response.json() as { runningSessionIds?: string[] };
      setRunningIds(new Set(data.runningSessionIds ?? []));
    } catch {
      // Keep the last known running state.
    }
  }, []);

  const refreshSessions = useCallback(async () => {
    try {
      const response = await fetch("/api/sessions?summary=1", { cache: "no-store" });
      if (!response.ok) return;
      const data = await response.json() as { sessions?: SessionInfo[] };
      setSessionList((data.sessions ?? []).filter(isTopLevelSession));
    } catch {
      // Keep the last known conversation list.
    }
  }, [setSessionList]);

  const rememberSession = (sessionId: string) => writeStored(ORB_SESSION_KEY, sessionId);

  const startNewChat = useCallback(async () => {
    const request = ++newChatRequestRef.current;
    const previous = newDraftRef.current;
    if (previous) clearDraft(previous.key);
    const prior = selectedRef.current;
    let cwd = await validateOrbCwd(prior?.cwd);
    if (!cwd) cwd = await validateOrbCwd(readStored(ORB_CWD_KEY));
    if (!cwd) {
      const recent = [...sessionsRef.current]
        .sort((left, right) => Date.parse(right.modified) - Date.parse(left.modified))
        .find((session) => session.cwd)?.cwd;
      cwd = await validateOrbCwd(recent);
    }
    if (!cwd) cwd = await defaultOrbCwd();
    if (request !== newChatRequestRef.current) return;
    cwd = cwd || "/";
    writeStored(ORB_CWD_KEY, cwd);
    const id = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    const draft: NewDraft = { id, cwd, key: `new:${id}:${cwd}` };
    newDraftRef.current = draft;
    setNewDraft(draft);
    selectedRef.current = null;
    setSelected(null);
    setSessionKey((key) => key + 1);
    setView("chat");
  }, []);

  const selectSession = useCallback((session: SessionInfo) => {
    setNewDraft(null);
    newDraftRef.current = null;
    selectedRef.current = session;
    setSelected(session);
    setSessionKey((key) => key + 1);
    rememberSession(session.id);
    if (session.cwd) writeStored(ORB_CWD_KEY, session.cwd);
    setView("chat");
  }, []);

  useEffect(() => {
    const bridge = api;
    if (!bridge) return;
    const offCommand = bridge.onCommand((command) => {
      if (command === "new") void startNewChat();
    });
    return () => offCommand?.();
  }, [api, startNewChat]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [sessionsResponse, runningResponse] = await Promise.all([
          fetch("/api/sessions?summary=1", { cache: "no-store" }),
          fetch("/api/agent/running", { cache: "no-store" }),
        ]);
        if (cancelled) return;
        const sessionsData = sessionsResponse.ok
          ? await sessionsResponse.json() as { sessions?: SessionInfo[] }
          : null;
        const runningData = runningResponse.ok
          ? await runningResponse.json() as { runningSessionIds?: string[] }
          : null;
        const list = (sessionsData?.sessions ?? []).filter(isTopLevelSession);
        setSessionList(list);
        setRunningIds(new Set(runningData?.runningSessionIds ?? []));
        if (!initialisedRef.current) {
          initialisedRef.current = true;
          const remembered = readStored(ORB_SESSION_KEY);
          const chosen = remembered ? list.find((session) => session.id === remembered) ?? null : null;
          // Start with the orb's own remembered conversation, else a fresh composer:
          // a collapsed orb should not open a runtime lease on someone's latest session.
          if (chosen) selectSession(chosen);
          else void startNewChat();
        }
      } catch {
        if (!cancelled && !initialisedRef.current) {
          initialisedRef.current = true;
          void startNewChat();
        }
      }
    })();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refreshRunning();
    }, REFRESH_RUNNING_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [refreshRunning, selectSession, setSessionList, startNewChat]);

  useEffect(() => () => {
    if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
    if (collapseTimerRef.current !== null) window.clearTimeout(collapseTimerRef.current);
  }, []);

  // Portaled overlays (the mobile usage popover, menus) are body children, so
  // hiding the panel alone leaves them visible in the 72px ball window. Mark
  // the body collapsed (CSS hides them at once) and replay an outside press so
  // their own dismiss handlers close them.
  useLayoutEffect(() => {
    document.body.dataset.orbCollapsed = orb.expanded ? "false" : "true";
    if (!orb.expanded) {
      replayOutsidePress(document);
      document.dispatchEvent(new Event(ORB_COLLAPSED_EVENT));
    }
    return () => {
      delete document.body.dataset.orbCollapsed;
    };
  }, [orb.expanded]);

  // Expanding the orb is an activation: put the caret in the composer as soon
  // as the chat is ready, so the user can type without clicking the input.
  useEffect(() => {
    if (orb.expanded && !wasExpandedRef.current) pendingInputFocusRef.current = true;
    if (!orb.expanded) pendingInputFocusRef.current = false;
    wasExpandedRef.current = orb.expanded;
  }, [orb.expanded]);

  useEffect(() => {
    if (!orb.expanded || !pendingInputFocusRef.current || (!selected && !newDraft)) return;
    pendingInputFocusRef.current = false;
    const timer = window.setTimeout(() => {
      chatInputRef.current?.focus();
    }, 120);
    return () => window.clearTimeout(timer);
  }, [orb.expanded, selected, newDraft]);

  const applyState = useCallback((next: BridgeState | null) => {
    if (next) setOrb(next);
  }, []);

  const handleSessionCreated = useCallback((session: SessionInfo, sourceDraftKey: string) => {
    const draft = newDraftRef.current;
    if (!draft || draft.key !== sourceDraftKey) return;
    newDraftRef.current = null;
    setNewDraft(null);
    selectedRef.current = session;
    setSelected(session);
    rememberSession(session.id);
    if (session.cwd) writeStored(ORB_CWD_KEY, session.cwd);
    setSessionList([session, ...sessionsRef.current.filter((row) => row.id !== session.id)]);
    void refreshSessions();
    void refreshRunning();
  }, [refreshRunning, refreshSessions, setSessionList]);

  const handleAgentEnd = useCallback(() => {
    void refreshSessions();
    void refreshRunning();
  }, [refreshRunning, refreshSessions]);

  const handleSessionEnded = useCallback(() => {
    void refreshRunning();
  }, [refreshRunning]);

  const clearHoverTimer = () => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  };

  const requestHover = (active: boolean) => {
    if (!api) return;
    void api.hover(active).then(applyState).catch(() => {});
  };

  const clearCollapseTimer = () => {
    if (collapseTimerRef.current !== null) {
      window.clearTimeout(collapseTimerRef.current);
      collapseTimerRef.current = null;
    }
  };

  // Leaving the orb collapses after 2s; the pointer is often already outside
  // after the window resizes (large -> small) or the user needs time to move
  // back in. `evenIfHovered` is for the large -> small toggle: its own 2s
  // countdown collapses even while the cursor still sits on the shrunken panel.
  const scheduleAutoCollapse = (options: { evenIfHovered?: boolean } = {}) => {
    clearCollapseTimer();
    collapseTimerRef.current = window.setTimeout(() => {
      collapseTimerRef.current = null;
      if (!api || !orbRef.current.expanded || orbRef.current.pinned || draggingRef.current) return;
      const root = document.querySelector<HTMLElement>("[data-desktop-orb-root]");
      if (!options.evenIfHovered && root?.matches(":hover")) return;
      requestHover(false);
    }, AUTO_COLLAPSE_DELAY_MS);
  };

  const onBallPointerEnter = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!api || event.pointerType !== "mouse") return;
    clearHoverTimer();
    clearCollapseTimer();
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null;
      if (!draggingRef.current) requestHover(true);
    }, HOVER_EXPAND_DELAY_MS);
  };

  const onBallPointerLeave = () => {
    if (!orbRef.current.expanded) clearHoverTimer();
  };

  const onRootPointerEnter = () => {
    clearCollapseTimer();
  };

  const onRootPointerLeave = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!api || event.pointerType !== "mouse") return;
    clearCollapseTimer();
    if (orbRef.current.expanded && !orbRef.current.pinned && !draggingRef.current) scheduleAutoCollapse();
  };

  const beginDrag = (event: ReactPointerEvent<HTMLElement>, fromBall = false) => {
    if (!api || event.button !== 0) return;
    const target = event.target as HTMLElement;
    // The header is a drag handle except its buttons; the ball itself is the
    // drag handle when it is a button.
    if (!fromBall && target.closest("button")) return;
    clearHoverTimer();
    api.dragPress();
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, moved: false };
    draggingRef.current = true;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is best-effort.
    }
  };

  const moveDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!api || !drag || drag.pointerId !== event.pointerId) return;
    if (!drag.moved) {
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < DRAG_THRESHOLD) return;
      drag.moved = true;
      setDragging(true);
    }
    api.dragMove();
  };

  const finishDrag = (pointerId: number) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== pointerId) return;
    dragRef.current = null;
    draggingRef.current = false;
    setDragging(false);
    if (drag.moved) {
      suppressClickRef.current = true;
      window.setTimeout(() => { suppressClickRef.current = false; }, 0);
    }
    if (api) void api.dragEnd().then(applyState).catch(() => {});
  };

  const finishDragRef = useRef(finishDrag);
  finishDragRef.current = finishDrag;
  useEffect(() => {
    const onUp = (event: PointerEvent) => finishDragRef.current(event.pointerId);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, []);

  const endDrag = (event: ReactPointerEvent<HTMLElement>) => {
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Already released.
    }
    finishDrag(event.pointerId);
  };

  const activateBall = () => {
    if (suppressClickRef.current) return;
    if (!api) return;
    if (!orb.expanded) void api.pin(true).then(applyState).catch(() => {});
    else void api.pin(!orb.pinned).then(applyState).catch(() => {});
  };

  const togglePin = () => {
    if (!api) return;
    clearCollapseTimer();
    void api.pin(!orb.pinned).then(applyState).catch(() => {});
  };

  const collapseOrb = () => {
    if (!api) return;
    clearCollapseTimer();
    void api.collapse().then(applyState).catch(() => {});
  };

  const toggleLarge = () => {
    if (!api) return;
    clearCollapseTimer();
    const nextLarge = !orb.large;
    void api.setLarge(nextLarge).then((next) => {
      applyState(next);
      // Restoring to the small panel collapses back to the ball after the same
      // 2s, even if the cursor is still on the shrunken panel.
      if (!nextLarge && next && !next.pinned) scheduleAutoCollapse({ evenIfHovered: true });
    }).catch(() => {});
  };

  const openMain = () => {
    if (!api || typeof window === "undefined") return;
    api.openExternal(`${window.location.origin}/`);
  };

  const openContextMenu = (event: ReactMouseEvent) => {
    if (!api) return;
    event.preventDefault();
    api.openMenu({
      open: t("desktopOrb.open"),
      newChat: t("desktopOrb.newChat"),
      collapse: t("desktopOrb.collapse"),
      quit: t("desktopOrb.quit"),
    });
  };

  const untitled = t("desktopOrb.untitled");
  const expanded = orb.expanded;
  const activeRunning = Boolean(selected && runningIds.has(selected.id));
  const orderedSessions = useMemo(() => (
    [...sessions].sort((left, right) => Date.parse(right.modified) - Date.parse(left.modified))
  ), [sessions]);
  const headerTitle = selected ? sessionTitle(selected, untitled) : t("desktopOrb.newChat");

  return (
    <div
      data-desktop-orb-root="true"
      data-orb-expanded={expanded ? "true" : "false"}
      onPointerEnter={onRootPointerEnter}
      onPointerLeave={onRootPointerLeave}
    >
      <style>{ORB_CSS}</style>
      {!expanded && (
        <button
          type="button"
          className="orb-ball"
          data-desktop-orb-ball="true"
          aria-label={t("desktopOrb.ball")}
          onPointerEnter={onBallPointerEnter}
          onPointerLeave={onBallPointerLeave}
          onPointerDown={(event) => beginDrag(event, true)}
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onClick={activateBall}
          onContextMenu={openContextMenu}
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
          </svg>
          {activeRunning && <span className="orb-running-dot" aria-hidden="true" />}
        </button>
      )}

      <div className="orb-panel" data-desktop-orb-panel="true" style={{ display: expanded ? "flex" : "none" }}>
        <div
          className="orb-header"
          data-desktop-orb-header="true"
          onPointerDown={beginDrag}
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onContextMenu={openContextMenu}
        >
          <span className="orb-brand" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
            </svg>
          </span>
          <span className="orb-title" title={headerTitle}>
            {dragging ? t("desktopOrb.moving") : headerTitle}
          </span>
          <button
            type="button"
            className="orb-icon-button"
            aria-label={t("desktopOrb.history")}
            title={t("desktopOrb.history")}
            aria-pressed={view === "history"}
            onClick={() => setView((current) => (current === "history" ? "chat" : "history"))}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
              <path d="M12 7v5l3 2" />
            </svg>
          </button>
          <button
            type="button"
            className="orb-icon-button"
            aria-label={t("desktopOrb.newChat")}
            title={t("desktopOrb.newChat")}
            onClick={() => void startNewChat()}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </button>
          <button
            type="button"
            className="orb-icon-button"
            aria-label={t(orb.pinned ? "desktopOrb.unpin" : "desktopOrb.pin")}
            title={t(orb.pinned ? "desktopOrb.unpin" : "desktopOrb.pin")}
            aria-pressed={orb.pinned}
            onClick={togglePin}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 17v5" />
              <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
            </svg>
          </button>
          <button
            type="button"
            className="orb-icon-button"
            aria-label={t(orb.large ? "desktopOrb.restore" : "desktopOrb.expand")}
            title={t(orb.large ? "desktopOrb.restore" : "desktopOrb.expand")}
            aria-pressed={orb.large}
            onClick={toggleLarge}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d={orb.large
                ? "M9 3v6H3m12-6v6h6M9 21v-6H3m12 6v-6h6M3 3l6 6m12-6-6 6M3 21l6-6m12 6-6-6"
                : "M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5M3 3l6 6m12-6-6 6M3 21l6-6m12 6-6-6"} />
            </svg>
          </button>
          <button
            type="button"
            className="orb-icon-button"
            aria-label={t("desktopOrb.open")}
            title={t("desktopOrb.open")}
            onClick={openMain}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
              <path d="M15 3h6v6M10 14 21 3" />
            </svg>
          </button>
          <button
            type="button"
            className="orb-icon-button"
            aria-label={t("desktopOrb.collapse")}
            title={t("desktopOrb.collapse")}
            onClick={collapseOrb}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 12h14" />
            </svg>
          </button>
        </div>

        <div className="orb-chat">
          <FloatingSmallChatContext.Provider value={!orb.large}>
            {selected || newDraft ? (
              <ChatWindow
                key={sessionKey}
                session={selected}
                sessionRunning={activeRunning}
                newSessionCwd={newDraft?.cwd ?? null}
                newSessionDraftKey={newDraft?.key ?? null}
                onSessionCreated={handleSessionCreated}
                onAgentEnd={handleAgentEnd}
                onSessionEnded={handleSessionEnded}
                chatInputRef={chatInputRef}
                panel
                onOpenSettings={openMain}
              />
            ) : null}
          </FloatingSmallChatContext.Provider>
        </div>

        {view === "history" && (
          <div className="orb-history" data-desktop-orb-history="true">
            <div className="orb-history-header">
              <button
                type="button"
                className="orb-icon-button"
                aria-label={t("desktopOrb.backToChat")}
                title={t("desktopOrb.backToChat")}
                onClick={() => setView("chat")}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M19 12H5M12 19l-7-7 7-7" />
                </svg>
              </button>
              <span className="orb-history-title">{t("desktopOrb.history")}</span>
              <button
                type="button"
                className="orb-icon-button"
                aria-label={t("desktopOrb.newChat")}
                title={t("desktopOrb.newChat")}
                onClick={() => void startNewChat()}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </button>
            </div>
            <div className="orb-history-list" role="listbox" aria-label={t("desktopOrb.history")}>
              {orderedSessions.length === 0 ? (
                <p className="orb-history-empty">{t("desktopOrb.emptyHistory")}</p>
              ) : orderedSessions.map((session) => {
                const name = sessionTitle(session, untitled);
                const running = runningIds.has(session.id);
                return (
                  <button
                    key={session.id}
                    type="button"
                    className="orb-history-row"
                    role="option"
                    aria-selected={selected?.id === session.id}
                    data-selected={selected?.id === session.id ? "true" : "false"}
                    onClick={() => selectSession(session)}
                  >
                    <span className="orb-history-name">
                      <span>{name}</span>
                      {running && <span className="orb-history-running" aria-hidden="true" />}
                    </span>
                    <span className="orb-history-meta">
                      <span>{folderName(session.cwd) || session.cwd}</span>
                      <span>{t("desktopOrb.messageCount", { count: session.messageCount ?? 0 })}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
