"use client";

import { useCallback, useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { normalizePreviewUrl, rewriteLoopbackPreviewUrl } from "@/lib/preview-url";
import type { PreviewTab } from "./preview-tab-state";

interface Props {
  tab: PreviewTab;
  /** The loopback address of a dev server that only answers on this computer, for the notice instead of an iframe. */
  blockedUrl?: string;
  onUrlChange: (id: string, url: string) => void;
}

const iconButtonStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  width: 26,
  height: 26,
  padding: 0,
  background: "transparent",
  border: "none",
  borderRadius: 4,
  color: "var(--text-muted)",
  cursor: "pointer",
  flexShrink: 0,
};

/**
 * The project preview: an iframe on the project's dev server in a right-panel
 * tab, beside the chat. A preview tab is only opened once /api/preview found a
 * live dev server (opening a project with one shows it at once), so there is
 * no empty "waiting for the dev server" panel. A browser on another device
 * reaches the dev server through the host it reached Pi Web by: a loopback
 * address is pointed there, and a dev server that answers only on this
 * computer's loopback is explained instead of loaded. The iframe is not
 * sandboxed: a dev server's page is the user's own code and needs its own
 * origin, storage and module loading.
 */
export function PreviewPanel({ tab, blockedUrl, onUrlChange }: Props) {
  const { t } = useI18n();
  const [blocked, setBlocked] = useState(blockedUrl ?? "");
  // The host this browser reached Pi Web by: a phone needs the computer's LAN
  // address, not the `localhost` the server-side probe sees.
  const remoteHost = typeof window === "undefined" ? "" : window.location.hostname;
  const shownUrl = blocked || !tab.url ? "" : rewriteLoopbackPreviewUrl(tab.url, remoteHost);
  const [draft, setDraft] = useState(shownUrl || tab.url);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    setBlocked(blockedUrl ?? "");
  }, [blockedUrl]);

  useEffect(() => {
    setDraft(shownUrl || tab.url);
    setError(null);
  }, [shownUrl, tab.url]);

  // A restored or server-local URL becomes the address this browser can reach.
  useEffect(() => {
    if (shownUrl && shownUrl !== tab.url) onUrlChange(tab.id, shownUrl);
  }, [shownUrl, tab.url, tab.id, onUrlChange]);

  const commit = useCallback((raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      setError(null);
      if (tab.url) onUrlChange(tab.id, "");
      return;
    }
    const normalized = normalizePreviewUrl(trimmed);
    if (!normalized) {
      setError(t("preview.invalidUrl"));
      return;
    }
    const reachable = rewriteLoopbackPreviewUrl(normalized, remoteHost);
    setError(null);
    setDraft(reachable);
    setBlocked("");
    if (reachable !== tab.url) onUrlChange(tab.id, reachable);
    setRevision((value) => value + 1);
  }, [onUrlChange, remoteHost, t, tab.id, tab.url]);

  // Check again after making the dev server listen on all interfaces on this computer.
  const retryDetection = useCallback(async () => {
    if (!tab.cwd) return;
    try {
      const response = await fetch(`/api/preview?cwd=${encodeURIComponent(tab.cwd)}`, { cache: "no-store" });
      if (!response.ok) return;
      const data = await response.json() as { url?: string | null; loopbackOnly?: string | null };
      if (typeof data.url === "string" && data.url) {
        setBlocked("");
        const reachable = rewriteLoopbackPreviewUrl(data.url, remoteHost);
        setDraft(reachable);
        onUrlChange(tab.id, reachable);
        setRevision((value) => value + 1);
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
    <div style={{ height: "100%", display: "flex", flexDirection: "column", minHeight: 0 }}>
      <div style={{
        display: "flex",
        alignItems: "center",
        gap: 6,
        padding: "6px 8px",
        borderBottom: "1px solid var(--border)",
        background: "var(--bg-panel)",
        flexShrink: 0,
      }}>
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commit(draft);
            } else if (event.key === "Escape") {
              setDraft(shownUrl || tab.url);
              setError(null);
            }
          }}
          onBlur={() => { if (draft.trim() !== (shownUrl || tab.url) && draft.trim()) commit(draft); }}
          placeholder={t("preview.urlPlaceholder")}
          aria-label={t("preview.urlPlaceholder")}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          style={{
            flex: 1,
            minWidth: 0,
            height: 26,
            padding: "0 8px",
            background: "var(--bg)",
            border: "1px solid var(--border)",
            borderRadius: 4,
            color: "var(--text)",
            fontSize: 12,
            fontFamily: "var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)",
            outline: "none",
          }}
        />
        <button
          type="button"
          onClick={() => {
            if (blocked) void retryDetection();
            else if (shownUrl) setRevision((value) => value + 1);
          }}
          disabled={!blocked && !shownUrl}
          title={t("preview.refresh")}
          aria-label={t("preview.refresh")}
          style={{ ...iconButtonStyle, opacity: blocked || shownUrl ? 1 : 0.4, cursor: blocked || shownUrl ? "pointer" : "default" }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M21 12a9 9 0 1 1-2.6-6.4" /><polyline points="21 3 21 9 15 9" />
          </svg>
        </button>
        {shownUrl ? (
          <a
            href={shownUrl}
            target="_blank"
            rel="noopener noreferrer"
            title={t("preview.openWindow")}
            aria-label={t("preview.openWindow")}
            style={{ ...iconButtonStyle, textDecoration: "none" }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /><polyline points="15 3 21 3 21 9" /><line x1="10" y1="14" x2="21" y2="3" />
            </svg>
          </a>
        ) : null}
      </div>
      {error && (
        <div role="alert" style={{ padding: "4px 10px", color: "var(--danger)", fontSize: 12, background: "var(--bg-panel)", flexShrink: 0 }}>
          {error}
        </div>
      )}
      <div style={{ flex: 1, minHeight: 0, position: "relative", background: "var(--bg)" }}>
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
            key={`${shownUrl}:${revision}`}
            src={shownUrl}
            title={shownUrl}
            style={{ display: "block", width: "100%", height: "100%", border: "none", background: "var(--bg)" }}
          />
        ) : (
          <div style={{
            height: "100%",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 24,
            textAlign: "center",
            color: "var(--text-muted)",
            fontSize: 13,
          }}>
            {t("preview.empty")}
          </div>
        )}
      </div>
    </div>
  );
}
