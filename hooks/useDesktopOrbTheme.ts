"use client";

import { useEffect } from "react";
import { useTheme } from "@/hooks/useTheme";

/**
 * Shares the browser page's resolved theme with the desktop orb helper. The orb
 * runs in its own Electron userData, so its own localStorage never sees the
 * main app's choice; the server stores the last theme and pushes it to the
 * helper (which hides the orb while this Pi Web page is active).
 */
export function useDesktopOrbTheme(): void {
  const { theme } = useTheme();
  useEffect(() => {
    void fetch("/api/desktop-orb", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "theme", theme }),
      keepalive: true,
    }).catch(() => {});
  }, [theme]);
}
