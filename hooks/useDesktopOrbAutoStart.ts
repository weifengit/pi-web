"use client";

import { useEffect } from "react";

export function requestDesktopOrbStart(): Promise<Response> {
  return fetch("/api/desktop-orb", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "start" }),
  });
}

export function requestDesktopOrbStop(): Promise<Response> {
  return fetch("/api/desktop-orb", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "stop" }),
  });
}

/**
 * The desktop orb belongs to the server process and remembers the user's
 * choice in `<agentDir>/pi-web-desktop-orb/preference.json`. When a page loads
 * after a server restart and the remembered choice is on but the helper is
 * stopped (or crashed), start it again.
 */
export function useDesktopOrbAutoStart(): void {
  useEffect(() => {
    let cancelled = false;
    void fetch("/api/desktop-orb", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() as Promise<{
        status?: string;
        enabled?: boolean;
        supported?: boolean;
      }> : null))
      .then((state) => {
        if (cancelled || !state) return;
        if (state.enabled !== true || state.supported === false) return;
        if (state.status === "stopped" || state.status === "error") {
          return requestDesktopOrbStart().catch(() => {});
        }
        return null;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
}
