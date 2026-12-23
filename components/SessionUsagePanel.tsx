"use client";

import { useI18n } from "@/hooks/useI18n";
import { useStreamSpeedSummary } from "@/hooks/useStreamSpeedSummary";
import { formatUpdatedTime } from "@/lib/i18n/format";
import type { MessageKey } from "@/lib/i18n/types";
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
import {
  assessSessionHealth,
  type SessionHealthComponentKey,
  type SessionHealthReasonKey,
} from "@/lib/session-health";
import { cacheHitRatePercent, formatActiveDuration, formatCompactCount } from "@/lib/session-stats-format";
import type { ContextBreakdown } from "@/lib/context-breakdown";

const COMPONENT_LABEL_KEYS: Record<SessionHealthComponentKey, MessageKey> = {
  cache: "sessionHealth.cache",
  cost: "sessionHealth.cost",
  context: "sessionHealth.context",
  uncached: "sessionHealth.uncached",
};

const REASON_LABEL_KEYS: Record<SessionHealthReasonKey, MessageKey> = {
  contextCritical: "sessionHealth.reason.contextCritical",
  contextHigh: "sessionHealth.reason.contextHigh",
  costAnomaly: "sessionHealth.reason.costAnomaly",
  unitCostHigh: "sessionHealth.reason.unitCostHigh",
  lowScore: "sessionHealth.reason.lowScore",
};

const TABLE_KEYS: readonly SessionCostLineKey[] = ["input", "cacheRead", "output", "cacheWrite"];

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
  const streamSpeed = useStreamSpeedSummary(stats.sessionId);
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
    turns: stats.userMessages,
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
  const costCellValue = (key: SessionCostLineKey): string => {
    const line = estimate?.lines.find((item) => item.key === key) ?? null;
    if (!line || line.cost === null) return "—";
    return costCell(line.cost);
  };
  const costMeta = (key: SessionCostLineKey): string => {
    const line = estimate?.lines.find((item) => item.key === key) ?? null;
    if (!line) return "";
    const parts: string[] = [];
    if (line.ratePerMillion !== null) parts.push(formatRatePerMillion(line.ratePerMillion, currency));
    if (line.costShare !== null) parts.push(formatSharePercent(line.costShare, 1) ?? "");
    return parts.filter(Boolean).join(" · ");
  };
  const totalCost = estimate ? costCell(estimate.total) : null;

  const metrics: [string, string][] = [];
  const hit = cacheHitRatePercent(tokens);
  if (hit) metrics.push([t("session.cacheHitRate"), hit]);
  if (estimate) {
    if (estimate.peakCost !== undefined && estimate.offPeakCost !== undefined) {
      metrics.push([t("session.costPeakOffPeak"), `${costCell(estimate.peakCost)} / ${costCell(estimate.offPeakCost)}`]);
    } else if (totalCost) {
      metrics.push([t(estimate.source === "official" ? "session.costPeak" : "session.cost"), totalCost]);
    }
    if (estimate.costPerMillion !== null) {
      const perM = formatCostPerMillion(estimate.costPerMillion, currency);
      if (perM) metrics.push([t("session.costPerMillion"), perM]);
    }
  } else if (stats.cost > 0) {
    metrics.push([t("session.cost"), `$${stats.cost.toFixed(4)}`]);
  }
  if (context?.contextWindow) {
    metrics.push([
      t("session.context"),
      `${context.percent !== null ? `${context.percent.toFixed(1)}%` : "?"} / ${formatCompactCount(context.contextWindow)}`,
    ]);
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
              {health.warmingUp
                ? t("sessionHealth.warmingUp")
                : t(health.level === "good" ? "sessionHealth.suggestionGood" : "sessionHealth.suggestionFair")}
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

      <div className="session-usage-matrix-wrap">
        <div className="session-usage-matrix" role="table" aria-label={t("session.usageMatrixTitle")}>
          <div className="session-usage-matrix-row is-header" role="row">
            <span role="columnheader">{t("session.usageItem")}</span>
            <span role="columnheader" className="is-number">{t("session.context.title")}</span>
            <span role="columnheader" className="is-number">{t("session.uncachedInput")}</span>
            <span role="columnheader" className="is-number">{t("session.cacheRead")}</span>
            <span role="columnheader" className="is-number">{t("session.output")}</span>
          </div>
          {matrix.rows.map((row) => (
            <div key={row.key} className={`session-usage-matrix-row${row.indent ? " is-indent" : ""}`} role="row">
              <span role="cell" className="session-usage-matrix-label">{t(row.labelKey)}</span>
              {(["context", "input", "cacheRead", "output"] as const).map((column) => {
                const cell = row.cells[column];
                if (cell.tokens <= 0 && cell.times <= 0) {
                  return <span key={column} role="cell" className="session-usage-matrix-cell is-number is-empty">—</span>;
                }
                const meta = column === "context"
                  ? t("session.matrixTimes", { time: cell.times.toLocaleString(locale) })
                  : `${singleCell(cell.singleTokens ?? cell.tokens)} × ${timeCell(cell.times)}`;
                return (
                  <span key={column} role="cell" className="session-usage-matrix-cell is-number">
                    <b>{cell.tokens.toLocaleString(locale)}</b>
                    <small>{meta}</small>
                  </span>
                );
              })}
            </div>
          ))}
          <div className="session-usage-matrix-row session-usage-total" role="row">
            <span role="cell">{t("session.total")}</span>
            <span role="cell" className="session-usage-matrix-cell is-number">
              <b>{matrix.totals.context !== null ? matrix.totals.context.toLocaleString(locale) : "—"}</b>
            </span>
            <span role="cell" className="session-usage-matrix-cell is-number">
              <b>{matrix.totals.input.toLocaleString(locale)}</b>
              <small>{formatSharePercent(totalTokens > 0 ? (matrix.totals.input / totalTokens) * 100 : null, 1) ?? "—"}</small>
            </span>
            <span role="cell" className="session-usage-matrix-cell is-number">
              <b>{matrix.totals.cacheRead.toLocaleString(locale)}</b>
              <small>{formatSharePercent(totalTokens > 0 ? (matrix.totals.cacheRead / totalTokens) * 100 : null, 1) ?? "—"}</small>
            </span>
            <span role="cell" className="session-usage-matrix-cell is-number">
              <b>{matrix.totals.output.toLocaleString(locale)}</b>
              <small>{formatSharePercent(totalTokens > 0 ? (matrix.totals.output / totalTokens) * 100 : null, 1) ?? "—"}</small>
            </span>
          </div>
          <div className="session-usage-matrix-row session-usage-matrix-cost" role="row">
            <span role="cell">{t("session.usageItemCost")}</span>
            <span role="cell" className="session-usage-matrix-cell is-number">
              <b>{totalCost ?? "—"}</b>
              <small>{t("session.total")}</small>
            </span>
            {(["input", "cacheRead", "output"] as const).map((key) => (
              <span key={key} role="cell" className="session-usage-matrix-cell is-number">
                <b>{costCellValue(key)}</b>
                <small>{costMeta(key)}</small>
              </span>
            ))}
          </div>
        </div>
      </div>

      {metrics.length > 0 && (
        <div className="session-usage-metrics">
          {metrics.map(([label, value]) => (
            <div key={label} className="session-usage-metric">
              <span>{label}</span>
              <b>{value}</b>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
