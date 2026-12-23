"use client";

import { useI18n } from "@/hooks/useI18n";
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
import { sessionTokenLabelKey } from "@/lib/session-cost-display";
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
  const tokens = stats.tokens;
  const estimate = estimateSessionCost({
    tokens,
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
  const rows = TABLE_KEYS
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
  const totalCost = estimate ? formatSessionCost(estimate.peakTotal, currency) ?? `${symbol}0.00` : null;

  const metrics: [string, string][] = [];
  const hit = cacheHitRatePercent(tokens);
  if (estimate) {
    const offPeak = estimate.offPeakTotal !== undefined ? formatSessionCost(estimate.offPeakTotal, currency) : null;
    if (totalCost && offPeak) {
      metrics.push([t("session.costPeakOffPeak"), `${totalCost} / ${offPeak}`]);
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
    [t("session.overview.maxOutputSpeed"), speedText(stats.maxOutputSpeed)],
    [t("session.overview.avgOutputSpeed"), speedText(stats.averageOutputSpeed)],
  ];
  const breakdownRows = contextBreakdown ? [
    { key: "piPrompt", label: t("session.context.systemPrompt"), tokens: contextBreakdown.piPrompt, share: contextBreakdown.shares.piPrompt, color: "var(--accent)" },
    { key: "piTools", label: t("session.context.tools"), tokens: contextBreakdown.piTools, share: contextBreakdown.shares.piTools, color: "var(--warning)" },
    { key: "piAgents", label: t("session.context.piAgents"), tokens: contextBreakdown.piAgents, share: contextBreakdown.shares.piAgents, color: "var(--success)" },
    { key: "piSkills", label: t("session.context.piSkills"), tokens: contextBreakdown.piSkills, share: contextBreakdown.shares.piSkills, color: "color-mix(in srgb, var(--accent) 55%, var(--warning))" },
    { key: "projectAgents", label: t("session.context.projectAgents"), tokens: contextBreakdown.projectAgents, share: contextBreakdown.shares.projectAgents, color: "color-mix(in srgb, var(--success) 65%, var(--warning))" },
    { key: "projectSkills", label: t("session.context.projectSkills"), tokens: contextBreakdown.projectSkills, share: contextBreakdown.shares.projectSkills, color: "color-mix(in srgb, var(--accent) 55%, var(--success))" },
    { key: "messages", label: t("session.context.messages"), tokens: contextBreakdown.conversation, share: contextBreakdown.shares.conversation, color: "var(--accent)" },
    { key: "other", label: t("session.context.other"), tokens: contextBreakdown.other, share: contextBreakdown.shares.other, color: "var(--text-muted)" },
  ] : [];
  const hasBreakdown = breakdownRows.some((row) => row.tokens !== null);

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

      {hasBreakdown && (
        <div className="session-context-wrap">
          <div className="session-usage-section-title">{t("session.context.title")}</div>
          <div className="session-context-table" role="table" aria-label={t("session.context.title")}>
            <div className="session-context-row is-header" role="row">
              <span role="columnheader">{t("session.usageItem")}</span>
              <span role="columnheader" className="is-number">{t("session.usageTokens")}</span>
              <span role="columnheader" className="is-number">{t("session.context.share")}</span>
            </div>
            {breakdownRows.map((row) => (
              <div key={row.key} className="session-context-row" role="row">
                <span role="cell" className="session-context-label">
                  <i aria-hidden="true" style={{ background: row.color }} />
                  {row.label}
                </span>
                <span role="cell" className="is-number">{row.tokens !== null ? row.tokens.toLocaleString(locale) : "—"}</span>
                <span role="cell" className="is-number session-context-share">
                  <span className="session-context-track" aria-hidden="true">
                    <span style={{ width: `${Math.max(0, Math.min(100, row.share ?? 0))}%`, background: row.color }} />
                  </span>
                  <b>{formatSharePercent(row.share, 1) ?? "—"}</b>
                </span>
              </div>
            ))}
            <div className="session-context-row session-usage-total" role="row">
              <span role="cell">{t("session.context.total")}</span>
              <span role="cell" className="is-number">{(contextBreakdown?.total ?? null) !== null ? contextBreakdown!.total!.toLocaleString(locale) : "—"}</span>
              <span role="cell" className="is-number">{(contextBreakdown?.total ?? 0) > 0 ? "100%" : "—"}</span>
            </div>
          </div>
        </div>
      )}

      <div className="session-usage-table-wrap">
        <div className={`session-usage-table${hasCost ? "" : " is-no-cost"}`} role="table" aria-label={t("session.usageTitle")}>
          <div className="session-usage-row is-header" role="row">
            <span role="columnheader">{t("session.usageItem")}</span>
            <span role="columnheader" className="is-number">{t("session.usageTokens")}</span>
            <span role="columnheader" className="is-number">{t("session.usageTokenShare")}</span>
            {hasCost && <span role="columnheader" className="is-number">{t("session.usageUnitPrice")}</span>}
            {hasCost && <span role="columnheader" className="is-number">{t("session.usageItemCost")}</span>}
            {hasCost && <span role="columnheader" className="is-number">{t("session.usageCostShare")}</span>}
          </div>
          {rows.map((row) => (
            <div className="session-usage-row" role="row" key={row.key}>
              <span role="cell" className="session-usage-item">{row.label}</span>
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
          ))}
          <div className="session-usage-row session-usage-total" role="row">
            <span role="cell">{t("session.total")}</span>
            <span role="cell" className="is-number">{totalTokens.toLocaleString(locale)}</span>
            <span role="cell" className="is-number session-usage-token-share">{totalTokens > 0 ? "100%" : "—"}</span>
            {hasCost && <span role="cell" className="is-number">—</span>}
            {hasCost && <span role="cell" className="is-number">{totalCost ?? "—"}</span>}
            {hasCost && <span role="cell" className="is-number">{estimate ? "100%" : "—"}</span>}
          </div>
          {hit && (
            <div className="session-usage-row session-usage-rate-row" role="row">
              <span role="cell" className="session-usage-item">{t("session.cacheHitRate")}</span>
              <span role="cell" className="is-number session-usage-cost">{hit}</span>
            </div>
          )}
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
