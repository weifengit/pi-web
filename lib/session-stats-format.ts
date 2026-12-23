// Client-safe display of session usage: the toolbar's stats button and
// popover, and the agent switcher's per-agent rows.

import type { Translate } from "./i18n/types";
import { estimateSessionCost, formatSessionCost } from "./session-cost";

/** 950 · 18k · 1.2M */
export function formatCompactCount(value: number): string {
  // 999_500 rounds to 1000k, which reads as 1.0M.
  if (value >= 999_500) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1000) return `${(value / 1000).toFixed(0)}k`;
  return String(value);
}

/** $0.12 · <$0.01 · null when nothing was billed. */
export function formatCostShort(cost: number): string | null {
  if (!(cost > 0)) return null;
  return cost >= 0.01 ? `$${cost.toFixed(2)}` : "<$0.01";
}

/** "4 messages · 18k tokens · $0.12": the one line `/session` answers with in a tab, which has no popover. */
export function formatSessionSummary(stats: {
  totalMessages: number;
  tokens: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; total: number };
  cost: number;
  costBreakdown?: { input: number; output: number; cacheRead: number; cacheWrite: number };
  timeTokens?: {
    peak: { input: number; output: number; cacheRead: number; cacheWrite: number; total?: number };
    offPeak: { input: number; output: number; cacheRead: number; cacheWrite: number; total?: number };
  };
  model?: { provider?: string; modelId: string } | null;
} | null, t: Translate): string {
  if (!stats) return t("session.noUsage");
  const estimate = estimateSessionCost({
    tokens: {
      input: stats.tokens.input ?? 0,
      output: stats.tokens.output ?? 0,
      cacheRead: stats.tokens.cacheRead ?? 0,
      cacheWrite: stats.tokens.cacheWrite ?? 0,
      total: stats.tokens.total,
    },
    timeTokens: stats.timeTokens,
    cost: stats.cost,
    costBreakdown: stats.costBreakdown,
    model: stats.model ?? null,
  });
  const cost = estimate ? formatSessionCost(estimate.total, estimate.currency) : formatCostShort(stats.cost);
  const summary = t(stats.totalMessages === 1 ? "session.usageSummaryOne" : "session.usageSummary", { messages: stats.totalMessages, tokens: formatCompactCount(stats.tokens.total) });
  return [summary, ...(cost ? [cost] : [])].join(" · ");
}

/**
 * Cache reads as a share of all input-class tokens (input + cache writes + cache
 * reads): "85.3%". Null until any caching happened (cache reads or writes).
 */
export function cacheHitRatePercent(tokens: { input: number; cacheRead: number; cacheWrite: number }): string | null {
  if (!(tokens.cacheRead + tokens.cacheWrite > 0)) return null;
  const total = tokens.input + tokens.cacheRead + tokens.cacheWrite;
  if (!(total > 0)) return null;
  return `${(tokens.cacheRead / total * 100).toFixed(1)}%`;
}

/** 0s · 42s · 3m 5s · 1h 20m */
export function formatActiveDuration(ms: number): string {
  if (ms <= 0) return "0s";
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

/** "10S" · "9M" · "4H" · "3d": age since `when` as a bare number and unit (days d, hours H, minutes M, seconds S). */
export function formatCompactAge(when: string | number, now = Date.now()): string {
  const time = typeof when === "number" ? when : Date.parse(when);
  if (!Number.isFinite(time)) return "";
  const seconds = Math.max(0, Math.floor((now - time) / 1000));
  if (seconds < 60) return `${seconds}S`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}M`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}H`;
  return `${Math.floor(hours / 24)}d`;
}
