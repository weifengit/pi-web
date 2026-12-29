"use client";

import { memo } from "react";
import { useI18n } from "@/hooks/useI18n";
import {
  formatCacheWarmCost,
  formatNoticeCost,
  formatNoticeTokens,
  type CacheMissSummary,
  type TranscriptNotice,
} from "@/lib/transcript-notices";
import type { Translate } from "@/lib/i18n/types";

// pi's TUI draws these lines in its warning color, cache warming dim (#1265).
export const TRANSCRIPT_NOTICE_WARNING_COLOR = "var(--warning)";

function costSuffix(t: Translate, cost: number): string {
  const formatted = formatNoticeCost(cost);
  return formatted ? t("transcriptNotice.costSuffix", { cost: formatted }) : "";
}

/** A span of idle time in the locale's units, rounded to the nearest minute. */
function cacheSpanText(t: Translate, ms: number): string {
  const totalMinutes = Math.max(1, Math.round(ms / 60_000));
  if (totalMinutes < 60) return t("cacheSpan.minutes", { count: totalMinutes });
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours < 24) {
    return minutes > 0
      ? t("cacheSpan.hoursMinutes", { hours, minutes })
      : t("cacheSpan.hours", { count: hours });
  }
  const days = Math.floor(hours / 24);
  const remainingHours = hours % 24;
  return remainingHours > 0
    ? t("cacheSpan.daysHours", { days, hours: remainingHours })
    : t("cacheSpan.days", { count: days });
}

function cachePercent(cachedTokens: number, promptTokens: number): string {
  if (promptTokens <= 0) return "0";
  const percent = (cachedTokens / promptTokens) * 100;
  if (percent >= 99.95) return "100";
  return percent.toFixed(1).replace(/\.0$/, "");
}

export function transcriptNoticeText(t: Translate, notice: TranscriptNotice): string {
  switch (notice.kind) {
    case "cache_miss": {
      const params = { tokens: formatNoticeTokens(notice.missedTokens), cost: costSuffix(t, notice.missedCost) };
      if (notice.modelChanged) return t("transcriptNotice.cacheMissModelSwitch", params);
      if (notice.idleMinutes !== undefined) return t("transcriptNotice.cacheMissIdle", { ...params, minutes: notice.idleMinutes });
      return t("transcriptNotice.cacheMiss", params);
    }
    case "cache_gap_warning":
      return t(notice.estimated ? "transcriptNotice.cacheGapWarningEstimated" : "transcriptNotice.cacheGapWarning", {
        idle: cacheSpanText(t, notice.idleMs),
        ttl: cacheSpanText(t, notice.ttlMs),
      });
    case "cache_gap_result": {
      if (notice.missed) return t("transcriptNotice.cacheGapMissed", { total: formatNoticeTokens(notice.promptTokens) });
      return t("transcriptNotice.cacheGapHit", {
        percent: cachePercent(notice.cachedTokens, notice.promptTokens),
        cached: formatNoticeTokens(notice.cachedTokens),
        total: formatNoticeTokens(notice.promptTokens),
      });
    }
    case "cache_warm":
      return t("transcriptNotice.cacheWarmed", {
        note: notice.note ? t("transcriptNotice.cacheWarmedNote", { note: notice.note }) : "",
        cost: formatCacheWarmCost(notice.cost),
      });
    case "summary_cost":
      return t(notice.source === "compaction" ? "transcriptNotice.compactionCost" : "transcriptNotice.branchSummaryCost", {
        tokens: formatNoticeTokens(notice.tokens),
        cost: costSuffix(t, notice.cost),
      });
    case "reasoning_dropped": {
      const noun = notice.provider === "openai" ? "reasoningItemsDropped" : "thinkingDropped";
      return t(`transcriptNotice.${noun}${notice.count === 1 ? "One" : ""}`, {
        count: notice.count,
        reasons: notice.reasons?.length ? t("transcriptNotice.droppedReasons", { reasons: notice.reasons.join(", ") }) : "",
      });
    }
  }
}

/** The folded Process details header's part for the cache misses inside it. */
export function cacheMissSummaryText(t: Translate, summary: CacheMissSummary): string {
  const params = {
    count: summary.count,
    tokens: formatNoticeTokens(summary.missedTokens),
    cost: costSuffix(t, summary.missedCost),
  };
  return t(summary.count === 1 ? "transcriptNotice.foldCacheMiss" : "transcriptNotice.foldCacheMisses", params);
}

/**
 * Pi Web's own cache-gap reminders read as a banner, the same shape as the composer's
 * pre-send line: the warning and a confirmed miss in the warning color, a confirmed hit
 * in the success color. Pi's own notices stay plain lines.
 */
function cacheGapBanner(notice: TranscriptNotice): { rgb: string; color: string; hit: boolean } | undefined {
  if (notice.kind === "cache_gap_warning") return { rgb: "234,179,8", color: TRANSCRIPT_NOTICE_WARNING_COLOR, hit: false };
  if (notice.kind !== "cache_gap_result") return undefined;
  if (notice.missed) return { rgb: "234,179,8", color: TRANSCRIPT_NOTICE_WARNING_COLOR, hit: false };
  return { rgb: "34,197,94", color: "var(--success)", hit: true };
}

const WARNING_ICON = (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }}>
    <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
    <line x1="12" y1="9" x2="12" y2="13" />
    <line x1="12" y1="17" x2="12.01" y2="17" />
  </svg>
);

const HIT_ICON = (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }}>
    <circle cx="12" cy="12" r="9" />
    <path d="M8 12.5l2.8 2.8L16 9.5" />
  </svg>
);

/** One line per notice, under the message they follow. A compaction's cost is drawn in its card. */
export const TranscriptNoticeLines = memo(function TranscriptNoticeLines({ notices }: { notices: readonly TranscriptNotice[] }) {
  const { t } = useI18n();
  const shown = notices.filter((notice) => !(notice.kind === "summary_cost" && notice.source === "compaction"));
  if (shown.length === 0) return null;
  return (
    <div className="transcript-notices" style={{ display: "flex", flexDirection: "column", gap: 2, margin: "-6px 0 12px" }}>
      {shown.map((notice, index) => {
        const banner = cacheGapBanner(notice);
        if (banner) {
          return (
            <div
              key={index}
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: 8,
                padding: "7px 10px",
                borderRadius: 8,
                border: `1px solid rgba(${banner.rgb},0.45)`,
                background: `rgba(${banner.rgb},0.1)`,
                color: banner.color,
                fontSize: "calc(13px + var(--chat-font-size-offset, 0px))",
                fontWeight: 600,
                lineHeight: 1.5,
                overflowWrap: "anywhere",
              }}
            >
              {banner.hit ? HIT_ICON : WARNING_ICON}
              <span>{transcriptNoticeText(t, notice)}</span>
            </div>
          );
        }
        const warning = notice.kind !== "cache_warm";
        return (
          <div
            key={index}
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: 6,
              fontSize: 12,
              lineHeight: 1.5,
              color: warning ? TRANSCRIPT_NOTICE_WARNING_COLOR : "var(--text-dim)",
              overflowWrap: "anywhere",
            }}
          >
            {warning && (
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0, marginTop: 3 }}>
                <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
                <line x1="12" y1="9" x2="12" y2="13" />
                <line x1="12" y1="17" x2="12.01" y2="17" />
              </svg>
            )}
            <span>{transcriptNoticeText(t, notice)}</span>
          </div>
        );
      })}
    </div>
  );
});
