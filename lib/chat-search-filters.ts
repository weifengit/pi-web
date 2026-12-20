import { parseTerms } from "./search-terms";

export type ChatSearchFilterMode = "days" | "all" | "custom";

export interface ChatSearchFilterState {
  mode: ChatSearchFilterMode;
  /** Day count of a rolling `days` window (last N days including today). */
  days: number;
  /** Local calendar days (YYYY-MM-DD) of a custom window; empty means unbounded on that end. */
  since: string;
  until: string;
  /** Latest N turns of each session; 0 means unlimited. */
  turns: number;
}

export interface ChatSearchRange {
  since: string;
  until: string;
  turns: number;
}

export const CHAT_SEARCH_FILTERS_STORAGE_KEY = "pi-web-chat-search-filters";
export const CHAT_SEARCH_RECENT_STORAGE_KEY = "pi-web-chat-search-recent";
export const CHAT_SEARCH_DEFAULT_DAYS = 14;
export const CHAT_SEARCH_DEFAULT_TURNS = 30;
export const CHAT_SEARCH_RECENT_LIMIT = 8;

export function localDayString(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function validDay(value: unknown): string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "";
}

function boundedTurns(value: unknown): number {
  const count = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(count) || count <= 0) return 0;
  return Math.min(Math.floor(count), 5000);
}

export function defaultChatSearchFilters(): ChatSearchFilterState {
  return {
    mode: "days",
    days: CHAT_SEARCH_DEFAULT_DAYS,
    since: "",
    until: "",
    turns: CHAT_SEARCH_DEFAULT_TURNS,
  };
}

export function normalizeChatSearchFilters(input: unknown): ChatSearchFilterState {
  if (input === null || typeof input !== "object") return defaultChatSearchFilters();
  const value = input as Partial<Record<keyof ChatSearchFilterState, unknown>>;
  const rawDays = typeof value.days === "number" ? value.days : Number(value.days);
  const days = Number.isFinite(rawDays) && rawDays > 0
    ? Math.min(Math.floor(rawDays), 365)
    : CHAT_SEARCH_DEFAULT_DAYS;
  const turns = value.turns === undefined ? CHAT_SEARCH_DEFAULT_TURNS : boundedTurns(value.turns);
  const mode: ChatSearchFilterMode = value.mode === "days" || value.mode === "all" || value.mode === "custom"
    ? value.mode
    : "days";
  let since = validDay(value.since);
  let until = validDay(value.until);
  if (since !== "" && until !== "" && since > until) {
    const swap = since;
    since = until;
    until = swap;
  }
  return mode === "custom"
    ? { mode, days, since, until, turns }
    : { mode, days, since: "", until: "", turns };
}

/** The date window and turn limit sent with a search; a rolling window follows today. */
export function chatSearchRange(filters: ChatSearchFilterState, now = new Date()): ChatSearchRange {
  if (filters.mode === "all") return { since: "", until: "", turns: filters.turns };
  if (filters.mode === "custom") {
    const since = validDay(filters.since);
    const until = validDay(filters.until);
    const swapped = since !== "" && until !== "" && since > until;
    return { since: swapped ? until : since, until: swapped ? since : until, turns: filters.turns };
  }
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (filters.days - 1));
  return { since: localDayString(start), until: localDayString(now), turns: filters.turns };
}

export function readChatSearchFilters(): ChatSearchFilterState {
  try {
    const raw = window.localStorage.getItem(CHAT_SEARCH_FILTERS_STORAGE_KEY);
    return raw ? normalizeChatSearchFilters(JSON.parse(raw)) : defaultChatSearchFilters();
  } catch {
    return defaultChatSearchFilters();
  }
}

export function saveChatSearchFilters(filters: ChatSearchFilterState): void {
  try {
    window.localStorage.setItem(CHAT_SEARCH_FILTERS_STORAGE_KEY, JSON.stringify(normalizeChatSearchFilters(filters)));
  } catch {
    // Preferences are optional; a read-only browser keeps the in-memory value.
  }
}

export function readRecentChatSearches(): string[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(CHAT_SEARCH_RECENT_STORAGE_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && item.trim() !== "").slice(0, CHAT_SEARCH_RECENT_LIMIT);
  } catch {
    return [];
  }
}

export function rememberChatSearch(query: string): string[] {
  const trimmed = query.trim();
  const current = readRecentChatSearches();
  if (trimmed === "") return current;
  const next = [trimmed, ...current.filter((item) => item !== trimmed)].slice(0, CHAT_SEARCH_RECENT_LIMIT);
  try {
    window.localStorage.setItem(CHAT_SEARCH_RECENT_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Optional, as above.
  }
  return next;
}

/** How many local days ago a day string was; negative when it lies ahead. */
export function daysAgo(day: string, now = new Date()): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const [year, month, date] = day.split("-").map(Number);
  const value = new Date(year, month - 1, date, 0, 0, 0, 0);
  if (Number.isNaN(value.getTime())) return null;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  return Math.round((today.getTime() - value.getTime()) / 86_400_000);
}

/** Terms highlighted in snippets and the transcript, case preserved and deduplicated. */
export function chatSearchTerms(query: string): string[] {
  const trimmed = query.trim();
  if (trimmed === "") return [];
  const parsed = parseTerms(trimmed);
  const terms = parsed.length > 0 ? parsed : [trimmed];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const term of terms) {
    const key = term.toLowerCase();
    if (key === "" || seen.has(key)) continue;
    seen.add(key);
    out.push(term);
  }
  return out;
}
