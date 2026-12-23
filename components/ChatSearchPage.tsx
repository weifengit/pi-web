"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { formatRelativeTime } from "@/lib/i18n/format";
import type { ChatSearchResponse, ChatSearchScope, ChatSearchSessionResult } from "@/lib/chat-search";
import { summarizeChatCosts, type ChatCostOverviewResponse, type ChatCostSessionResult } from "@/lib/chat-cost";
import { formatSessionCost, type SessionCostCurrency } from "@/lib/session-cost";
import {
  chatSearchRange,
  chatSearchTerms,
  defaultChatSearchFilters,
  readChatSearchFilters,
  readRecentChatSearches,
  rememberChatSearch,
  saveChatSearchFilters,
  type ChatSearchFilterState,
} from "@/lib/chat-search-filters";
import { GLOBAL_CHAT_SEARCH_SCOPES } from "@/lib/chat-search-scopes";
import {
  chatCostRange,
  defaultChatCostFilters,
  readChatCostFilters,
  saveChatCostFilters,
  type ChatCostFilterState,
} from "@/lib/chat-cost-filters";
import { sideChatHit } from "@/lib/session-search-hit";
import { projectNameOf } from "@/lib/session-tree";
import type { SessionInfo } from "@/lib/types";
import { workspaceKeyOf } from "@/lib/workspace-memory";
import { ChatSearchFilters } from "./ChatSearchFilters";
import { ChatCostPanel } from "./ChatCostPanel";
import { ChatCostTimeFilter } from "./ChatCostTimeFilter";
import { ChatSearchText } from "./ChatSearchText";
import { SearchIcon } from "./SidebarIcons";

export interface ChatSearchOpenTarget {
  entryId?: string;
  blockIndex?: number;
  /** What to highlight after landing; the global query's terms. */
  terms?: string[];
}

interface Props {
  onClose: () => void;
  /** A result or the session row's Open button: opens the session, with a jump when target has an entry. */
  onOpenSession: (session: SessionInfo, target?: ChatSearchOpenTarget, context?: { query: string; scope: ChatSearchScope }) => void;
  /** Listed sessions: a side chat's hit names its parent. */
  sessions: readonly SessionInfo[];
  projectNames?: Readonly<Record<string, string>>;
  /** From the in-conversation panel's same-query handoff (optional). */
  initialQuery?: string;
  initialScope?: ChatSearchScope;
}

function buildUrl(query: string, scope: ChatSearchScope, filters: ChatSearchFilterState, retry: number): string {
  const range = chatSearchRange(filters);
  const params = new URLSearchParams({
    q: query,
    scope,
    since: range.since,
    until: range.until,
    turns: String(range.turns),
  });
  if (retry > 0) params.set("retry", String(retry));
  return `/api/chat-search?${params}`;
}

function filterConstrained(filters: ChatSearchFilterState): boolean {
  return filters.mode !== "all" || filters.turns > 0;
}

export function ChatSearchPage({ onClose, onOpenSession, sessions, projectNames, initialQuery = "", initialScope = "all" }: Props) {
  const { t, locale } = useI18n();
  const [query, setQuery] = useState(initialQuery);
  const [scope, setScope] = useState<ChatSearchScope>(initialScope);
  const [filters, setFilters] = useState<ChatSearchFilterState>(defaultChatSearchFilters);
  const [filtersRestored, setFiltersRestored] = useState(false);
  const [recent, setRecent] = useState<string[]>([]);
  const [retry, setRetry] = useState(0);
  const [debouncedUrl, setDebouncedUrl] = useState<string | null>(null);
  const [settled, setSettled] = useState<{ url: string; data?: ChatSearchResponse; failed?: boolean } | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [costFilters, setCostFilters] = useState<ChatCostFilterState>(defaultChatCostFilters);
  const [costFiltersRestored, setCostFiltersRestored] = useState(false);
  const [costRevision, setCostRevision] = useState(0);
  const [costSettled, setCostSettled] = useState<{ url: string; data?: ChatCostOverviewResponse; failed?: boolean } | null>(null);
  const [costLoading, setCostLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);

  const trimmed = query.trim();
  const terms = useMemo(() => chatSearchTerms(trimmed), [trimmed]);

  useEffect(() => {
    setFilters(readChatSearchFilters());
    setRecent(readRecentChatSearches());
    setCostFilters(readChatCostFilters());
    setFiltersRestored(true);
    setCostFiltersRestored(true);
  }, []);

  useEffect(() => {
    if (filtersRestored) saveChatSearchFilters(filters);
  }, [filters, filtersRestored]);

  useEffect(() => {
    if (costFiltersRestored) saveChatCostFilters(costFilters);
  }, [costFilters, costFiltersRestored]);

  const costRequestUrl = useMemo(() => {
    if (!costFiltersRestored) return null;
    const range = chatCostRange(costFilters);
    const params = new URLSearchParams({
      since: range.since,
      until: range.until,
    });
    if (costRevision > 0) params.set("refresh", "1");
    return `/api/chat-costs?${params}`;
  }, [costFilters, costFiltersRestored, costRevision]);

  useEffect(() => {
    if (!costRequestUrl) return;
    const controller = new AbortController();
    setCostLoading(true);
    const timer = setTimeout(() => {
      fetch(costRequestUrl, { signal: controller.signal, cache: "no-store" })
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json() as Promise<ChatCostOverviewResponse>;
        })
        .then((data) => {
          if (!controller.signal.aborted) setCostSettled({ url: costRequestUrl, data });
        })
        .catch(() => {
          if (!controller.signal.aborted) setCostSettled({ url: costRequestUrl, failed: true });
        })
        .finally(() => {
          if (!controller.signal.aborted) setCostLoading(false);
        });
    }, 150);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [costRequestUrl]);

  const requestUrl = useMemo(() => {
    if (!filtersRestored || !trimmed) return null;
    return buildUrl(trimmed, scope, filters, retry);
  }, [filters, filtersRestored, retry, scope, trimmed]);

  // Live search after a short pause; Enter and Retry put the URL through at once.
  useEffect(() => {
    if (requestUrl === null) {
      setDebouncedUrl(null);
      return;
    }
    const timer = setTimeout(() => setDebouncedUrl(requestUrl), 250);
    return () => clearTimeout(timer);
  }, [requestUrl]);

  useEffect(() => {
    if (!debouncedUrl) return;
    const controller = new AbortController();
    const sentQuery = trimmed;
    fetch(debouncedUrl, { signal: controller.signal, cache: "no-store" })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<ChatSearchResponse>;
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        setSettled({ url: debouncedUrl, data });
        setRecent(rememberChatSearch(sentQuery));
        setExpanded(new Set(data.sessions.slice(0, 2).map((item) => item.session.id)));
      })
      .catch(() => {
        if (!controller.signal.aborted) setSettled({ url: debouncedUrl, failed: true });
      });
    return () => controller.abort();
  }, [debouncedUrl, trimmed]);

  const current = settled !== null && settled.url === debouncedUrl ? settled : null;
  const response = current?.data;
  const failed = Boolean(current && "failed" in current && current.failed);
  const searching = Boolean(trimmed) && (debouncedUrl === null || current === null);
  const activeTerms = response?.query ? chatSearchTerms(response.query) : terms;
  const costData = costSettled?.url === costRequestUrl ? costSettled.data : null;
  const costFailed = costSettled?.url === costRequestUrl && Boolean(costSettled && "failed" in costSettled && costSettled.failed);
  const costBySession = useMemo(
    () => new Map((costData?.sessions ?? []).map((session) => [session.sessionId, session])),
    [costData],
  );
  const costSessions = useMemo<ChatCostSessionResult[]>(
    () => costData?.sessions ?? [],
    [costData],
  );
  const costSummary = useMemo(() => summarizeChatCosts(costSessions), [costSessions]);
  const sessionCostText = (sessionId: string): string | null => {
    const result = costBySession.get(sessionId);
    if (!result || result.cost.length === 0) return null;
    return result.cost
      .map((group) => formatSessionCost(group.total, group.currency as SessionCostCurrency))
      .filter(Boolean)
      .join(" · ");
  };

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const searchNow = () => {
    if (!requestUrl) return;
    setDebouncedUrl(requestUrl);
  };

  const openHit = (session: SessionInfo, target: ChatSearchOpenTarget) => {
    onOpenSession(session, { ...target, terms: activeTerms }, { query: (response?.query ?? trimmed), scope });
  };

  const sidebarTitle = (session: SessionInfo, title: string) => {
    const side = session.relation?.kind === "side" ? session.relation : null;
    const hit = side ? sideChatHit(session, sessions, t("agentSwitcher.sideChat")) : null;
    return { title: hit ? hit.label : title, hit };
  };

  const labelOf = (session: SessionInfo) => {
    const key = workspaceKeyOf(session);
    const root = session.projectRoot ?? session.cwd;
    return projectNames && Object.hasOwn(projectNames, key) ? projectNames[key] : projectNameOf(root);
  };

  const toggleSession = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const focusFirstResult = () => {
    resultsRef.current?.querySelector<HTMLButtonElement>(".chat-search-row")?.focus();
  };

  const moveResultFocus = (direction: 1 | -1) => {
    const rows = Array.from(resultsRef.current?.querySelectorAll<HTMLButtonElement>(".chat-search-row") ?? []);
    if (rows.length === 0) return;
    const index = rows.indexOf(document.activeElement as HTMLButtonElement);
    const next = index < 0 ? 0 : Math.min(rows.length - 1, Math.max(0, index + direction));
    rows[next]?.focus();
  };

  const renderSession = (result: ChatSearchSessionResult) => {
    const session = result.session;
    const open = expanded.has(session.id);
    const { title, hit } = sidebarTitle(session, result.title);
    return (
      <section key={session.id} className="chat-search-session" aria-label={title}>
        <div className="chat-search-session-head">
          <button
            type="button"
            className="chat-search-session-toggle"
            aria-expanded={open}
            onClick={() => toggleSession(session.id)}
          >
            <span className={`chat-search-chevron${open ? " is-open" : ""}`} aria-hidden="true">▸</span>
            <span className="chat-search-session-title" dir="auto">
              {result.matched ? <ChatSearchText text={title} terms={activeTerms} /> : title}
            </span>
            <span className="chat-search-session-meta">
              {t("chatSearch.sessionCounts", { questions: result.questionTotal, paragraphs: result.paragraphTotal })}
              {sessionCostText(session.id) && (
                <span className="chat-search-session-cost">{sessionCostText(session.id)}</span>
              )}
            </span>
          </button>
          <button
            type="button"
            className="chat-search-open"
            onClick={() => onOpenSession(session)}
          >
            {t("chatSearch.open")}
          </button>
        </div>
        {hit && (
          <div className="chat-search-session-parent" dir="auto">
            {hit.parentTitle ? t("sidebar.sideChatOf", { name: hit.parentTitle }) : t("agentSwitcher.sideChat")}
          </div>
        )}
        <div className="chat-search-session-context" dir="auto" title={session.cwd}>
          <span className="chat-search-project">{labelOf(session)}</span>
          <span>{formatRelativeTime(session.modified, locale)}</span>
          {session.cwd !== (session.projectRoot ?? session.cwd) && <span>{session.cwd}</span>}
        </div>
        {open && (
          <div className="chat-search-session-body">
            {result.questions.length === 0 && (
              <div className="chat-search-session-title-hit" dir="auto">
                <ChatSearchText text={session.name || session.firstMessage || ""} terms={activeTerms} />
              </div>
            )}
            {result.questions.map((question) => {
              const questionTarget: ChatSearchOpenTarget = {
                ...(question.entryId ? { entryId: question.entryId } : {}),
              };
              return (
                <div key={`${session.id}:${question.turn}`} className="chat-search-question">
                  <button
                    type="button"
                    className={`chat-search-row chat-search-question-row${question.matched ? " is-matched" : ""}`}
                    onClick={() => openHit(session, questionTarget)}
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
                  {question.paragraphs.map((paragraph, index) => {
                    const target: ChatSearchOpenTarget = {
                      ...(paragraph.entryId ? { entryId: paragraph.entryId } : {}),
                      ...(paragraph.blockIndex !== undefined ? { blockIndex: paragraph.blockIndex } : {}),
                    };
                    return (
                      <button
                        key={`${session.id}:${question.turn}:${paragraph.kind}:${paragraph.index}:${index}`}
                        type="button"
                        className="chat-search-row chat-search-paragraph-row"
                        onClick={() => openHit(session, target)}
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
                    );
                  })}
                </div>
              );
            })}
          </div>
        )}
      </section>
    );
  };

  return (
    <div className="chat-search-page" role="region" aria-label={t("chatSearch.title")}>
      <div className="chat-search-page-head">
        <button type="button" className="chat-search-back" onClick={onClose}>
          <span aria-hidden="true">←</span> {t("chatSearch.back")}
        </button>
        <h1 className="chat-search-page-title">{t("chatSearch.title")}</h1>
      </div>
      <div className="chat-search-page-body">
        <div className="chat-search-input-row">
          <SearchIcon size={16} className="chat-search-input-icon" />
          <input
            ref={inputRef}
            id="chat-search-page-input"
            type="search"
            dir="auto"
            value={query}
            maxLength={200}
            placeholder={t("chatSearch.placeholder")}
            aria-label={t("chatSearch.placeholder")}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Enter") {
                event.preventDefault();
                searchNow();
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                focusFirstResult();
              } else if (event.key === "Escape") {
                event.stopPropagation();
                if (query) setQuery("");
                else onClose();
              }
            }}
            className="chat-search-input"
          />
          {query && (
            <button
              type="button"
              className="chat-search-clear"
              aria-label={t("chatSearch.clear")}
              title={t("chatSearch.clear")}
              onClick={() => { setQuery(""); inputRef.current?.focus(); }}
            >
              ×
            </button>
          )}
        </div>

        <div className="chat-search-controls">
          <div className="chat-search-scopes" role="radiogroup" aria-label={t("chatSearch.scopeLabel")}>
            <span className="chat-search-scopes-label">{t("chatSearch.scopeLabel")}</span>
            {GLOBAL_CHAT_SEARCH_SCOPES.map((choice) => (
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
          <ChatSearchFilters filters={filters} onChange={setFilters} />
        </div>

        <div className="chat-search-status" role="status">
          {failed
            ? <>{t("chatSearch.failed")} <button type="button" className="chat-search-filter-action" onClick={() => setRetry((value) => value + 1)}>{t("chatSearch.retry")}</button></>
            : !trimmed
              ? t("chatSearch.idle")
              : searching
                ? t("chatSearch.searching")
                : response
                  ? response.sessions.length === 0
                    ? t("chatSearch.empty")
                    : t("chatSearch.summary", { groups: response.stats.questions, matches: response.stats.paragraphs })
                  : ""}
        </div>

        {response && response.stats.truncated && (
          <div className="chat-search-partial" role="status">{t("chatSearch.partial")}</div>
        )}

        {costRequestUrl && (
          <ChatCostPanel
            summary={costSummary}
            sessions={costSessions}
            scope="all"
            loading={costLoading}
            failed={costFailed}
            refreshing={costLoading}
            stale={costData?.stale}
            truncated={costData?.truncated}
            fetchedAt={costData?.fetchedAt}
            showSessionList
            timeFilter={<ChatCostTimeFilter filters={costFilters} onChange={setCostFilters} />}
            onRefresh={() => setCostRevision((value) => value + 1)}
            onRetry={() => setCostRevision((value) => value + 1)}
            onOpenSession={(sessionId) => {
              const session = sessions.find((item) => item.id === sessionId);
              if (session) onOpenSession(session);
            }}
          />
        )}

        {!trimmed && recent.length > 0 && (
          <div className="chat-search-recent">
            <div className="chat-search-section-label">{t("chatSearch.recent")}</div>
            <div className="chat-search-recent-list">
              {recent.map((item) => (
                <button key={item} type="button" className="chat-search-recent-item" dir="auto" onClick={() => { setQuery(item); inputRef.current?.focus(); }}>
                  {item}
                </button>
              ))}
            </div>
          </div>
        )}

        {response && response.sessions.length === 0 && trimmed && (
          <div className="chat-search-widen">
            {scope !== "all" && (
              <button type="button" className="chat-search-filter-action" onClick={() => setScope("all")}>
                {t("chatSearch.widenScope")}
              </button>
            )}
            {filterConstrained(filters) && (
              <button type="button" className="chat-search-filter-action" onClick={() => setFilters({ ...defaultChatSearchFilters(), turns: 0 })}>
                {t("chatSearch.widenFilters")}
              </button>
            )}
          </div>
        )}

        {response && response.sessions.length > 0 && (
          <>
            <div className="chat-search-expand-controls">
              <button
                type="button"
                className="chat-search-filter-action"
                onClick={() => setExpanded(new Set(response.sessions.map((item) => item.session.id)))}
              >
                {t("chatSearch.expandAll")}
              </button>
              <button
                type="button"
                className="chat-search-filter-action"
                onClick={() => setExpanded(new Set())}
              >
                {t("chatSearch.collapseAll")}
              </button>
            </div>
            <div
              ref={resultsRef}
              className="chat-search-results"
              onKeyDown={(event) => {
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  moveResultFocus(event.key === "ArrowDown" ? 1 : -1);
                } else if (event.key === "Escape") {
                  event.stopPropagation();
                  (document.getElementById("chat-search-page-input") as HTMLInputElement | null)?.focus();
                }
              }}
            >
              {response.sessions.map(renderSession)}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
