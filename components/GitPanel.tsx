"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import { openStackedDialog } from "@/lib/stacked-dialog";
import { useScrollbarVisibility } from "@/hooks/useScrollbarVisibility";
import { formatRelativeTime } from "@/lib/i18n/format";
import type { GitCommitDetail, GitCommitFile, GitFileStatus, GitStatusResponse } from "@/lib/git-types";
import type { GitOverview, GitOpAction } from "@/lib/git-source-control";
import type { NewSessionTarget, ProjectChoice } from "@/lib/new-session-context";
import type { GitHubRepoItem } from "@/lib/github-repos";
import { DirectoryPicker } from "./DirectoryPicker";

interface Props {
  cwd: string | null;
  /** Opens a changed file in the right panel: its diff, or the source itself. */
  onOpenFile: (filePath: string, options?: { commit?: string; modeHint?: "diff" | "source" }) => void;
  refreshKey?: number;
  /** Every project the sidebar knows, for the project switcher in the header. */
  projects?: readonly ProjectChoice[];
  activeProjectKey?: string | null;
  onSelectProject?: (target: NewSessionTarget) => void;
  /** Adds a validated project folder and enters it (AppShell's add-project flow). */
  onAddProject?: (target: { cwd: string; root: string; key: string }) => void | Promise<void>;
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

const menuStyle: CSSProperties = {
  position: "absolute",
  zIndex: 60,
  minWidth: 190,
  maxHeight: 300,
  overflowY: "auto",
  background: "var(--bg-panel)",
  border: "1px solid var(--border)",
  borderRadius: 6,
  boxShadow: "0 10px 26px rgba(0,0,0,0.22)",
  padding: 4,
};

const menuItemStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  width: "100%",
  padding: "5px 8px",
  border: "none",
  borderRadius: 4,
  background: "transparent",
  color: "var(--text)",
  cursor: "pointer",
  fontSize: 12,
  textAlign: "left",
};

type GitPane = "changes" | "history";

const PANE_ORDER_KEY = "pi-web-git-pane-order";
const PANE_HEIGHT_KEY = "pi-web-git-changes-height";
const MIN_PANE_HEIGHT = 90;
const DEFAULT_TOP_HEIGHT = 220;

// --- Small inline icons -----------------------------------------------------

const stroke = { fill: "none", stroke: "currentColor", strokeWidth: 1.9, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };

function BranchGlyph({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <line x1="6" y1="3" x2="6" y2="15" /><circle cx="18" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M18 9a9 9 0 0 1-9 9" />
    </svg>
  );
}

function CloudGlyph({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path fill="currentColor" d="M17.5 19a4.5 4.5 0 0 0 .5-8.97A6 6 0 0 0 6.2 9.2 4.5 4.5 0 0 0 7 19z" />
    </svg>
  );
}

function TargetGlyph({ size = 11 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...stroke} strokeWidth={2} aria-hidden="true">
      <circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function RepoGlyph({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </svg>
  );
}

function SparkleGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" {...stroke} strokeWidth={1.8} aria-hidden="true">
      <path d="M11 3l1.7 4.8L17.5 9.5l-4.8 1.7L11 16l-1.7-4.8L4.5 9.5l4.8-1.7z" />
      <path d="M19 14l.8 2.2L22 17l-2.2.8L19 20l-.8-2.2L16 17l2.2-.8z" />
    </svg>
  );
}

function MoreGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="5" cy="12" r="1.6" fill="currentColor" /><circle cx="12" cy="12" r="1.6" fill="currentColor" /><circle cx="19" cy="12" r="1.6" fill="currentColor" />
    </svg>
  );
}

function SyncGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" {...stroke} strokeWidth={2} aria-hidden="true">
      <path d="M21 12a9 9 0 0 1-15.5 6.4L3 16" /><path d="M3 12a9 9 0 0 1 15.5-6.4L21 8" /><polyline points="21 3 21 8 16 8" /><polyline points="3 21 3 16 8 16" />
    </svg>
  );
}

function FetchGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M12 4v11" /><polyline points="7 11 12 16 17 11" /><path d="M5 20h14" />
    </svg>
  );
}

function PullGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M12 3v14" /><polyline points="7 12 12 17 17 12" /><path d="M5 21h14" />
    </svg>
  );
}

function PushGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M12 21V7" /><polyline points="7 12 12 7 17 12" /><path d="M5 3h14" />
    </svg>
  );
}

function RefreshGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M21 12a9 9 0 1 1-2.6-6.4" /><polyline points="21 3 21 9 15 9" />
    </svg>
  );
}

function PlusGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" {...stroke} strokeWidth={2} aria-hidden="true">
      <line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}

function MinusGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" {...stroke} strokeWidth={2} aria-hidden="true">
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}

function DiscardGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M9 14 4 9l5-5" /><path d="M4 9h10a6 6 0 0 1 0 12h-3" />
    </svg>
  );
}

function FileGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><polyline points="14 3 14 8 19 8" />
    </svg>
  );
}

function GripGlyph() {
  return (
    <svg width="9" height="13" viewBox="0 0 10 14" aria-hidden="true" style={{ flexShrink: 0 }}>
      <circle cx="2.5" cy="2.5" r="1.1" fill="currentColor" /><circle cx="7.5" cy="2.5" r="1.1" fill="currentColor" />
      <circle cx="2.5" cy="7" r="1.1" fill="currentColor" /><circle cx="7.5" cy="7" r="1.1" fill="currentColor" />
      <circle cx="2.5" cy="11.5" r="1.1" fill="currentColor" /><circle cx="7.5" cy="11.5" r="1.1" fill="currentColor" />
    </svg>
  );
}

function TagGlyph() {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M20 12 12 20l-8-8V4h8z" /><circle cx="8" cy="8" r="1.4" fill="currentColor" stroke="none" />
    </svg>
  );
}

// --- Helpers ----------------------------------------------------------------

function relativeLabel(filePath: string, base: string): string {
  const normalizedFile = filePath.replaceAll("\\", "/");
  const normalizedBase = base.replaceAll("\\", "/").replace(/\/+$/, "");
  if (normalizedFile.startsWith(`${normalizedBase}/`)) return normalizedFile.slice(normalizedBase.length + 1);
  const segments = normalizedFile.split("/");
  return segments.slice(-2).join("/");
}

function baseName(filePath: string): string {
  const normalized = filePath.replaceAll("\\", "/").replace(/\/+$/, "");
  const segments = normalized.split("/").filter(Boolean);
  return segments.at(-1) ?? filePath;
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

type RefKind = "local-current" | "local" | "remote" | "tag" | "other";

function classifyRef(rawRef: string, overview: GitOverview, branch: string): { name: string; kind: RefKind } {
  const name = rawRef.replace(/^HEAD -> /, "");
  if (name.startsWith("tag: ")) return { name: name.slice(5), kind: "tag" };
  if (branch && name === branch) return { name, kind: "local-current" };
  if (overview.branches.includes(name)) return { name, kind: "local" };
  if (overview.remotes.some((remote) => name === remote || name.startsWith(`${remote}/`))) {
    const short = name.includes("/") ? name.slice(name.indexOf("/") + 1) : name;
    return { name: short, kind: "remote" };
  }
  if (name.includes("/")) return { name: name.slice(name.indexOf("/") + 1), kind: "remote" };
  return { name, kind: "other" };
}

function RefBadge({ rawRef, overview, branch }: { rawRef: string; overview: GitOverview; branch: string }) {
  const { t } = useI18n();
  const { name, kind } = classifyRef(rawRef, overview, branch);
  const title = kind === "tag"
    ? `${t("git.tag")}: ${name}`
    : kind === "remote"
      ? `${t("git.remoteBranch")}: ${rawRef.replace(/^HEAD -> /, "")}`
      : `${t("git.localBranch")}: ${name}`;
  const local = kind === "local-current" || kind === "local";
  const current = kind === "local-current";
  const remote = kind === "remote";
  return (
    <span
      title={title}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 3,
        padding: "0 5px",
        borderRadius: 999,
        fontSize: 10,
        lineHeight: "16px",
        fontWeight: current ? 600 : 500,
        whiteSpace: "nowrap",
        flexShrink: 0,
        border: `1px solid ${current ? "var(--accent)" : remote ? "var(--text-muted)" : "var(--border)"}`,
        background: current ? "var(--bg-selected)" : remote ? "var(--bg-hover)" : "var(--bg-panel)",
        color: current ? "var(--accent)" : remote ? "var(--text)" : "var(--text-muted)",
      }}
    >
      {local ? <TargetGlyph size={10} /> : remote ? <CloudGlyph size={11} /> : kind === "tag" ? <TagGlyph /> : null}
      <span>{name}</span>
    </span>
  );
}

function MenuItem({
  icon,
  label,
  hint,
  disabled = false,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  hint?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      title={hint ? `${label} — ${hint}` : label}
      disabled={disabled}
      onClick={onClick}
      style={{ ...menuItemStyle, opacity: disabled ? 0.45 : 1, cursor: disabled ? "default" : "pointer" }}
      onMouseEnter={(event) => { if (!disabled) event.currentTarget.style.background = "var(--bg-hover)"; }}
      onMouseLeave={(event) => { event.currentTarget.style.background = "transparent"; }}
    >
      <span style={{ display: "flex", width: 14, justifyContent: "center", color: "var(--text-muted)", flexShrink: 0 }}>{icon}</span>
      <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{label}</span>
      {hint && <span style={{ color: "var(--text-dim)", fontSize: 10, flexShrink: 0 }}>{hint}</span>}
    </button>
  );
}

function ToolbarButton({
  label,
  hint,
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  hint?: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={hint ? `${label} — ${hint}` : label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      style={{ ...iconButton, width: 22, height: 22, opacity: disabled ? 0.35 : hint ? 0.65 : 1, cursor: disabled ? "default" : "pointer" }}
      onMouseEnter={(event) => { if (!disabled) event.currentTarget.style.color = "var(--text)"; }}
      onMouseLeave={(event) => { event.currentTarget.style.color = "var(--text-muted)"; }}
    >
      {children}
    </button>
  );
}

/**
 * VS Code style source control in the left sidebar: repository and branch
 * switch/create, sync with ahead/behind counts, a "more actions" menu, staged
 * and unstaged change lists (stage, unstage, discard, open diff/source), a
 * commit message box, a git output pane and the recent commit list with
 * local/remote branch badges.
 */
export function GitPanel({ cwd, onOpenFile, refreshKey = 0, projects = [], activeProjectKey = null, onSelectProject, onAddProject }: Props) {
  const { t, locale } = useI18n();
  const [status, setStatus] = useState<GitStatusResponse | null>(null);
  const [overview, setOverview] = useState<GitOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "error" | "info"; text: string } | null>(null);
  const [output, setOutput] = useState("");
  const [outputOpen, setOutputOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [generatingMessage, setGeneratingMessage] = useState(false);
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [newBranchOpen, setNewBranchOpen] = useState(false);
  const [newBranchName, setNewBranchName] = useState("");
  const [newBranchError, setNewBranchError] = useState<string | null>(null);
  const [moreMenu, setMoreMenu] = useState<"header" | "history" | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [expandedCommits, setExpandedCommits] = useState<Set<string>>(() => new Set());
  const [commitFiles, setCommitFiles] = useState<Record<string, { loading: boolean; files: GitCommitFile[]; error?: string }>>({});
  const [paneOrder, setPaneOrder] = useState<GitPane[]>(["changes", "history"]);
  const [topHeight, setTopHeight] = useState(DEFAULT_TOP_HEIGHT);
  const [resizing, setResizing] = useState(false);
  const [dragPane, setDragPane] = useState<GitPane | null>(null);
  const [dropPane, setDropPane] = useState<GitPane | null>(null);
  const [preferencesLoaded, setPreferencesLoaded] = useState(false);
  const [discardRequest, setDiscardRequest] = useState<{ title: string; message: string; actionLabel: string; paths: string[] } | null>(null);
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [guardEnabled, setGuardEnabled] = useState(false);
  const [guardBusy, setGuardBusy] = useState(false);
  const [repos, setRepos] = useState<GitHubRepoItem[] | null>(null);
  const [reposLoading, setReposLoading] = useState(false);
  const [reposError, setReposError] = useState("");
  const [addPicker, setAddPicker] = useState<{ mode: "folder" | "git"; repoUrl?: string } | null>(null);
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const branchAnchorRef = useRef<HTMLDivElement>(null);
  const headerMoreRef = useRef<HTMLDivElement>(null);
  const historyMoreRef = useRef<HTMLDivElement>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const topPaneRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ startY: number; startHeight: number; maxHeight: number } | null>(null);
  const discardDialogRef = useRef<HTMLDivElement>(null);
  const outputPaneRef = useRef<HTMLDivElement>(null);
  const changesScrollRef = useRef<HTMLDivElement>(null);
  const historyScrollRef = useRef<HTMLDivElement>(null);
  const projectAnchorRef = useRef<HTMLDivElement>(null);
  const reposRequestedRef = useRef(false);

  useScrollbarVisibility(changesScrollRef);
  useScrollbarVisibility(historyScrollRef);

  const refresh = useCallback(() => setReloadTick((tick) => tick + 1), []);
  const closeDiscardDialog = useCallback(() => setDiscardRequest(null), []);

  const loadRepos = useCallback(async (force = false) => {
    if (!force && (reposRequestedRef.current || reposLoading)) return;
    reposRequestedRef.current = true;
    setReposLoading(true);
    setReposError("");
    try {
      const githubOwner = (overview?.remoteUrls ?? [])
        .map((url) => url.match(/github\.com[:/]([^/]+)\//i)?.[1] ?? "")
        .find(Boolean) ?? "";
      const query = githubOwner ? `?owner=${encodeURIComponent(githubOwner)}` : "";
      const response = await fetch(`/api/github/repos${query}`, { cache: "no-store" });
      const body = await response.json().catch(() => ({})) as { items?: GitHubRepoItem[]; error?: string };
      setRepos(Array.isArray(body.items) ? body.items : []);
      setReposError(body.error ?? (response.ok ? "" : `HTTP ${response.status}`));
    } catch (cause) {
      reposRequestedRef.current = false;
      setRepos([]);
      setReposError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setReposLoading(false);
    }
  }, [overview, reposLoading]);

  useEffect(() => {
    if (!discardRequest) return;
    return openStackedDialog(document, discardDialogRef.current, closeDiscardDialog);
  }, [discardRequest, closeDiscardDialog]);

  useEffect(() => {
    setExpandedCommits(new Set());
    setCommitFiles({});
    setOutput("");
    setBranchMenuOpen(false);
    setNewBranchOpen(false);
    setMoreMenu(null);
    setProjectMenuOpen(false);
    setAddPicker(null);
    setAddError(null);
    reposRequestedRef.current = false;
    setRepos(null);
    setReposError("");
    setDiscardRequest(null);
    setNotice(null);
    setNewBranchError(null);
  }, [cwd]);

  // Successful/informational notices fade after a few seconds; errors stay until dismissed or replaced.
  useEffect(() => {
    if (!notice || notice.tone === "error") return;
    const timer = window.setTimeout(() => setNotice(null), 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // Reveal the Git output pane whenever "Show Git Output" opens it.
  useEffect(() => {
    if (!outputOpen) return;
    outputPaneRef.current?.scrollIntoView({ block: "nearest" });
  }, [outputOpen]);

  // Pane order and split height survive reloads.
  useEffect(() => {
    try {
      const storedOrder = window.localStorage.getItem(PANE_ORDER_KEY);
      if (storedOrder === "history,changes" || storedOrder === "changes,history") {
        const [first, second] = storedOrder.split(",") as GitPane[];
        setPaneOrder([first, second]);
      }
      const storedHeight = Number(window.localStorage.getItem(PANE_HEIGHT_KEY));
      if (Number.isFinite(storedHeight) && storedHeight >= MIN_PANE_HEIGHT) setTopHeight(storedHeight);
    } catch { /* storage unavailable */ }
    setPreferencesLoaded(true);
  }, []);

  useEffect(() => {
    if (!preferencesLoaded) return;
    try { window.localStorage.setItem(PANE_ORDER_KEY, paneOrder.join(",")); } catch { /* storage unavailable */ }
  }, [paneOrder, preferencesLoaded]);

  useEffect(() => {
    if (!preferencesLoaded) return;
    try { window.localStorage.setItem(PANE_HEIGHT_KEY, String(Math.round(topHeight))); } catch { /* storage unavailable */ }
  }, [topHeight, preferencesLoaded]);

  // Keep the top pane inside the container when the sidebar itself is resized.
  useEffect(() => {
    const container = splitContainerRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;
    const clamp = () => {
      const total = container.clientHeight;
      if (total <= 0) return;
      const max = Math.max(MIN_PANE_HEIGHT, total - MIN_PANE_HEIGHT);
      setTopHeight((height) => Math.min(max, Math.max(MIN_PANE_HEIGHT, height)));
    };
    clamp();
    const observer = new ResizeObserver(clamp);
    observer.observe(container);
    return () => observer.disconnect();
  }, [cwd, overview?.isGitRepository]);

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

  // The guard switch belongs to the repository root, the same key the session hooks use.
  useEffect(() => {
    const root = overview?.isGitRepository ? overview.repositoryRoot : null;
    if (!root) {
      setGuardEnabled(false);
      return;
    }
    const controller = new AbortController();
    fetch(`/api/git/guard?cwd=${encodeURIComponent(root)}`, { signal: controller.signal, cache: "no-store" })
      .then((response) => (response.ok ? response.json() as Promise<{ enabled?: boolean }> : null))
      .then((body) => { if (!controller.signal.aborted) setGuardEnabled(body?.enabled === true); })
      .catch(() => { /* stay with the last shown state */ });
    return () => controller.abort();
  }, [overview?.isGitRepository, overview?.repositoryRoot]);

  const runOp = useCallback(async (action: GitOpAction, label: string, payload: Record<string, unknown> = {}) => {
    if (!cwd || busy) return false;
    setBusy(label);
    setNotice(null);
    try {
      const response = await fetch("/api/git/ops", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, action, ...payload }),
      });
      const body = await response.json().catch(() => ({})) as { error?: string; message?: string };
      if (!response.ok) {
        const failure = body.error ?? `HTTP ${response.status}`;
        const text = `${label}: ${failure}`;
        setNotice({ tone: "error", text });
        setOutput(text);
        return false;
      }
      const text = body.message ? `${label}: ${body.message}` : `${label}: ok`;
      setNotice({ tone: "success", text });
      setOutput(text);
      refresh();
      return true;
    } catch (cause) {
      const failure = cause instanceof Error ? cause.message : String(cause);
      const text = `${label}: ${failure}`;
      setNotice({ tone: "error", text });
      setOutput(text);
      return false;
    } finally {
      setBusy(null);
    }
  }, [busy, cwd, refresh]);

  // Menus close on outside press or Escape.
  useEffect(() => {
    if (!branchMenuOpen && !moreMenu && !projectMenuOpen) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (branchMenuOpen && branchAnchorRef.current?.contains(target)) return;
      if (moreMenu === "header" && headerMoreRef.current?.contains(target)) return;
      if (moreMenu === "history" && historyMoreRef.current?.contains(target)) return;
      if (projectMenuOpen && projectAnchorRef.current?.contains(target)) return;
      setBranchMenuOpen(false);
      setNewBranchOpen(false);
      setMoreMenu(null);
      setProjectMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setBranchMenuOpen(false);
      setNewBranchOpen(false);
      setMoreMenu(null);
      setProjectMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [branchMenuOpen, moreMenu, projectMenuOpen]);

  const files = useMemo(() => (status?.isGitRepository ? status.files : []), [status]);
  const staged = useMemo(() => files.filter(isStaged), [files]);
  const unstaged = useMemo(() => files.filter(isUnstaged), [files]);
  const base = cwd ?? "";

  const generateMessage = useCallback(async () => {
    if (busy || generatingMessage || files.length === 0) return;
    setGeneratingMessage(true);
    try {
      const response = await fetch("/api/git/commit-message", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd }),
      });
      const body = await response.json().catch(() => ({})) as { message?: string; error?: string };
      if (!response.ok || typeof body.message !== "string") {
        throw new Error(body.error || `HTTP ${response.status}`);
      }
      setMessage(body.message);
      setNotice(null);
    } catch (error) {
      const text = t("git.generateMessageFailed", { error: error instanceof Error ? error.message : String(error) });
      setNotice({ tone: "error", text });
      setOutput(text);
    } finally {
      setGeneratingMessage(false);
    }
  }, [busy, cwd, files.length, generatingMessage, t]);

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

  const openSource = useCallback((file: GitFileStatus) => {
    onOpenFile(file.filePath, { modeHint: "source" });
  }, [onOpenFile]);

  const requestDiscard = useCallback((paths: string[], title: string, actionLabel: string, message?: string) => {
    if (paths.length === 0) return;
    setDiscardRequest({
      title,
      message: message ?? t("git.discardAllConfirm", { count: paths.length }),
      actionLabel,
      paths,
    });
  }, [t]);

  const confirmDiscard = useCallback(() => {
    const request = discardRequest;
    if (!request) return;
    setDiscardRequest(null);
    void runOp("discard", request.actionLabel, { paths: request.paths });
  }, [discardRequest, runOp]);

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
  const repositoryRoot = overview?.repositoryRoot ?? cwd;
  const hasRemote = Boolean(overview?.remotes.length);
  const hasUpstream = Boolean(overview?.upstream);
  const activeProjectKeyValue = activeProjectKey ?? repositoryRoot;
  const projectList: ProjectChoice[] = projects.some((project) => project.key === activeProjectKeyValue || project.root === repositoryRoot)
    ? [...projects]
    : [{ key: activeProjectKeyValue, root: repositoryRoot }, ...projects];
  const activeProject = projectList.find((project) => project.key === activeProjectKeyValue)
    ?? projectList.find((project) => project.root === repositoryRoot);
  const projectLabel = activeProject?.alias ?? baseName(activeProject?.root ?? repositoryRoot);

  const reportNotice = (tone: "success" | "error" | "info", text: string) => {
    setNotice({ tone, text });
    setOutput(text);
  };

  const toggleGuard = async () => {
    if (guardBusy || !overview?.isGitRepository || !overview.repositoryRoot) return;
    const next = !guardEnabled;
    setGuardBusy(true);
    try {
      const response = await fetch("/api/git/guard", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: overview.repositoryRoot, enabled: next }),
      });
      const body = await response.json().catch(() => ({})) as { enabled?: boolean; error?: string };
      if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
      setGuardEnabled(body.enabled === true);
      reportNotice("success", t(body.enabled === true ? "git.guardEnabled" : "git.guardDisabled"));
    } catch (error) {
      reportNotice("error", t("git.guardUpdateFailed", { error: error instanceof Error ? error.message : String(error) }));
    } finally {
      setGuardBusy(false);
    }
  };

  // Every menu/toolbar action gives visible feedback, including unavailable ones.
  const runGuarded = (action: GitOpAction, label: string, requirements: { needsRemote?: boolean; needsUpstream?: boolean } = {}, payload: Record<string, unknown> = {}) => {
    if (busy) {
      reportNotice("info", t("git.running", { action: busy }));
      return;
    }
    if (requirements.needsRemote && !hasRemote) {
      reportNotice("error", t("git.noRemote"));
      return;
    }
    if (requirements.needsUpstream && !hasUpstream) {
      reportNotice("error", t("git.noUpstream"));
      return;
    }
    void runOp(action, label, payload);
  };

  const refreshWithFeedback = () => {
    if (busy) {
      reportNotice("info", t("git.running", { action: busy }));
      return;
    }
    refresh();
    reportNotice("success", t("git.refreshed"));
  };

  const openHeaderMore = () => {
    setMoreMenu((open) => (open === "header" ? null : "header"));
  };

  const toggleProjectMenu = () => {
    const next = !projectMenuOpen;
    setProjectMenuOpen(next);
    setBranchMenuOpen(false);
    setNewBranchOpen(false);
    setMoreMenu(null);
    if (next) void loadRepos();
  };

  const openAddPicker = (mode: "folder" | "git", repoUrl?: string) => {
    setProjectMenuOpen(false);
    setAddError(null);
    setAddPicker(repoUrl ? { mode, repoUrl } : { mode });
  };

  const addProjectFromPath = async (path: string) => {
    if (addBusy) return;
    setAddBusy(true);
    setAddError(null);
    try {
      const response = await fetch("/api/cwd/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: path }),
      });
      const data = await response.json().catch(() => ({})) as { cwd?: string; projectRoot?: string; projectKey?: string; error?: string };
      if (!response.ok || data.error || !data.cwd || !data.projectRoot || !data.projectKey) {
        setAddError(data.error ?? `HTTP ${response.status}`);
        return;
      }
      const target = { cwd: data.cwd, root: data.projectRoot, key: data.projectKey };
      setAddPicker(null);
      if (onAddProject) await onAddProject(target);
      else onSelectProject?.({ cwd: target.cwd, projectKey: target.key, projectRoot: target.root });
    } catch (cause) {
      setAddError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setAddBusy(false);
    }
  };

  const projectMenuContent = projectMenuOpen ? (
    <div
      role="menu"
      aria-label={t("git.switchProject")}
      style={{ ...menuStyle, position: "absolute", left: 0, top: "calc(100% + 4px)", width: "max(100%, 250px)", maxHeight: 340, minWidth: 250 }}
    >
      <div style={{ display: "flex", gap: 4, padding: "2px 4px 4px" }}>
        <button
          type="button"
          role="menuitem"
          onClick={() => openAddPicker("folder")}
          title={t("projectBar.addProject")}
          style={{ ...menuItemStyle, flex: 1, minWidth: 0, padding: "6px 4px", justifyContent: "center", gap: 4 }}
          onMouseEnter={(event) => { event.currentTarget.style.background = "var(--bg-hover)"; }}
          onMouseLeave={(event) => { event.currentTarget.style.background = "transparent"; }}
        >
          <span style={{ flexShrink: 0 }}>+</span>
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t("projectBar.addProject")}</span>
        </button>
        <button
          type="button"
          role="menuitem"
          onClick={() => openAddPicker("git")}
          title={t("git.addGitProject")}
          style={{ ...menuItemStyle, flex: 1, minWidth: 0, padding: "6px 4px", justifyContent: "center", gap: 4 }}
          onMouseEnter={(event) => { event.currentTarget.style.background = "var(--bg-hover)"; }}
          onMouseLeave={(event) => { event.currentTarget.style.background = "transparent"; }}
        >
          <span style={{ flexShrink: 0 }}>+</span>
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t("git.addGitProject")}</span>
        </button>
      </div>
      <div style={{ height: 1, background: "var(--border)", margin: "0 4px 4px" }} />
      {projectList.map((project) => {
        const active = project.key === activeProjectKeyValue || project.root === repositoryRoot;
        const name = project.alias ?? baseName(project.root);
        return (
          <button
            key={project.key}
            type="button"
            role="menuitemradio"
            aria-checked={active}
            title={project.root}
            onClick={() => {
              setProjectMenuOpen(false);
              onSelectProject?.({ cwd: project.root, projectKey: project.key, projectRoot: project.root });
            }}
            style={{ ...menuItemStyle, alignItems: "flex-start", padding: "6px 8px", flexDirection: "column", gap: 1 }}
            onMouseEnter={(event) => { event.currentTarget.style.background = "var(--bg-hover)"; }}
            onMouseLeave={(event) => { event.currentTarget.style.background = "transparent"; }}
          >
            <span style={{ display: "flex", alignItems: "center", gap: 6, width: "100%", minWidth: 0, fontWeight: active ? 600 : 500 }}>
              <span style={{ width: 12, flexShrink: 0, color: "var(--accent)" }}>{active ? "✓" : ""}</span>
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{name}</span>
            </span>
            <span style={{ paddingLeft: 18, width: "100%", boxSizing: "border-box", color: "var(--text-dim)", fontSize: 10.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{project.root}</span>
          </button>
        );
      })}
      <div style={{ height: 1, background: "var(--border)", margin: "4px 0" }} />
      <div style={{ padding: "4px 8px 2px", color: "var(--text-muted)", fontSize: 10.5, fontWeight: 600 }}>{t("git.myGitProjects")}</div>
      {reposLoading && (
        <div style={{ padding: "5px 8px", color: "var(--text-dim)", fontSize: 11 }}>{t("githubClone.loadingRepositories")}</div>
      )}
      {!reposLoading && reposError && (
        <div style={{ display: "flex", alignItems: "flex-start", gap: 6, padding: "5px 8px", color: "var(--warning)", fontSize: 11, lineHeight: 1.4 }}>
          <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>{reposError}</span>
          <button type="button" onClick={() => { reposRequestedRef.current = false; void loadRepos(true); }} style={{ border: "none", background: "transparent", color: "var(--accent)", cursor: "pointer", fontSize: 11, padding: 0, flexShrink: 0 }}>
            {t("git.refresh")}
          </button>
        </div>
      )}
      {!reposLoading && !reposError && repos !== null && repos.length === 0 && (
        <div style={{ padding: "5px 8px", color: "var(--text-dim)", fontSize: 11 }}>{t("githubClone.noRepositories")}</div>
      )}
      {!reposLoading && repos !== null && repos.map((repo) => (
        <button
          key={repo.fullName}
          type="button"
          role="menuitem"
          title={repo.description ? `${repo.url} — ${repo.description}` : repo.url}
          onClick={() => openAddPicker("git", repo.url)}
          style={{ ...menuItemStyle, padding: "5px 8px", gap: 6 }}
          onMouseEnter={(event) => { event.currentTarget.style.background = "var(--bg-hover)"; }}
          onMouseLeave={(event) => { event.currentTarget.style.background = "transparent"; }}
        >
          <RepoGlyph size={11} />
          <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontFamily: "var(--font-mono)", fontSize: 11 }}>{repo.fullName}</span>
          {repo.language && <span style={{ color: "var(--text-dim)", fontSize: 10, flexShrink: 0 }}>{repo.language}</span>}
        </button>
      ))}
    </div>
  ) : null;

  const moreMenuContent = (
    <div role="menu" aria-label={t("git.moreActions")} style={{ ...menuStyle, top: "calc(100% + 4px)", right: 0 }}>
      <MenuItem
        icon={<FetchGlyph />}
        label={t("git.fetch")}
        hint={!hasRemote ? t("git.needRemote") : undefined}
        onClick={() => { setMoreMenu(null); runGuarded("fetch", t("git.fetch"), { needsRemote: true }); }}
      />
      <MenuItem
        icon={<PullGlyph />}
        label={t("git.pull")}
        hint={!hasUpstream ? t("git.needUpstream") : undefined}
        onClick={() => { setMoreMenu(null); runGuarded("pull", t("git.pull"), { needsUpstream: true }); }}
      />
      <MenuItem
        icon={<PushGlyph />}
        label={t("git.push")}
        hint={!hasRemote ? t("git.needRemote") : undefined}
        onClick={() => { setMoreMenu(null); runGuarded("push", t("git.push"), { needsRemote: true }); }}
      />
      <MenuItem
        icon={<SyncGlyph />}
        label={t("git.sync")}
        hint={!hasRemote ? t("git.needRemote") : undefined}
        onClick={() => { setMoreMenu(null); runGuarded("sync", t("git.sync"), { needsRemote: true }); }}
      />
      <div style={{ height: 1, background: "var(--border)", margin: "4px 0" }} />
      <MenuItem
        icon={<BranchGlyph />}
        label={t("git.newBranch")}
        onClick={() => {
          setMoreMenu(null);
          if (busy) {
            reportNotice("info", t("git.running", { action: busy }));
            return;
          }
          setBranchMenuOpen(true);
          setNewBranchOpen(true);
          setNewBranchError(null);
        }}
      />
      <MenuItem icon={<RefreshGlyph />} label={t("git.refresh")} onClick={() => { setMoreMenu(null); refreshWithFeedback(); }} />
      <div style={{ height: 1, background: "var(--border)", margin: "4px 0" }} />
      <MenuItem
        icon={<FileGlyph />}
        label={outputOpen ? t("git.hideOutput") : t("git.showOutput")}
        onClick={() => { setMoreMenu(null); setOutputOpen((open) => !open); }}
      />
    </div>
  );

  // Splitter drag: resize the top pane, whichever pane is on top.
  const beginResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const container = splitContainerRef.current;
    if (!container) return;
    event.preventDefault();
    const total = container.getBoundingClientRect().height;
    dragRef.current = {
      startY: event.clientY,
      startHeight: topPaneRef.current?.getBoundingClientRect().height ?? topHeight,
      maxHeight: Math.max(MIN_PANE_HEIGHT, total - MIN_PANE_HEIGHT),
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setResizing(true);
  };

  const moveResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const next = drag.startHeight + (event.clientY - drag.startY);
    setTopHeight(Math.min(drag.maxHeight, Math.max(MIN_PANE_HEIGHT, next)));
  };

  const endResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setResizing(false);
    try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* capture already released */ }
  };

  const resizeByKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const total = splitContainerRef.current?.clientHeight ?? 0;
    const max = total > 0 ? Math.max(MIN_PANE_HEIGHT, total - MIN_PANE_HEIGHT) : Number.POSITIVE_INFINITY;
    const step = event.key === "ArrowUp" ? -16 : 16;
    setTopHeight((height) => Math.min(max, Math.max(MIN_PANE_HEIGHT, height + step)));
  };

  // Header drag: move a pane to the other's slot ("更改" above or below "提交历史").
  const reorderPane = (from: GitPane, to: GitPane) => {
    if (from === to) return;
    setPaneOrder((order) => {
      const fromIndex = order.indexOf(from);
      const toIndex = order.indexOf(to);
      if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return order;
      const next = [...order];
      next.splice(fromIndex, 1);
      next.splice(toIndex, 0, from);
      return next;
    });
  };

  const dragStartFor = (pane: GitPane) => (event: ReactDragEvent<HTMLSpanElement>) => {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", pane);
    setDragPane(pane);
  };

  const dragEnd = () => {
    setDragPane(null);
    setDropPane(null);
  };

  const dropTargetProps = (pane: GitPane) => ({
    onDragOver: (event: ReactDragEvent<HTMLDivElement>) => {
      if (!dragPane || dragPane === pane) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      if (dropPane !== pane) setDropPane(pane);
    },
    onDragLeave: (event: ReactDragEvent<HTMLDivElement>) => {
      const next = event.relatedTarget as Node | null;
      if (next && event.currentTarget.contains(next)) return;
      setDropPane((current) => (current === pane ? null : current));
    },
    onDrop: (event: ReactDragEvent<HTMLDivElement>) => {
      event.preventDefault();
      if (dragPane && dragPane !== pane) reorderPane(dragPane, pane);
      setDragPane(null);
      setDropPane(null);
    },
  });

  const paneHeaderDragProps = (pane: GitPane) => ({
    draggable: true,
    onDragStart: dragStartFor(pane),
    onDragEnd: dragEnd,
    title: t("git.dragPane"),
  });

  const changesPaneBody = (
    <>
      <div style={sectionHeader}>
        <span
          {...paneHeaderDragProps("changes")}
          style={{ display: "inline-flex", alignItems: "center", gap: 4, flex: 1, minWidth: 0, cursor: "grab", userSelect: "none", opacity: dragPane === "changes" ? 0.45 : 1 }}
        >
          <GripGlyph />
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t("git.changes")} ({files.length})</span>
        </span>
        <ToolbarButton label={t("git.stageAll")} disabled={Boolean(busy) || unstaged.length === 0} onClick={() => void runOp("stage", t("git.stageAll"))}>
          <PlusGlyph />
        </ToolbarButton>
        <ToolbarButton label={t("git.unstageAll")} disabled={Boolean(busy) || staged.length === 0} onClick={() => void runOp("unstage", t("git.unstageAll"))}>
          <MinusGlyph />
        </ToolbarButton>
        <ToolbarButton label={t("git.refresh")} onClick={refreshWithFeedback}>
          <RefreshGlyph />
        </ToolbarButton>
      </div>
      {loading && !status ? (
        <div style={{ padding: "8px 10px", color: "var(--text-dim)", fontSize: 11 }}>…</div>
      ) : null}
      {status?.isGitRepository && files.length === 0 ? (
        <div style={{ padding: "6px 10px 8px", color: "var(--text-dim)", fontSize: 11 }}>{t("git.noChanges")}</div>
      ) : null}

      {staged.length > 0 && (
        <>
          <div className="git-section-row" style={{ ...sectionHeader, paddingTop: 8 }}>
            <span style={{ flex: 1, minWidth: 0 }}>{t("git.stagedChanges")} ({staged.length})</span>
            <span className="git-section-actions" style={{ display: "inline-flex", alignItems: "center", gap: 1 }}>
              <ToolbarButton label={t("git.unstageAll")} disabled={Boolean(busy) || staged.length === 0} onClick={() => void runOp("unstage", t("git.unstageAll"))}>
                <MinusGlyph />
              </ToolbarButton>
            </span>
          </div>
          {staged.map((file) => {
            const label = relativeLabel(file.filePath, base);
            return (
              <ChangeRow
                key={`staged:${file.filePath}`}
                file={file}
                label={label}
                actionLabel={t("git.unstage")}
                actionKind="unstage"
                disabled={Boolean(busy)}
                openFileLabel={t("git.openFile")}
                onOpenDiff={() => onOpenFile(file.filePath)}
                onOpenSource={() => openSource(file)}
                onAction={() => void runOp("unstage", t("git.unstage"), { paths: [file.filePath] })}
              />
            );
          })}
        </>
      )}
      {unstaged.length > 0 && (
        <>
          <div className="git-section-row" style={{ ...sectionHeader, paddingTop: 8 }}>
            <span style={{ flex: 1, minWidth: 0 }}>{t("git.changes")} ({unstaged.length})</span>
            <span className="git-section-actions" style={{ display: "inline-flex", alignItems: "center", gap: 1 }}>
              <ToolbarButton
                label={t("git.discardAll")}
                disabled={Boolean(busy) || unstaged.length === 0}
                onClick={() => requestDiscard(unstaged.map((entry) => entry.filePath), t("git.discardAll"), t("git.discardAll"))}
              >
                <DiscardGlyph />
              </ToolbarButton>
              <ToolbarButton label={t("git.stageAll")} disabled={Boolean(busy) || unstaged.length === 0} onClick={() => void runOp("stage", t("git.stageAll"))}>
                <PlusGlyph />
              </ToolbarButton>
              <ToolbarButton label={t("git.refresh")} onClick={refreshWithFeedback}>
                <RefreshGlyph />
              </ToolbarButton>
            </span>
          </div>
          {unstaged.map((file) => {
            const label = relativeLabel(file.filePath, base);
            return (
              <ChangeRow
                key={`unstaged:${file.filePath}`}
                file={file}
                label={label}
                actionLabel={t("git.stage")}
                actionKind="stage"
                disabled={Boolean(busy)}
                openFileLabel={t("git.openFile")}
                discardLabel={t("git.discard")}
                onOpenDiff={() => onOpenFile(file.filePath)}
                onOpenSource={() => openSource(file)}
                onDiscard={() => requestDiscard([file.filePath], t("git.discard"), t("git.discard"), t("git.discardConfirm", { file: label }))}
                onAction={() => void runOp("stage", t("git.stage"), { paths: [file.filePath] })}
              />
            );
          })}
        </>
      )}
    </>
  );

  const historyPaneBody = (
    <>
      {overview?.isGitRepository && (
        <>
          <div style={sectionHeader}>
            <span
              {...paneHeaderDragProps("history")}
              style={{ display: "inline-flex", alignItems: "center", gap: 4, flex: 1, minWidth: 0, cursor: "grab", userSelect: "none", opacity: dragPane === "history" ? 0.45 : 1 }}
            >
              <GripGlyph />
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t("git.commitHistory")}</span>
            </span>
            <ToolbarButton label={t("git.fetch")} hint={!hasRemote ? t("git.needRemote") : undefined} onClick={() => runGuarded("fetch", t("git.fetch"), { needsRemote: true })}>
              <FetchGlyph />
            </ToolbarButton>
            <ToolbarButton label={t("git.pull")} hint={!hasUpstream ? t("git.needUpstream") : undefined} onClick={() => runGuarded("pull", t("git.pull"), { needsUpstream: true })}>
              <PullGlyph />
            </ToolbarButton>
            <ToolbarButton label={t("git.push")} hint={!hasRemote ? t("git.needRemote") : undefined} onClick={() => runGuarded("push", t("git.push"), { needsRemote: true })}>
              <PushGlyph />
            </ToolbarButton>
            <ToolbarButton label={t("git.refresh")} disabled={Boolean(busy)} onClick={refreshWithFeedback}>
              <RefreshGlyph />
            </ToolbarButton>
            <div ref={historyMoreRef} style={{ position: "relative", flexShrink: 0 }}>
              <ToolbarButton
                label={t("git.moreActions")}
                onClick={() => setMoreMenu((open) => (open === "history" ? null : "history"))}
              >
                <MoreGlyph />
              </ToolbarButton>
              {moreMenu === "history" && moreMenuContent}
            </div>
          </div>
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
                        {commit.refs.length > 0 && (
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 3, marginLeft: 2, flexShrink: 0 }}>
                            {commit.refs.map((ref) => (
                              <RefBadge key={ref} rawRef={ref} overview={overview} branch={branch} />
                            ))}
                          </span>
                        )}
                      </span>
                      <span style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap", marginTop: 1 }}>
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
                        <CommitFileRow key={`${file.code}:${file.filePath}`} file={file} label={relativeLabel(file.filePath, base)} onOpen={() => onOpenFile(file.filePath, { commit: commit.hash, modeHint: "diff" })} />
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </>
      )}

      {/* Git output pane */}
      {outputOpen && (
        <div ref={outputPaneRef} style={{ margin: "8px 8px 10px", border: "1px solid var(--border)", borderRadius: 5, background: "var(--bg)", overflow: "hidden" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "4px 8px", borderBottom: "1px solid var(--border)", color: "var(--text-muted)", fontSize: 11, fontWeight: 600 }}>
            <span style={{ flex: 1 }}>{t("git.output")}</span>
            <button type="button" onClick={() => setOutputOpen(false)} title={t("git.hideOutput")} aria-label={t("git.hideOutput")} style={iconButton}>
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><line x1="6" y1="6" x2="18" y2="18" /><line x1="18" y1="6" x2="6" y2="18" /></svg>
            </button>
          </div>
          <pre style={{ margin: 0, padding: "6px 8px", fontFamily: "var(--font-mono)", fontSize: 11, lineHeight: 1.45, color: output ? "var(--text)" : "var(--text-dim)", whiteSpace: "pre-wrap", wordBreak: "break-word", maxHeight: 160, overflowY: "auto" }}>
            {output || t("git.noOutput")}
          </pre>
        </div>
      )}
    </>
  );

  const renderPane = (pane: GitPane, isTop: boolean) => {
    const isDropTarget = dropPane === pane && dragPane !== pane;
    return (
      <div
        ref={isTop ? topPaneRef : undefined}
        {...dropTargetProps(pane)}
        style={{
          ...(isTop ? { height: topHeight, flex: "0 0 auto" } : { flex: "1 1 0" }),
          minHeight: 0,
          overflow: "hidden",
          boxShadow: isDropTarget ? "inset 0 0 0 1px var(--accent)" : undefined,
          borderRadius: isDropTarget ? 4 : undefined,
        }}
      >
        <div
          ref={pane === "changes" ? changesScrollRef : historyScrollRef}
          className="scrollbar-subtle git-pane-scroll"
          style={{ height: "100%", overflowY: "auto", minHeight: 0 }}
        >
          {pane === "changes" ? changesPaneBody : historyPaneBody}
        </div>
      </div>
    );
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0, fontSize: 12 }}>
      {/* Branch + sync header */}
      <div style={{ borderBottom: "1px solid var(--border)", flexShrink: 0 }}>
        {/* Repository/project row: project switcher + "more actions" menu */}
        <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "8px 8px 0" }}>
          <div ref={projectAnchorRef} style={{ position: "relative", flex: 1, minWidth: 0 }}>
            <button
              type="button"
              onClick={toggleProjectMenu}
              aria-haspopup="menu"
              aria-expanded={projectMenuOpen}
              aria-label={t("git.switchProject")}
              title={`${t("git.switchProject")} — ${activeProject?.root ?? repositoryRoot}`}
              style={{ display: "flex", alignItems: "center", gap: 6, width: "100%", minWidth: 0, padding: "2px 4px", margin: 0, border: "none", borderRadius: 4, background: "transparent", color: "var(--text)", cursor: "pointer", fontWeight: 600, fontSize: 12, textAlign: "left" }}
              onMouseEnter={(event) => { event.currentTarget.style.background = "var(--bg-hover)"; }}
              onMouseLeave={(event) => { event.currentTarget.style.background = "transparent"; }}
            >
              <span style={{ display: "flex", color: "var(--text-muted)", flexShrink: 0 }}><RepoGlyph /></span>
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{projectLabel}</span>
              <svg width={10} height={10} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ opacity: 0.7, flexShrink: 0 }}>
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </button>
            {projectMenuContent}
          </div>
          {overview?.isGitRepository && (
            <button
              type="button"
              role="switch"
              aria-checked={guardEnabled}
              aria-label={t("git.guard")}
              title={t("git.guardHint")}
              disabled={guardBusy}
              onClick={() => { void toggleGuard(); }}
              style={{
                position: "relative",
                width: 30,
                height: 18,
                padding: 0,
                border: `1px solid ${guardEnabled ? "var(--accent)" : "var(--border)"}`,
                borderRadius: 999,
                background: guardEnabled ? "var(--accent)" : "var(--bg-hover)",
                color: "inherit",
                cursor: guardBusy ? "wait" : "pointer",
                flexShrink: 0,
                opacity: guardBusy ? 0.6 : 1,
                transition: "background 120ms, border-color 120ms",
              }}
            >
              <span
                aria-hidden="true"
                style={{
                  position: "absolute",
                  top: 1,
                  left: guardEnabled ? 14 : 1,
                  width: 14,
                  height: 14,
                  borderRadius: "50%",
                  background: guardEnabled ? "#fff" : "var(--text-muted)",
                  transition: "left 120ms",
                }}
              />
            </button>
          )}
          <div ref={headerMoreRef} style={{ position: "relative", flexShrink: 0 }}>
            <button
              type="button"
              onClick={openHeaderMore}
              aria-haspopup="menu"
              aria-expanded={moreMenu === "header"}
              title={t("git.moreActions")}
              aria-label={t("git.moreActions")}
              style={{ ...iconButton, width: 22, height: 22 }}
              onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; }}
              onMouseLeave={(event) => { event.currentTarget.style.color = "var(--text-muted)"; }}
            >
              <MoreGlyph />
            </button>
            {moreMenu === "header" && moreMenuContent}
          </div>
        </div>

        {/* Branch selector: the menu anchors to the button, overlaying the sync button */}
        <div ref={branchAnchorRef} style={{ position: "relative", padding: "6px 8px 0" }}>
          <button
            type="button"
            onClick={() => setBranchMenuOpen((open) => !open)}
            aria-haspopup="menu"
            aria-expanded={branchMenuOpen}
            title={t("git.branch")}
            style={{
              display: "flex", alignItems: "center", gap: 6,
              width: "100%", height: 28, padding: "0 8px",
              border: "1px solid var(--border)", borderRadius: 5,
              background: "var(--bg)", color: "var(--text)", cursor: "pointer", fontSize: 12,
            }}
          >
            <span style={{ display: "flex", color: "var(--accent)", flexShrink: 0 }}><BranchGlyph /></span>
            <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", textAlign: "left", fontWeight: 500 }}>
              {branch || t("git.detached")}
            </span>
            {overview?.upstream ? (
              <span
                title={`${t("git.remoteBranch")}: ${overview.upstream}`}
                style={{
                  display: "inline-flex", alignItems: "center", gap: 3, flexShrink: 0,
                  padding: "1px 5px", borderRadius: 999, border: "1px solid var(--text-muted)",
                  background: "var(--bg-hover)", color: "var(--text)", fontSize: 10, lineHeight: "14px",
                }}
              >
                <CloudGlyph size={11} />
                {overview.behind > 0 ? <span>↓{overview.behind}</span> : null}
                {overview.ahead > 0 ? <span>↑{overview.ahead}</span> : null}
              </span>
            ) : null}
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ opacity: 0.7, flexShrink: 0 }}>
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </button>
          {branchMenuOpen && overview?.isGitRepository && (
            <div
              role="menu"
              aria-label={t("git.branch")}
              style={{ ...menuStyle, top: "calc(100% + 4px)", left: 0, right: 0, maxHeight: 280, zIndex: 50 }}
            >
              {overview.branches.map((name) => {
                const current = name === branch;
                return (
                  <button
                    key={name}
                    type="button"
                    role="menuitem"
                    onClick={() => { setBranchMenuOpen(false); runGuarded("switchBranch", t("git.branch"), {}, { name }); }}
                    style={{
                      display: "flex", alignItems: "center", gap: 6, width: "100%",
                      padding: "5px 8px", border: "none", borderRadius: 4,
                      background: current ? "var(--bg-selected)" : "transparent",
                      color: current ? "var(--accent)" : "var(--text)", cursor: "pointer", fontSize: 12, textAlign: "left",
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
                    if (!name) {
                      setNewBranchError(t("git.branchNameRequired"));
                      return;
                    }
                    if (busy) {
                      reportNotice("info", t("git.running", { action: busy }));
                      return;
                    }
                    setNewBranchError(null);
                    setBranchMenuOpen(false);
                    setNewBranchOpen(false);
                    setNewBranchName("");
                    void runOp("createBranch", t("git.newBranch"), { name });
                  }}
                  style={{ display: "flex", flexDirection: "column", gap: 4, padding: 4 }}
                >
                  <div style={{ display: "flex", gap: 4 }}>
                    <input
                      autoFocus
                      value={newBranchName}
                      onChange={(event) => { setNewBranchName(event.target.value); if (newBranchError) setNewBranchError(null); }}
                      placeholder={t("git.branchNamePlaceholder")}
                      aria-label={t("git.branchNamePlaceholder")}
                      aria-invalid={Boolean(newBranchError)}
                      style={{ flex: 1, minWidth: 0, height: 26, padding: "0 6px", border: `1px solid ${newBranchError ? "var(--danger)" : "var(--border)"}`, borderRadius: 4, background: "var(--bg)", color: "var(--text)", fontSize: 12 }}
                    />
                    <button type="submit" style={{ height: 26, padding: "0 8px", border: "none", borderRadius: 4, background: "var(--accent)", color: "var(--accent-contrast)", cursor: "pointer", fontSize: 11 }}>
                      {t("git.create")}
                    </button>
                  </div>
                  {newBranchError && (
                    <span role="alert" style={{ color: "var(--danger)", fontSize: 11, lineHeight: 1.4 }}>{newBranchError}</span>
                  )}
                </form>
              ) : (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => { setNewBranchOpen(true); setNewBranchError(null); }}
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

        {/* Sync button */}
        {overview?.isGitRepository && (overview.upstream || overview.remotes.length > 0) && (
          <div style={{ padding: "6px 8px 8px" }}>
            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={() => runGuarded("sync", t("git.sync"), { needsRemote: true })}
              title={t("git.sync")}
              style={{
                width: "100%", height: 28, borderRadius: 5, border: "none",
                background: overview.ahead + overview.behind > 0 ? "var(--accent)" : "var(--bg-hover)",
                color: overview.ahead + overview.behind > 0 ? "var(--accent-contrast)" : "var(--text)",
                cursor: busy ? "default" : "pointer", fontSize: 12, opacity: busy ? 0.6 : 1,
                display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
              }}
            >
              <SyncGlyph />
              {overview.upstream
                ? (overview.ahead + overview.behind > 0
                  ? t("git.syncCounts", { behind: overview.behind, ahead: overview.ahead })
                  : t("git.sync"))
                : t("git.publish")}
            </button>
          </div>
        )}
      </div>

      {/* Commit box */}
      <div style={{ padding: "8px 8px 6px", borderBottom: "1px solid var(--border)", flexShrink: 0 }}>
        <div style={{ position: "relative" }}>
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
              padding: "6px 34px 6px 8px", border: "1px solid var(--border)", borderRadius: 5,
              background: "var(--bg)", color: "var(--text)", fontSize: 12, fontFamily: "inherit", outline: "none",
            }}
          />
          <button
            type="button"
            onClick={() => void generateMessage()}
            disabled={Boolean(busy) || generatingMessage || files.length === 0}
            title={generatingMessage ? t("git.generatingMessage") : t("git.generateMessage")}
            aria-label={t("git.generateMessage")}
            aria-busy={generatingMessage}
            style={{
              position: "absolute", top: 5, right: 5, width: 24, height: 24,
              display: "flex", alignItems: "center", justifyContent: "center",
              padding: 0, border: "none", borderRadius: 4, background: "transparent",
              color: generatingMessage ? "var(--accent)" : "var(--text-muted)",
              cursor: Boolean(busy) || generatingMessage || files.length === 0 ? "default" : "pointer",
              opacity: Boolean(busy) || files.length === 0 ? 0.45 : 1,
            }}
            onMouseEnter={(event) => {
              if (!busy && !generatingMessage && files.length > 0) {
                event.currentTarget.style.background = "var(--bg-hover)";
                event.currentTarget.style.color = "var(--text)";
              }
            }}
            onMouseLeave={(event) => {
              event.currentTarget.style.background = "transparent";
              if (!generatingMessage) event.currentTarget.style.color = "var(--text-muted)";
            }}
          >
            {generatingMessage ? <span className="git-status-spinner" aria-hidden="true" /> : <SparkleGlyph />}
          </button>
        </div>
        <button
          type="button"
          onClick={() => void submitCommit()}
          disabled={Boolean(busy) || !message.trim()}
          title={t("git.commit")}
          style={{
            width: "100%", height: 28, marginTop: 6, borderRadius: 5, border: "none",
            background: "var(--accent)", color: "var(--accent-contrast)", cursor: busy || !message.trim() ? "default" : "pointer",
            fontSize: 12, opacity: busy || !message.trim() ? 0.55 : 1,
          }}
        >
          {t("git.commit")}
        </button>
        {(busy || notice) && (
          <div
            role={busy ? "status" : notice?.tone === "error" ? "alert" : "status"}
            className={`git-status-banner${busy ? " is-busy" : notice?.tone === "error" ? " is-error" : " is-success"}`}
          >
            {busy ? (
              <span className="git-status-spinner" aria-hidden="true" />
            ) : notice?.tone === "error" ? (
              <span aria-hidden="true" style={{ flexShrink: 0 }}>!</span>
            ) : (
              <span aria-hidden="true" style={{ flexShrink: 0 }}>✓</span>
            )}
            <span style={{ flex: 1, minWidth: 0 }}>{busy ? t("git.running", { action: busy }) : notice?.text}</span>
            {!busy && (
              <button
                type="button"
                onClick={() => setNotice(null)}
                title={t("git.dismiss")}
                aria-label={t("git.dismiss")}
                style={{ border: "none", background: "transparent", color: "inherit", cursor: "pointer", padding: 0, fontSize: 13, lineHeight: 1, flexShrink: 0, opacity: 0.7 }}
              >
                ×
              </button>
            )}
          </div>
        )}
      </div>

      {/* Changes / commit history panes: drag the splitter to resize, drag a header to reorder */}
      <div ref={splitContainerRef} style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
        {renderPane(paneOrder[0], true)}
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label={t("git.resizePanes")}
          aria-valuenow={Math.round(topHeight)}
          tabIndex={0}
          title={t("git.resizePanes")}
          className={`git-pane-resizer${resizing ? " is-dragging" : ""}`}
          onPointerDown={beginResize}
          onPointerMove={moveResize}
          onPointerUp={endResize}
          onPointerCancel={endResize}
          onKeyDown={resizeByKey}
        />
        {renderPane(paneOrder[1], false)}
      </div>
      {addPicker && (
        <DirectoryPicker
          busy={addBusy}
          error={addError}
          githubClone
          initialGithubClone={addPicker.mode === "git"}
          initialRepoUrl={addPicker.mode === "git" ? addPicker.repoUrl : undefined}
          onCancel={() => {
            if (!addBusy) {
              setAddPicker(null);
              setAddError(null);
            }
          }}
          onSelect={(path) => { void addProjectFromPath(path); }}
        />
      )}
      {discardRequest && typeof document !== "undefined" && createPortal(
        <div
          className="git-confirm-backdrop motion-open-backdrop"
          role="presentation"
          onClick={(event) => { if (event.target === event.currentTarget) closeDiscardDialog(); }}
        >
          <div
            ref={discardDialogRef}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="git-confirm-title"
            aria-describedby="git-confirm-message"
            tabIndex={-1}
            className="git-confirm-dialog motion-open-dialog"
          >
            <div id="git-confirm-title" className="git-confirm-title">
              <span className="git-confirm-icon"><DiscardGlyph /></span>
              {discardRequest.title}
            </div>
            <div id="git-confirm-message" className="git-confirm-message">{discardRequest.message}</div>
            <div className="git-confirm-actions">
              <button type="button" className="git-confirm-button" onClick={closeDiscardDialog}>
                {t("i18n.cancel")}
              </button>
              <button type="button" className="git-confirm-button is-danger" onClick={confirmDiscard}>
                {discardRequest.actionLabel}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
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
  openFileLabel,
  discardLabel,
  onOpenDiff,
  onOpenSource,
  onDiscard,
  onAction,
}: {
  file: GitFileStatus;
  label: string;
  actionLabel: string;
  actionKind: "stage" | "unstage";
  disabled: boolean;
  openFileLabel: string;
  discardLabel?: string;
  onOpenDiff: () => void;
  onOpenSource: () => void;
  onDiscard?: () => void;
  onAction: () => void;
}) {
  return (
    <div className="git-change-row" style={{ display: "flex", alignItems: "center", gap: 1, padding: "0 4px" }}>
      <button
        type="button"
        onClick={onOpenDiff}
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
      <span className="git-change-actions">
        <button
          type="button"
          onClick={onOpenSource}
          title={openFileLabel}
          aria-label={`${openFileLabel}: ${label}`}
          style={{ ...iconButton, width: 22, height: 22 }}
          onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; }}
          onMouseLeave={(event) => { event.currentTarget.style.color = "var(--text-muted)"; }}
        >
          <FileGlyph />
        </button>
        {onDiscard && discardLabel && (
          <button
            type="button"
            onClick={onDiscard}
            disabled={disabled}
            title={discardLabel}
            aria-label={`${discardLabel}: ${label}`}
            style={{ ...iconButton, width: 22, height: 22, opacity: disabled ? 0.4 : 1 }}
            onMouseEnter={(event) => { event.currentTarget.style.color = "var(--danger)"; }}
            onMouseLeave={(event) => { event.currentTarget.style.color = "var(--text-muted)"; }}
          >
            <DiscardGlyph />
          </button>
        )}
        <button
          type="button"
          onClick={onAction}
          disabled={disabled}
          title={actionLabel}
          aria-label={`${actionLabel}: ${label}`}
          style={{ ...iconButton, width: 22, height: 22, opacity: disabled ? 0.4 : 1 }}
          onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; }}
          onMouseLeave={(event) => { event.currentTarget.style.color = "var(--text-muted)"; }}
        >
          {actionKind === "stage" ? <PlusGlyph /> : <MinusGlyph />}
        </button>
      </span>
    </div>
  );
}
