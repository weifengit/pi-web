"use client";

import { useId, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import {
  chatSearchRange,
  daysAgo,
  defaultChatSearchFilters,
  localDayString,
  type ChatSearchFilterState,
} from "@/lib/chat-search-filters";

interface Props {
  filters: ChatSearchFilterState;
  onChange: (filters: ChatSearchFilterState) => void;
  /** The narrow in-conversation panel stacks the fields; the global page keeps them in a row. */
  compact?: boolean;
}

function summaryParts(filters: ChatSearchFilterState, t: ReturnType<typeof useI18n>["t"]): string {
  const range = chatSearchRange(filters);
  let dates: string;
  if (filters.mode === "all" || (range.since === "" && range.until === "")) {
    dates = t("chatSearch.filter.allTime");
  } else if (filters.mode === "days") {
    dates = t("chatSearch.filter.lastDays", { days: filters.days });
  } else if (range.since !== "" && range.until !== "") {
    dates = t("chatSearch.filter.range", { since: range.since, until: range.until });
  } else if (range.since !== "") {
    dates = t("chatSearch.filter.sinceOnly", { since: range.since });
  } else {
    dates = t("chatSearch.filter.untilOnly", { until: range.until });
  }
  const turns = filters.turns > 0
    ? t("chatSearch.filter.summaryTurns", { count: filters.turns })
    : t("chatSearch.filter.unlimitedTurns");
  return `${dates} · ${turns}`;
}

export function ChatSearchFilters({ filters, onChange, compact = false }: Props) {
  const { t } = useI18n();
  const idPrefix = useId();
  const [expanded, setExpanded] = useState(false);
  const today = localDayString(new Date());
  const pastDays = filters.mode === "custom" && filters.until !== "" && filters.until < today
    ? daysAgo(filters.until)
    : null;

  const update = (patch: Partial<ChatSearchFilterState>) => onChange({ ...filters, ...patch });
  const setMode = (mode: ChatSearchFilterState["mode"]) => {
    if (mode === filters.mode) return;
    if (mode === "days") {
      onChange({ ...filters, mode, days: filters.days || 14, since: "", until: "" });
    } else if (mode === "all") {
      onChange({ ...filters, mode, since: "", until: "" });
    } else {
      const range = chatSearchRange(filters);
      onChange({ ...filters, mode, since: range.since, until: range.until });
    }
  };

  return (
    <div className={`chat-search-filters${compact ? " is-compact" : ""}${expanded ? " is-expanded" : ""}`}>
      <button
        type="button"
        className="chat-search-filter-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
      >
        <span className="chat-search-filter-label">{t("chatSearch.filter.label")}</span>
        <span className="chat-search-filter-summary">{summaryParts(filters, t)}</span>
      </button>
      {expanded && (
        <div className="chat-search-filter-fields">
          <div className="chat-search-filter-field">
            <label htmlFor={`${idPrefix}-mode`}>{t("chatSearch.filter.date")}</label>
            <select
              id={`${idPrefix}-mode`}
              className="chat-search-filter-select"
              value={filters.mode}
              onChange={(event) => setMode(event.target.value as ChatSearchFilterState["mode"])}
            >
              <option value="days">{t("chatSearch.filter.lastDays", { days: filters.days })}</option>
              <option value="all">{t("chatSearch.filter.allTime")}</option>
              <option value="custom">{t("chatSearch.filter.custom")}</option>
            </select>
          </div>
          {filters.mode === "days" && (
            <div className="chat-search-filter-field">
              <label htmlFor={`${idPrefix}-days`}>{t("chatSearch.filter.days")}</label>
              <select
                id={`${idPrefix}-days`}
                className="chat-search-filter-select"
                value={filters.days}
                onChange={(event) => update({ days: Number(event.target.value) })}
              >
                {[7, 14, 30].map((days) => (
                  <option key={days} value={days}>{t("chatSearch.filter.lastDays", { days })}</option>
                ))}
              </select>
            </div>
          )}
          {filters.mode === "custom" && (
            <>
              <div className="chat-search-filter-field">
                <label htmlFor={`${idPrefix}-since`}>{t("chatSearch.filter.from")}</label>
                <input
                  id={`${idPrefix}-since`}
                  type="date"
                  className="chat-search-filter-input"
                  value={filters.since}
                  max={filters.until || undefined}
                  onChange={(event) => update({ since: event.target.value })}
                />
              </div>
              <div className="chat-search-filter-field">
                <label htmlFor={`${idPrefix}-until`}>{t("chatSearch.filter.to")}</label>
                <input
                  id={`${idPrefix}-until`}
                  type="date"
                  className="chat-search-filter-input"
                  value={filters.until}
                  min={filters.since || undefined}
                  onChange={(event) => update({ until: event.target.value })}
                />
              </div>
            </>
          )}
          <div className="chat-search-filter-field">
            <label htmlFor={`${idPrefix}-turns`}>{t("chatSearch.filter.turns")}</label>
            <input
              id={`${idPrefix}-turns`}
              type="number"
              min={0}
              max={5000}
              inputMode="numeric"
              className="chat-search-filter-input"
              value={filters.turns > 0 ? filters.turns : ""}
              placeholder={t("chatSearch.filter.unlimited")}
              onChange={(event) => {
                const parsed = Number(event.target.value);
                update({ turns: Number.isFinite(parsed) && parsed > 0 ? Math.min(Math.floor(parsed), 5000) : 0 });
              }}
            />
          </div>
          {pastDays !== null && (
            <div className="chat-search-filter-notice" role="note">
              <span>{t("chatSearch.filter.untilPast", { date: filters.until, days: Math.max(0, pastDays) })}</span>
              <button type="button" className="chat-search-filter-action" onClick={() => update({ until: today })}>
                {t("chatSearch.filter.setToday")}
              </button>
            </div>
          )}
          <button
            type="button"
            className="chat-search-filter-action"
            onClick={() => onChange(defaultChatSearchFilters())}
          >
            {t("chatSearch.filter.reset")}
          </button>
        </div>
      )}
    </div>
  );
}
