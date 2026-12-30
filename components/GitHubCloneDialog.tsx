"use client";

import { type CSSProperties, useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { errorMessage } from "@/lib/errors";
import type { CloneStatus } from "@/lib/github-clone";
import type { GitHubRepoItem } from "@/lib/github-repos";
import { deriveRepoName } from "@/lib/github-url";
import type { MessageKey } from "@/lib/i18n/types";

interface Props {
  /** The folder the repository is cloned into (the directory picker's current folder). */
  parentPath: string;
  /** A repository chosen before the dialog opened. */
  initialRepoUrl?: string;
  onClose: () => void;
  /** The cloned folder; the dialog closes and the picker selects it as a project folder. */
  onAdd: (path: string) => void;
}

const panelSurfaceStyle: CSSProperties = {
  overflow: "hidden",
  background: "var(--bg)",
  border: "1px solid var(--border)",
  borderRadius: 10,
  boxShadow: "0 8px 32px rgba(0,0,0,0.18)",
};

const textInputStyle: CSSProperties = {
  height: 34,
  padding: "0 10px",
  border: "1px solid var(--border)",
  borderRadius: 6,
  outline: "none",
  background: "var(--bg-panel)",
  color: "var(--text)",
  fontFamily: "var(--font-mono)",
  fontSize: 12,
  minWidth: 0,
};

const secondaryButtonStyle: CSSProperties = {
  padding: "6px 14px",
  borderRadius: 6,
  fontSize: 13,
  border: "1px solid var(--border)",
  background: "none",
  color: "var(--text-muted)",
};

const primaryButtonStyle: CSSProperties = {
  padding: "6px 14px",
  borderRadius: 6,
  fontSize: 13,
  border: 0,
  background: "var(--accent)",
  color: "var(--accent-contrast)",
  fontWeight: 600,
};

const PHASE_KEYS: Record<string, MessageKey> = {
  preparing: "githubClone.phase.preparing",
  server: "githubClone.phase.server",
  objects: "githubClone.phase.objects",
  deltas: "githubClone.phase.deltas",
  checkout: "githubClone.phase.checkout",
  done: "githubClone.phase.done",
};

function LockIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true" style={{ flexShrink: 0 }}>
      <rect x="3" y="7" width="10" height="7" rx="1.4" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
    </svg>
  );
}

export function GitHubCloneDialog({ parentPath, initialRepoUrl, onClose, onAdd }: Props) {
  const { t } = useI18n();
  const [repoUrl, setRepoUrl] = useState(initialRepoUrl ?? "");
  const [folderName, setFolderName] = useState("");
  const [starting, setStarting] = useState(false);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [status, setStatus] = useState<CloneStatus | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);
  const [reposOpen, setReposOpen] = useState(false);
  const [repos, setRepos] = useState<GitHubRepoItem[]>([]);
  const [reposError, setReposError] = useState("");
  const [reposLoading, setReposLoading] = useState(false);
  const [repoQuery, setRepoQuery] = useState("");
  const backdropPressRef = useRef(false);

  const running = status?.state === "running";
  const done = status?.state === "done";
  const canClose = !starting && !running;
  const derivedName = repoUrl.trim() ? deriveRepoName(repoUrl) : "repo";
  const canStart = Boolean(repoUrl.trim()) && Boolean(parentPath) && !starting && !running;

  useEffect(() => {
    if (!taskId) return;
    let stopped = false;
    let misses = 0;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (stopped) return;
      try {
        const response = await fetch(`/api/github/clone-status?taskId=${encodeURIComponent(taskId)}`, { cache: "no-store" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json() as CloneStatus;
        if (stopped) return;
        misses = 0;
        setStatus(data);
        if (data.lines.length > 0) setLog((previous) => [...previous, ...data.lines].slice(-200));
        if (data.state !== "running") return;
      } catch {
        misses += 1;
        if (misses >= 3) {
          setStatus((previous) => previous
            ? { ...previous, state: "error", message: t("githubClone.taskLost") }
            : previous);
          return;
        }
      }
      if (!stopped) timer = setTimeout(tick, 700);
    };
    timer = setTimeout(tick, 400);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [taskId, t]);

  const toggleRepos = async () => {
    if (reposOpen) {
      setReposOpen(false);
      return;
    }
    setReposOpen(true);
    if (repos.length > 0 || reposLoading) return;
    setReposLoading(true);
    setReposError("");
    try {
      const query = parentPath ? `?cwd=${encodeURIComponent(parentPath)}` : "";
      const response = await fetch(`/api/github/repos${query}`, { cache: "no-store" });
      const body = await response.json().catch(() => ({})) as { items?: GitHubRepoItem[]; error?: string };
      setRepos(Array.isArray(body.items) ? body.items : []);
      setReposError(body.error ?? (response.ok ? "" : `HTTP ${response.status}`));
    } catch (error) {
      setReposError(errorMessage(error));
    } finally {
      setReposLoading(false);
    }
  };

  const pickRepo = (repo: GitHubRepoItem) => {
    setRepoUrl(repo.url);
    const short = repo.fullName.split("/").pop() || repo.fullName;
    setFolderName((previous) => previous.trim() || short);
    setReposOpen(false);
  };

  const startClone = async () => {
    const url = repoUrl.trim();
    if (!url || !parentPath || starting || running) return;
    setStarting(true);
    setActionError(null);
    setLog([]);
    setStatus(null);
    setTaskId(null);
    try {
      const response = await fetch("/api/github/clone", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          parent: parentPath,
          url,
          name: folderName.trim() || undefined,
        }),
      });
      const body = await response.json().catch(() => ({})) as {
        taskId?: string;
        path?: string;
        name?: string;
        error?: string;
      };
      if (!response.ok || !body.taskId || !body.path) {
        setActionError(body.error ?? `HTTP ${response.status}`);
        return;
      }
      if (body.name) setFolderName(body.name);
      setStatus({
        taskId: body.taskId,
        state: "running",
        phase: "preparing",
        percent: 0,
        message: "",
        path: body.path,
        lines: [],
        startedAt: Date.now(),
        endedAt: null,
      });
      setTaskId(body.taskId);
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setStarting(false);
    }
  };

  const filteredRepos = repoQuery.trim()
    ? repos.filter((repo) => {
      const query = repoQuery.trim().toLowerCase();
      return repo.fullName.toLowerCase().includes(query)
        || repo.description.toLowerCase().includes(query)
        || repo.language.toLowerCase().includes(query);
    })
    : repos;

  const phaseLabel = (phase: string) => {
    const key = PHASE_KEYS[phase];
    return key ? t(key) : phase;
  };

  return (
    <div
      className="motion-open-backdrop"
      data-github-clone-dialog="true"
      role="dialog"
      aria-modal="true"
      aria-label={t("githubClone.title")}
      style={{ position: "absolute", inset: 0, zIndex: 2, display: "flex", alignItems: "center", justifyContent: "center", padding: 12, background: "rgba(0,0,0,0.35)" }}
      onPointerDown={(event) => {
        backdropPressRef.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        const pressedBackdrop = backdropPressRef.current;
        backdropPressRef.current = false;
        if (pressedBackdrop && event.target === event.currentTarget && canClose) onClose();
      }}
      onPointerCancel={() => {
        backdropPressRef.current = false;
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape" && canClose) onClose();
      }}
    >
      <div className="motion-open-dialog" style={{ ...panelSurfaceStyle, width: 460, maxWidth: "100%", maxHeight: "100%", display: "flex", flexDirection: "column" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "12px 18px", borderBottom: "1px solid var(--border)", flexShrink: 0 }}>
          <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700 }}>{t("githubClone.title")}</div>
          <button
            type="button"
            onClick={onClose}
            disabled={!canClose}
            title={t("i18n.close")}
            aria-label={t("i18n.close")}
            style={{ padding: "2px 6px", border: 0, background: "none", color: "var(--text-muted)", fontSize: 20, lineHeight: 1, cursor: canClose ? "pointer" : "default", opacity: canClose ? 1 : 0.5 }}
          >
            ×
          </button>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 10, padding: "12px 18px", overflow: "auto", minHeight: 0 }}>
          <div style={{ color: parentPath ? "var(--text-dim)" : "var(--warning)", fontFamily: "var(--font-mono)", fontSize: 11, overflowWrap: "anywhere" }}>
            {parentPath ? t("githubClone.cloneInto", { path: parentPath }) : t("githubClone.pickFolderFirst")}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input
              data-github-clone-url="true"
              aria-label={t("githubClone.repositoryUrl")}
              value={repoUrl}
              placeholder={t("githubClone.urlPlaceholder")}
              autoFocus
              autoComplete="off"
              spellCheck={false}
              disabled={!canClose}
              onChange={(event) => {
                setRepoUrl(event.target.value);
                setActionError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void startClone();
                }
              }}
              style={{ ...textInputStyle, flex: 1 }}
            />
            <button
              type="button"
              className="directory-picker-action"
              onClick={() => void toggleRepos()}
              disabled={!canClose}
              title={t("githubClone.myRepositories")}
              style={{ ...secondaryButtonStyle, flexShrink: 0, cursor: canClose ? "pointer" : "default", opacity: canClose ? 1 : 0.6 }}
            >
              {t(reposOpen ? "githubClone.hideRepositories" : "githubClone.myRepositories")}
            </button>
          </div>

          {reposOpen && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6, border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-panel)", padding: 8 }}>
              <input
                aria-label={t("githubClone.searchRepositories")}
                placeholder={t("githubClone.searchRepositories")}
                value={repoQuery}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setRepoQuery(event.target.value)}
                style={{ ...textInputStyle, height: 30, width: "100%", boxSizing: "border-box" }}
              />
              <div style={{ display: "flex", flexDirection: "column", gap: 2, maxHeight: 180, overflow: "auto" }}>
                {reposLoading && (
                  <div style={{ padding: 6, color: "var(--text-dim)", fontSize: 11 }}>{t("githubClone.loadingRepositories")}</div>
                )}
                {!reposLoading && reposError && (
                  <div style={{ padding: 6, color: "var(--warning)", fontSize: 11 }}>{reposError}</div>
                )}
                {!reposLoading && !reposError && repos.length === 0 && (
                  <div style={{ padding: 6, color: "var(--text-dim)", fontSize: 11 }}>{t("githubClone.noRepositories")}</div>
                )}
                {!reposLoading && repos.length > 0 && filteredRepos.length === 0 && (
                  <div style={{ padding: 6, color: "var(--text-dim)", fontSize: 11 }}>{t("githubClone.noMatchingRepositories")}</div>
                )}
                {!reposLoading && filteredRepos.map((repo) => (
                  <button
                    key={repo.fullName}
                    type="button"
                    className="directory-picker-entry"
                    onClick={() => pickRepo(repo)}
                    title={repo.url}
                    style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: 6, padding: "5px 7px", border: 0, borderRadius: 5, background: "none", color: "var(--text-muted)", cursor: "pointer", textAlign: "left", fontSize: 11 }}
                  >
                    <span style={{ color: "var(--text)", fontFamily: "var(--font-mono)" }}>{repo.fullName}</span>
                    {repo.isPrivate && (
                      <span title={t("githubClone.privateRepository")} style={{ display: "inline-flex", alignItems: "center" }}>
                        <LockIcon />
                      </span>
                    )}
                    {repo.language && <span style={{ color: "var(--text-dim)" }}>{repo.language}</span>}
                    {repo.description && (
                      <span style={{ width: "100%", color: "var(--text-dim)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {repo.description}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </div>
          )}

          <input
            aria-label={t("githubClone.folderName")}
            value={folderName}
            placeholder={t("githubClone.folderNamePlaceholder", { name: derivedName })}
            autoComplete="off"
            spellCheck={false}
            disabled={!canClose}
            onChange={(event) => {
              setFolderName(event.target.value);
              setActionError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void startClone();
              }
            }}
            style={{ ...textInputStyle, width: "100%", boxSizing: "border-box" }}
          />

          {(actionError || status?.state === "error") && (
            <div role="alert" style={{ color: "var(--danger)", fontSize: 11, lineHeight: 1.4, overflowWrap: "anywhere" }}>
              {actionError ?? status?.message ?? t("githubClone.cloneFailed")}
            </div>
          )}

          {status && (running || done) && (
            <div data-github-clone-progress="true" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {running && (
                <div style={{ height: 4, borderRadius: 2, background: "var(--bg-hover)", overflow: "hidden" }}>
                  <div style={{ height: "100%", width: `${Math.max(2, Math.min(100, status.percent))}%`, background: "var(--accent)", transition: "width 0.2s ease" }} />
                </div>
              )}
              <div style={{ color: "var(--text-muted)", fontSize: 11, overflowWrap: "anywhere" }}>
                {done ? t("githubClone.done", { path: status.path }) : t("githubClone.progress", { phase: phaseLabel(status.phase), percent: status.percent })}
              </div>
              {running && log.length > 0 && (
                <div style={{ color: "var(--text-dim)", fontFamily: "var(--font-mono)", fontSize: 10, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                  {log.slice(-3).join("\n")}
                </div>
              )}
            </div>
          )}
        </div>

        <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 8, padding: "10px 18px", borderTop: "1px solid var(--border)", flexShrink: 0 }}>
          <button
            type="button"
            className="directory-picker-action"
            onClick={onClose}
            disabled={!canClose}
            style={{ ...secondaryButtonStyle, cursor: canClose ? "pointer" : "default", opacity: canClose ? 1 : 0.6 }}
          >
            {t("i18n.cancel")}
          </button>
          {done && status ? (
            <button
              type="button"
              className="directory-picker-action"
              data-github-clone-add="true"
              onClick={() => onAdd(status.path)}
              style={{ ...primaryButtonStyle, cursor: "pointer" }}
            >
              {t("githubClone.addProject")}
            </button>
          ) : (
            <button
              type="button"
              className="directory-picker-action"
              data-github-clone-start="true"
              onClick={() => void startClone()}
              disabled={!canStart}
              style={{ ...primaryButtonStyle, cursor: canStart ? "pointer" : "default", opacity: canStart ? 1 : 0.6 }}
            >
              {starting ? t("githubClone.starting") : t("githubClone.startClone")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
