"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { errorMessage } from "@/lib/errors";
import { getFileName, joinFilePath, normalizeFilePathSlashes } from "@/lib/file-paths";
import type { FileLinkTarget } from "@/lib/file-links";
import { getFileIcon } from "./FileIcons";
import { ChevronIcon } from "./SidebarIcons";

interface SearchRange {
  start: number;
  end: number;
}

interface SearchLineMatch {
  line: number;
  text: string;
  ranges: SearchRange[];
}

interface SearchFileResult {
  path: string;
  matches: SearchLineMatch[];
}

interface WorkspaceSearchResponse {
  files: SearchFileResult[];
  totalFiles: number;
  totalMatches: number;
  truncated: boolean;
}

interface Props {
  cwd: string | null;
  onOpenFile?: (filePath: string, fileName: string, options?: { target?: FileLinkTarget }) => void;
  refreshKey?: number;
}

const SEARCH_HISTORY_KEY = "pi-web-workspace-search-history";
const SEARCH_HISTORY_LIMIT = 12;

function HighlightedLine({ text, ranges }: { text: string; ranges: SearchRange[] }) {
  const parts: Array<{ text: string; highlight: boolean }> = [];
  let cursor = 0;
  for (const range of ranges) {
    const start = Math.max(cursor, Math.min(text.length, range.start));
    const end = Math.max(start, Math.min(text.length, range.end));
    if (start > cursor) parts.push({ text: text.slice(cursor, start), highlight: false });
    if (end > start) parts.push({ text: text.slice(start, end), highlight: true });
    cursor = end;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), highlight: false });
  return (
    <>
      {parts.map((part, index) => (part.highlight ? (
        <span key={index} style={{ background: "var(--accent)", color: "var(--accent-contrast)", borderRadius: 2, padding: "0 1px" }}>
          {part.text}
        </span>
      ) : (
        <span key={index}>{part.text}</span>
      )))}
    </>
  );
}

/**
 * VS Code style search view in the left sidebar: a keyword (or regex) queried
 * across the project's files, include/exclude globs, matches grouped per file
 * and replace-all. Clicking a match opens the file at that line.
 */
export function SearchPanel({ cwd, onOpenFile, refreshKey = 0 }: Props) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [regexMode, setRegexMode] = useState(false);
  const [showReplace, setShowReplace] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [include, setInclude] = useState("");
  const [exclude, setExclude] = useState("");
  const [results, setResults] = useState<WorkspaceSearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [replacing, setReplacing] = useState(false);
  const [replaceMessage, setReplaceMessage] = useState<string | null>(null);
  const [replaceError, setReplaceError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [history, setHistory] = useState<string[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const queryRowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(SEARCH_HISTORY_KEY);
      if (!stored) return;
      const parsed: unknown = JSON.parse(stored);
      if (!Array.isArray(parsed)) return;
      setHistory(parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0).slice(0, SEARCH_HISTORY_LIMIT));
    } catch {
      // A blocked or damaged storage only disables recent searches.
    }
  }, []);

  const rememberQuery = useCallback((text: string) => {
    const term = text.trim();
    if (!term) return;
    setHistory((previous) => {
      const next = [term, ...previous.filter((item) => item !== term)].slice(0, SEARCH_HISTORY_LIMIT);
      try {
        window.localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(next));
      } catch {
        // Storage may be unavailable in private mode; the in-memory list still works.
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (!showReplace) return;
    replaceInputRef.current?.focus();
  }, [showReplace]);

  useEffect(() => {
    if (!historyOpen) return;
    const onPointer = (event: PointerEvent) => {
      if (queryRowRef.current?.contains(event.target as Node)) return;
      setHistoryOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setHistoryOpen(false);
    };
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [historyOpen]);

  useEffect(() => {
    if (!cwd || !query) {
      setResults(null);
      setLoading(false);
      setError(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ cwd, q: query });
      if (matchCase) params.set("case", "1");
      if (wholeWord) params.set("word", "1");
      if (regexMode) params.set("regex", "1");
      if (include.trim()) params.set("include", include.trim());
      if (exclude.trim()) params.set("exclude", exclude.trim());
      fetch(`/api/search?${params.toString()}`, { signal: controller.signal, cache: "no-store" })
        .then(async (response) => {
          const data = await response.json().catch(() => ({})) as Partial<WorkspaceSearchResponse> & { error?: string };
          if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
          return data as WorkspaceSearchResponse;
        })
        .then((data) => { if (!controller.signal.aborted) setResults(data); })
        .catch((failure) => {
          if (!controller.signal.aborted) {
            setResults(null);
            setError(errorMessage(failure));
          }
        })
        .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    }, 180);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [cwd, query, matchCase, wholeWord, regexMode, include, exclude, reloadTick, refreshKey]);

  useEffect(() => {
    setReplaceMessage(null);
    setReplaceError(null);
  }, [query, replacement, matchCase, wholeWord, regexMode, include, exclude, cwd]);

  const replaceAll = useCallback(async () => {
    if (!cwd || !query || replacing) return;
    setReplacing(true);
    setReplaceMessage(null);
    setReplaceError(null);
    try {
      const response = await fetch("/api/search/replace", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cwd,
          query,
          replacement,
          matchCase,
          wholeWord,
          regex: regexMode,
          include: include.trim() || undefined,
          exclude: exclude.trim() || undefined,
        }),
      });
      const data = await response.json().catch(() => ({})) as { replacedFiles?: string[]; replacedMatches?: number; error?: string };
      if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
      rememberQuery(query);
      setReplaceMessage(t("search.replacedCount", {
        files: data.replacedFiles?.length ?? 0,
        matches: data.replacedMatches ?? 0,
      }));
      setReloadTick((tick) => tick + 1);
    } catch (failure) {
      setReplaceError(errorMessage(failure));
    } finally {
      setReplacing(false);
    }
  }, [cwd, query, replacement, matchCase, wholeWord, regexMode, include, exclude, replacing, t, rememberQuery]);

  const toggleFile = useCallback((filePath: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(filePath)) next.delete(filePath);
      else next.add(filePath);
      return next;
    });
  }, []);

  const openMatch = useCallback((filePath: string, line: number) => {
    rememberQuery(query);
    const fullPath = normalizeFilePathSlashes(joinFilePath(cwd ?? "", filePath));
    onOpenFile?.(fullPath, getFileName(fullPath), { target: { lines: { start: line, end: line } } });
  }, [cwd, onOpenFile, query, rememberQuery]);

  const files = useMemo(() => results?.files ?? [], [results]);
  const displayError = error === "Invalid regular expression" ? t("search.invalidRegex") : error;

  if (!cwd) {
    return <div style={{ padding: 16, color: "var(--text-dim)", fontSize: 12 }}>{t("search.noProject")}</div>;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0, fontSize: 12 }}>
      <div className="workspace-search-header">
        <div ref={queryRowRef} className="workspace-search-query-row">
          <div className="workspace-search-box">
            <button
              type="button"
              className="workspace-search-icon-button"
              onClick={() => setShowReplace((value) => !value)}
              aria-expanded={showReplace}
              aria-controls="workspace-search-replace"
              title={t("search.toggleReplace")}
              aria-label={t("search.toggleReplace")}
            >
              <svg className={`workspace-search-chevron${showReplace ? " is-open" : ""}`} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m9 6 6 6-6 6" />
              </svg>
            </button>
            <button
              type="button"
              className="workspace-search-icon-button"
              onClick={() => setHistoryOpen((value) => !value)}
              disabled={history.length === 0}
              aria-haspopup="listbox"
              aria-expanded={historyOpen}
              title={t("search.history")}
              aria-label={t("search.history")}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 12a9 9 0 1 0 2.6-6.4" /><polyline points="3 4 3 9 8 9" /><path d="M12 7v5l3 2" />
              </svg>
            </button>
            <input
              id="workspace-search-input"
              className="workspace-search-input"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  rememberQuery(query);
                  setReloadTick((tick) => tick + 1);
                }
              }}
              placeholder={t("search.placeholder")}
              aria-label={t("search.placeholder")}
              spellCheck={false}
            />
            {query && (
              <button
                type="button"
                className="workspace-search-clear"
                onClick={() => setQuery("")}
                title={t("sidebar.clearSearch")}
                aria-label={t("sidebar.clearSearch")}
              >
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M18 6 6 18" /><path d="m6 6 12 12" />
                </svg>
              </button>
            )}
            <div className="workspace-search-options">
              <button type="button" className={`workspace-search-toggle${matchCase ? " is-active" : ""}`} onClick={() => setMatchCase((value) => !value)} aria-pressed={matchCase} title={t("search.matchCase")} aria-label={t("search.matchCase")}>Aa</button>
              <button type="button" className={`workspace-search-toggle${wholeWord ? " is-active" : ""}`} onClick={() => setWholeWord((value) => !value)} aria-pressed={wholeWord} title={t("search.wholeWord")} aria-label={t("search.wholeWord")}><span className="workspace-search-toggle-underline">ab</span></button>
              <button type="button" className={`workspace-search-toggle${regexMode ? " is-active" : ""}`} onClick={() => setRegexMode((value) => !value)} aria-pressed={regexMode} title={t("search.regex")} aria-label={t("search.regex")}>.*</button>
              <button
                type="button"
                className={`workspace-search-toggle${showFilters ? " is-active" : ""}`}
                onClick={() => setShowFilters((value) => !value)}
                aria-pressed={showFilters}
                aria-expanded={showFilters}
                title={t("search.filters")}
                aria-label={t("search.filters")}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polygon points="3 4 21 4 14 12.5 14 20 10 18 10 12.5 3 4" />
                </svg>
              </button>
            </div>
          </div>
          {historyOpen && history.length > 0 && (
            <div className="workspace-search-history-menu" role="listbox" aria-label={t("search.history")}>
              {history.map((item) => (
                <button
                  key={item}
                  type="button"
                  role="option"
                  aria-selected={false}
                  className="workspace-search-history-item"
                  onClick={() => {
                    setQuery(item);
                    setHistoryOpen(false);
                  }}
                >
                  {item}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Replace appears when the arrow left of the search box is opened. */}
        {showReplace && (
          <div id="workspace-search-replace" className="workspace-search-replace-row">
            <div className="workspace-search-box">
              <input
                ref={replaceInputRef}
                className="workspace-search-input"
                value={replacement}
                onChange={(event) => setReplacement(event.target.value)}
                placeholder={t("search.replacePlaceholder")}
                aria-label={t("search.replacePlaceholder")}
                spellCheck={false}
              />
            </div>
            <button
              type="button"
              onClick={() => void replaceAll()}
              disabled={!query.trim() || replacing}
              title={t("search.replaceAll")}
              aria-label={t("search.replaceAll")}
              className="workspace-search-replace-all"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M4 7h11a4 4 0 0 1 0 8H9" /><polyline points="12 12 9 15 12 18" />
                <path d="M6 21h13" />
              </svg>
            </button>
          </div>
        )}

        {showFilters && (
          <div className="workspace-search-filters">
            <input
              className="workspace-search-field"
              value={include}
              onChange={(event) => setInclude(event.target.value)}
              placeholder={t("search.includePlaceholder")}
              aria-label={t("search.includePlaceholder")}
              spellCheck={false}
            />
            <input
              className="workspace-search-field"
              value={exclude}
              onChange={(event) => setExclude(event.target.value)}
              placeholder={t("search.excludePlaceholder")}
              aria-label={t("search.excludePlaceholder")}
              spellCheck={false}
            />
          </div>
        )}

        {replaceError && (
          <div role="alert" style={{ marginTop: 6, color: "var(--danger)", fontSize: 11, lineHeight: 1.4, wordBreak: "break-word" }}>{replaceError}</div>
        )}
        {replaceMessage && (
          <div role="status" style={{ marginTop: 6, color: "var(--text-muted)", fontSize: 11, lineHeight: 1.4 }}>{replaceMessage}</div>
        )}
      </div>

      {/* Results */}
      <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "2px 0" }}>
        {query && loading && !results && (
          <div role="status" style={{ padding: "8px 10px", color: "var(--text-dim)", fontSize: 11 }}>{t("search.searching")}</div>
        )}
        {displayError && (
          <div role="alert" style={{ padding: "8px 10px", color: "var(--danger)", fontSize: 11, lineHeight: 1.4, wordBreak: "break-word" }}>{displayError}</div>
        )}
        {!displayError && results && (
          <>
            <div role="status" style={{ padding: "4px 10px 6px", color: "var(--text-dim)", fontSize: 11 }}>
              {results.totalMatches > 0
                ? t("search.resultCount", { files: results.totalFiles, matches: results.totalMatches })
                : t("search.noResults")}
            </div>
            {results.truncated && (
              <div style={{ padding: "0 10px 6px", color: "var(--warning)", fontSize: 11, lineHeight: 1.4 }}>
                {t("search.truncated", { count: results.totalMatches })}
              </div>
            )}
            {files.map((file) => {
              const isCollapsed = collapsed.has(file.path);
              const name = getFileName(file.path);
              const directory = normalizeFilePathSlashes(file.path).includes("/")
                ? normalizeFilePathSlashes(file.path).slice(0, normalizeFilePathSlashes(file.path).lastIndexOf("/"))
                : "";
              return (
                <div key={file.path}>
                  <button
                    type="button"
                    onClick={() => toggleFile(file.path)}
                    aria-expanded={!isCollapsed}
                    title={file.path}
                    style={{
                      display: "flex", alignItems: "center", gap: 5, width: "100%",
                      padding: "4px 9px 4px 8px", border: "none", background: "transparent",
                      color: "var(--text)", cursor: "pointer", fontSize: 12, textAlign: "left",
                    }}
                    onMouseEnter={(event) => { event.currentTarget.style.background = "var(--bg-hover)"; }}
                    onMouseLeave={(event) => { event.currentTarget.style.background = "transparent"; }}
                  >
                    <ChevronIcon size={11} strokeWidth={2.6} className={`session-tree-chevron${isCollapsed ? "" : " is-open"}`} />
                    <span style={{ display: "flex", alignItems: "center", flexShrink: 0 }}>{getFileIcon(name, 14)}</span>
                    <span style={{ flexShrink: 0, fontWeight: 600 }}>{name}</span>
                    <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--text-dim)", fontSize: 10.5 }}>{directory}</span>
                    <span style={{ flexShrink: 0, padding: "0 5px", borderRadius: 999, background: "var(--bg-hover)", color: "var(--text-muted)", fontSize: 10, lineHeight: "15px" }}>
                      {file.matches.length}
                    </span>
                  </button>
                  {!isCollapsed && file.matches.map((match) => (
                    <button
                      key={`${file.path}:${match.line}`}
                      type="button"
                      onClick={() => openMatch(file.path, match.line)}
                      title={`${file.path}:${match.line}`}
                      aria-label={t("search.matchLine", { file: file.path, line: match.line })}
                      style={{
                        display: "flex", alignItems: "baseline", gap: 8, width: "100%",
                        padding: "2px 8px 2px 26px", border: "none", background: "transparent",
                        color: "var(--text-muted)", cursor: "pointer", fontSize: 11,
                        fontFamily: "var(--font-mono)", textAlign: "left",
                      }}
                      onMouseEnter={(event) => { event.currentTarget.style.background = "var(--bg-hover)"; }}
                      onMouseLeave={(event) => { event.currentTarget.style.background = "transparent"; }}
                    >
                      <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        <HighlightedLine text={match.text} ranges={match.ranges} />
                      </span>
                      <span style={{ flexShrink: 0, color: "var(--text-dim)", fontSize: 10.5, fontVariantNumeric: "tabular-nums" }}>{match.line}</span>
                    </button>
                  ))}
                </div>
              );
            })}
          </>
        )}
        {!query && (
          <div style={{ padding: "8px 10px", color: "var(--text-dim)", fontSize: 11, lineHeight: 1.5 }}>
            {t("search.hint")}
          </div>
        )}
      </div>
    </div>
  );
}
