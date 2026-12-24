"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useI18n } from "@/hooks/useI18n";
import { formatRelativeTime } from "@/lib/i18n/format";
import type { GitCommitDetail, GitCommitFile, GitFileStatus, GitStatusResponse } from "@/lib/git-types";
import type { GitOverview, GitOpAction } from "@/lib/git-source-control";

interface Props {
  cwd: string | null;
  /** Opens a changed file's diff in the right panel (existing file tab with diff mode). */
  onOpenFile: (filePath: string, options?: { commit?: string }) => void;
  refreshKey?: number;
}

const iconButton: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  width: 24,
  height: 24,
  padding: 0,
  border: "none",
  borderRadius: 4,
  background: "transparent",
  color: "var(--text-muted)",
  cursor: "pointer",
  flexShrink: 0,
};

const sectionHeader: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 6,
  padding: "4px 8px 2px 10px",
  color: "var(--text-muted)",
  fontSize: 11,
  fontWeight: 600,
};

function relativeLabel(filePath: string, base: string): string {
  const normalizedFile = filePath.replaceAll("\\", "/");
  const normalizedBase = base.replaceAll("\\", "/").replace(/\/+$/, "");
  if (normalizedFile.startsWith(`${normalizedBase}/`)) return normalizedFile.slice(normalizedBase.length + 1);
  const segments = normalizedFile.split("/");
  return segments.slice(-2).join("/");
}

function isStaged(file: GitFileStatus): boolean {
  return file.indexStatus !== " " && file.indexStatus !== "?";
}

function isUnstaged(file: GitFileStatus): boolean {
  return file.worktreeStatus !== " ";
}

const STATUS_COLORS: Record<GitFileStatus["code"], string> = {
  M: "var(--warning)",
  A: "var(--success)",
  D: "var(--danger)",
  R: "var(--warning)",
  U: "var(--success)",
  C: "var(--danger)",
};

const STATUS_LETTERS: Record<GitFileStatus["code"], string> = {
  M: "M",
  A: "A",
  D: "D",
  R: "R",
  U: "U",
  C: "C",
};

/**
 * VS Code style source control in the left sidebar: branch switch/create, sync
 * with ahead/behind counts, staged and unstaged change lists (stage, unstage,
 * open diff), a commit message box and the recent commit list.
 */
export function GitPanel({ cwd, onOpenFile, refreshKey = 0 }: Props) {
  const { t, locale } = useI18n();
  const [status, setStatus] = useState<GitStatusResponse | null>(null);
  const [overview, setOverview] = useState<GitOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [newBranchOpen, setNewBranchOpen] = useState(false);
  const [newBranchName, setNewBranchName] = useState("");
  const [reloadTick, setReloadTick] = useState(0);
  const [expandedCommits, setExpandedCommits] = useState<Set<string>>(() => new Set());
  const [commitFiles, setCommitFiles] = useState<Record<string, { loading: boolean; files: GitCommitFile[]; error?: string }>>({});
  const branchBoxRef = useRef<HTMLDivElement>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);

  const refresh = useCallback(() => setReloadTick((tick) => tick + 1), []);

  useEffect(() => {
    setExpandedCommits(new Set());
    setCommitFiles({});
  }, [cwd]);

  const toggleCommit = useCallback((hash: string) => {
    const opening = !expandedCommits.has(hash);
    setExpandedCommits((prev) => {
      const next = new Set(prev);
      if (next.has(hash)) next.delete(hash);
      else next.add(hash);
      return next;
    });
    const cached = commitFiles[hash];
    if (!opening || !cwd || (cached && !cached.error)) return;
    setCommitFiles((prev) => ({ ...prev, [hash]: { loading: true, files: [] } }));
    const params = new URLSearchParams({ cwd, hash });
    fetch(`/api/git/commit?${params.toString()}`, { cache: "no-store" })
      .then(async (response) => {
        const body = await response.json().catch(() => ({})) as Partial<GitCommitDetail> & { error?: string };
        if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
        return body as GitCommitDetail;
      })
      .then((detail) => setCommitFiles((prev) => ({ ...prev, [hash]: { loading: false, files: detail.files ?? [] } })))
      .catch((failure) => setCommitFiles((prev) => ({
        ...prev,
        [hash]: { loading: false, files: [], error: failure instanceof Error ? failure.message : String(failure) },
      })));
  }, [commitFiles, cwd, expandedCommits]);

  useEffect(() => {
    if (!cwd) {
      setStatus(null);
      setOverview(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    void Promise.all([
      fetch(`/api/git/status?cwd=${encodeURIComponent(cwd)}`, { signal: controller.signal, cache: "no-store" }).then((r) => (r.ok ? r.json() as Promise<GitStatusResponse> : null)),
      fetch(`/api/git/overview?cwd=${encodeURIComponent(cwd)}`, { signal: controller.signal, cache: "no-store" }).then((r) => (r.ok ? r.json() as Promise<GitOverview> : null)),
    ])
      .then(([nextStatus, nextOverview]) => {
        if (controller.signal.aborted) return;
        setStatus(nextStatus);
        setOverview(nextOverview);
      })
      .catch(() => { /* stay with what was shown */ })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [cwd, reloadTick, refreshKey]);

  const runOp = useCallback(async (action: GitOpAction, label: string, payload: Record<string, unknown> = {}) => {
    if (!cwd || busy) return false;
    setBusy(label);
    setError(null);
    try {
      const response = await fetch("/api/git/ops", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, action, ...payload }),
      });
      const body = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) {
        setError(body.error ?? `HTTP ${response.status}`);
        return false;
      }
      refresh();
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return false;
    } finally {
      setBusy(null);
    }
  }, [busy, cwd, refresh]);

  // Branch menu closes on outside press or Escape.
  useEffect(() => {
    if (!branchMenuOpen) return;
    const onPointer = (event: PointerEvent) => {
      if (branchBoxRef.current?.contains(event.target as Node)) return;
      setBranchMenuOpen(false);
      setNewBranchOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setBranchMenuOpen(false);
      setNewBranchOpen(false);
    };
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [branchMenuOpen]);

  const files = useMemo(() => (status?.isGitRepository ? status.files : []), [status]);
  const staged = useMemo(() => files.filter(isStaged), [files]);
  const unstaged = useMemo(() => files.filter(isUnstaged), [files]);
  const base = cwd ?? "";

  const submitCommit = useCallback(async () => {
    const trimmed = message.trim();
    if (!trimmed || busy) return;
    // VSCode-like: commit staged changes; when nothing is staged yet, stage everything first.
    if (staged.length === 0 && unstaged.length > 0) {
      const stagedOk = await runOp("stage", t("git.stageAll"));
      if (!stagedOk) return;
    }
    const ok = await runOp("commit", t("git.commit"), { message: trimmed });
    if (ok) setMessage("");
  }, [busy, message, runOp, staged.length, t, unstaged.length]);

  if (!cwd) {
    return <div style={{ padding: 16, color: "var(--text-dim)", fontSize: 12 }}>{t("git.noProject")}</div>;
  }
  if (overview && !overview.isGitRepository) {
    return (
      <div style={{ padding: 16, color: "var(--text-dim)", fontSize: 12, lineHeight: 1.5 }}>
        {t("git.notRepository")}
      </div>
    );
  }
  const branch = overview?.branch ?? "";

  const openFile = (file: GitFileStatus) => onOpenFile(file.filePath);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0, fontSize: 12 }}>
      {/* Branch + sync header */}
      <div ref={branchBoxRef} style={{ position: "relative", padding: "8px 8px 6px", borderBottom: "1px solid var(--border)", flexShrink: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button
            type="button"
            onClick={() => setBranchMenuOpen((open) => !open)}
            aria-haspopup="menu"
            aria-expanded={branchMenuOpen}
            title={t("git.branch")}
            style={{
              display: "flex", alignItems: "center", gap: 6,
              flex: 1, minWidth: 0, height: 28, padding: "0 8px",
              border: "1px solid var(--border)", borderRadius: 5,
              background: "var(--bg)", color: "var(--text)", cursor: "pointer", fontSize: 12,
            }}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ color: "var(--accent)", flexShrink: 0 }}>
              <line x1="6" y1="3" x2="6" y2="15" /><circle cx="18" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M18 9a9 9 0 0 1-9 9" />
            </svg>
            <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", textAlign: "left" }}>
              {branch || t("git.detached")}
            </span>
            {overview?.upstream ? (
              <span style={{ color: "var(--text-dim)", fontSize: 10.5, flexShrink: 0 }}>
                {overview.behind > 0 ? `↓${overview.behind}` : ""}{overview.ahead > 0 ? ` ↑${overview.ahead}` : ""}
              </span>
            ) : null}
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ opacity: 0.7, flexShrink: 0 }}>
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </button>
        </div>
        {overview?.isGitRepository && (
          <div style={{ marginTop: 6 }}>
            {overview.upstream || overview.remotes.length > 0 ? (
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={() => void runOp("sync", t("git.sync"))}
                title={t("git.sync")}
                style={{
                  width: "100%", height: 28, borderRadius: 5, border: "none",
                  background: overview.ahead + overview.behind > 0 ? "var(--accent)" : "var(--bg-hover)",
                  color: overview.ahead + overview.behind > 0 ? "#fff" : "var(--text)",
                  cursor: busy ? "default" : "pointer", fontSize: 12, opacity: busy ? 0.6 : 1,
                  display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
                }}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 12a9 9 0 0 1-15.5 6.4L3 16" /><path d="M3 12a9 9 0 0 1 15.5-6.4L21 8" /><polyline points="21 3 21 8 16 8" /><polyline points="3 21 3 16 8 16" />
                </svg>
                {overview.upstream
                  ? (overview.ahead + overview.behind > 0
                    ? t("git.syncCounts", { behind: overview.behind, ahead: overview.ahead })
                    : t("git.sync"))
                  : t("git.publish")}
              </button>
            ) : null}
          </div>
        )}
        {branchMenuOpen && overview?.isGitRepository && (
          <div
            role="menu"
            aria-label={t("git.branch")}
            style={{
              position: "absolute", top: "100%", left: 8, right: 8, zIndex: 40,
              maxHeight: 280, overflowY: "auto",
              background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 6,
              boxShadow: "0 10px 26px rgba(0,0,0,0.22)", padding: 4,
            }}
          >
            {overview.branches.map((name) => {
              const current = name === branch;
              return (
                <button
                  key={name}
                  type="button"
                  role="menuitem"
                  onClick={() => { setBranchMenuOpen(false); void runOp("switchBranch", t("git.branch"), { name }); }}
                  style={{
                    display: "flex", alignItems: "center", gap: 6, width: "100%",
                    padding: "5px 8px", border: "none", borderRadius: 4,
                    background: current ? "var(--bg-selected)" : "transparent",
                    color: "var(--text)", cursor: "pointer", fontSize: 12, textAlign: "left",
                  }}
                  onMouseEnter={(event) => { if (!current) event.currentTarget.style.background = "var(--bg-hover)"; }}
                  onMouseLeave={(event) => { event.currentTarget.style.background = current ? "var(--bg-selected)" : "transparent"; }}
                >
                  <span style={{ width: 12, color: "var(--accent)", flexShrink: 0 }}>{current ? "✓" : ""}</span>
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{name}</span>
                </button>
              );
            })}
            <div style={{ height: 1, background: "var(--border)", margin: "4px 0" }} />
            {newBranchOpen ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const name = newBranchName.trim();
                  if (!name) return;
                  setBranchMenuOpen(false);
                  setNewBranchOpen(false);
                  setNewBranchName("");
                  void runOp("createBranch", t("git.newBranch"), { name });
                }}
                style={{ display: "flex", gap: 4, padding: 4 }}
              >
                <input
                  autoFocus
                  value={newBranchName}
                  onChange={(event) => setNewBranchName(event.target.value)}
                  placeholder={t("git.branchNamePlaceholder")}
                  aria-label={t("git.branchNamePlaceholder")}
                  style={{ flex: 1, minWidth: 0, height: 26, padding: "0 6px", border: "1px solid var(--border)", borderRadius: 4, background: "var(--bg)", color: "var(--text)", fontSize: 12 }}
                />
                <button type="submit" style={{ height: 26, padding: "0 8px", border: "none", borderRadius: 4, background: "var(--accent)", color: "#fff", cursor: "pointer", fontSize: 11 }}>
                  {t("git.create")}
                </button>
              </form>
            ) : (
              <button
                type="button"
                role="menuitem"
                onClick={() => setNewBranchOpen(true)}
                style={{ display: "flex", alignItems: "center", gap: 6, width: "100%", padding: "5px 8px", border: "none", borderRadius: 4, background: "transparent", color: "var(--text)", cursor: "pointer", fontSize: 12, textAlign: "left" }}
                onMouseEnter={(event) => { event.currentTarget.style.background = "var(--bg-hover)"; }}
                onMouseLeave={(event) => { event.currentTarget.style.background = "transparent"; }}
              >
                <span style={{ width: 12, flexShrink: 0 }}>+</span>
                <span>{t("git.newBranch")}</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Commit box */}
      <div style={{ padding: "8px 8px 6px", borderBottom: "1px solid var(--border)", flexShrink: 0 }}>
        <textarea
          ref={messageRef}
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void submitCommit();
            }
          }}
          placeholder={t("git.commitPlaceholder", { branch: branch || "HEAD" })}
          aria-label={t("git.commit")}
          rows={2}
          style={{
            width: "100%", boxSizing: "border-box", resize: "vertical", minHeight: 44, maxHeight: 160,
            padding: "6px 8px", border: "1px solid var(--border)", borderRadius: 5,
            background: "var(--bg)", color: "var(--text)", fontSize: 12, fontFamily: "inherit", outline: "none",
          }}
        />
        <button
          type="button"
          onClick={() => void submitCommit()}
          disabled={Boolean(busy) || !message.trim()}
          title={t("git.commit")}
          style={{
            width: "100%", height: 28, marginTop: 6, borderRadius: 5, border: "none",
            background: "var(--accent)", color: "#fff", cursor: busy || !message.trim() ? "default" : "pointer",
            fontSize: 12, opacity: busy || !message.trim() ? 0.55 : 1,
          }}
        >
          {t("git.commit")}
        </button>
        {error && (
          <div role="alert" style={{ marginTop: 6, color: "var(--danger)", fontSize: 11, lineHeight: 1.4, wordBreak: "break-word" }}>
            {error}
          </div>
        )}
      </div>

      {/* Changes + commits */}
      <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
        <div style={sectionHeader}>
          <span style={{ flex: 1 }}>{t("git.changes")} ({files.length})</span>
          <button type="button" style={iconButton} title={t("git.stageAll")} aria-label={t("git.stageAll")} disabled={Boolean(busy) || unstaged.length === 0} onClick={() => void runOp("stage", t("git.stageAll"))}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
          </button>
          <button type="button" style={iconButton} title={t("git.unstageAll")} aria-label={t("git.unstageAll")} disabled={Boolean(busy) || staged.length === 0} onClick={() => void runOp("unstage", t("git.unstageAll"))}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12" /></svg>
          </button>
          <button type="button" style={iconButton} title={t("git.refresh")} aria-label={t("git.refresh")} onClick={refresh}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.6-6.4" /><polyline points="21 3 21 9 15 9" /></svg>
          </button>
        </div>
        {loading && !status ? (
          <div style={{ padding: "8px 10px", color: "var(--text-dim)", fontSize: 11 }}>…</div>
        ) : null}
        {status?.isGitRepository && files.length === 0 ? (
          <div style={{ padding: "6px 10px 8px", color: "var(--text-dim)", fontSize: 11 }}>{t("git.noChanges")}</div>
        ) : null}

        {staged.length > 0 && (
          <>
            <div style={{ ...sectionHeader, paddingTop: 8 }}>{t("git.stagedChanges")} ({staged.length})</div>
            {staged.map((file) => (
              <ChangeRow key={`staged:${file.filePath}`} file={file} label={relativeLabel(file.filePath, base)} actionLabel={t("git.unstage")} actionKind="unstage" disabled={Boolean(busy)} onOpen={() => openFile(file)} onAction={() => void runOp("unstage", t("git.unstage"), { paths: [file.filePath] })} />
            ))}
          </>
        )}
        {unstaged.length > 0 && (
          <>
            <div style={{ ...sectionHeader, paddingTop: 8 }}>{t("git.changes")} ({unstaged.length})</div>
            {unstaged.map((file) => (
              <ChangeRow key={`unstaged:${file.filePath}`} file={file} label={relativeLabel(file.filePath, base)} actionLabel={t("git.stage")} actionKind="stage" disabled={Boolean(busy)} onOpen={() => openFile(file)} onAction={() => void runOp("stage", t("git.stage"), { paths: [file.filePath] })} />
            ))}
          </>
        )}

        {/* Commit history */}
        {overview?.isGitRepository && (
          <div style={{ marginTop: 10, borderTop: "1px solid var(--border)", paddingTop: 4 }}>
            <div style={sectionHeader}>{t("git.commitHistory")}</div>
            {overview.commits.length === 0 ? (
              <div style={{ padding: "6px 10px", color: "var(--text-dim)", fontSize: 11 }}>{t("git.noCommits")}</div>
            ) : (
              overview.commits.map((commit, index) => {
                const expanded = expandedCommits.has(commit.hash);
                const detail = commitFiles[commit.hash];
                return (
                  <div key={commit.hash}>
                    <button
                      type="button"
                      onClick={() => toggleCommit(commit.hash)}
                      aria-expanded={expanded}
                      aria-label={`${commit.subject} (${commit.shortHash})`}
                      title={`${commit.shortHash} · ${commit.author}\n${commit.subject}`}
                      style={{
                        display: "flex", alignItems: "flex-start", gap: 6, width: "100%",
                        padding: "3px 10px 3px 8px", border: "none", background: "transparent",
                        color: "var(--text)", cursor: "pointer", fontSize: 12, textAlign: "left",
                      }}
                      onMouseEnter={(event) => { event.currentTarget.style.background = "var(--bg-hover)"; }}
                      onMouseLeave={(event) => { event.currentTarget.style.background = "transparent"; }}
                    >
                      <span aria-hidden="true" style={{ display: "flex", flexDirection: "column", alignItems: "center", width: 10, flexShrink: 0, alignSelf: "stretch" }}>
                        <span style={{ width: 2, flex: 1, background: index === 0 ? "transparent" : "var(--border)", minHeight: 4 }} />
                        <span style={{ width: index === 0 ? 8 : 6, height: index === 0 ? 8 : 6, borderRadius: "50%", border: `1.5px solid ${index === 0 ? "var(--accent)" : "var(--text-dim)"}`, background: index === 0 ? "var(--accent)" : "var(--bg)", flexShrink: 0 }} />
                        <span style={{ width: 2, flex: 1, background: "var(--border)", minHeight: 4 }} />
                      </span>
                      <span style={{ minWidth: 0, flex: 1 }}>
                        <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                          <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0, color: "var(--text-dim)", transform: expanded ? "rotate(90deg)" : "none", transition: "transform 120ms ease-out" }}>
                            <path d="m9 6 6 6-6 6" />
                          </svg>
                          <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--text)", fontSize: 11.5 }}>{commit.subject}</span>
                        </span>
                        <span style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap", marginTop: 1 }}>
                          {commit.refs.map((ref) => (
                            <span key={ref} style={{ padding: "0 5px", borderRadius: 999, fontSize: 10, lineHeight: "15px", background: "var(--bg-hover)", color: "var(--text-muted)", whiteSpace: "nowrap" }}>
                              {ref.replace(/^HEAD -> /, "")}
                            </span>
                          ))}
                          <span style={{ color: "var(--text-dim)", fontSize: 10.5 }}>{formatRelativeTime(commit.date, locale)}</span>
                        </span>
                      </span>
                    </button>
                    {expanded && (
                      <div style={{ display: "flex", flexDirection: "column", gap: 1, padding: "1px 8px 6px 26px" }}>
                        {detail?.loading && (
                          <div role="status" style={{ padding: "2px 4px", color: "var(--text-dim)", fontSize: 11 }}>{t("i18n.loading")}</div>
                        )}
                        {detail?.error && (
                          <div role="alert" style={{ padding: "2px 4px", color: "var(--danger)", fontSize: 11, lineHeight: 1.4, wordBreak: "break-word" }}>{detail.error}</div>
                        )}
                        {detail && !detail.loading && !detail.error && detail.files.length === 0 && (
                          <div style={{ padding: "2px 4px", color: "var(--text-dim)", fontSize: 11 }}>{t("git.noCommitFiles")}</div>
                        )}
                        {detail?.files.map((file) => (
                          <CommitFileRow key={`${file.code}:${file.filePath}`} file={file} label={relativeLabel(file.filePath, base)} onOpen={() => onOpenFile(file.filePath, { commit: commit.hash })} />
                        ))}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function CommitFileRow({ file, label, onOpen }: { file: GitCommitFile; label: string; onOpen: () => void }) {
  const hasStats = !file.binary && (file.additions !== undefined || file.deletions !== undefined);
  return (
    <button
      type="button"
      onClick={onOpen}
      title={file.oldFilePath ? `${file.oldFilePath} → ${file.filePath}` : file.path}
      aria-label={`${label} (${file.code})`}
      style={{
        display: "flex", alignItems: "center", gap: 5, width: "100%", minWidth: 0,
        padding: "3px 5px", border: "none", borderRadius: 4, background: "transparent",
        color: "var(--text)", cursor: "pointer", fontSize: 11.5, textAlign: "left",
      }}
      onMouseEnter={(event) => { event.currentTarget.style.background = "var(--bg-hover)"; }}
      onMouseLeave={(event) => { event.currentTarget.style.background = "transparent"; }}
    >
      <span style={{ width: 12, textAlign: "center", flexShrink: 0, color: STATUS_COLORS[file.code], fontWeight: 700, fontSize: 11 }}>
        {STATUS_LETTERS[file.code]}
      </span>
      <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{label}</span>
      {hasStats && (
        <span style={{ display: "flex", gap: 4, flexShrink: 0, fontSize: 10.5, fontVariantNumeric: "tabular-nums" }}>
          {file.additions !== undefined && <span style={{ color: "var(--success)" }}>+{file.additions}</span>}
          {file.deletions !== undefined && <span style={{ color: "var(--danger)" }}>-{file.deletions}</span>}
        </span>
      )}
    </button>
  );
}

function ChangeRow({
  file,
  label,
  actionLabel,
  actionKind,
  disabled,
  onOpen,
  onAction,
}: {
  file: GitFileStatus;
  label: string;
  actionLabel: string;
  actionKind: "stage" | "unstage";
  disabled: boolean;
  onOpen: () => void;
  onAction: () => void;
}) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 2, padding: "0 6px 0 4px" }}>
      <button
        type="button"
        onClick={onOpen}
        title={`${label} (${file.code})`}
        style={{
          display: "flex", alignItems: "center", gap: 6, flex: 1, minWidth: 0,
          padding: "4px 6px", border: "none", borderRadius: 4, background: "transparent",
          color: "var(--text)", cursor: "pointer", fontSize: 12, textAlign: "left",
        }}
        onMouseEnter={(event) => { event.currentTarget.style.background = "var(--bg-hover)"; }}
        onMouseLeave={(event) => { event.currentTarget.style.background = "transparent"; }}
      >
        <span style={{ width: 12, textAlign: "center", flexShrink: 0, color: STATUS_COLORS[file.code], fontWeight: 700, fontSize: 11 }}>
          {STATUS_LETTERS[file.code]}
        </span>
        <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{label}</span>
      </button>
      <button
        type="button"
        onClick={onAction}
        disabled={disabled}
        title={actionLabel}
        aria-label={`${actionLabel}: ${label}`}
        style={{ ...iconButton, opacity: disabled ? 0.4 : 1 }}
        onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; }}
        onMouseLeave={(event) => { event.currentTarget.style.color = "var(--text-muted)"; }}
      >
        {actionKind === "stage" ? (
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
        ) : (
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12" /></svg>
        )}
      </button>
    </div>
  );
}
