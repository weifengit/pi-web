"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { localDayString } from "@/lib/chat-search-filters";
import {
  CHAT_COST_PRESETS,
  chatCostRange,
  type ChatCostFilterPreset,
  type ChatCostFilterState,
} from "@/lib/chat-cost-filters";
import type { MessageKey } from "@/lib/i18n/types";

interface Props {
  filters: ChatCostFilterState;
  onChange: (filters: ChatCostFilterState) => void;
}

const PRESET_LABEL_KEYS: Record<Exclude<ChatCostFilterPreset, "custom">, MessageKey> = {
  today: "chatCost.time.today",
  yesterday: "chatCost.time.yesterday",
  last7: "chatCost.time.last7",
  last30: "chatCost.time.last30",
  thisMonth: "chatCost.time.thisMonth",
  lastMonth: "chatCost.time.lastMonth",
};

function parseDay(day: string): { year: number; month: number; day: number } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const [year, month, date] = day.split("-").map(Number);
  return { year, month: month - 1, day: date };
}

function monthOf(day: string, fallback: { year: number; month: number }): { year: number; month: number } {
  const parsed = parseDay(day);
  return parsed ? { year: parsed.year, month: parsed.month } : fallback;
}

function daysInMonth(year: number, month: number): number {
  return new Date(year, month + 1, 0).getDate();
}

function dayString(year: number, month: number, day: number): string {
  return localDayString(new Date(year, month, day));
}

/** A DeepSeek-usage-style time dimension picker: presets plus a two-month range calendar. */
export function ChatCostTimeFilter({ filters, onChange }: Props) {
  const { t, locale } = useI18n();
  const today = new Date();
  const todayKey = localDayString(today);
  const range = chatCostRange(filters, today);
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<string | null>(null);
  const [view, setView] = useState(() => monthOf(range.since, { year: today.getFullYear(), month: today.getMonth() }));
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const root = rootRef.current;
      if (root && event.composedPath().includes(root)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const label = useMemo(() => {
    if (filters.preset !== "custom") return t(PRESET_LABEL_KEYS[filters.preset]);
    if (range.since && range.until) return t("chatSearch.filter.range", { since: range.since, until: range.until });
    if (range.since) return t("chatSearch.filter.sinceOnly", { since: range.since });
    if (range.until) return t("chatSearch.filter.untilOnly", { until: range.until });
    return t("chatSearch.filter.allTime");
  }, [filters.preset, range.since, range.until, t]);

  const monthFormatter = useMemo(
    () => new Intl.DateTimeFormat(locale, { year: "numeric", month: "long" }),
    [locale],
  );
  const weekdayFormatter = useMemo(
    () => new Intl.DateTimeFormat(locale, { weekday: "narrow" }),
    [locale],
  );
  const weekdays = useMemo(
    () => Array.from({ length: 7 }, (_, index) => weekdayFormatter.format(new Date(2024, 0, 7 + index))),
    [weekdayFormatter],
  );

  const selectPreset = (preset: ChatCostFilterPreset) => {
    setAnchor(null);
    if (preset === "custom") {
      onChange({ preset: "custom", since: range.since, until: range.until });
      setView(monthOf(range.since, view));
      return;
    }
    const nextRange = chatCostRange({ preset, since: "", until: "" }, today);
    setView(monthOf(nextRange.since, view));
    onChange({ preset, since: "", until: "" });
    setOpen(false);
  };

  const selectDay = (day: string) => {
    if (day > todayKey) return;
    if (filters.preset !== "custom" || anchor === null) {
      setAnchor(day);
      onChange({ preset: "custom", since: day, until: day });
      return;
    }
    const since = anchor <= day ? anchor : day;
    const until = anchor <= day ? day : anchor;
    setAnchor(null);
    onChange({ preset: "custom", since, until });
    setOpen(false);
  };

  const renderMonth = (year: number, month: number) => {
    const firstWeekday = new Date(year, month, 1).getDay();
    const totalDays = daysInMonth(year, month);
    const cells: (string | null)[] = [
      ...Array.from({ length: firstWeekday }, () => null),
      ...Array.from({ length: totalDays }, (_, index) => dayString(year, month, index + 1)),
    ];
    return (
      <div className="chat-cost-time-month" key={`${year}-${month}`}>
        <div className="chat-cost-time-month-title">{monthFormatter.format(new Date(year, month, 1))}</div>
        <div className="chat-cost-time-weekdays" aria-hidden="true">
          {weekdays.map((day, index) => <span key={index} className="chat-cost-time-weekday">{day}</span>)}
        </div>
        <div className="chat-cost-time-days" role="grid">
          {cells.map((day, index) => {
            if (!day) return <span key={`blank-${index}`} />;
            const disabled = day > todayKey;
            const selected = day === range.since || day === range.until;
            const inRange = Boolean(range.since && range.until && day > range.since && day < range.until);
            return (
              <button
                key={day}
                type="button"
                data-cost-day={day}
                className={`chat-cost-time-day${selected ? " is-selected" : ""}${inRange ? " is-in-range" : ""}`}
                disabled={disabled}
                onClick={() => selectDay(day)}
                aria-pressed={selected}
              >
                {Number(day.slice(8))}
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  const nextMonth = new Date(view.year, view.month + 1, 1);

  return (
    <div ref={rootRef} className="chat-cost-time-filter" data-chat-cost-time-filter="true">
      <button
        type="button"
        className="chat-cost-time-toggle"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setAnchor(null);
          setView(monthOf(range.since, view));
          setOpen((value) => !value);
        }}
      >
        <span className="chat-cost-time-toggle-label">{t("chatCost.timeDimension")}</span>
        <span className="chat-cost-time-toggle-value">{label}</span>
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>
      {open && (
        <div className="chat-cost-time-popover" role="dialog" aria-label={t("chatCost.timeDimension")}>
          <div className="chat-cost-time-presets">
            {CHAT_COST_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                data-cost-preset={preset}
                className={`chat-cost-time-preset${filters.preset === preset ? " is-selected" : ""}`}
                onClick={() => selectPreset(preset)}
              >
                <span>{preset === "custom" ? t("chatCost.time.custom") : t(PRESET_LABEL_KEYS[preset])}</span>
                {filters.preset === preset && (
                  <svg width="11" height="11" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <polyline points="1.5 5 4 7.5 8.5 2.5" />
                  </svg>
                )}
              </button>
            ))}
          </div>
          <div className="chat-cost-time-calendar">
            <div className="chat-cost-time-calendar-head">
              <button
                type="button"
                className="chat-cost-time-nav"
                aria-label={t("chatCost.previousMonth")}
                onClick={() => setView((current) => {
                  const prev = new Date(current.year, current.month - 1, 1);
                  return { year: prev.getFullYear(), month: prev.getMonth() };
                })}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6" /></svg>
              </button>
              <span className="chat-cost-time-range-summary" dir="ltr">{range.since && range.until ? `${range.since} ~ ${range.until}` : range.since || range.until || t("chatSearch.filter.allTime")}</span>
              <button
                type="button"
                className="chat-cost-time-nav"
                aria-label={t("chatCost.nextMonth")}
                onClick={() => setView((current) => {
                  const next = new Date(current.year, current.month + 1, 1);
                  return { year: next.getFullYear(), month: next.getMonth() };
                })}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6" /></svg>
              </button>
            </div>
            <div className="chat-cost-time-months">
              {renderMonth(view.year, view.month)}
              {renderMonth(nextMonth.getFullYear(), nextMonth.getMonth())}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
