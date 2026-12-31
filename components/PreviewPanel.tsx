"use client";

import { useCallback, useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { rewriteLoopbackPreviewUrl } from "@/lib/preview-url";
import { withPiWebHostBridge } from "@/lib/ctrlzone-preview-url";
import type { PreviewTab } from "./preview-tab-state";

/** How often an active preview tab without an address asks whether a dev server has come up. */
const DETECT_INTERVAL_MS = 2_000;

interface Props {
  tab: PreviewTab;
  /** Whether this preview is the visible center view; hidden kept-alive previews stop polling. */
  active?: boolean;
  /** The loopback address of a dev server that only answers on this computer, for the notice instead of an iframe. */
  blockedUrl?: string;
  onUrlChange: (id: string, url: string) => void;
}

/**
 * The project preview: an iframe on the project's dev server filling the whole
 * right-panel tab (no address bar, reload or open-window row: the URL stays in
 * the tab's tooltip and the page gets the full height). A preview tab is only
 * opened once /api/preview found a live dev server. A browser on another device
 * reaches the dev server through the host it reached Pi Web by: a loopback
 * address is pointed there, and a dev server that answers only on this
 * computer's loopback is explained instead of loaded. The iframe is not
 * sandboxed: a dev server's page is the user's own code and needs its own
 * origin, storage and module loading.
 */
export function PreviewPanel({ tab, active = true, blockedUrl, onUrlChange }: Props) {
  const { t } = useI18n();
  const [blocked, setBlocked] = useState(blockedUrl ?? "");
  // The host this browser reached Pi Web by: a phone needs the computer's LAN
  // address, not the `localhost` the server-side probe sees.
  const remoteHost = typeof window === "undefined" ? "" : window.location.hostname;
  const shownUrl = blocked || !tab.url ? "" : rewriteLoopbackPreviewUrl(tab.url, remoteHost);
  const frameUrl = withPiWebHostBridge(shownUrl);

  useEffect(() => {
    setBlocked(blockedUrl ?? "");
  }, [blockedUrl]);

  // A restored or server-local URL becomes the address this browser can reach.
  useEffect(() => {
    if (shownUrl && shownUrl !== tab.url) onUrlChange(tab.id, shownUrl);
  }, [shownUrl, tab.url, tab.id, onUrlChange]);

  // Waiting for a dev server: while the active preview has no address, keep asking
  // the server so starting the dev server after opening the preview fills it in.
  useEffect(() => {
    if (!active || tab.url || blocked || !tab.cwd) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      try {
        const response = await fetch(`/api/preview?cwd=${encodeURIComponent(tab.cwd as string)}`, {
          signal: controller.signal,
          cache: "no-store",
        });
        if (response.ok) {
          const data = await response.json() as { url?: string | null; loopbackOnly?: string | null };
          if (controller.signal.aborted) return;
          if (typeof data.url === "string" && data.url) {
            setBlocked("");
            onUrlChange(tab.id, rewriteLoopbackPreviewUrl(data.url, remoteHost));
            return;
          }
          if (typeof data.loopbackOnly === "string" && data.loopbackOnly) {
            setBlocked(data.loopbackOnly);
            return;
          }
        }
      } catch {
        // Not answering yet: retried below, unless the tab went away.
      }
      if (controller.signal.aborted) return;
      timer = setTimeout(() => { void check(); }, DETECT_INTERVAL_MS);
    };
    void check();
    return () => {
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [active, blocked, onUrlChange, remoteHost, tab.cwd, tab.id, tab.url]);

  // Check again after making the dev server listen on all interfaces on this computer.
  const retryDetection = useCallback(async () => {
    if (!tab.cwd) return;
    try {
      const response = await fetch(`/api/preview?cwd=${encodeURIComponent(tab.cwd)}`, { cache: "no-store" });
      if (!response.ok) return;
      const data = await response.json() as { url?: string | null; loopbackOnly?: string | null };
      if (typeof data.url === "string" && data.url) {
        setBlocked("");
        onUrlChange(tab.id, rewriteLoopbackPreviewUrl(data.url, remoteHost));
      } else if (typeof data.loopbackOnly === "string" && data.loopbackOnly) {
        setBlocked(data.loopbackOnly);
      } else {
        setBlocked("");
      }
    } catch {
      // Not answering: the notice stays, and the next check asks again.
    }
  }, [onUrlChange, remoteHost, tab.cwd, tab.id]);

  return (
    <div style={{ height: "100%", position: "relative", background: "var(--bg)" }}>
      {blocked ? (
        <div style={{
          height: "100%",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 8,
          padding: 24,
          textAlign: "center",
          color: "var(--text-muted)",
          fontSize: 12,
        }}>
          <span style={{ color: "var(--text)", fontSize: 13 }}>{t("preview.localOnly", { url: blocked })}</span>
          <span style={{ maxWidth: 340 }}>{t("preview.localOnlyHint")}</span>
          <button
            type="button"
            onClick={() => void retryDetection()}
            style={{
              padding: "4px 10px",
              border: "1px solid var(--border)",
              borderRadius: 5,
              background: "var(--bg-panel)",
              color: "var(--text)",
              fontSize: 12,
              cursor: "pointer",
            }}
          >
            {t("preview.localOnlyRetry")}
          </button>
        </div>
      ) : shownUrl ? (
        <iframe
          key={frameUrl}
          src={frameUrl}
          title={shownUrl}
          allow="fullscreen; autoplay"
          style={{ display: "block", width: "100%", height: "100%", border: "none", background: "var(--bg)" }}
        />
      ) : (
        <div style={{
          height: "100%",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
          padding: 24,
          textAlign: "center",
          color: "var(--text-muted)",
          fontSize: 13,
        }}>
          {tab.cwd ? (
            <>
              <span style={{ color: "var(--text)" }}>{t("preview.waiting")}</span>
              <span style={{ fontSize: 12, maxWidth: 320 }}>{t("preview.waitingHint")}</span>
            </>
          ) : (
            <span>{t("preview.noProject")}</span>
          )}
        </div>
      )}
    </div>
  );
}
