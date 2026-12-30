"use client";

import { useEffect } from "react";

const PRESENCE_HEARTBEAT_MS = 3000;

function sendDesktopOrbPresence(pageId: string, active: boolean): void {
  void fetch("/api/desktop-orb", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "presence", active, pageId }),
    keepalive: true,
  }).catch(() => {});
}

/**
 * Tells the server when this Pi Web page is the focused, visible page, so the
 * always-on-top desktop orb can hide while the user is back in Pi Web's own
 * browser UI and reappear when they leave it. Each page has its own id and
 * heartbeat; the server treats the orb as covered while any page is active.
 */
export function useDesktopOrbPresence(): void {
  useEffect(() => {
    const pageId = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    let lastSent: boolean | null = null;
    // Track the states from the events instead of polling document.hasFocus():
    // on Windows the focus event can arrive while hasFocus() still reads false
    // (e.g. returning from an always-on-top Electron window), which left the
    // orb visible over the Pi Web page until the next heartbeat.
    let focused = document.hasFocus();
    let visible = document.visibilityState === "visible";
    const isActive = () => visible && focused;
    const report = () => {
      const active = isActive();
      if (active === lastSent) return;
      lastSent = active;
      sendDesktopOrbPresence(pageId, active);
    };
    const heartbeat = window.setInterval(() => {
      if (!isActive()) return;
      lastSent = true;
      sendDesktopOrbPresence(pageId, true);
    }, PRESENCE_HEARTBEAT_MS);
    const onFocus = () => {
      focused = true;
      report();
    };
    const onBlur = () => {
      focused = false;
      report();
    };
    const onVisibility = () => {
      visible = document.visibilityState === "visible";
      report();
    };
    // A press or key inside the page also means the user has returned to Pi Web,
    // even when the focus event was missed while the desktop orb held foreground.
    const onInteract = () => {
      if (focused) return;
      focused = true;
      report();
    };
    const leave = () => {
      focused = false;
      lastSent = false;
      sendDesktopOrbPresence(pageId, false);
    };
    report();
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pointerdown", onInteract, true);
    window.addEventListener("keydown", onInteract, true);
    window.addEventListener("pagehide", leave);
    window.addEventListener("beforeunload", leave);
    return () => {
      window.clearInterval(heartbeat);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pointerdown", onInteract, true);
      window.removeEventListener("keydown", onInteract, true);
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("beforeunload", leave);
      if (lastSent !== false) sendDesktopOrbPresence(pageId, false);
    };
  }, []);
}
