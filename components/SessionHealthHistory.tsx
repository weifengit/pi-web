"use client";

import { useState, type PointerEvent as ReactPointerEvent } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { MessageKey } from "@/lib/i18n/types";
import {
  describeSessionHealthChange,
  type SessionHealthMetricChange,
  type SessionHealthPoint,
} from "@/lib/session-health-history";
import { formatSessionCost } from "@/lib/session-cost";
import { COMPONENT_LABEL_KEYS, REASON_LABEL_KEYS } from "./session-health-labels";

const METRIC_LABEL_KEYS: Record<SessionHealthMetricChange["key"], MessageKey> = {
  cacheHitRate: "sessionHealth.history.cacheHit",
  uncachedShare: "session.uncachedShare",
  contextPercent: "session.context",
  costRatio: "sessionHealth.costRatio",
};

const SEVERITY_RANK: Record<"warning" | "danger", number> = { warning: 1, danger: 2 };

function signed(value: number, digits = 1): string {
  const rounded = Number(value.toFixed(digits));
  if (rounded === 0) return "0";
  return `${rounded > 0 ? "+" : ""}${rounded}`;
}

function formatMetric(key: SessionHealthMetricChange["key"], value: number | null): string {
  if (value === null) return "—";
  if (key === "costRatio") return value.toFixed(2);
  return `${value.toFixed(1)}%`;
}

function formatPointCost(point: SessionHealthPoint): string | null {
  if (point.cost === null || !point.currency) return null;
  const formatted = formatSessionCost(point.cost, point.currency);
  if (formatted) return formatted;
  const symbol = point.currency === "CNY" ? "¥" : "$";
  return `${symbol}0.00`;
}

function pointPosition(index: number, points: readonly SessionHealthPoint[]): { x: number; y: number } {
  const x = points.length <= 1 ? 50 : 5 + (index / (points.length - 1)) * 90;
  const y = 6 + (1 - points[index].score / 100) * 88;
  return { x, y };
}

function nearestPointIndex(xPercent: number, coords: readonly { x: number; y: number }[]): number {
  let nearest = 0;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < coords.length; index += 1) {
    const distance = Math.abs(coords[index].x - xPercent);
    if (distance < nearestDistance) {
      nearest = index;
      nearestDistance = distance;
    }
  }
  return nearest;
}

/**
 * The health score's line chart over the session's change points: moving the
 * pointer over the chart selects the nearest point and floats its state (why
 * the score moved) beside the chart, so the card never changes height on hover.
 */
export function SessionHealthHistory({ points }: { points: readonly SessionHealthPoint[] }) {
  const { t } = useI18n();
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  if (points.length === 0) return null;
  const coords = points.map((_, index) => pointPosition(index, points));
  const activeIndex = hoveredIndex === null
    ? points.length - 1
    : Math.max(0, Math.min(hoveredIndex, points.length - 1));
  const active = points[activeIndex];
  const previous = activeIndex > 0 ? points[activeIndex - 1] : null;
  const change = describeSessionHealthChange(active, previous);
  const polyline = coords.map(({ x, y }) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" ");
  const gridScore = (score: number) => (6 + (1 - score / 100) * 88).toFixed(2);
  const unchangedReasons = previous
    ? active.reasons.filter((reason) => (
      previous.reasons.some((before) => before.key === reason.key && before.severity === reason.severity)
    ))
    : active.reasons;
  const tooltipLeft = `clamp(8px, calc(${coords[activeIndex].x}% - 140px), calc(100% - 288px))`;
  const costText = formatPointCost(active);

  const handleChartPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!(rect.width > 0)) return;
    const xPercent = ((event.clientX - rect.left) / rect.width) * 100;
    setHoveredIndex(nearestPointIndex(xPercent, coords));
  };

  return (
    <div className="session-health-history">
      <div className="session-health-history-title">{t("sessionHealth.history.title")}</div>
      <div
        className="session-health-history-chart"
        role="group"
        aria-label={t("sessionHealth.history.chartLabel")}
        onPointerMove={handleChartPointerMove}
        onPointerLeave={() => setHoveredIndex(null)}
      >
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <line className="session-health-history-grid" x1="0" x2="100" y1={gridScore(85)} y2={gridScore(85)} vectorEffect="non-scaling-stroke" />
          <line className="session-health-history-grid" x1="0" x2="100" y1={gridScore(70)} y2={gridScore(70)} vectorEffect="non-scaling-stroke" />
          <polyline
            className="session-health-history-line"
            points={polyline}
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        {points.map((point, index) => (
          <button
            key={point.order}
            type="button"
            className={`session-health-history-point is-${point.level}${index === activeIndex && hoveredIndex !== null ? " is-active" : ""}`}
            style={{ left: `${coords[index].x}%`, top: `${coords[index].y}%` }}
            onPointerEnter={() => setHoveredIndex(index)}
            onFocus={() => setHoveredIndex(index)}
            onBlur={() => setHoveredIndex((current) => (current === index ? null : current))}
            onClick={() => setHoveredIndex(index)}
            aria-label={`${t("sessionHealth.title")}: ${point.score}/100 · ${t("sessionHealth.history.at", { turn: point.turns, step: point.steps })}`}
            aria-pressed={index === activeIndex && hoveredIndex !== null}
          >
            <span className="session-health-history-dot" aria-hidden="true" />
          </button>
        ))}
        <div
          className={`session-health-history-tooltip${hoveredIndex === null ? "" : " is-visible"}`}
          role="tooltip"
          aria-hidden={hoveredIndex === null}
          style={{ left: tooltipLeft }}
        >
          <div className="session-health-history-detail">
            <div className="session-health-history-head">
              <span className="session-health-history-at">
                {t("sessionHealth.history.at", { turn: active.turns, step: active.steps })}
              </span>
              <strong className={`session-health-history-score is-${active.level}`}>{active.score}</strong>
              <span className="session-health-history-max">/100</span>
              {previous ? (
                change.scoreDelta !== 0 && (
                  <span className={`session-health-history-delta is-${change.scoreDelta > 0 ? "up" : "down"}`}>
                    {signed(change.scoreDelta, 0)}
                  </span>
                )
              ) : (
                <span className="session-health-history-initial">{t("sessionHealth.history.initial")}</span>
              )}
            </div>
            <div className="session-health-history-chips">
              <span className="session-health-history-cost">
                <span>{t("session.totalCost")}</span>
                <b>{costText ?? "—"}</b>
              </span>
              {change.componentChanges.map((component) => (
                <span
                  key={component.key}
                  className={`session-health-history-chip${component.delta > 0 ? " is-up" : component.delta < 0 ? " is-down" : ""}`}
                >
                  <span>{t(COMPONENT_LABEL_KEYS[component.key])}</span>
                  <b>{signed(component.delta)}</b>
                </span>
              ))}
              {!previous && active.components.map((component) => (
                <span key={component.key} className="session-health-history-chip">
                  <span>{t(COMPONENT_LABEL_KEYS[component.key])}</span>
                  <b>{Math.round(component.score)}/{component.max}</b>
                </span>
              ))}
              {change.metricChanges.map((metric) => (
                <span key={metric.key} className="session-health-history-metric">
                  <span>{t(METRIC_LABEL_KEYS[metric.key])}</span>
                  <b>
                    {metric.before === null
                      ? formatMetric(metric.key, metric.after)
                      : `${formatMetric(metric.key, metric.before)} → ${formatMetric(metric.key, metric.after)}`}
                  </b>
                </span>
              ))}
            </div>
            {change.reasonChanges.length > 0 && (
              <ul className="session-health-history-reasons">
                {change.reasonChanges.map((reason) => {
                  const beforeRank = reason.before ? SEVERITY_RANK[reason.before] : 0;
                  const afterRank = reason.after ? SEVERITY_RANK[reason.after] : 0;
                  const worsened = afterRank > beforeRank;
                  return (
                    <li
                      key={reason.key}
                      className={`${worsened ? "is-added" : "is-removed"}${worsened && reason.after === "danger" ? " is-danger" : ""}`}
                    >
                      <span aria-hidden="true">{worsened ? "+" : "−"}</span>
                      {t(REASON_LABEL_KEYS[reason.key])}
                    </li>
                  );
                })}
              </ul>
            )}
            {unchangedReasons.length > 0 && (
              <ul className="session-health-history-reasons is-current">
                {unchangedReasons.map((reason) => (
                  <li key={reason.key} className={reason.severity === "danger" ? "is-danger" : undefined}>
                    {t(REASON_LABEL_KEYS[reason.key])}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
