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
    const isActive = () => document.visibilityState === "visible" && document.hasFocus();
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
    const leave = () => {
      lastSent = false;
      sendDesktopOrbPresence(pageId, false);
    };
    report();
    window.addEventListener("focus", report);
    window.addEventListener("blur", report);
    document.addEventListener("visibilitychange", report);
    window.addEventListener("pagehide", leave);
    window.addEventListener("beforeunload", leave);
    return () => {
      window.clearInterval(heartbeat);
      window.removeEventListener("focus", report);
      window.removeEventListener("blur", report);
      document.removeEventListener("visibilitychange", report);
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("beforeunload", leave);
      if (lastSent !== false) sendDesktopOrbPresence(pageId, false);
    };
  }, []);
}
