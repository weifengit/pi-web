"use client";

import { Fragment, useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useStreamSpeedSummary } from "@/hooks/useStreamSpeedSummary";
import { formatUpdatedTime } from "@/lib/i18n/format";
import type { SessionStatsInfo } from "@/lib/pi-types";
import {
  estimateSessionCost,
  formatCostPerMillion,
  formatRatePerMillion,
  formatSessionCost,
  formatSharePercent,
  type LiveModelPrice,
  type SessionCostLineKey,
} from "@/lib/session-cost";
import { buildUsageMatrix, sessionTokenLabelKey } from "@/lib/session-cost-display";
import { assessSessionHealth } from "@/lib/session-health";
import { buildSessionHealthHistory } from "@/lib/session-health-history";
import { COMPONENT_LABEL_KEYS, REASON_LABEL_KEYS } from "./session-health-labels";
import { SessionHealthHistory } from "./SessionHealthHistory";
import { ConfigSwitch } from "./SettingsUi";
import { cacheHitRatePercent, formatActiveDuration, formatCompactCount } from "@/lib/session-stats-format";
import type { ContextBreakdown } from "@/lib/context-breakdown";

const TABLE_KEYS: readonly SessionCostLineKey[] = ["input", "cacheRead", "output", "cacheWrite"];
const USAGE_EXPAND_EXCLUSIVE_KEY = "pi-web:usage-exclusive-expand";
type ExpandableUsageKey = "context" | SessionCostLineKey;

type MetricTone = "primary" | "accent" | "success" | "warning" | "danger";

interface UsageMetric {
  key: string;
  label: string;
  value: string;
  tone?: MetricTone;
  /** Band index for the intensity scale (0 = lowest / first band); absent when unbounded. */
  level?: number;
  /** Peak/off-peak split, drawn as two differently weighted parts. */
  split?: { peak: string; offPeak: string };
  /** 0-100 meter drawn along the card's bottom edge (out of flow). */
  meterPercent?: number | null;
  /** Meter origin: 0 by default; cache hit rate starts at 90 so the upper bands get more room. */
  meterMin?: number;
  /** Band boundaries drawn as ticks on the meter. */
  ticks?: readonly number[];
  /** Bottom-edge composition strip segments (width %, colour family). */
  strip?: readonly { width: number; tone: "accent" | "success" | "warning" | "danger" }[];
  /** Faint corner glyph for a card without a strip or meter. */
  glyph?: "rate";
}

/** Context occupancy bands: 0–30–50–60–70–75–90–. Warning starts at 75, danger at 90. */
const CONTEXT_USAGE_TICKS = [30, 50, 60, 70, 75, 90] as const;
/** Cache hit rate bands: 0–90–95–97–98–99– (the meter emphasises the top 10%). */
const CACHE_HIT_TICKS = [90, 95, 97, 98, 99] as const;
/** The cache-hit meter starts at 90%: everything below sits at the origin, 90–100 fills the bar. */
const CACHE_HIT_METER_MIN = 90;
const METER_MAX = 100;
/** Colour families for stacked composition strips, in line order (input, cache read, output, cache write). */
const STRIP_TONES = ["accent", "success", "warning", "danger"] as const;

/** Where `value` sits on the meter, as a 0-100 percentage above `min`. */
function meterPosition(value: number, min = 0): number {
  const position = ((value - min) / (METER_MAX - min)) * 100;
  return Math.round(Math.min(100, Math.max(0, position)) * 100) / 100;
}


function contextUsageBand(percent: number | null): { tone?: MetricTone; level?: number } {
  if (percent === null) return {};
  const level = percent >= 90 ? 6 : percent >= 75 ? 5 : percent >= 70 ? 4 : percent >= 60 ? 3 : percent >= 50 ? 2 : percent >= 30 ? 1 : 0;
  return { level, tone: level >= 6 ? "danger" : level >= 5 ? "warning" : "accent" };
}

/** Cache hit rate bands: 0–70–90–95–97–98–99–. Warning below 70; green above, stronger per band. */
function cacheHitBand(percent: number): { tone: MetricTone; level: number } {
  if (percent < 70) return { tone: "warning", level: 0 };
  const level = percent >= 99 ? 6 : percent >= 98 ? 5 : percent >= 97 ? 4 : percent >= 95 ? 3 : percent >= 90 ? 2 : 1;
  return { tone: "success", level };
}

interface Props {
  stats: SessionStatsInfo;
  context?: { percent: number | null; contextWindow: number; tokens: number | null } | null;
  livePrice?: LiveModelPrice | null;
  priceRefreshing?: boolean;
  priceStale?: boolean;
  onRefreshPrice?: () => void;
  /** The compact composer popover drops the title/price-source/health-pill header (the red-box content). */
  hideHeader?: boolean;
  /** Current context composition (system prompt, tool definitions, conversation messages). */
  contextBreakdown?: ContextBreakdown | null;
}

function sourceText(
  estimate: ReturnType<typeof estimateSessionCost>,
  livePrice: LiveModelPrice | null | undefined,
  locale: ReturnType<typeof useI18n>["locale"],
  t: ReturnType<typeof useI18n>["t"],
  stale: boolean,
): string {
  if (!estimate) return "";
  let text: string;
  if (estimate.source === "official") {
    text = t("session.priceSourceOfficial");
  } else if (estimate.source === "live") {
    const provider = livePrice?.providerName ?? livePrice?.providerId ?? "models.dev";
    const time = estimate.fetchedAt ? formatUpdatedTime(estimate.fetchedAt, locale) : "—";
    text = t("session.priceSourceLive", { provider, time });
  } else {
    text = t("session.priceSourceUsage");
  }
  return stale ? `${text} · ${t("session.priceStale")}` : text;
}

/**
 * The session info popover's token and cost section: a clear bill table
 * (tokens, unit price, cost, cost share), the cost metrics, and the 100-point
 * session health score with a switch-recommended flag.
 */
export function SessionUsagePanel({ stats, context, livePrice = null, priceRefreshing = false, priceStale = false, onRefreshPrice, hideHeader = false, contextBreakdown = null }: Props) {
  const { t, locale } = useI18n();
  const [expandedLines, setExpandedLines] = useState<ReadonlySet<ExpandableUsageKey>>(() => new Set());
  const [exclusiveExpand, setExclusiveExpand] = useState(true);
  const streamSpeed = useStreamSpeedSummary(stats.sessionId);
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(USAGE_EXPAND_EXCLUSIVE_KEY);
      if (saved !== null) setExclusiveExpand(saved !== "false");
    } catch {
      // Storage is optional.
    }
  }, []);
  const toggleExpanded = (key: ExpandableUsageKey) => {
    setExpandedLines((current) => {
      const next = new Set(current);
      if (next.has(key)) {
        next.delete(key);
        return next;
      }
      if (exclusiveExpand) next.clear();
      next.add(key);
      return next;
    });
  };
  const handleExclusiveExpand = (checked: boolean) => {
    setExclusiveExpand(checked);
    try {
      window.localStorage.setItem(USAGE_EXPAND_EXCLUSIVE_KEY, String(checked));
    } catch {
      // Storage is optional.
    }
    if (!checked) return;
    setExpandedLines((current) => {
      if (current.size <= 1) return current;
      const last = [...current].at(-1);
      return last ? new Set([last]) : new Set();
    });
  };
  const tokens = stats.tokens;
  const estimate = estimateSessionCost({
    tokens,
    timeTokens: stats.timeTokens,
    cost: stats.cost,
    costBreakdown: stats.costBreakdown,
    model: stats.model ?? null,
    price: livePrice,
  });
  const hasCost = Boolean(estimate);
  const currency = estimate?.currency ?? "USD";
  const health = assessSessionHealth({
    tokens,
    estimate,
    contextPercent: context?.percent ?? null,
  });
  const symbol = currency === "CNY" ? "¥" : "$";
  const costCell = (cost: number | null): string => {
    if (cost === null) return "—";
    return formatSessionCost(cost, currency) ?? `${symbol}0.00`;
  };
  const shareCell = (share: number | null, digits = 1): string => {
    if (share === null) return "—";
    return formatSharePercent(share, digits) ?? "—";
  };
  const totalTokens = tokens.total > 0
    ? tokens.total
    : tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
  const matrix = buildUsageMatrix({
    tokens,
    breakdown: contextBreakdown,
    contentTokens: stats.contentTokens ?? null,
    contentCounts: stats.contentCounts ?? null,
    requestProfile: stats.requestProfile ?? null,
    rolePrompt: stats.rolePrompt ?? null,
    systemRequests: stats.systemRequests ?? null,
    conversationRequests: stats.conversationRequests ?? null,
    requests: stats.assistantMessages,
    cacheReadRequests: stats.cacheReadRequests ?? null,
  });
  const billRows = TABLE_KEYS
    .filter((key) => key !== "cacheWrite" || tokens.cacheWrite > 0)
    .map((key) => {
      const line = estimate?.lines.find((item) => item.key === key) ?? null;
      return {
        key,
        label: t(sessionTokenLabelKey(key)),
        tokens: tokens[key],
        tokenShare: totalTokens > 0 ? tokens[key] / totalTokens * 100 : null,
        rate: line?.ratePerMillion ?? null,
        cost: line?.cost ?? null,
        share: line?.costShare ?? null,
      };
    });
  const contextTotal = matrix.totals.context;
  const contextRows = matrix.rows.filter((row) => !row.key.startsWith("output"));
  const detailRows = (key: "context" | SessionCostLineKey) => {
    if (key === "context") {
      return contextRows
        .filter((row) => row.cells.context.tokens > 0)
        .map((row) => ({
          key: row.key,
          label: t(row.labelKey),
          tokens: row.cells.context.tokens,
          singleTokens: row.cells.context.singleTokens ?? row.cells.context.tokens,
          times: row.cells.context.times,
          share: contextTotal && contextTotal > 0 ? (row.cells.context.tokens / contextTotal) * 100 : null,
        }));
    }
    if (key === "input" || key === "cacheRead") {
      const column = key === "input" ? "input" : "cacheRead";
      const total = matrix.totals[column];
      return matrix.rows
        .filter((row) => !row.key.startsWith("output") && row.cells[column].tokens > 0)
        .map((row) => ({
          key: row.key,
          label: t(row.labelKey),
          tokens: row.cells[column].tokens,
          singleTokens: row.cells[column].singleTokens ?? row.cells[column].tokens,
          times: row.cells[column].times,
          share: total > 0 ? (row.cells[column].tokens / total) * 100 : null,
        }));
    }
    if (key === "output") {
      const total = matrix.totals.output;
      return matrix.rows
        .filter((row) => row.key.startsWith("output") && row.cells.output.tokens > 0)
        .map((row) => ({
          key: row.key,
          label: t(row.labelKey),
          tokens: row.cells.output.tokens,
          singleTokens: row.cells.output.singleTokens ?? row.cells.output.tokens,
          times: row.cells.output.times,
          share: total > 0 ? (row.cells.output.tokens / total) * 100 : null,
        }));
    }
    return [];
  };
  const totalCost = estimate ? costCell(estimate.total) : null;
  const healthHistoryPoints = buildSessionHealthHistory(stats.healthTrace, {
    price: livePrice,
    model: stats.model ?? null,
    contextWindow: context?.contextWindow ?? null,
    live: health
      ? {
          health,
          turns: stats.userMessages,
          steps: stats.assistantMessages,
          totalTokens,
          cost: estimate?.total ?? null,
          currency: estimate?.currency ?? null,
        }
      : null,
  });

  const metrics: UsageMetric[] = [];
  const costStrip = estimate?.lines
    .filter((line) => (line.costShare ?? 0) > 0)
    .map((line, index) => ({ width: line.costShare ?? 0, tone: STRIP_TONES[index] ?? "accent" }));
  if (totalCost) metrics.push({ key: "total", label: t("session.totalCost"), value: totalCost, tone: "primary", strip: costStrip });
  if (estimate) {
    if (estimate.peakCost !== undefined && estimate.offPeakCost !== undefined) {
      const peak = costCell(estimate.peakCost);
      const offPeak = costCell(estimate.offPeakCost);
      const peakTotal = (estimate.peakCost ?? 0) + (estimate.offPeakCost ?? 0);
      const strip = peakTotal > 0
        ? [
            ...(estimate.peakCost ? [{ width: (estimate.peakCost / peakTotal) * 100, tone: "accent" as const }] : []),
            ...(estimate.offPeakCost ? [{ width: (estimate.offPeakCost / peakTotal) * 100, tone: "success" as const }] : []),
          ]
        : undefined;
      metrics.push({
        key: "peak-offpeak",
        label: t("session.costPeakOffPeak"),
        value: `${peak} / ${offPeak}`,
        split: { peak, offPeak },
        strip,
      });
    } else if (totalCost) {
      metrics.push({ key: "peak", label: t(estimate.source === "official" ? "session.costPeak" : "session.cost"), value: totalCost });
    }
    if (estimate.costPerMillion !== null) {
      const perM = formatCostPerMillion(estimate.costPerMillion, currency);
      if (perM) metrics.push({ key: "per-million", label: t("session.costPerMillion"), value: perM, tone: "accent", glyph: "rate" });
    }
  } else if (stats.cost > 0) {
    metrics.push({ key: "cost", label: t("session.cost"), value: `$${stats.cost.toFixed(4)}` });
  }
  if (totalTokens > 0) {
    const tokenParts: Array<[number, keyof typeof tokens]> = [
      [tokens.input, "input"],
      [tokens.cacheRead, "cacheRead"],
      [tokens.output, "output"],
      [tokens.cacheWrite, "cacheWrite"],
    ];
    const strip = tokenParts
      .filter(([count]) => count > 0)
      .map(([count, key]) => {
        const index = tokenParts.findIndex(([, entry]) => entry === key);
        return { width: (count / totalTokens) * 100, tone: STRIP_TONES[index] ?? "accent" };
      });
    metrics.push({ key: "billed-tokens", label: t("session.billedTokens"), value: totalTokens.toLocaleString(locale), strip });
  }
  if (context?.contextWindow) {
    const percent = context.percent;
    const band = contextUsageBand(percent);
    metrics.push({
      key: "context",
      label: t("session.context"),
      value: `${percent !== null ? `${percent.toFixed(1)}%` : "?"} / ${formatCompactCount(context.contextWindow)}`,
      tone: band.tone,
      level: band.level,
      meterPercent: percent,
      ticks: CONTEXT_USAGE_TICKS,
    });
  }
  const hit = cacheHitRatePercent(tokens);
  if (hit) {
    const hitPercent = Number.parseFloat(hit);
    const band = cacheHitBand(hitPercent);
    metrics.push({
      key: "cache-hit",
      label: t("session.cacheHitRate"),
      value: hit,
      tone: band.tone,
      level: band.level,
      meterPercent: hitPercent,
      meterMin: CACHE_HIT_METER_MIN,
      ticks: CACHE_HIT_TICKS,
    });
  }

  const priceSource = sourceText(estimate, livePrice, locale, t, priceStale);
  const speedText = (value: number | null | undefined): string => (
    typeof value === "number" && Number.isFinite(value)
      ? t("session.overview.speedValue", { value: value >= 100 ? value.toFixed(0) : value.toFixed(1) })
      : "—"
  );
  const overview: [string, string][] = [
    [t("session.overview.turns"), t("session.overview.turnsValue", { count: stats.userMessages.toLocaleString(locale) })],
    [t("session.overview.steps"), t("session.overview.stepsValue", { count: stats.assistantMessages.toLocaleString(locale) })],
    [t("session.toolCalls"), t("session.overview.toolCallsValue", { count: stats.toolCalls.toLocaleString(locale) })],
    [t("session.overview.duration"), stats.totalActiveMs !== undefined ? formatActiveDuration(stats.totalActiveMs) : "—"],
    [t("session.overview.maxOutputSpeed"), speedText(streamSpeed?.max ?? stats.maxOutputSpeed)],
    [t("session.overview.avgOutputSpeed"), speedText(streamSpeed?.average ?? stats.averageOutputSpeed)],
  ];
  const timeCell = (count: number): string => (count > 0 ? count.toLocaleString(locale) : "—");
  const singleCell = (value: number | null): string => {
    if (value === null || !Number.isFinite(value)) return "—";
    return Number.isInteger(value)
      ? value.toLocaleString(locale)
      : value.toLocaleString(locale, { maximumFractionDigits: 1 });
  };

  return (
    <section className="session-usage" aria-label={t("session.usageTitle")}>
      {!hideHeader && (
        <div className="session-usage-head">
          <div className="session-usage-heading">
            <div className="session-usage-title">{t("session.usageTitle")}</div>
            {priceSource && <div className="session-usage-source">{priceSource}</div>}
          </div>
          <div className="session-usage-actions">
            {health && (
              <span className={`session-health-pill is-${health.level}`} title={t("sessionHealth.title")}>
                <b>{health.score}</b><span>/100</span>
                <i>{t(health.levelKey)}</i>
              </span>
            )}
            {onRefreshPrice && (
              <button
                type="button"
                className={`session-usage-refresh${priceRefreshing ? " is-spinning" : ""}`}
                onClick={onRefreshPrice}
                disabled={priceRefreshing}
                title={priceRefreshing ? t("session.refreshingPrices") : t("session.refreshPrices")}
                aria-label={priceRefreshing ? t("session.refreshingPrices") : t("session.refreshPrices")}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 12a9 9 0 1 1-2.64-6.36" /><polyline points="21 3 21 9 15 9" />
                </svg>
              </button>
            )}
          </div>
        </div>
      )}

      {health && (
        <div className={`session-health-card is-${health.level}${health.recommendSwitch ? " recommends-switch" : ""}`}>
          <div className="session-health-top">
            <div className="session-health-score" aria-label={`${t("sessionHealth.title")}: ${health.score}/100`}>
              <strong>{health.score}</strong><span>/100</span>
            </div>
            <div className="session-health-main">
              <div className="session-health-title-row">
                <span className="session-health-name">{t("sessionHealth.title")}</span>
                <span className={`session-health-level is-${health.level}`}>{t(health.levelKey)}</span>
                {health.recommendSwitch && (
                  <span className={`session-health-switch${health.urgent ? " is-urgent" : ""}`}>
                    {t(health.urgent ? "sessionHealth.switchNow" : "sessionHealth.switchRecommended")}
                  </span>
                )}
              </div>
              <div
                className="session-health-bar"
                role="meter"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={health.score}
                aria-label={t("sessionHealth.title")}
              >
                <span style={{ width: `${health.score}%` }} />
              </div>
            </div>
          </div>
          <SessionHealthHistory points={healthHistoryPoints} />
          <div className="session-health-components">
            {health.components.map((component) => (
              <span key={component.key} className="session-health-component">
                <span>{t(COMPONENT_LABEL_KEYS[component.key])}</span>
                <b>{Math.round(component.score)}</b><span>/{component.max}</span>
              </span>
            ))}
          </div>
          {health.recommendSwitch ? (
            <ul className="session-health-reasons">
              {health.reasons.map((reason) => (
                <li key={reason.key} className={`is-${reason.severity}`}>{t(REASON_LABEL_KEYS[reason.key])}</li>
              ))}
            </ul>
          ) : (
            <div className="session-health-advice">
              {t(health.level === "good" ? "sessionHealth.suggestionGood" : "sessionHealth.suggestionFair")}
            </div>
          )}
        </div>
      )}

      <div className="session-overview-wrap">
        <div className="session-usage-section-title">{t("session.overview.title")}</div>
        <div className="session-overview-grid">
          {overview.map(([label, value]) => (
            <div key={label} className="session-overview-item">
              <span>{label}</span>
              <b>{value}</b>
            </div>
          ))}
        </div>
      </div>

      <div className="session-usage-table-wrap">
        <div className="session-usage-table-tools">
          <span className="session-usage-exclusive-label">{t("session.usageExclusive")}</span>
          <ConfigSwitch
            size="small"
            checked={exclusiveExpand}
            label={t("session.usageExclusive")}
            onChange={handleExclusiveExpand}
          />
        </div>
        <div className={`session-usage-table${hasCost ? "" : " is-no-cost"}`} role="table" aria-label={t("session.usageTitle")}>
          <div className="session-usage-row is-header" role="row">
            <span role="columnheader">{t("session.usageItem")}</span>
            <span role="columnheader" className="is-number">{t("session.usageTokens")}</span>
            <span role="columnheader" className="is-number">{t("session.usageTokenShare")}</span>
            {hasCost && <span role="columnheader" className="is-number">{t("session.usageUnitPrice")}</span>}
            {hasCost && <span role="columnheader" className="is-number">{t("session.usageItemCost")}</span>}
            {hasCost && <span role="columnheader" className="is-number">{t("session.usageCostShare")}</span>}
          </div>
          {contextBreakdown && (() => {
            const expanded = expandedLines.has("context");
            const details = expanded ? detailRows("context") : [];
            return (
              <Fragment>
                <div
                  className="session-usage-row is-expandable"
                  role="row"
                  onClick={() => toggleExpanded("context")}
                >
                  <span role="cell" className="session-usage-item">
                    <button
                      type="button"
                      className={`session-usage-item-toggle${expanded ? " is-open" : ""}`}
                      aria-expanded={expanded}
                      onClick={(event) => {
                        event.stopPropagation();
                        toggleExpanded("context");
                      }}
                    >
                      <svg width="9" height="9" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <polyline points="3 2 7 5 3 8" />
                      </svg>
                      <span>{t("session.context.title")}</span>
                    </button>
                  </span>
                  <span role="cell" className="is-number">{contextTotal !== null ? contextTotal.toLocaleString(locale) : "—"}</span>
                  <span role="cell" className="is-number session-usage-token-share">—</span>
                  {hasCost && <span role="cell" className="is-number session-usage-rate">—</span>}
                  {hasCost && <span role="cell" className="is-number session-usage-cost">—</span>}
                  {hasCost && <span role="cell" className="is-number session-usage-share">—</span>}
                </div>
                {expanded && (
                  <div className="session-usage-detail" role="row">
                    <div role="cell" className="session-usage-detail-cell">
                      <div className="session-usage-detail-title">
                        {t("session.breakdown.title", { item: t("session.context.title") })}
                      </div>
                      {details.length > 0 ? (
                        <div className="session-usage-detail-rows">
                          <div className="session-usage-detail-row is-context is-header">
                            <span>{t("session.usageItem")}</span>
                            <span className="is-number">{t("session.usageTokens")}</span>
                            <span className="is-number">{t("session.context.times")}</span>
                            <span className="is-number">{t("session.context.share")}</span>
                          </div>
                          {details.map((detail) => (
                            <div key={detail.key} className="session-usage-detail-row is-context">
                              <span>{detail.label}</span>
                              <span className="is-number">{detail.tokens.toLocaleString(locale)}</span>
                              <span className="is-number">{timeCell(detail.times)}</span>
                              <span className="is-number">{formatSharePercent(detail.share, 1) ?? "—"}</span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="session-usage-detail-empty">—</div>
                      )}
                    </div>
                  </div>
                )}
              </Fragment>
            );
          })()}
          {billRows.map((row) => {
            const expandable = row.key === "input" || row.key === "cacheRead" || row.key === "output";
            const expanded = expandable && expandedLines.has(row.key);
            const details = expanded ? detailRows(row.key) : [];
            return (
              <Fragment key={row.key}>
                <div
                  className={`session-usage-row${expandable ? " is-expandable" : ""}`}
                  role="row"
                  onClick={expandable ? () => toggleExpanded(row.key) : undefined}
                >
                  <span role="cell" className="session-usage-item">
                    {expandable ? (
                      <button
                        type="button"
                        className={`session-usage-item-toggle${expanded ? " is-open" : ""}`}
                        aria-expanded={expanded}
                        onClick={(event) => {
                          event.stopPropagation();
                          toggleExpanded(row.key);
                        }}
                      >
                        <svg width="9" height="9" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <polyline points="3 2 7 5 3 8" />
                        </svg>
                        <span>{row.label}</span>
                      </button>
                    ) : row.label}
                  </span>
                  <span role="cell" className="is-number">{row.tokens.toLocaleString(locale)}</span>
                  <span role="cell" className="is-number session-usage-token-share">{shareCell(row.tokenShare, 2)}</span>
                  {hasCost && (
                    <span role="cell" className="is-number session-usage-rate">
                      {row.rate !== null ? formatRatePerMillion(row.rate, currency) : "—"}
                    </span>
                  )}
                  {hasCost && <span role="cell" className="is-number session-usage-cost">{costCell(row.cost)}</span>}
                  {hasCost && <span role="cell" className="is-number session-usage-share">{shareCell(row.share)}</span>}
                </div>
                {expanded && (
                  <div className="session-usage-detail" role="row">
                    <div role="cell" className="session-usage-detail-cell">
                      <div className="session-usage-detail-title">
                        {t("session.breakdown.title", { item: row.label })}
                      </div>
                      {details.length > 0 ? (
                        <div className="session-usage-detail-rows">
                          <div className="session-usage-detail-row is-header">
                            <span>{t("session.usageItem")}</span>
                            <span className="is-number">{t("session.usageSingleTokens")}</span>
                            <span className="is-number">{t("session.context.times")}</span>
                            <span className="is-number">{t("session.usageTokens")}</span>
                            <span className="is-number">{t("session.context.share")}</span>
                          </div>
                          {details.map((detail) => (
                            <div key={detail.key} className="session-usage-detail-row">
                              <span>{detail.label}</span>
                              <span className="is-number">{singleCell(detail.singleTokens)}</span>
                              <span className="is-number">{timeCell(detail.times)}</span>
                              <span className="is-number">{detail.tokens.toLocaleString(locale)}</span>
                              <span className="is-number">{formatSharePercent(detail.share, 1) ?? "—"}</span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="session-usage-detail-empty">—</div>
                      )}
                    </div>
                  </div>
                )}
              </Fragment>
            );
          })}
          <div className="session-usage-row session-usage-total" role="row">
            <span role="cell">{t("session.total")}</span>
            <span role="cell" className="is-number">{totalTokens.toLocaleString(locale)}</span>
            <span role="cell" className="is-number session-usage-token-share">{totalTokens > 0 ? "100%" : "—"}</span>
            {hasCost && <span role="cell" className="is-number">—</span>}
            {hasCost && <span role="cell" className="is-number">{totalCost ?? "—"}</span>}
            {hasCost && <span role="cell" className="is-number">{estimate ? "100%" : "—"}</span>}
          </div>
        </div>
      </div>

      {metrics.length > 0 && (
        <div className="session-usage-metrics">
          {metrics.map((metric) => (
            <div
              key={metric.key}
              className={`session-usage-metric is-${metric.key}${metric.tone ? ` is-${metric.tone}` : ""}${metric.level !== undefined ? ` is-level-${metric.level}` : ""}`}
            >
              <span className="session-usage-metric-label">{metric.label}</span>
              {metric.split ? (
                <b>
                  <span className="session-usage-peak">{metric.split.peak}</span>
                  <span className="session-usage-split"> / </span>
                  <span className="session-usage-offpeak">{metric.split.offPeak}</span>
                </b>
              ) : (
                <b>{metric.value}</b>
              )}
              {metric.meterPercent !== undefined && metric.meterPercent !== null && (() => {
                const min = metric.meterMin ?? 0;
                const fill = meterPosition(metric.meterPercent, min);
                return (
                  <span className="session-usage-metric-meter" aria-hidden="true">
                    <i style={{ clipPath: `inset(0 ${100 - fill}% 0 0)` }} />
                    {metric.ticks?.map((tick) => {
                      const position = meterPosition(tick, min);
                      if (position <= 0 || position >= 100) return null;
                      return <em key={tick} style={{ left: `${position}%` }} />;
                    })}
                  </span>
                );
              })()}
              {metric.strip && metric.strip.length > 0 && (
                <span className="session-usage-metric-strip" aria-hidden="true">
                  {metric.strip.map((segment, index) => (
                    <i key={index} className={`is-${segment.tone}`} style={{ width: `${segment.width}%` }} />
                  ))}
                </span>
              )}
              {metric.glyph === "rate" && (
                <svg className="session-usage-metric-glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3 12.5V5a2 2 0 0 1 2-2h7.5l8.5 8.5-9.5 9.5z" />
                  <circle cx="7.5" cy="7.5" r="1.4" />
                </svg>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
