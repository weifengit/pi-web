"use client";

import { useMemo } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useModelPrice } from "@/hooks/useModelPrice";
import type { ChatContextUsage } from "@/lib/chat-toolbar-feed";
import type { SessionStatsInfo } from "@/lib/pi-types";
import { assessSessionHealth } from "@/lib/session-health";
import { estimateSessionCost, formatSessionCost } from "@/lib/session-cost";
import { cacheHitRatePercent, formatCompactCount, formatCostShort } from "@/lib/session-stats-format";

interface Props {
  stats: SessionStatsInfo | null;
  contextUsage?: ChatContextUsage | null;
  onOpen?: () => void;
}

/**
 * The composer's usage strip (zone C in the old top bar): cache hit rate, total
 * price, context share / window and the health warning. Sits in the controls
 * row between the model selector and the reasoning control; clicking opens the
 * session info panel.
 */
export function ComposerStats({ stats, contextUsage, onOpen }: Props) {
  const { t } = useI18n();
  const price = useModelPrice(stats?.model ?? null);

  const costEstimate = useMemo(() => stats
    ? estimateSessionCost({
        tokens: stats.tokens,
        cost: stats.cost,
        costBreakdown: stats.costBreakdown,
        model: stats.model ?? null,
        price: price.price,
      })
    : null, [stats, price.price]);

  if (!stats && !contextUsage) return null;

  const tokens = stats?.tokens;
  const cost = stats?.cost ?? 0;
  const costText = costEstimate
    ? formatSessionCost(costEstimate.peakTotal, costEstimate.currency)
    : formatCostShort(cost);
  const cacheHitRate = tokens ? cacheHitRatePercent(tokens) : null;
  const context = contextUsage ?? stats?.contextUsage ?? null;
  const percent = context?.percent ?? null;
  const contextText = context?.contextWindow
    ? percent !== null
      ? `${percent.toFixed(0)}% / ${formatCompactCount(context.contextWindow)}`
      : `? / ${formatCompactCount(context.contextWindow)}`
    : null;
  const contextColor = percent !== null && percent > 90
    ? "var(--danger)"
    : percent !== null && percent > 70
      ? "var(--warning)"
      : "var(--text-muted)";
  const health = stats
    ? assessSessionHealth({
        tokens: stats.tokens,
        estimate: costEstimate,
        contextPercent: context?.percent ?? null,
      })
    : null;

  if (!cacheHitRate && !costText && !contextText && !health?.recommendSwitch) return null;

  const tooltipParts: string[] = [];
  if (cacheHitRate) tooltipParts.push(`${t("session.cacheHitRate")}: ${cacheHitRate}`);
  if (costText) tooltipParts.push(`${t("session.cost")}: ${costText}`);
  if (contextText) tooltipParts.push(`${t("session.context")}: ${percent !== null ? `${percent.toFixed(1)}%` : "?"} / ${context!.contextWindow.toLocaleString()}`);
  if (health) {
    tooltipParts.push(`${t("sessionHealth.title")}: ${health.score}/100 (${t(health.levelKey)})`);
    if (health.recommendSwitch) tooltipParts.push(t(health.urgent ? "sessionHealth.switchNow" : "sessionHealth.switchRecommended"));
  }
  const tooltip = tooltipParts.join("  |  ");

  const content = (
    <>
      {cacheHitRate && (
        <span title={`${t("session.cacheHitRate")}: ${cacheHitRate}`} style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <svg width="12" height="12" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M8.5 5a3.5 3.5 0 1 1-1-2.45" /><polyline points="6.5 1.5 8.5 2.5 7.5 4.5" />
          </svg>
          {cacheHitRate}
        </span>
      )}
      {costText && (
        <span style={{ display: "flex", alignItems: "center", color: "var(--text)", fontWeight: 500 }}>
          {costText}
        </span>
      )}
      {contextText && (
        <span style={{ display: "flex", alignItems: "center", gap: 4, color: contextColor }}>
          <svg width="12" height="12" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M1 9 L1 5 Q1 1 5 1 Q9 1 9 5 L9 9" /><line x1="1" y1="9" x2="9" y2="9" />
          </svg>
          {contextText}
        </span>
      )}
      {health?.recommendSwitch && (
        <span
          className={`session-switch-indicator${health.urgent ? " is-urgent" : ""}`}
          title={`${t("sessionHealth.title")}: ${health.score}/100 · ${t(health.urgent ? "sessionHealth.switchNow" : "sessionHealth.switchRecommended")}`}
          aria-label={t(health.urgent ? "sessionHealth.switchNow" : "sessionHealth.switchRecommended")}
        >
          !
        </span>
      )}
    </>
  );

  const style = {
    display: "inline-flex",
    alignItems: "center",
    gap: 10,
    height: "100%",
    minWidth: 0,
    padding: "4px 8px",
    overflow: "hidden",
    whiteSpace: "nowrap",
    fontVariantNumeric: "tabular-nums",
    fontSize: 11,
    color: "var(--text-muted)",
    background: "none",
    border: "none",
    borderRadius: 8,
  } as const;

  if (!onOpen) return <span className="composer-stats" style={style}>{content}</span>;

  return (
    <button
      type="button"
      className="composer-stats"
      onClick={onOpen}
      title={tooltip || t("session.title")}
      aria-label={t("session.title")}
      style={{ ...style, cursor: "pointer" }}
      onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; }}
      onMouseLeave={(event) => { event.currentTarget.style.color = "var(--text-muted)"; }}
    >
      {content}
    </button>
  );
}
