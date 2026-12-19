"use client";

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import { formatRelativeTime } from "@/lib/i18n/format";
import type { ProjectListItem } from "@/lib/project-controls";
import { breathingDots, sessionRunState, sessionRunStateColor, sessionRunStateLabelKey, summarizeRunStates } from "@/lib/session-run-state";
import { cacheHitRatePercent, formatCompactAge } from "@/lib/session-stats-format";
import type { SessionUsageSummary } from "@/lib/session-stats";
import { SessionRunStateIcon } from "./SessionRunStateIcon";
import type { SessionInfo } from "@/lib/types";
import { DirectoryPicker } from "./DirectoryPicker";
import { sessionRowTitle } from "./SessionTree";

interface Props {
  mobile: boolean;
  /** Every project: session-derived ones newest activity first, then added folders; the current project included. */
  projects: readonly ProjectListItem[];
  /** The current project's top-level sessions, newest first. */
  history: readonly SessionInfo[];
  activeProjectKey: string | null;
  activeProjectName: string;
  currentSessionId: string | null;
  currentSessionTitle: string;
  runningSessionIds: ReadonlySet<string>;
  onOpenSession: (sessionId: string) => void;
  onNewSession: () => void;
  onSwitchProject: (project: ProjectListItem) => void;
  onAddProject: (target: { cwd: string; root: string; key: string }) => void;
  onRemoveProject: (key: string) => void;
  /** Archive a session from its history row (it leaves the list on success). */
  onArchiveSession: (sessionId: string) => void;
}

type OpenMenu = "projects" | "history" | null;

const PANEL_MARGIN = 8;
const PANEL_GAP = 6;
/** Where the add-project folder picker starts, whatever project is open. */
const ADD_PROJECT_START_PATH = "/Users/sonoma/code";
/** Session rows shown per project before "Show more · N"; more expand on demand. */
const VISIBLE_PROJECT_SESSIONS = 3;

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
  onAddProject,
  onRemoveProject,
  onArchiveSession,
}: Props) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState<OpenMenu>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerBusy, setPickerBusy] = useState(false);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const [expandedProjects, setExpandedProjects] = useState<Set<string>>(() => new Set());
  const [statsById, setStatsById] = useState<Record<string, SessionUsageSummary>>({});
  const rootRef = useRef<HTMLDivElement>(null);
  const projectButtonRef = useRef<HTMLButtonElement>(null);
  const historyButtonRef = useRef<HTMLButtonElement>(null);
  const projectPanelRef = useRef<HTMLDivElement>(null);
  const historyPanelRef = useRef<HTMLDivElement>(null);
  const projectStyle = usePopoverStyle(open === "projects", projectButtonRef, projectPanelRef, 320);
  const historyStyle = usePopoverStyle(open === "history", historyButtonRef, historyPanelRef, 380);

  // History rows carry each session's cache hit rate and context share: fetched once per
  // opening (and when the list changes) from the stats route that answers many ids at once.
  useEffect(() => {
    if (open !== "history" || history.length === 0) return;
    const controller = new AbortController();
    void (async () => {
      const results: Record<string, SessionUsageSummary> = {};
      try {
        for (let index = 0; index < history.length; index += 200) {
          const ids = history.slice(index, index + 200).map((session) => session.id);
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
  }, [open, history]);

  // Closing the popup folds every project's session list back to its first few rows.
  useEffect(() => {
    if (!open) setExpandedProjects((current) => (current.size === 0 ? current : new Set()));
  }, [open]);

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
      setOpen(null);
    } catch (error) {
      setPickerError(error instanceof Error ? error.message : String(error));
    } finally {
      setPickerBusy(false);
    }
  };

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
        <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span>{t("projectBar.projectCount", { count: projects.length })}</span>
          <button
            type="button"
            onClick={() => { setPickerError(null); setPickerOpen(true); }}
            title={t("projectBar.addProjectHint")}
            aria-label={t("projectBar.addProject")}
            style={{
              background: "none",
              border: "1px solid var(--border)",
              borderRadius: 4,
              color: "var(--text-muted)",
              cursor: "pointer",
              fontSize: 11,
              padding: "2px 6px",
              whiteSpace: "nowrap",
            }}
            onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; }}
            onMouseLeave={(event) => { event.currentTarget.style.color = "var(--text-muted)"; }}
          >
            {t("projectBar.addProject")}
          </button>
        </span>
      </div>
      <div style={panelListStyle}>
        {projects.map((project, index) => {
          const current = project.key === activeProjectKey;
          const missing = project.missing === true;
          const counts = summarizeRunStates(project.sessions, runningSessionIds);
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
          return (
            <div
              key={project.key}
              style={{ borderBottom: index < projects.length - 1 ? "1px solid var(--border)" : undefined }}
            >
              <div style={{ display: "flex", alignItems: "stretch" }}>
                <button
                  type="button"
                  role="option"
                  aria-selected={current}
                  disabled={missing}
                  onClick={() => {
                    setOpen(null);
                    onSwitchProject(project);
                  }}
                  title={project.root}
                  style={{
                    ...rowStyle(current),
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    flex: 1,
                    minWidth: 0,
                    ...(missing ? { opacity: 0.55, cursor: "default" } : {}),
                  }}
                  onMouseEnter={(event) => { if (!current && !missing) event.currentTarget.style.background = "var(--bg-hover)"; }}
                  onMouseLeave={(event) => { event.currentTarget.style.background = current ? "var(--bg-selected)" : "transparent"; }}
                >
                  <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: current ? 600 : 500, fontSize: 12 }}>
                    {project.name}
                  </span>
                  {!missing && <BreathingDots running={counts.running} warn={counts.warn} />}
                  <span style={{ color: "var(--text-muted)", fontSize: 11, flexShrink: 0 }}>
                    {missing ? t("projectBar.projectMissing") : t("projectBar.sessionsCount", { count: project.sessions.length })}
                  </span>
                  {current && (
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  )}
                </button>
                {project.added ? (
                  <button
                    type="button"
                    onClick={() => onRemoveProject(project.key)}
                    title={t("projectBar.removeProject", { name: project.name })}
                    aria-label={t("projectBar.removeProject", { name: project.name })}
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
                ) : null}
              </div>
              {!missing && shown.length > 0 ? (
                <div style={{ paddingBottom: 4 }}>
                  {shown.map((session) => {
                    const sessionTitle = sessionRowTitle(session);
                    const active = session.id === currentSessionId;
                    const state = sessionRunState(session, runningSessionIds);
                    return (
                      <button
                        key={session.id}
                        type="button"
                        onClick={() => {
                          setOpen(null);
                          onOpenSession(session.id);
                        }}
                        title={sessionTitle}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                          width: "100%",
                          padding: "4px 10px 4px 22px",
                          background: active ? "var(--bg-selected)" : "transparent",
                          border: "none",
                          color: "var(--text)",
                          cursor: "pointer",
                          fontSize: 11.5,
                          textAlign: "left",
                        }}
                        onMouseEnter={(event) => { if (!active) event.currentTarget.style.background = "var(--bg-hover)"; }}
                        onMouseLeave={(event) => { event.currentTarget.style.background = active ? "var(--bg-selected)" : "transparent"; }}
                      >
                        <span
                          title={state ? t(sessionRunStateLabelKey(state)) : undefined}
                          style={{ display: "flex", alignItems: "center", flexShrink: 0, color: state ? sessionRunStateColor(state) : "var(--text-dim)" }}
                        >
                          {state ? <SessionRunStateIcon state={state} size={12} /> : <span style={{ width: 12, height: 12 }} />}
                        </span>
                        <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: active ? 600 : 400 }}>
                          {sessionTitle}
                        </span>
                        <span style={{ flexShrink: 0, color: "var(--text-dim)", fontSize: 11 }}>
                          {formatRelativeTime(session.modified, locale)}
                        </span>
                      </button>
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
      </div>
      {history.length > 0 ? (
        <div
          aria-hidden="true"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "4px 38px 4px 28px",
            borderBottom: "1px solid var(--border)",
            color: "var(--text-dim)",
            fontSize: 10.5,
            flexShrink: 0,
          }}
        >
          <span style={{ flex: 1, minWidth: 0 }} />
          <span style={{ width: 58, textAlign: "right", flexShrink: 0 }}>{t("projectBar.colCache")}</span>
          <span style={{ width: 46, textAlign: "right", flexShrink: 0 }}>{t("projectBar.colContext")}</span>
          <span style={{ width: 44, textAlign: "right", flexShrink: 0 }}>{t("projectBar.colTime")}</span>
        </div>
      ) : null}
      {history.length === 0 ? (
        <div style={{ padding: 14, color: "var(--text-dim)", fontSize: 12, lineHeight: 1.5 }}>
          {t("projectBar.historyEmpty")}
        </div>
      ) : (
        <div style={panelListStyle}>
          {history.map((session) => {
            const active = session.id === currentSessionId;
            const title = sessionRowTitle(session);
            const state = sessionRunState(session, runningSessionIds);
            const summary = statsById[session.id];
            const cacheRate = summary ? cacheHitRatePercent(summary.tokens) : null;
            const contextPercent = summary?.context?.percent;
            const contextText = typeof contextPercent === "number" ? `${Math.round(contextPercent)}%` : null;
            return (
              <div key={session.id} style={{ display: "flex", alignItems: "stretch" }}>
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => {
                    setOpen(null);
                    onOpenSession(session.id);
                  }}
                  title={title}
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
                    {state ? <SessionRunStateIcon state={state} size={12} /> : <span style={{ width: 12, height: 12 }} />}
                  </span>
                  <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: active ? 600 : 400 }}>
                    {title}
                  </span>
                  <span title={t("session.cacheHitRate")} style={{ width: 58, textAlign: "right", flexShrink: 0, color: cacheRate ? "var(--text-muted)" : "var(--text-dim)", fontSize: 10.5, fontVariantNumeric: "tabular-nums" }}>
                    {cacheRate ?? "–"}
                  </span>
                  <span title={t("session.context")} style={{ width: 46, textAlign: "right", flexShrink: 0, color: contextText ? "var(--text-muted)" : "var(--text-dim)", fontSize: 10.5, fontVariantNumeric: "tabular-nums" }}>
                    {contextText ?? "–"}
                  </span>
                  <span style={{ width: 44, textAlign: "right", flexShrink: 0, color: "var(--text-dim)", fontSize: 11, fontVariantNumeric: "tabular-nums" }}>
                    {formatCompactAge(session.modified)}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onArchiveSession(session.id)}
                  title={t("projectBar.archiveSession")}
                  aria-label={`${t("projectBar.archiveSession")}: ${title}`}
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
              </div>
            );
          })}
        </div>
      )}
    </div>
  ) : null;

  return (
    <div ref={rootRef} style={{ display: "flex", alignItems: "stretch", height: "100%", borderLeft: mobile ? undefined : "1px solid var(--border)" }} data-project-controls="true">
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
      {pickerOpen ? (
        <DirectoryPicker
          initialPath={ADD_PROJECT_START_PATH}
          busy={pickerBusy}
          error={pickerError}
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
