"use client";

import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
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

const inputStyle: CSSProperties = {
  width: "100%",
  boxSizing: "border-box",
  height: 28,
  padding: "0 8px",
  border: "1px solid var(--border)",
  borderRadius: 5,
  outline: "none",
  background: "var(--bg)",
  color: "var(--text)",
  fontSize: 12,
  fontFamily: "inherit",
};

const toggleStyle = (active: boolean): CSSProperties => ({
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  minWidth: 24,
  height: 24,
  padding: "0 5px",
  border: "1px solid transparent",
  borderRadius: 4,
  background: active ? "var(--bg-selected)" : "transparent",
  color: active ? "var(--accent)" : "var(--text-muted)",
  cursor: "pointer",
  fontSize: 11,
  fontFamily: "var(--font-mono)",
  lineHeight: 1,
});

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
  }, [cwd, query, replacement, matchCase, wholeWord, regexMode, include, exclude, replacing, t]);

  const toggleFile = useCallback((filePath: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(filePath)) next.delete(filePath);
      else next.add(filePath);
      return next;
    });
  }, []);

  const openMatch = useCallback((filePath: string, line: number) => {
    const fullPath = normalizeFilePathSlashes(joinFilePath(cwd ?? "", filePath));
    onOpenFile?.(fullPath, getFileName(fullPath), { target: { lines: { start: line, end: line } } });
  }, [cwd, onOpenFile]);

  const files = useMemo(() => results?.files ?? [], [results]);
  const displayError = error === "Invalid regular expression" ? t("search.invalidRegex") : error;

  if (!cwd) {
    return <div style={{ padding: 16, color: "var(--text-dim)", fontSize: 12 }}>{t("search.noProject")}</div>;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0, fontSize: 12 }}>
      <div style={{ padding: "8px 8px 6px", borderBottom: "1px solid var(--border)", flexShrink: 0 }}>
        {/* Search query */}
        <div style={{ position: "relative" }}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ position: "absolute", left: 8, top: "50%", transform: "translateY(-50%)", color: "var(--text-dim)", pointerEvents: "none" }}>
            <circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" />
          </svg>
          <input
            id="workspace-search-input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) setReloadTick((tick) => tick + 1);
            }}
            placeholder={t("search.placeholder")}
            aria-label={t("search.placeholder")}
            spellCheck={false}
            style={{ ...inputStyle, padding: "0 24px 0 26px", fontFamily: "var(--font-mono)", fontSize: 11 }}
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              title={t("sidebar.clearSearch")}
              aria-label={t("sidebar.clearSearch")}
              style={{ position: "absolute", right: 4, top: "50%", transform: "translateY(-50%)", display: "flex", alignItems: "center", justifyContent: "center", width: 18, height: 18, padding: 0, border: "none", borderRadius: 4, background: "none", color: "var(--text-dim)", cursor: "pointer" }}
            >
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M18 6 6 18" /><path d="m6 6 12 12" />
              </svg>
            </button>
          )}
        </div>

        {/* Replace */}
        <div style={{ display: "flex", alignItems: "center", gap: 4, marginTop: 6 }}>
          <input
            value={replacement}
            onChange={(event) => setReplacement(event.target.value)}
            placeholder={t("search.replacePlaceholder")}
            aria-label={t("search.replacePlaceholder")}
            spellCheck={false}
            style={{ ...inputStyle, flex: 1, minWidth: 0, fontFamily: "var(--font-mono)", fontSize: 11 }}
          />
          <button
            type="button"
            onClick={() => void replaceAll()}
            disabled={!query.trim() || replacing}
            title={t("search.replaceAll")}
            aria-label={t("search.replaceAll")}
            style={{
              display: "flex", alignItems: "center", justifyContent: "center", width: 30, height: 28,
              flexShrink: 0, padding: 0, border: "1px solid var(--border)", borderRadius: 5,
              background: "var(--bg)", color: "var(--text)", cursor: !query.trim() || replacing ? "default" : "pointer",
              opacity: !query.trim() || replacing ? 0.5 : 1,
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 7h11a4 4 0 0 1 0 8H9" /><polyline points="12 12 9 15 12 18" />
              <path d="M6 21h13" />
            </svg>
          </button>
        </div>

        {/* Match options */}
        <div style={{ display: "flex", alignItems: "center", gap: 2, marginTop: 6 }}>
          <button type="button" onClick={() => setMatchCase((value) => !value)} aria-pressed={matchCase} title={t("search.matchCase")} aria-label={t("search.matchCase")} style={toggleStyle(matchCase)}>Aa</button>
          <button type="button" onClick={() => setWholeWord((value) => !value)} aria-pressed={wholeWord} title={t("search.wholeWord")} aria-label={t("search.wholeWord")} style={{ ...toggleStyle(wholeWord), textDecoration: wholeWord ? "underline" : "underline", textUnderlineOffset: 2 }}>ab</button>
          <button type="button" onClick={() => setRegexMode((value) => !value)} aria-pressed={regexMode} title={t("search.regex")} aria-label={t("search.regex")} style={toggleStyle(regexMode)}>.*</button>
          <span style={{ flex: 1 }} />
          <button
            type="button"
            onClick={() => setShowFilters((value) => !value)}
            aria-pressed={showFilters}
            aria-expanded={showFilters}
            title={t("search.filters")}
            aria-label={t("search.filters")}
            style={toggleStyle(showFilters)}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polygon points="3 4 21 4 14 12.5 14 20 10 18 10 12.5 3 4" />
            </svg>
          </button>
        </div>

        {showFilters && (
          <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 6 }}>
            <input
              value={include}
              onChange={(event) => setInclude(event.target.value)}
              placeholder={t("search.includePlaceholder")}
              aria-label={t("search.includePlaceholder")}
              spellCheck={false}
              style={{ ...inputStyle, fontFamily: "var(--font-mono)", fontSize: 11 }}
            />
            <input
              value={exclude}
              onChange={(event) => setExclude(event.target.value)}
              placeholder={t("search.excludePlaceholder")}
              aria-label={t("search.excludePlaceholder")}
              spellCheck={false}
              style={{ ...inputStyle, fontFamily: "var(--font-mono)", fontSize: 11 }}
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
                      padding: "4px 8px 4px 6px", border: "none", background: "transparent",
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
