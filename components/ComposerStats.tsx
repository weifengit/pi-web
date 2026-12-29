"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useModelPrice } from "@/hooks/useModelPrice";
import type { ChatContextUsage } from "@/lib/chat-toolbar-feed";
import type { SessionStatsInfo } from "@/lib/pi-types";
import type { ContextBreakdown } from "@/lib/context-breakdown";
import { assessSessionHealth } from "@/lib/session-health";
import { estimateSessionCost, formatSessionCost } from "@/lib/session-cost";
import { cacheHitRatePercent, formatCompactCount, formatCostShort } from "@/lib/session-stats-format";
import { SessionUsagePanel } from "./SessionUsagePanel";
import { ORB_COLLAPSED_EVENT } from "@/lib/desktop-orb-events";

interface Props {
  stats: SessionStatsInfo | null;
  contextUsage?: ChatContextUsage | null;
  contextBreakdown?: ContextBreakdown | null;
  open?: boolean;
  onToggle?: () => void;
  onClose?: () => void;
}

/**
 * The composer's usage strip: cache hit rate, total price, context share /
 * window and the health warning, sitting in the controls row between the model
 * selector and the reasoning control. Clicking it opens a compact usage
 * popover directly above the composer (adaptive width, not the full window);
 * `/session` opens the same popover.
 */
export function ComposerStats({ stats, contextUsage, contextBreakdown = null, open = false, onToggle, onClose }: Props) {
  const { t } = useI18n();
  const isMobile = useIsMobile();
  const price = useModelPrice(stats?.model ?? null);
  const rootRef = useRef<HTMLSpanElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [mobilePopoverPos, setMobilePopoverPos] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
  } | null>(null);

  const costEstimate = useMemo(() => stats
    ? estimateSessionCost({
        tokens: stats.tokens,
        timeTokens: stats.timeTokens,
        cost: stats.cost,
        costBreakdown: stats.costBreakdown,
        model: stats.model ?? null,
        price: price.price,
      })
    : null, [stats, price.price]);

  // On a phone the popover is portaled to the body and anchored to the visible
  // viewport above the stats strip, so no overflow-hidden / backdrop-filter
  // ancestor can clip it and the tall usage panel scrolls instead of running
  // off the top or left edge.
  useLayoutEffect(() => {
    if (!open || !isMobile || !stats) {
      setMobilePopoverPos(null);
      return;
    }
    const update = () => {
      const rect = rootRef.current?.getBoundingClientRect();
      if (!rect) return;
      const viewport = window.visualViewport;
      const viewportTop = viewport?.offsetTop ?? 0;
      const viewportLeft = viewport?.offsetLeft ?? 0;
      const viewportWidth = viewport?.width ?? window.innerWidth;
      const viewportHeight = viewport?.height ?? window.innerHeight;
      const margin = 8;
      const gap = 10;
      const top = Math.min(rect.top - gap, viewportTop + viewportHeight - margin);
      setMobilePopoverPos({
        top,
        left: viewportLeft + margin,
        width: Math.max(0, viewportWidth - margin * 2),
        maxHeight: Math.max(120, top - viewportTop - margin),
      });
    };
    update();
    window.addEventListener("resize", update);
    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", update);
    viewport?.addEventListener("scroll", update);
    return () => {
      window.removeEventListener("resize", update);
      viewport?.removeEventListener("resize", update);
      viewport?.removeEventListener("scroll", update);
    };
  }, [open, isMobile, stats]);

  useEffect(() => {
    if (!open || !onClose) return;
    const onPointerDown = (event: PointerEvent) => {
      const path = event.composedPath();
      if (rootRef.current && path.includes(rootRef.current)) return;
      if (popoverRef.current && path.includes(popoverRef.current)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    // Collapsing the desktop orb hides the 72px window's contents and closes
    // overlays; close the stats popover explicitly so it cannot stay open (or
    // be re-portaled to body) and cover the ball.
    const onOrbCollapsed = () => onClose();
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener(ORB_COLLAPSED_EVENT, onOrbCollapsed);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener(ORB_COLLAPSED_EVENT, onOrbCollapsed);
    };
  }, [open, onClose]);

  if (!stats && !contextUsage) return null;

  const tokens = stats?.tokens;
  const cost = stats?.cost ?? 0;
  const costText = costEstimate
    ? formatSessionCost(costEstimate.total, costEstimate.currency)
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
        <span className="composer-stats-cache" title={`${t("session.cacheHitRate")}: ${cacheHitRate}`} style={{ display: "flex", alignItems: "center", gap: 4 }}>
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
    gap: isMobile ? 4 : 10,
    height: "100%",
    minWidth: 0,
    padding: isMobile ? "0 2px" : "4px 8px",
    overflow: "hidden",
    whiteSpace: "nowrap",
    fontVariantNumeric: "tabular-nums",
    fontSize: 11,
    color: "var(--text-muted)",
    background: "none",
    border: "none",
    borderRadius: 8,
  } as const;

  const popover = open && stats && (!isMobile || mobilePopoverPos) ? (
    <div
      ref={popoverRef}
      className={`composer-stats-popover motion-open-up${isMobile ? " is-mobile" : ""}`}
      role="dialog"
      aria-label={t("session.usageTitle")}
      style={isMobile && mobilePopoverPos ? {
        position: "fixed",
        top: mobilePopoverPos.top,
        bottom: "auto",
        left: mobilePopoverPos.left,
        right: "auto",
        width: mobilePopoverPos.width,
        maxWidth: "none",
        maxHeight: mobilePopoverPos.maxHeight,
        transform: "translateY(-100%)",
        overflowX: "hidden",
        overflowY: "auto",
        overscrollBehavior: "contain",
        WebkitOverflowScrolling: "touch",
        zIndex: 500,
      } : undefined}
    >
      <SessionUsagePanel
        stats={stats}
        context={context}
        livePrice={price.price}
        priceRefreshing={price.refreshing}
        priceStale={price.stale}
        hideHeader
        contextBreakdown={contextBreakdown}
      />
    </div>
  ) : null;
  const portaledPopover = popover && isMobile && typeof document !== "undefined"
    ? createPortal(popover, document.body)
    : popover;

  return (
    <span
      ref={rootRef}
      className="composer-stats-root"
      style={{ position: "relative", display: "inline-flex", alignItems: "center", height: "100%", minWidth: 0 }}
    >
      {onToggle ? (
        <button
          type="button"
          className="composer-stats"
          onClick={onToggle}
          title={tooltip || t("session.title")}
          aria-label={t("session.title")}
          aria-expanded={open}
          aria-haspopup="dialog"
          style={{ ...style, cursor: "pointer" }}
          onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; }}
          onMouseLeave={(event) => { event.currentTarget.style.color = "var(--text-muted)"; }}
        >
          {content}
        </button>
      ) : (
        <span className="composer-stats" style={style}>{content}</span>
      )}
      {portaledPopover}
    </span>
  );
}
