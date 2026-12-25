"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { ChatCostSessionResult, ChatCostSummary } from "@/lib/chat-cost";
import { formatUpdatedTime } from "@/lib/i18n/format";
import type { MessageKey } from "@/lib/i18n/types";
import {
  formatCostPerMillion,
  formatSessionCost,
  formatSharePercent,
  type SessionCostCurrency,
  type SessionCostLineKey,
} from "@/lib/session-cost";
import { sessionTokenLabelKey } from "@/lib/session-cost-display";
import { cacheHitRatePercent } from "@/lib/session-stats-format";

const BREAKDOWN_KEYS: readonly SessionCostLineKey[] = ["input", "cacheRead", "output", "cacheWrite"];
const VISIBLE_SESSIONS = 8;

interface Props {
  summary: ChatCostSummary;
  sessions: readonly ChatCostSessionResult[];
  scope: "all" | "matched";
  loading?: boolean;
  failed?: boolean;
  refreshing?: boolean;
  stale?: boolean;
  truncated?: boolean;
  fetchedAt?: number;
  /** Per-conversation list is for the idle overview; search results carry their own cost. */
  showSessionList?: boolean;
  onRefresh?: () => void;
  onRetry?: () => void;
  onOpenSession?: (sessionId: string) => void;
  /** The cost panel's own time-dimension filter control. */
  timeFilter?: ReactNode;
}

function currencySymbol(currency: SessionCostCurrency): string {
  return currency === "CNY" ? "¥" : "$";
}

function costGroupsText(groups: readonly { currency: SessionCostCurrency; total: number }[]): string {
  return groups
    .map((group) => formatSessionCost(group.total, group.currency) ?? `${currencySymbol(group.currency)}0.00`)
    .join(" · ");
}

function sumSessionCost(session: ChatCostSessionResult): number {
  return session.cost.reduce((sum, group) => sum + group.total, 0);
}

/** Cost overview shown on the all-conversations search page. */
export function ChatCostPanel({
  summary,
  sessions,
  scope,
  loading = false,
  failed = false,
  refreshing = false,
  stale = false,
  truncated = false,
  fetchedAt,
  showSessionList = false,
  onRefresh,
  onRetry,
  onOpenSession,
  timeFilter,
}: Props) {
  const { t, locale } = useI18n();
  const [showAll, setShowAll] = useState(false);

  const sortedSessions = useMemo(
    () => [...sessions].sort((left, right) => sumSessionCost(right) - sumSessionCost(left) || right.tokens.total - left.tokens.total),
    [sessions],
  );
  const visibleSessions = showAll ? sortedSessions : sortedSessions.slice(0, VISIBLE_SESSIONS);

  const totalCostText = summary.currencies
    .map((currency) => formatSessionCost(currency.total, currency.currency) ?? `${currencySymbol(currency.currency)}0.00`)
    .join(" · ") || "—";
  const peakCostText = summary.currencies
    .filter((currency) => currency.peak !== undefined && currency.offPeak !== undefined)
    .map((currency) => formatSessionCost(currency.peak ?? 0, currency.currency) ?? `${currencySymbol(currency.currency)}0.00`)
    .join(" · ");
  const offPeakCostText = summary.currencies
    .filter((currency) => currency.peak !== undefined && currency.offPeak !== undefined)
    .map((currency) => formatSessionCost(currency.offPeak ?? 0, currency.currency) ?? `${currencySymbol(currency.currency)}0.00`)
    .join(" · ");
  const perMillionText = summary.currencies
    .map((currency) => formatCostPerMillion(currency.costPerMillion ?? 0, currency.currency))
    .filter(Boolean)
    .join(" · ") || "—";
  const currencyTotals = new Map(summary.currencies.map((currency) => [currency.currency, currency.total]));
  const singleCurrency = summary.currencies.length === 1 ? summary.currencies[0] : null;
  const hasBreakdown = summary.currencies.some((currency) => currency.items.length > 0);

  const metrics: [string, string][] = [
    [t("chatCost.totalCost"), totalCostText],
    ...(peakCostText ? [[t("session.costPeak"), peakCostText] as [string, string]] : []),
    ...(offPeakCostText ? [[t("session.costOffPeak"), offPeakCostText] as [string, string]] : []),
    [t("chatCost.conversations"), summary.sessionCount.toLocaleString(locale)],
    [t("chatCost.turns"), summary.turns.toLocaleString(locale)],
    [t("chatCost.tokens"), summary.tokens.total.toLocaleString(locale)],
    [t("session.cacheHitRate"), formatSharePercent(summary.cacheHitRate, 1) ?? "—"],
    [t("session.uncachedShare"), formatSharePercent(summary.uncachedShare) ?? "—"],
    [t("session.outputShare"), formatSharePercent(summary.outputShare) ?? "—"],
    [t("session.costPerMillion"), perMillionText],
  ];

  const sessionShare = (session: ChatCostSessionResult): string => {
    if (!singleCurrency) return "—";
    const group = session.cost.find((item) => item.currency === singleCurrency.currency);
    const total = currencyTotals.get(singleCurrency.currency) ?? 0;
    if (!group || total <= 0) return "—";
    return formatSharePercent((group.total / total) * 100, 1) ?? "—";
  };

  const sessionRow = (session: ChatCostSessionResult) => {
    const costText = costGroupsText(session.cost) || "—";
    const modelText = session.models
      .map((model) => model.modelId || model.provider)
      .filter(Boolean)
      .join(" · ") || "—";
    const cache = cacheHitRatePercent(session.tokens);
    const body = (
      <>
        <span className="chat-cost-session-main">
          <span className="chat-cost-session-title" dir="auto">{session.title}</span>
          <span className="chat-cost-session-model" dir="auto">{modelText}</span>
        </span>
        <span className="is-number">{session.tokens.total.toLocaleString(locale)}</span>
        <span className="is-number">{cache ?? "—"}</span>
        <span className="is-number chat-cost-session-total">{costText}</span>
        <span className="is-number chat-cost-session-share">{sessionShare(session)}</span>
      </>
    );
    if (!onOpenSession) {
      return (
        <div key={session.sessionId} className="chat-cost-session-row" role="row">
          {body}
        </div>
      );
    }
    return (
      <button
        key={session.sessionId}
        type="button"
        className="chat-cost-session-row"
        role="row"
        onClick={() => onOpenSession(session.sessionId)}
        title={session.title}
      >
        {body}
      </button>
    );
  };

  const label = (key: SessionCostLineKey): MessageKey => sessionTokenLabelKey(key);

  return (
    <section className="chat-cost-panel" aria-label={t("chatCost.title")}>
      <div className="chat-cost-head">
        <div className="chat-cost-heading">
          <div className="chat-cost-title">{t("chatCost.title")}</div>
          <div className="chat-cost-subtitle">
            <span>{scope === "matched" ? t("chatCost.scopeMatched", { count: summary.sessionCount }) : t("chatCost.scopeAll")}</span>
            {fetchedAt !== undefined && <span> · {t("chatCost.priceUpdated", { time: formatUpdatedTime(fetchedAt, locale) })}</span>}
            {stale && <span> · {t("session.priceStale")}</span>}
          </div>
        </div>
        {(timeFilter || onRefresh) && (
          <div className="chat-cost-head-actions">
            {timeFilter}
            {onRefresh && (
              <button
                type="button"
                className={`session-usage-refresh${refreshing ? " is-spinning" : ""}`}
                onClick={onRefresh}
                disabled={refreshing}
                title={refreshing ? t("session.refreshingPrices") : t("session.refreshPrices")}
                aria-label={refreshing ? t("session.refreshingPrices") : t("session.refreshPrices")}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 12a9 9 0 1 1-2.64-6.36" /><polyline points="21 3 21 9 15 9" />
                </svg>
              </button>
            )}
          </div>
        )}
      </div>

      {truncated && <div className="chat-search-partial" role="status">{t("chatSearch.partial")}</div>}

      {failed && (
        <div className="chat-cost-failed" role="alert">
          <span>{t("chatCost.failed")}</span>
          {onRetry && <button type="button" className="chat-search-filter-action" onClick={onRetry}>{t("chatSearch.retry")}</button>}
        </div>
      )}

      {!failed && loading && summary.sessionCount === 0 && (
        <div className="chat-cost-status" role="status">{t("chatCost.loading")}</div>
      )}

      {!failed && !(loading && summary.sessionCount === 0) && summary.sessionCount === 0 && (
        <div className="chat-cost-status" role="status">{t("chatCost.noData")}</div>
      )}

      {!failed && !(loading && summary.sessionCount === 0) && summary.sessionCount > 0 && (
        <>
          <div className="chat-cost-metrics">
            {metrics.map(([metricLabel, value]) => (
              <div key={metricLabel} className="chat-cost-metric">
                <span>{metricLabel}</span>
                <b>{value}</b>
              </div>
            ))}
          </div>

          {hasBreakdown && (
            <div className="chat-cost-breakdown-wrap">
              <div className="chat-cost-section-label">{t("chatCost.breakdown")}</div>
              {summary.currencies.filter((currency) => currency.items.length > 0).map((currency) => (
                <div key={currency.currency} className="chat-cost-breakdown">
                  <div className="chat-cost-currency">{currency.currency}</div>
                  <div className="chat-cost-table" role="table" aria-label={`${t("chatCost.breakdown")} ${currency.currency}`}>
                    <div className="chat-cost-breakdown-row is-header" role="row">
                      <span role="columnheader">{t("session.usageItem")}</span>
                      <span role="columnheader" className="is-number">{t("session.usageTokens")}</span>
                      <span role="columnheader" className="is-number">{t("session.usageItemCost")}</span>
                      <span role="columnheader" className="is-number">{t("session.usageCostShare")}</span>
                    </div>
                    {BREAKDOWN_KEYS
                      .filter((key) => {
                        const item = currency.items.find((entry) => entry.key === key);
                        return key !== "cacheWrite" || (item !== undefined && item.tokens > 0);
                      })
                      .map((key) => {
                        const item = currency.items.find((entry) => entry.key === key);
                        return (
                          <div key={key} className="chat-cost-breakdown-row" role="row">
                            <span role="cell">{t(label(key))}</span>
                            <span role="cell" className="is-number">{(item?.tokens ?? 0).toLocaleString(locale)}</span>
                            <span role="cell" className="is-number">{formatSessionCost(item?.cost ?? 0, currency.currency) ?? `${currencySymbol(currency.currency)}0.00`}</span>
                            <span role="cell" className="is-number chat-cost-breakdown-share">{formatSharePercent(item?.share ?? null, 1) ?? "—"}</span>
                          </div>
                        );
                      })}
                    <div className="chat-cost-breakdown-row chat-cost-breakdown-total" role="row">
                      <span role="cell">{t("session.total")}</span>
                      <span role="cell" className="is-number">{summary.tokens.total.toLocaleString(locale)}</span>
                      <span role="cell" className="is-number">{formatSessionCost(currency.total, currency.currency) ?? `${currencySymbol(currency.currency)}0.00`}</span>
                      <span role="cell" className="is-number">100%</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {!failed && showSessionList && sortedSessions.length > 0 && (
        <div className="chat-cost-sessions">
          <div className="chat-cost-section-label">{t("chatCost.sessionsByCost")}</div>
          <div className="chat-cost-session-table" role="table" aria-label={t("chatCost.sessionsByCost")}>
            <div className="chat-cost-session-row is-header" role="row">
              <span role="columnheader">{t("chatCost.conversations")}</span>
              <span role="columnheader" className="is-number">{t("session.usageTokens")}</span>
              <span role="columnheader" className="is-number">{t("chatCost.cacheHit")}</span>
              <span role="columnheader" className="is-number">{t("session.usageItemCost")}</span>
              <span role="columnheader" className="is-number">{t("chatCost.share")}</span>
            </div>
            {visibleSessions.map(sessionRow)}
          </div>
          {sortedSessions.length > VISIBLE_SESSIONS && (
            <button
              type="button"
              className="chat-search-filter-action"
              onClick={() => setShowAll((current) => !current)}
            >
              {showAll ? t("chatCost.showLess") : t("chatCost.showAll", { count: sortedSessions.length })}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
