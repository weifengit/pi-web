"use client";

import { useCallback, useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { normalizePreviewUrl } from "@/lib/preview-url";
import type { PreviewTab } from "./preview-tab-state";

/** How often an open preview tab without an address asks whether a dev server has come up. */
const DETECT_INTERVAL_MS = 2_000;

interface Props {
  tab: PreviewTab;
  /** The right panel is open on this tab: only then does it ask for a dev server. */
  active: boolean;
  /** The project folder shown beside the panel, for the automatic detection. */
  cwd: string | null;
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
 * tab, beside the chat. Without an address it asks the server for a live dev
 * server every few seconds (the declared URL, else the common dev ports) and
 * loads it once one answers. The iframe is not sandboxed: a dev server's page
 * is the user's own code and needs its own origin, storage and module loading.
 */
export function PreviewPanel({ tab, active, cwd, onUrlChange }: Props) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(tab.url);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    setDraft(tab.url);
    setError(null);
  }, [tab.url]);

  // Waiting for a dev server: while the tab is shown without an address, ask
  // the server until it finds one. A project without `cwd` has nothing to ask.
  useEffect(() => {
    if (!active || tab.url || !cwd) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      try {
        const response = await fetch(`/api/preview?cwd=${encodeURIComponent(cwd)}`, {
          signal: controller.signal,
          cache: "no-store",
        });
        if (response.ok) {
          const body = await response.json() as { url?: string | null };
          if (controller.signal.aborted) return;
          if (typeof body.url === "string" && body.url) {
            onUrlChange(tab.id, body.url);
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
  }, [active, tab.url, tab.id, cwd, onUrlChange]);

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
    setError(null);
    setDraft(normalized);
    if (normalized !== tab.url) onUrlChange(tab.id, normalized);
    setRevision((value) => value + 1);
  }, [onUrlChange, t, tab.id, tab.url]);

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
              setDraft(tab.url);
              setError(null);
            }
          }}
          onBlur={() => { if (draft.trim() !== tab.url && draft.trim()) commit(draft); }}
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
          onClick={() => { if (tab.url) setRevision((value) => value + 1); }}
          disabled={!tab.url}
          title={t("preview.refresh")}
          aria-label={t("preview.refresh")}
          style={{ ...iconButtonStyle, opacity: tab.url ? 1 : 0.4, cursor: tab.url ? "pointer" : "default" }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M21 12a9 9 0 1 1-2.6-6.4" /><polyline points="21 3 21 9 15 9" />
          </svg>
        </button>
        {tab.url ? (
          <a
            href={tab.url}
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
        {tab.url ? (
          <iframe
            key={`${tab.url}:${revision}`}
            src={tab.url}
            title={tab.url}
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
            <span style={{ color: "var(--text)" }}>{cwd ? t("preview.waiting") : t("preview.noProject")}</span>
            {cwd ? <span style={{ fontSize: 12, maxWidth: 320 }}>{t("preview.waitingHint")}</span> : null}
          </div>
        )}
      </div>
    </div>
  );
}
