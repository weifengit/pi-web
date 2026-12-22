import { localDayString } from "./chat-search-filters";

/** The cost panel's own time dimension (independent from conversation search). */
export type ChatCostFilterPreset = "today" | "yesterday" | "last7" | "last30" | "thisMonth" | "lastMonth" | "custom";

export interface ChatCostFilterState {
  preset: ChatCostFilterPreset;
  /** Custom local calendar days (YYYY-MM-DD), inclusive; empty means unbounded on that end. */
  since: string;
  until: string;
}

export interface ChatCostRange {
  since: string;
  until: string;
}

export const CHAT_COST_FILTERS_STORAGE_KEY = "pi-web-chat-cost-filters";
export const CHAT_COST_PRESETS: readonly ChatCostFilterPreset[] = [
  "today", "yesterday", "last7", "last30", "thisMonth", "lastMonth", "custom",
];

function validDay(value: unknown): string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "";
}

function dayString(year: number, monthIndex: number, day: number): string {
  return localDayString(new Date(year, monthIndex, day));
}

export function defaultChatCostFilters(): ChatCostFilterState {
  return { preset: "last30", since: "", until: "" };
}

export function normalizeChatCostFilters(input: unknown): ChatCostFilterState {
  if (input === null || typeof input !== "object") return defaultChatCostFilters();
  const value = input as Partial<Record<keyof ChatCostFilterState, unknown>>;
  const preset = CHAT_COST_PRESETS.includes(value.preset as ChatCostFilterPreset)
    ? value.preset as ChatCostFilterPreset
    : "last30";
  let since = validDay(value.since);
  let until = validDay(value.until);
  if (since !== "" && until !== "" && since > until) {
    const swap = since;
    since = until;
    until = swap;
  }
  return { preset, since: preset === "custom" ? since : "", until: preset === "custom" ? until : "" };
}

/** Resolves a preset to local calendar days, both inclusive. */
export function chatCostRange(filters: ChatCostFilterState, now = new Date()): ChatCostRange {
  const year = now.getFullYear();
  const month = now.getMonth();
  const day = now.getDate();
  const today = dayString(year, month, day);
  switch (filters.preset) {
    case "today":
      return { since: today, until: today };
    case "yesterday": {
      const yesterday = dayString(year, month, day - 1);
      return { since: yesterday, until: yesterday };
    }
    case "last7":
      return { since: dayString(year, month, day - 6), until: today };
    case "last30":
      return { since: dayString(year, month, day - 29), until: today };
    case "thisMonth":
      return { since: dayString(year, month, 1), until: today };
    case "lastMonth":
      return {
        since: dayString(year, month - 1, 1),
        until: dayString(year, month - 1, new Date(year, month, 0).getDate()),
      };
    case "custom": {
      const since = validDay(filters.since);
      const until = validDay(filters.until);
      return since !== "" && until !== "" && since > until
        ? { since: until, until: since }
        : { since, until };
    }
  }
}

export function readChatCostFilters(): ChatCostFilterState {
  try {
    const raw = window.localStorage.getItem(CHAT_COST_FILTERS_STORAGE_KEY);
    return raw ? normalizeChatCostFilters(JSON.parse(raw)) : defaultChatCostFilters();
  } catch {
    return defaultChatCostFilters();
  }
}

export function saveChatCostFilters(filters: ChatCostFilterState): void {
  try {
    window.localStorage.setItem(CHAT_COST_FILTERS_STORAGE_KEY, JSON.stringify(normalizeChatCostFilters(filters)));
  } catch {
    // Preferences are optional.
  }
}
