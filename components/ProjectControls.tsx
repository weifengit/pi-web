"use client";

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import { formatRelativeTime } from "@/lib/i18n/format";
import type { ProjectSummary } from "@/lib/project-controls";
import type { SessionInfo } from "@/lib/types";
import { sessionRowTitle } from "./SessionTree";

interface Props {
  mobile: boolean;
  /** Every project, newest activity first (the current project included even without sessions). */
  projects: readonly ProjectSummary[];
  /** The current project's top-level sessions, newest first. */
  history: readonly SessionInfo[];
  activeProjectKey: string | null;
  activeProjectName: string;
  currentSessionId: string | null;
  currentSessionTitle: string;
  runningSessionIds: ReadonlySet<string>;
  onOpenSession: (sessionId: string) => void;
  onNewSession: () => void;
  onSwitchProject: (project: ProjectSummary) => void;
}

type OpenMenu = "projects" | "history" | null;

const PANEL_MARGIN = 8;
const PANEL_GAP = 6;

/** A popover under (or over) its button, clamped inside the viewport; portaled to body. */
function usePopoverStyle(
  open: boolean,
  anchorRef: RefObject<HTMLButtonElement | null>,
  panelRef: RefObject<HTMLDivElement | null>,
  width: number,
): CSSProperties | null {
  const [style, setStyle] = useState<CSSProperties | null>(null);
  useLayoutEffect(() => {
    if (!open) {
      setStyle(null);
      return;
    }
    const place = () => {
      const anchor = anchorRef.current;
      const panel = panelRef.current;
      if (!anchor || !panel) return;
      const rect = anchor.getBoundingClientRect();
      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;
      const panelWidth = Math.min(width, Math.max(160, viewportWidth - PANEL_MARGIN * 2));
      const measuredHeight = panel.offsetHeight || 320;
      const below = viewportHeight - rect.bottom - PANEL_GAP - PANEL_MARGIN;
      const above = rect.top - PANEL_GAP - PANEL_MARGIN;
      const openUp = below < Math.min(measuredHeight, 340) && above > below;
      const maxHeight = Math.min(Math.max(160, openUp ? above : below), Math.round(viewportHeight * 0.6));
      const left = Math.min(Math.max(PANEL_MARGIN, rect.left), Math.max(PANEL_MARGIN, viewportWidth - PANEL_MARGIN - panelWidth));
      setStyle(openUp
        ? { position: "fixed", bottom: viewportHeight - rect.top + PANEL_GAP, left, width: panelWidth, maxHeight, zIndex: 1200 }
        : { position: "fixed", top: rect.bottom + PANEL_GAP, left, width: panelWidth, maxHeight, zIndex: 1200 });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, anchorRef, panelRef, width]);
  return style;
}

const panelBaseStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  overflow: "hidden",
  background: "var(--bg-panel)",
  border: "1px solid var(--border)",
  borderRadius: 8,
  boxShadow: "0 10px 28px rgba(0, 0, 0, 0.22)",
  fontSize: 12,
  color: "var(--text)",
};

const panelHeaderStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 8,
  padding: "8px 10px 6px",
  borderBottom: "1px solid var(--border)",
  color: "var(--text-muted)",
  fontSize: 11,
  flexShrink: 0,
};

const panelListStyle: CSSProperties = { flex: 1, minHeight: 0, overflowY: "auto", padding: "4px 0" };

function rowStyle(active: boolean): CSSProperties {
  return {
    display: "flex",
    flexDirection: "column",
    alignItems: "stretch",
    gap: 2,
    width: "100%",
    padding: "6px 10px",
    background: active ? "var(--bg-selected)" : "transparent",
    border: "none",
    borderLeft: active ? "2px solid var(--accent)" : "2px solid transparent",
    color: "var(--text)",
    cursor: "pointer",
    fontSize: 12,
    textAlign: "left",
  };
}

function buttonStyle(active: boolean, mobile: boolean): CSSProperties {
  return {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    width: mobile ? "var(--top-bar-height)" : undefined,
    height: "100%",
    padding: mobile ? 0 : "0 10px",
    background: active ? "var(--bg-selected)" : "none",
    border: "none",
    borderTop: active ? "2px solid var(--accent)" : "2px solid transparent",
    borderRight: "1px solid var(--border)",
    color: active ? "var(--text)" : "var(--text-muted)",
    cursor: "pointer",
    flexShrink: 0,
    fontSize: 11,
    whiteSpace: "nowrap",
  };
}

function hoverColor(active: boolean) {
  return {
    onMouseEnter: (event: React.MouseEvent<HTMLButtonElement>) => { event.currentTarget.style.color = "var(--text)"; },
    onMouseLeave: (event: React.MouseEvent<HTMLButtonElement>) => { event.currentTarget.style.color = active ? "var(--text)" : "var(--text-muted)"; },
  };
}

/**
 * The top bar's project controls, as the workbench has them: switch project
 * (every project, newest activity first, click to enter it), the current
 * project's history (its sessions, click to switch to and keep chatting), and
 * a new session in the current project.
 */
export function ProjectControls({
  mobile,
  projects,
  history,
  activeProjectKey,
  activeProjectName,
  currentSessionId,
  currentSessionTitle,
  runningSessionIds,
  onOpenSession,
  onNewSession,
  onSwitchProject,
}: Props) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState<OpenMenu>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const projectButtonRef = useRef<HTMLButtonElement>(null);
  const historyButtonRef = useRef<HTMLButtonElement>(null);
  const projectPanelRef = useRef<HTMLDivElement>(null);
  const historyPanelRef = useRef<HTMLDivElement>(null);
  const projectStyle = usePopoverStyle(open === "projects", projectButtonRef, projectPanelRef, 280);
  const historyStyle = usePopoverStyle(open === "history", historyButtonRef, historyPanelRef, 320);

  // A click outside the button and its panel closes the popup; Escape closes
  // it before the page's own Escape (Stop) sees the key.
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target)) return;
      if (projectPanelRef.current?.contains(target) || historyPanelRef.current?.contains(target)) return;
      setOpen(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      event.preventDefault();
      setOpen(null);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const toggle = (menu: Exclude<OpenMenu, null>) => setOpen((current) => (current === menu ? null : menu));

  const projectPanel = open === "projects" ? (
    <div
      ref={projectPanelRef}
      role="listbox"
      aria-label={t("projectBar.switchProject")}
      data-project-controls-popup="projects"
      style={{ ...panelBaseStyle, ...(projectStyle ?? { left: PANEL_MARGIN, top: 48 }), visibility: projectStyle ? "visible" : "hidden" }}
    >
      <div style={panelHeaderStyle}>
        <span>{t("projectBar.switchProject")}</span>
        <span>{t("projectBar.projectCount", { count: projects.length })}</span>
      </div>
      <div style={panelListStyle}>
        {projects.map((project) => {
          const current = project.key === activeProjectKey;
          return (
            <button
              key={project.key}
              type="button"
              role="option"
              aria-selected={current}
              onClick={() => {
                setOpen(null);
                onSwitchProject(project);
              }}
              title={`${project.name}\n${project.root}`}
              style={rowStyle(current)}
              onMouseEnter={(event) => { if (!current) event.currentTarget.style.background = "var(--bg-hover)"; }}
              onMouseLeave={(event) => { event.currentTarget.style.background = current ? "var(--bg-selected)" : "transparent"; }}
            >
              <span style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: current ? 600 : 500, fontSize: 12 }}>
                  {project.name}
                </span>
                {current && (
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                )}
              </span>
              <span style={{ color: "var(--text-dim)", fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {project.root}
              </span>
              <span style={{ color: "var(--text-muted)", fontSize: 11 }}>
                {t("projectBar.sessionsCount", { count: project.sessions.length })}
                {project.running > 0 ? ` · ${t("projectBar.running", { count: project.running })}` : ""}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  ) : null;

  const historyPanel = open === "history" ? (
    <div
      ref={historyPanelRef}
      role="listbox"
      aria-label={t("projectBar.history", { count: history.length })}
      data-project-controls-popup="history"
      style={{ ...panelBaseStyle, ...(historyStyle ?? { left: PANEL_MARGIN, top: 48 }), visibility: historyStyle ? "visible" : "hidden" }}
    >
      <div style={panelHeaderStyle}>
        <span>{t("projectBar.historyHeader", { count: history.length })}</span>
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 160 }} title={currentSessionTitle}>
          {currentSessionTitle}
        </span>
      </div>
      {history.length === 0 ? (
        <div style={{ padding: 14, color: "var(--text-dim)", fontSize: 12, lineHeight: 1.5 }}>
          {t("projectBar.historyEmpty")}
        </div>
      ) : (
        <div style={panelListStyle}>
          {history.map((session) => {
            const active = session.id === currentSessionId;
            const running = runningSessionIds.has(session.id);
            const title = sessionRowTitle(session);
            return (
              <button
                key={session.id}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => {
                  setOpen(null);
                  onOpenSession(session.id);
                }}
                title={title}
                style={rowStyle(active)}
                onMouseEnter={(event) => { if (!active) event.currentTarget.style.background = "var(--bg-hover)"; }}
                onMouseLeave={(event) => { event.currentTarget.style.background = active ? "var(--bg-selected)" : "transparent"; }}
              >
                <span style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                  <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: active ? 600 : 400 }}>
                    {title}
                  </span>
                  {running && (
                    <span
                      title={t("projectBar.runningNow")}
                      aria-label={t("projectBar.runningNow")}
                      style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--success)", flexShrink: 0 }}
                    />
                  )}
                  <span style={{ color: "var(--text-dim)", fontSize: 11, flexShrink: 0 }}>
                    {formatRelativeTime(session.modified, locale)}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  ) : null;

  return (
    <div ref={rootRef} style={{ display: "flex", alignItems: "stretch", height: "100%" }} data-project-controls="true">
      <button
        ref={projectButtonRef}
        type="button"
        onClick={() => toggle("projects")}
        aria-haspopup="listbox"
        aria-expanded={open === "projects"}
        title={`${t("projectBar.switchProject")} · ${activeProjectName}`}
        aria-label={t("projectBar.switchProject")}
        data-mobile-toolbar-action={mobile ? "projects" : undefined}
        style={buttonStyle(open === "projects", mobile)}
        {...hoverColor(open === "projects")}
      >
        <svg width={mobile ? 16 : 13} height={mobile ? 16 : 13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
        </svg>
        {!mobile && (
          <>
            <span style={{ maxWidth: 110, overflow: "hidden", textOverflow: "ellipsis" }}>{activeProjectName}</span>
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ opacity: 0.7, flexShrink: 0 }}>
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </>
        )}
      </button>
      <button
        ref={historyButtonRef}
        type="button"
        onClick={() => toggle("history")}
        aria-haspopup="listbox"
        aria-expanded={open === "history"}
        title={`${t("projectBar.historyHint")} · ${currentSessionTitle}`}
        aria-label={t("projectBar.history", { count: history.length })}
        data-mobile-toolbar-action={mobile ? "history" : undefined}
        style={buttonStyle(open === "history", mobile)}
        {...hoverColor(open === "history")}
      >
        <svg width={mobile ? 16 : 13} height={mobile ? 16 : 13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
          <path d="M3 3v5h5" />
          <path d="M12 7v5l3 2" />
        </svg>
        {!mobile && (
          <>
            <span>{t("projectBar.history", { count: history.length })}</span>
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ opacity: 0.7, flexShrink: 0 }}>
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </>
        )}
      </button>
      <button
        type="button"
        onClick={onNewSession}
        title={t("projectBar.newSessionHint")}
        aria-label={t("projectBar.newSession")}
        data-mobile-toolbar-action={mobile ? "newSession" : undefined}
        style={buttonStyle(false, mobile)}
        {...hoverColor(false)}
      >
        <svg width={mobile ? 16 : 13} height={mobile ? 16 : 13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <line x1="12" y1="5" x2="12" y2="19" />
          <line x1="5" y1="12" x2="19" y2="12" />
        </svg>
        {!mobile && <span>{t("projectBar.newSession")}</span>}
      </button>
      {projectPanel && typeof document !== "undefined" ? createPortal(projectPanel, document.body) : null}
      {historyPanel && typeof document !== "undefined" ? createPortal(historyPanel, document.body) : null}
    </div>
  );
}
