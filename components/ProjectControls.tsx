"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import type { ProjectListItem } from "@/lib/project-controls";
import type { Translate } from "@/lib/i18n/types";
import {
  breathingDots,
  canContinueSession,
  countSessionStatuses,
  isRunStateSeen,
  sessionRunState,
  sessionRunStateColor,
  sessionRunStateLabelKey,
  type SessionStatusCounts,
} from "@/lib/session-run-state";
import type { SessionInfo } from "@/lib/types";
import type { SessionUsageSummary } from "@/lib/session-stats";
import { cacheHitRatePercent, formatCompactAge } from "@/lib/session-stats-format";
import { DirectoryPicker } from "./DirectoryPicker";
import { SessionRunStateIcon } from "./SessionRunStateIcon";
import { sessionRowTitle } from "./SessionTree";

interface Props {
  mobile: boolean;
  /** Phone toolbar's single project-switch cell: hides the dropdown trigger's name, kept icon-only. */
  switchOnly?: boolean;
  /** Every project: session-derived ones newest activity first, then added folders; the current project included. */
  projects: readonly ProjectListItem[];
  activeProjectKey: string | null;
  activeProjectName: string;
  currentSessionId: string | null;
  runningSessionIds: ReadonlySet<string>;
  /** Completed sessions this browser has not viewed yet (unread markers). */
  unreadSessionIds?: ReadonlySet<string>;
  /** Server read times by session id: a read at or after a session's last message settles its attention badge. */
  readAt?: Readonly<Record<string, number>>;
  onOpenSession: (sessionId: string) => void;
  /** Starts a fresh session in `project`, or in the current project when omitted. */
  onNewSession: (project?: ProjectListItem) => void;
  onSwitchProject: (project: ProjectListItem) => void;
  onAddProject: (target: { cwd: string; root: string; key: string }) => void;
  onRemoveProject: (key: string) => void;
  onArchiveSession: (sessionId: string) => void;
  /** Opens the project preview for a project folder in the center (even when no dev server answers). */
  onOpenPreview?: (cwd: string) => void;
  /** Sends a Continue prompt to an interrupted/failed session. */
  onContinueSession?: (session: SessionInfo) => Promise<void> | void;
  /** Settles an interrupted/failed session's attention badge without opening or continuing it. */
  onDismissAttention?: (session: SessionInfo) => void;
}

const PANEL_MARGIN = 8;
const PANEL_GAP = 6;
/** Session rows shown per project before "Show more · N"; more expand on demand. */
const VISIBLE_PROJECT_SESSIONS = 3;
const EMPTY_IDS: ReadonlySet<string> = new Set();
const EMPTY_READ_AT: Readonly<Record<string, number>> = {};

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
      // Keep the panel clear of the chat's right-edge minimap rail (the session preview strip):
      // its left edge is the right boundary, so the popup never lays over it.
      let rightLimit = viewportWidth - PANEL_MARGIN;
      for (const rail of document.querySelectorAll<HTMLElement>('[data-chat-minimap-rail="true"]')) {
        const railRect = rail.getBoundingClientRect();
        if (railRect.width > 0 && railRect.height > 0 && railRect.left > 0) {
          rightLimit = Math.min(rightLimit, railRect.left - PANEL_GAP);
        }
      }
      const panelWidth = Math.min(width, Math.max(120, rightLimit - PANEL_MARGIN));
      const measuredHeight = panel.offsetHeight || 320;
      const below = viewportHeight - rect.bottom - PANEL_GAP - PANEL_MARGIN;
      const above = rect.top - PANEL_GAP - PANEL_MARGIN;
      const openUp = below < Math.min(measuredHeight, 340) && above > below;
      const maxHeight = Math.min(Math.max(160, openUp ? above : below), Math.round(viewportHeight * 0.6));
      const left = Math.min(Math.max(PANEL_MARGIN, rect.left), Math.max(PANEL_MARGIN, rightLimit - panelWidth));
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

/** The desk sidebar's breathing light: up to three dots for running (chasing) and attention (breathing) sessions. */
function BreathingDots({ running, warn }: { running: number; warn: number }) {
  const dots = breathingDots(running, warn);
  if (dots.length === 0) return null;
  return (
    <span aria-hidden="true" style={{ display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
      {dots.map((kind, index) => (
        <i
          key={index}
          style={{
            display: "block",
            width: 6,
            height: 6,
            borderRadius: "50%",
            background: kind === "running" ? "var(--accent)" : "var(--warning)",
            boxShadow: `0 0 6px ${kind === "running" ? "var(--accent)" : "var(--warning)"}`,
            animation: kind === "running"
              ? `pulse 1.05s ease-in-out ${index * 0.16}s infinite`
              : `pulse 1.6s ease-in-out ${index * 0.16}s infinite`,
          }}
        />
      ))}
    </span>
  );
}

function statusBadgeStyle(fill: string, text = "var(--bg-panel)"): CSSProperties {
  return {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    minWidth: 15,
    height: 15,
    padding: "0 3px",
    borderRadius: 999,
    border: "none",
    // Filled like the breathing dots: blue for running, yellow for attention,
    // green for completed-but-unviewed; the text takes the surface colour so
    // the status token and its label keep their WCAG contrast in both themes.
    background: fill,
    color: text,
    fontSize: 9.5,
    fontWeight: 700,
    lineHeight: "13px",
    fontVariantNumeric: "tabular-nums",
    flexShrink: 0,
  };
}

function StatusBadges({ counts, compact, t }: {
  counts: SessionStatusCounts;
  compact?: boolean;
  t: Translate;
}) {
  if (counts.running === 0 && counts.attention === 0 && counts.unseen === 0) return null;
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 2, flexShrink: 0, transform: compact ? "scale(0.92)" : undefined }}>
      {counts.running > 0 && (
        <span title={t("projectBar.running", { count: counts.running })} aria-label={t("projectBar.running", { count: counts.running })} style={statusBadgeStyle("var(--accent)", "var(--accent-contrast)")}>
          {counts.running}
        </span>
      )}
      {counts.attention > 0 && (
        <span title={t("projectBar.attention", { count: counts.attention })} aria-label={t("projectBar.attention", { count: counts.attention })} style={statusBadgeStyle("var(--warning)")}>
          {counts.attention}
        </span>
      )}
      {counts.unseen > 0 && (
        <span title={t("projectBar.unseen", { count: counts.unseen })} aria-label={t("projectBar.unseen", { count: counts.unseen })} style={statusBadgeStyle("var(--success)")}>
          {counts.unseen}
        </span>
      )}
    </span>
  );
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
 * The top bar's project controls: one switch button that carries the project
 * list, each project's sessions, new-session and add/remove-project actions,
 * plus breathing lights and status count badges. The separate history and
 * new-session buttons are folded in here.
 */
export function ProjectControls({
  mobile,
  switchOnly = false,
  projects,
  activeProjectKey,
  activeProjectName,
  currentSessionId,
  runningSessionIds,
  unreadSessionIds = EMPTY_IDS,
  readAt = EMPTY_READ_AT,
  onOpenSession,
  onNewSession,
  onSwitchProject,
  onAddProject,
  onRemoveProject,
  onArchiveSession,
  onOpenPreview,
  onContinueSession,
  onDismissAttention,
}: Props) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerBusy, setPickerBusy] = useState(false);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const [expandedProjects, setExpandedProjects] = useState<Set<string>>(() => new Set());
  const [continuingIds, setContinuingIds] = useState<Set<string>>(() => new Set());
  const [continueError, setContinueError] = useState<string | null>(null);
  const [collapsedProjects, setCollapsedProjects] = useState(false);
  const [statsById, setStatsById] = useState<Record<string, SessionUsageSummary>>({});
  const rootRef = useRef<HTMLDivElement>(null);
  const allSessionIds = useMemo(
    () => [...new Set(projects.flatMap((project) => project.sessions.map((session) => session.id)))],
    [projects],
  );
  const projectButtonRef = useRef<HTMLButtonElement>(null);
  const projectPanelRef = useRef<HTMLDivElement>(null);
  const projectStyle = usePopoverStyle(open, projectButtonRef, projectPanelRef, 520);

  const totals = useMemo(
    () => countSessionStatuses(projects.flatMap((project) => project.sessions), runningSessionIds, unreadSessionIds, readAt),
    [projects, runningSessionIds, unreadSessionIds, readAt],
  );
  const totalStatusLabel = [
    totals.running > 0 ? t("projectBar.running", { count: totals.running }) : null,
    totals.attention > 0 ? t("projectBar.attention", { count: totals.attention }) : null,
    totals.unseen > 0 ? t("projectBar.unseen", { count: totals.unseen }) : null,
  ].filter(Boolean).join(" · ");

  // Closing the popup folds every project's session list back to its first few rows.
  useEffect(() => {
    if (!open) setExpandedProjects((current) => (current.size === 0 ? current : new Set()));
  }, [open]);

  // Cache hit rate and context share for the visible sessions: fetched once per
  // opening (and when the list changes) from the stats route that answers many ids at once.
  useEffect(() => {
    if (!open || allSessionIds.length === 0) return;
    const controller = new AbortController();
    void (async () => {
      const results: Record<string, SessionUsageSummary> = {};
      try {
        for (let index = 0; index < allSessionIds.length; index += 200) {
          const ids = allSessionIds.slice(index, index + 200);
          const response = await fetch("/api/sessions/stats", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ids }),
            signal: controller.signal,
          });
          if (!response.ok) continue;
          const body = await response.json() as { stats?: Record<string, SessionUsageSummary> };
          Object.assign(results, body.stats ?? {});
        }
      } catch {
        // Stats stay out of the rows when the route does not answer.
      }
      if (!controller.signal.aborted) setStatsById(results);
    })();
    return () => controller.abort();
  }, [open, allSessionIds]);

  // A click outside the button and its panel closes the popup; Escape closes
  // it before the page's own Escape (Stop) sees the key.
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target)) return;
      if (projectPanelRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      event.preventDefault();
      setOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const addFromFolder = async (path: string) => {
    if (pickerBusy) return;
    setPickerBusy(true);
    setPickerError(null);
    try {
      const response = await fetch("/api/cwd/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: path }),
      });
      const data = await response.json().catch(() => ({})) as { cwd?: string; projectRoot?: string; projectKey?: string; error?: string };
      if (!response.ok || data.error || !data.cwd || !data.projectRoot || !data.projectKey) {
        setPickerError(data.error ?? `HTTP ${response.status}`);
        return;
      }
      onAddProject({ cwd: data.cwd, root: data.projectRoot, key: data.projectKey });
      setPickerOpen(false);
      setOpen(false);
    } catch (error) {
      setPickerError(error instanceof Error ? error.message : String(error));
    } finally {
      setPickerBusy(false);
    }
  };

  const continueSession = async (session: SessionInfo) => {
    if (!onContinueSession || continuingIds.has(session.id)) return;
    setContinueError(null);
    setContinuingIds((previous) => new Set(previous).add(session.id));
    try {
      await onContinueSession(session);
    } catch (error) {
      setContinueError(t("projectBar.continueFailed", {
        error: error instanceof Error ? error.message : String(error),
      }));
    } finally {
      setContinuingIds((previous) => {
        const next = new Set(previous);
        next.delete(session.id);
        return next;
      });
    }
  };

  const projectPanel = open ? (
    <div
      ref={projectPanelRef}
      role="listbox"
      aria-label={t("projectBar.switchProject")}
      data-project-controls-popup="projects"
      style={{ ...panelBaseStyle, ...(projectStyle ?? { left: PANEL_MARGIN, top: 48 }), visibility: projectStyle ? "visible" : "hidden" }}
    >
      <div style={{ ...panelHeaderStyle, paddingLeft: 2, paddingRight: 0, gap: 0 }}>
        <button
          type="button"
          onClick={() => setCollapsedProjects((collapsed) => !collapsed)}
          title={t(collapsedProjects ? "projectBar.expandSessions" : "projectBar.collapseSessions")}
          aria-label={t(collapsedProjects ? "projectBar.expandSessions" : "projectBar.collapseSessions")}
          aria-expanded={!collapsedProjects}
          data-project-collapse-toggle="true"
          style={{
            display: "flex", alignItems: "center", justifyContent: "center",
            width: 28, height: 24, padding: 0, border: "none", borderRadius: 5,
            background: "none", color: "var(--text-muted)", cursor: "pointer", flexShrink: 0,
          }}
          onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; event.currentTarget.style.background = "var(--bg-hover)"; }}
          onMouseLeave={(event) => { event.currentTarget.style.color = "var(--text-muted)"; event.currentTarget.style.background = "none"; }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polyline points={collapsedProjects ? "6 9 12 15 18 9" : "18 15 12 9 6 15"} />
          </svg>
        </button>
        <button
          type="button"
          onClick={() => {
            // The switch popup sits above the modal layer; close it first so it
            // never covers the folder picker this action opens.
            setOpen(false);
            setPickerError(null);
            setPickerOpen(true);
          }}
          title={t("projectBar.addProjectHint")}
          aria-label={t("projectBar.addProject")}
          data-project-add="true"
          style={{
            display: "flex", alignItems: "center", justifyContent: "center",
            width: 28, height: 24, padding: 0, border: "none", borderRadius: 5,
            background: "none", color: "var(--text-muted)", cursor: "pointer", flexShrink: 0,
          }}
          onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; event.currentTarget.style.background = "var(--bg-hover)"; }}
          onMouseLeave={(event) => { event.currentTarget.style.color = "var(--text-muted)"; event.currentTarget.style.background = "none"; }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
            <path d="M12 11v5M9.5 13.5h5" />
          </svg>
        </button>
        <span style={{ flex: 1, minWidth: 0, paddingLeft: 4, paddingRight: 8, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {t("projectBar.switchProject")}
        </span>
        <span
          aria-hidden="true"
          style={{
            display: "flex",
            alignItems: "center",
            flexShrink: 0,
            color: "var(--text-dim)",
            fontSize: 10.5,
            fontVariantNumeric: "tabular-nums",
          }}
        >
          <span style={{ width: 58, textAlign: "right" }}>{t("projectBar.colCache")}</span>
          <span style={{ marginLeft: 6, width: 46, textAlign: "right" }}>{t("projectBar.colContext")}</span>
          <span style={{ marginLeft: 6, width: 44, textAlign: "right" }}>{t("projectBar.colTime")}</span>
        </span>
        <span style={{ width: 66, flexShrink: 0 }} />
      </div>
      {continueError && (
        <div role="alert" style={{ padding: "4px 10px", color: "var(--danger)", fontSize: 11, lineHeight: 1.4, borderBottom: "1px solid var(--border)" }}>
          {continueError}
        </div>
      )}
      <div style={panelListStyle}>
        {projects.map((project, index) => {
          const current = project.key === activeProjectKey;
          const missing = project.missing === true;
          const counts = countSessionStatuses(project.sessions, runningSessionIds, unreadSessionIds, readAt);
          const expanded = expandedProjects.has(project.key);
          const shown = expanded ? project.sessions : project.sessions.slice(0, VISIBLE_PROJECT_SESSIONS);
          const hiddenCount = project.sessions.length - shown.length;
          const toggleExpanded = () => {
            setExpandedProjects((previous) => {
              const next = new Set(previous);
              if (next.has(project.key)) next.delete(project.key);
              else next.add(project.key);
              return next;
            });
          };
          const projectStatusLabel = [
            counts.running > 0 ? t("projectBar.running", { count: counts.running }) : null,
            counts.attention > 0 ? t("projectBar.attention", { count: counts.attention }) : null,
            counts.unseen > 0 ? t("projectBar.unseen", { count: counts.unseen }) : null,
          ].filter(Boolean).join(" · ");
          return (
            <div
              key={project.key}
              style={{
                borderBottom: index < projects.length - 1 ? "1px solid var(--border)" : undefined,
                background: current ? "var(--bg-selected)" : "transparent",
                borderLeft: current ? "2px solid var(--accent)" : "2px solid transparent",
              }}
            >
              <div style={{ display: "flex", alignItems: "stretch" }}>
                <button
                  type="button"
                  onClick={() => onRemoveProject(project.key)}
                  title={t("projectBar.removeProject", { name: project.name })}
                  aria-label={t("projectBar.removeProject", { name: project.name })}
                  data-project-remove="true"
                  style={{
                    display: "flex", alignItems: "center", justifyContent: "center",
                    width: 28, border: "none", background: "transparent", color: "var(--text-dim)",
                    cursor: "pointer", flexShrink: 0,
                  }}
                  onMouseEnter={(event) => { event.currentTarget.style.color = "var(--danger)"; event.currentTarget.style.background = "var(--bg-hover)"; }}
                  onMouseLeave={(event) => { event.currentTarget.style.color = "var(--text-dim)"; event.currentTarget.style.background = "transparent"; }}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                    <line x1="6" y1="6" x2="18" y2="18" /><line x1="18" y1="6" x2="6" y2="18" />
                  </svg>
                </button>
                {!missing ? (
                  <button
                    type="button"
                    onClick={() => onNewSession(project)}
                    title={t("projectBar.newSession")}
                    aria-label={`${t("projectBar.newSession")}: ${project.name}`}
                    data-project-new="true"
                    style={{
                      display: "flex", alignItems: "center", justifyContent: "center",
                      width: 28, border: "none", background: "transparent", color: "var(--text-muted)",
                      cursor: "pointer", flexShrink: 0,
                    }}
                    onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; event.currentTarget.style.background = "var(--bg-hover)"; }}
                    onMouseLeave={(event) => { event.currentTarget.style.color = "var(--text-muted)"; event.currentTarget.style.background = "transparent"; }}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                      <line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" />
                    </svg>
                  </button>
                ) : (
                  <span aria-hidden="true" style={{ width: 28, flexShrink: 0 }} />
                )}
                <button
                  type="button"
                  role="option"
                  aria-selected={current}
                  disabled={missing}
                  onClick={() => {
                    setOpen(false);
                    onSwitchProject(project);
                  }}
                  title={projectStatusLabel ? `${project.root} · ${projectStatusLabel}` : project.root}
                  style={{
                    display: "flex",
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    flex: 1,
                    minWidth: 0,
                    padding: "6px 10px 6px 4px",
                    border: "none",
                    background: "transparent",
                    color: "var(--text)",
                    cursor: missing ? "default" : "pointer",
                    fontSize: 12,
                    textAlign: "left",
                    ...(missing ? { opacity: 0.55 } : {}),
                  }}
                  onMouseEnter={(event) => { if (!current && !missing) event.currentTarget.style.background = "var(--bg-hover)"; }}
                  onMouseLeave={(event) => { event.currentTarget.style.background = "transparent"; }}
                >
                  <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: current ? 600 : 500, fontSize: 12 }}>
                    {project.name}
                  </span>
                  {!missing && <BreathingDots running={counts.running} warn={counts.attention} />}
                  {!missing && <StatusBadges counts={counts} t={t} />}
                  {missing && (
                    <span style={{ color: "var(--text-muted)", fontSize: 11, flexShrink: 0 }}>
                      {t("projectBar.projectMissing")}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  className="project-row-preview"
                  data-project-preview="root"
                  onClick={() => {
                    if (!onOpenPreview || missing) return;
                    setOpen(false);
                    onOpenPreview(project.root);
                  }}
                  disabled={!onOpenPreview || missing}
                  title={t("preview.open")}
                  aria-label={`${t("preview.open")}: ${project.name}`}
                  style={{
                    display: "flex", alignItems: "center", justifyContent: "center",
                    width: 28, border: "none", background: "transparent",
                    color: "var(--text-dim)",
                    cursor: onOpenPreview && !missing ? "pointer" : "default",
                    opacity: onOpenPreview && !missing ? 1 : 0.4,
                    flexShrink: 0,
                  }}
                  onMouseEnter={(event) => {
                    if (!onOpenPreview || missing) return;
                    event.currentTarget.style.color = "var(--text)";
                    event.currentTarget.style.background = "var(--bg-hover)";
                  }}
                  onMouseLeave={(event) => {
                    event.currentTarget.style.color = "var(--text-dim)";
                    event.currentTarget.style.background = "transparent";
                  }}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="2" y="4" width="20" height="13" rx="2" /><path d="M8 21h8M12 17v4" />
                  </svg>
                </button>
              </div>
              {!collapsedProjects && !missing && shown.length > 0 ? (
                <div style={{ paddingBottom: 4 }}>
                  {shown.map((session) => {
                    const sessionTitle = sessionRowTitle(session);
                    const active = session.id === currentSessionId;
                    const state = sessionRunState(session, runningSessionIds);
                    const unseen = state === "completed" && unreadSessionIds.has(session.id);
                    const canContinue = Boolean(onContinueSession) && canContinueSession(session, runningSessionIds);
                    const unseenAttention = canContinue && !isRunStateSeen(session, readAt);
                    const continuing = continuingIds.has(session.id);
                    const summary = statsById[session.id];
                    const cacheRate = summary ? cacheHitRatePercent(summary.tokens) : null;
                    const contextPercent = summary?.context?.percent;
                    const contextText = typeof contextPercent === "number" ? `${Math.round(contextPercent)}%` : null;
                    return (
                      <div key={session.id} className="project-history-row" style={{ display: "flex", alignItems: "stretch" }}>
                        <div
                          role="option"
                          aria-selected={active}
                          tabIndex={0}
                          onClick={() => {
                            setOpen(false);
                            onOpenSession(session.id);
                          }}
                          onKeyDown={(event) => {
                            if (event.target !== event.currentTarget) return;
                            if (event.key !== "Enter" && event.key !== " ") return;
                            event.preventDefault();
                            setOpen(false);
                            onOpenSession(session.id);
                          }}
                          title={[sessionTitle, state ? t(sessionRunStateLabelKey(state)) : null, unseen ? t("projectBar.unviewed") : null].filter(Boolean).join(" · ")}
                          style={{
                            ...rowStyle(active),
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 6,
                            flex: 1,
                            minWidth: 0,
                          }}
                          onMouseEnter={(event) => { if (!active) event.currentTarget.style.background = "var(--bg-hover)"; }}
                          onMouseLeave={(event) => { event.currentTarget.style.background = active ? "var(--bg-selected)" : "transparent"; }}
                        >
                          <span
                            title={state ? t(sessionRunStateLabelKey(state)) : undefined}
                            style={{ display: "flex", alignItems: "center", flexShrink: 0, color: state ? sessionRunStateColor(state) : "var(--text-dim)" }}
                          >
                            {state ? <SessionRunStateIcon state={state} size={13} /> : <span style={{ width: 13, height: 13 }} />}
                          </span>
                          <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: active ? 600 : 400 }}>
                            {sessionTitle}
                          </span>
                          {unseen && (
                            <span
                              aria-label={t("projectBar.unviewed")}
                              title={t("projectBar.unviewed")}
                              style={{ width: 7, height: 7, borderRadius: "50%", background: "var(--accent)", flexShrink: 0 }}
                            />
                          )}
                          {canContinue && (
                            <button
                              type="button"
                              onClick={(event) => {
                                event.stopPropagation();
                                void continueSession(session);
                              }}
                              disabled={continuing}
                              title={t("projectBar.continueSession")}
                              aria-label={`${t("projectBar.continueSession")}: ${sessionTitle}`}
                              data-project-continue={session.id}
                              style={{
                                display: "flex", alignItems: "center", justifyContent: "center",
                                width: 20, height: 20, padding: 0, border: "none", borderRadius: 4,
                                background: "transparent", color: "var(--warning)",
                                cursor: continuing ? "default" : "pointer",
                                opacity: continuing ? 0.45 : 1, flexShrink: 0,
                              }}
                              onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; event.currentTarget.style.background = "var(--bg-hover)"; }}
                              onMouseLeave={(event) => { event.currentTarget.style.color = "var(--warning)"; event.currentTarget.style.background = "transparent"; }}
                            >
                              <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                <path d="M8 5v14l11-7z" />
                              </svg>
                            </button>
                          )}
                          {unseenAttention && onDismissAttention && (
                            <button
                              type="button"
                              onClick={(event) => {
                                event.stopPropagation();
                                onDismissAttention(session);
                              }}
                              title={t("projectBar.dismissAttention")}
                              aria-label={`${t("projectBar.dismissAttention")}: ${sessionTitle}`}
                              data-project-dismiss={session.id}
                              style={{
                                display: "flex", alignItems: "center", justifyContent: "center",
                                width: 20, height: 20, padding: 0, border: "none", borderRadius: 4,
                                background: "transparent", color: "var(--text-dim)",
                                cursor: "pointer", flexShrink: 0,
                              }}
                              onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; event.currentTarget.style.background = "var(--bg-hover)"; }}
                              onMouseLeave={(event) => { event.currentTarget.style.color = "var(--text-dim)"; event.currentTarget.style.background = "transparent"; }}
                            >
                              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                                <line x1="6" y1="6" x2="18" y2="18" /><line x1="18" y1="6" x2="6" y2="18" />
                              </svg>
                            </button>
                          )}
                          <span title={t("session.cacheHitRate")} style={{ width: 58, textAlign: "right", flexShrink: 0, color: cacheRate ? "var(--text-muted)" : "var(--text-dim)", fontSize: 10.5, fontVariantNumeric: "tabular-nums" }}>
                            {cacheRate ?? "–"}
                          </span>
                          <span title={t("session.context")} style={{ width: 46, textAlign: "right", flexShrink: 0, color: contextText ? "var(--text-muted)" : "var(--text-dim)", fontSize: 10.5, fontVariantNumeric: "tabular-nums" }}>
                            {contextText ?? "–"}
                          </span>
                          <span style={{ width: 44, textAlign: "right", flexShrink: 0, color: "var(--text-dim)", fontSize: 11, fontVariantNumeric: "tabular-nums" }}>
                            {formatCompactAge(session.modified)}
                          </span>
                        </div>
                        <div style={{ display: "flex", alignItems: "stretch", flexShrink: 0, width: 56 }}>
                          <button
                            type="button"
                            className="project-history-archive"
                            onClick={() => onArchiveSession(session.id)}
                            title={t("projectBar.archiveSession")}
                            aria-label={`${t("projectBar.archiveSession")}: ${sessionTitle}`}
                            style={{
                              display: "flex", alignItems: "center", justifyContent: "center",
                              width: 28, border: "none", background: "transparent", color: "var(--text-dim)",
                              cursor: "pointer", flexShrink: 0,
                            }}
                            onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; event.currentTarget.style.background = "var(--bg-hover)"; }}
                            onMouseLeave={(event) => { event.currentTarget.style.color = "var(--text-dim)"; event.currentTarget.style.background = "transparent"; }}
                          >
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <path d="M3 13h5l1 2h6l1-2h5" />
                              <path d="M5 5h14l2 8v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-6z" />
                              <polyline points="9 10 12 13 15 10" />
                              <line x1="12" y1="7" x2="12" y2="13" />
                            </svg>
                          </button>
                          <button
                            type="button"
                            className="project-history-preview"
                            onClick={() => { if (onOpenPreview && !missing) { setOpen(false); onOpenPreview(session.cwd || project.root); } }}
                            disabled={!onOpenPreview || missing}
                            title={t("preview.open")}
                            aria-label={`${t("preview.open")}: ${sessionTitle}`}
                            data-project-preview="true"
                            style={{
                              display: "flex", alignItems: "center", justifyContent: "center",
                              width: 28, border: "none", background: "transparent",
                              color: "var(--text-dim)",
                              cursor: onOpenPreview && !missing ? "pointer" : "default",
                              opacity: onOpenPreview && !missing ? 1 : 0.4, flexShrink: 0,
                            }}
                            onMouseEnter={(event) => { if (onOpenPreview && !missing) { event.currentTarget.style.color = "var(--text)"; event.currentTarget.style.background = "var(--bg-hover)"; } }}
                            onMouseLeave={(event) => { event.currentTarget.style.color = "var(--text-dim)"; event.currentTarget.style.background = "transparent"; }}
                          >
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <rect x="2" y="4" width="20" height="13" rx="2" /><path d="M8 21h8M12 17v4" />
                            </svg>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                  {project.sessions.length > VISIBLE_PROJECT_SESSIONS ? (
                    <button
                      type="button"
                      onClick={toggleExpanded}
                      style={{
                        width: "100%",
                        padding: "3px 10px 3px 22px",
                        background: "transparent",
                        border: "none",
                        color: "var(--text-muted)",
                        cursor: "pointer",
                        fontSize: 11,
                        textAlign: "left",
                      }}
                      onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; }}
                      onMouseLeave={(event) => { event.currentTarget.style.color = "var(--text-muted)"; }}
                    >
                      {expanded ? t("sidebar.showLess") : t("sidebar.showMore", { count: hiddenCount })}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  ) : null;

  const folderIcon = (
    <svg width={mobile ? 16 : 13} height={mobile ? 16 : 13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
    </svg>
  );

  return (
    <div ref={rootRef} style={{ display: "flex", alignItems: "stretch", height: "100%", borderLeft: mobile ? undefined : "1px solid var(--border)" }} data-project-controls="true">
      <button
        ref={projectButtonRef}
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={[t("projectBar.switchProject"), activeProjectName, totalStatusLabel].filter(Boolean).join(" · ")}
        aria-label={[t("projectBar.switchProject"), totalStatusLabel].filter(Boolean).join(" · ")}
        data-mobile-toolbar-action={mobile ? "projects" : undefined}
        data-project-switch-only={switchOnly ? "true" : undefined}
        style={{ ...buttonStyle(open, mobile), position: "relative" }}
        {...hoverColor(open)}
      >
        {mobile ? (
          <span style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 1 }}>
            <StatusBadges counts={totals} compact t={t} />
            {folderIcon}
            <BreathingDots running={totals.running} warn={totals.attention} />
          </span>
        ) : (
          <>
            {folderIcon}
            <span style={{ maxWidth: 110, overflow: "hidden", textOverflow: "ellipsis" }}>{activeProjectName}</span>
            <BreathingDots running={totals.running} warn={totals.attention} />
            <StatusBadges counts={totals} t={t} />
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ opacity: 0.7, flexShrink: 0 }}>
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </>
        )}
      </button>
      {projectPanel && typeof document !== "undefined" ? createPortal(projectPanel, document.body) : null}
      {pickerOpen ? (
        <DirectoryPicker
          busy={pickerBusy}
          error={pickerError}
          githubClone
          onCancel={() => {
            if (!pickerBusy) {
              setPickerOpen(false);
              setPickerError(null);
            }
          }}
          onSelect={(path) => { void addFromFolder(path); }}
        />
      ) : null}
    </div>
  );
}
