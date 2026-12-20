"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { ChatSearchResponse, ChatSearchScope } from "@/lib/chat-search";
import {
  chatSearchRange,
  chatSearchTerms,
  defaultChatSearchFilters,
  readChatSearchFilters,
  saveChatSearchFilters,
  type ChatSearchFilterState,
} from "@/lib/chat-search-filters";
import { PANEL_CHAT_SEARCH_SCOPES } from "@/lib/chat-search-scopes";
import type { SessionInfo } from "@/lib/types";
import { ChatSearchFilters } from "./ChatSearchFilters";
import { ChatSearchText } from "./ChatSearchText";
import type { ChatSearchOpenTarget } from "./ChatSearchPage";
import { SearchIcon } from "./SidebarIcons";

export interface ChatSearchSeed {
  sessionId: string;
  query: string;
  scope: ChatSearchScope;
  nonce: number;
}

interface Props {
  /** The open conversation this panel searches. */
  session: SessionInfo | null;
  /** A global result's handoff: opens on the same query, scope and landing paragraph. */
  seed?: ChatSearchSeed | null;
  onOpenTarget: (session: SessionInfo, target: ChatSearchOpenTarget) => void;
}

function buildPanelUrl(sessionId: string, query: string, scope: ChatSearchScope, filters: ChatSearchFilterState, retry: number): string {
  const range = chatSearchRange(filters);
  const params = new URLSearchParams({
    q: query,
    scope,
    since: range.since,
    until: range.until,
    turns: String(range.turns),
    session: sessionId,
  });
  if (retry > 0) params.set("retry", String(retry));
  return `/api/chat-search?${params}`;
}

interface RememberedQuery {
  query: string;
  scope: ChatSearchScope;
}

/** One query and scope per session for the page's lifetime, across tab closes. */
const rememberedBySession = new Map<string, RememberedQuery>();

export function ChatSearchPanel({ session, seed = null, onOpenTarget }: Props) {
  const { t } = useI18n();
  const sessionId = session?.id ?? "";
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<ChatSearchScope>("all");
  const [filters, setFilters] = useState<ChatSearchFilterState>(defaultChatSearchFilters);
  const [filtersRestored, setFiltersRestored] = useState(false);
  const [retry, setRetry] = useState(0);
  const [debouncedUrl, setDebouncedUrl] = useState<string | null>(null);
  const [settled, setSettled] = useState<{ url: string; data?: ChatSearchResponse; failed?: boolean } | null>(null);
  const lastSessionRef = useRef("");
  const lastSeedRef = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setFilters(readChatSearchFilters());
    setFiltersRestored(true);
  }, []);

  useEffect(() => {
    if (filtersRestored) saveChatSearchFilters(filters);
  }, [filters, filtersRestored]);

  // One query and scope per session for the page's lifetime.
  useEffect(() => {
    const previous = lastSessionRef.current;
    if (previous && previous !== sessionId) {
      rememberedBySession.set(previous, { query, scope });
    }
    lastSessionRef.current = sessionId;
    if (!sessionId) {
      setQuery("");
      setScope("all");
      return;
    }
    const saved = rememberedBySession.get(sessionId);
    setQuery(saved?.query ?? "");
    setScope(saved?.scope ?? "all");
    setRetry(0);
    // `query`/`scope` are read only to save the session being left.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  useEffect(() => {
    if (!seed || seed.sessionId !== sessionId || seed.nonce === lastSeedRef.current) return;
    lastSeedRef.current = seed.nonce;
    rememberedBySession.set(sessionId, { query: seed.query, scope: seed.scope });
    setQuery(seed.query);
    setScope(seed.scope);
    setFilters(readChatSearchFilters());
    setRetry(0);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [seed, sessionId]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const trimmed = query.trim();
  const terms = useMemo(() => chatSearchTerms(trimmed), [trimmed]);
  const requestUrl = useMemo(() => {
    if (!filtersRestored || !sessionId || !trimmed) return null;
    return buildPanelUrl(sessionId, trimmed, scope, filters, retry);
  }, [filters, filtersRestored, retry, scope, sessionId, trimmed]);

  useEffect(() => {
    if (requestUrl === null) {
      setDebouncedUrl(null);
      return;
    }
    const timer = setTimeout(() => setDebouncedUrl(requestUrl), 140);
    return () => clearTimeout(timer);
  }, [requestUrl]);

  useEffect(() => {
    if (!debouncedUrl) return;
    const controller = new AbortController();
    fetch(debouncedUrl, { signal: controller.signal, cache: "no-store" })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<ChatSearchResponse>;
      })
      .then((data) => {
        if (!controller.signal.aborted) setSettled({ url: debouncedUrl, data });
      })
      .catch(() => {
        if (!controller.signal.aborted) setSettled({ url: debouncedUrl, failed: true });
      });
    return () => controller.abort();
  }, [debouncedUrl]);

  // Switching sessions drops results that belonged to the previous chat.
  useEffect(() => {
    setSettled(null);
    setDebouncedUrl(null);
  }, [sessionId]);

  const current = settled !== null && settled.url === debouncedUrl ? settled : null;
  const response = current?.data;
  const failed = Boolean(current && "failed" in current && current.failed);
  const result = response?.sessions[0];
  const searching = Boolean(trimmed) && (debouncedUrl === null || current === null);
  const activeTerms = response?.query ? chatSearchTerms(response.query) : terms;

  const searchNow = () => {
    if (requestUrl) setDebouncedUrl(requestUrl);
  };

  const jumpFirst = () => {
    resultsRef.current?.querySelector<HTMLButtonElement>(".chat-search-row")?.click();
  };

  const moveFocus = (direction: 1 | -1) => {
    const rows = Array.from(resultsRef.current?.querySelectorAll<HTMLButtonElement>(".chat-search-row") ?? []);
    if (rows.length === 0) return;
    const index = rows.indexOf(document.activeElement as HTMLButtonElement);
    const next = index < 0 ? 0 : Math.min(rows.length - 1, Math.max(0, index + direction));
    rows[next]?.focus();
  };

  const openTarget = (target: ChatSearchOpenTarget) => {
    if (!session) return;
    onOpenTarget(session, { ...target, terms: activeTerms });
  };

  return (
    <div className="chat-search-panel">
      <div className="chat-search-panel-head">
        <div className="chat-search-input-row">
          <SearchIcon size={14} className="chat-search-input-icon" />
          <input
            ref={inputRef}
            id="chat-search-panel-input"
            type="search"
            dir="auto"
            value={query}
            maxLength={200}
            placeholder={t("chatSearch.panelPlaceholder")}
            aria-label={t("chatSearch.panelPlaceholder")}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Enter") {
                event.preventDefault();
                if (response && response.query.trim() === trimmed && result) jumpFirst();
                else searchNow();
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                moveFocus(1);
              } else if (event.key === "Escape") {
                event.stopPropagation();
                if (query) setQuery("");
              }
            }}
            className="chat-search-input"
          />
        </div>
        <div className="chat-search-scopes" role="radiogroup" aria-label={t("chatSearch.panelScopeLabel")}>
          {PANEL_CHAT_SEARCH_SCOPES.map((choice) => (
            <button
              key={choice.id}
              type="button"
              role="radio"
              aria-checked={scope === choice.id}
              className={`chat-search-scope${scope === choice.id ? " is-selected" : ""}`}
              onClick={() => setScope(choice.id)}
            >
              {t(choice.labelKey)}
            </button>
          ))}
        </div>
        <ChatSearchFilters filters={filters} onChange={setFilters} compact />
      </div>

      <div className="chat-search-panel-status" role="status">
        {failed
          ? <>{t("chatSearch.failed")} <button type="button" className="chat-search-filter-action" onClick={() => setRetry((value) => value + 1)}>{t("chatSearch.retry")}</button></>
          : !trimmed
            ? t("chatSearch.panelIdle")
            : searching
              ? t("chatSearch.searching")
              : response
                ? !result
                  ? t("chatSearch.empty")
                  : t("chatSearch.panelSummary", { matches: response.stats.questions, paragraphs: response.stats.paragraphs })
                : ""}
      </div>
      {response?.stats.truncated && (
        <div className="chat-search-partial" role="status">{t("chatSearch.partial")}</div>
      )}

      {result && (
        <div
          ref={resultsRef}
          className="chat-search-panel-results"
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              moveFocus(event.key === "ArrowDown" ? 1 : -1);
            } else if (event.key === "Escape") {
              event.stopPropagation();
              inputRef.current?.focus();
            }
          }}
        >
          {result.questions.map((question) => (
            <div key={question.turn} className="chat-search-question">
              <button
                type="button"
                className={`chat-search-row chat-search-question-row${question.matched ? " is-matched" : ""}`}
                onClick={() => openTarget({ ...(question.entryId ? { entryId: question.entryId } : {}) })}
                title={t("chatSearch.turnLabel", { turn: question.turn })}
              >
                <span className="chat-search-turn">{t("chatSearch.turnLabel", { turn: question.turn })}</span>
                <span className="chat-search-row-text" dir="auto">
                  {question.text
                    ? <ChatSearchText text={question.text} terms={activeTerms} />
                    : question.anchor || t("chatSearch.noQuestion")}
                </span>
                {(question.inputFiles.length > 0 || question.matchedFiles.length > 0) && (
                  <span className="chat-search-files">
                    {question.matchedFiles.map((name) => (
                      <span key={`matched:${name}`} className="chat-search-file is-matched">
                        <ChatSearchText text={name} terms={activeTerms} />
                      </span>
                    ))}
                    {question.inputFiles.filter((name) => !question.matchedFiles.includes(name)).map((name) => (
                      <span key={`input:${name}`} className="chat-search-file">{name}</span>
                    ))}
                  </span>
                )}
              </button>
              {question.paragraphs.map((paragraph, index) => (
                <button
                  key={`${question.turn}:${paragraph.kind}:${paragraph.index}:${index}`}
                  type="button"
                  className="chat-search-row chat-search-paragraph-row"
                  onClick={() => openTarget({
                    ...(paragraph.entryId ? { entryId: paragraph.entryId } : {}),
                    ...(paragraph.blockIndex !== undefined ? { blockIndex: paragraph.blockIndex } : {}),
                  })}
                  title={t("chatSearch.paragraphHint")}
                >
                  <span className="chat-search-row-label">
                    {paragraph.kind === "file"
                      ? t("chatSearch.fileRow")
                      : t("chatSearch.paragraphLabel", { index: paragraph.index })}
                    <span className="chat-search-hits"> · {t("chatSearch.hits", { count: paragraph.hits })}</span>
                  </span>
                  {paragraph.kind === "text" ? (
                    <span className="chat-search-row-text" dir="auto">
                      <ChatSearchText text={paragraph.text} terms={activeTerms} />
                    </span>
                  ) : (
                    <span className="chat-search-files">
                      {(paragraph.matchedFiles.length > 0 ? paragraph.matchedFiles : paragraph.outputFiles).map((name) => (
                        <span key={name} className={`chat-search-file${paragraph.matchedFiles.includes(name) ? " is-matched" : ""}`}>
                          <ChatSearchText text={name} terms={activeTerms} />
                        </span>
                      ))}
                    </span>
                  )}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
