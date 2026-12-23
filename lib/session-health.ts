import type { SessionCostEstimate, SessionCostLineKey } from "./session-cost";

export type SessionHealthLevel = "good" | "fair" | "poor";
export type SessionHealthComponentKey = "cache" | "cost" | "context" | "uncached";
export type SessionHealthReasonKey = "contextCritical" | "contextHigh" | "costAnomaly" | "unitCostHigh" | "lowScore";

export interface SessionHealthComponent {
  key: SessionHealthComponentKey;
  score: number;
  max: number;
}

export interface SessionHealthReason {
  key: SessionHealthReasonKey;
  severity: "warning" | "danger";
}

export interface SessionHealthMetrics {
  cacheHitRate: number | null;
  uncachedShare: number | null;
  outputShare: number | null;
  /** Ideal cached cost over actual cost; 1 is perfect caching for the token mix. */
  costRatio: number | null;
  costPerMillion: number | null;
  contextPercent: number | null;
}

export interface SessionHealth {
  score: number;
  level: SessionHealthLevel;
  levelKey: "sessionHealth.level.good" | "sessionHealth.level.fair" | "sessionHealth.level.poor";
  recommendSwitch: boolean;
  urgent: boolean;
  components: SessionHealthComponent[];
  reasons: SessionHealthReason[];
  metrics: SessionHealthMetrics;
  /** Too few turns to judge cache / unit-cost patterns yet (only context pressure is scored). */
  warmingUp: boolean;
}

export interface SessionHealthInput {
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; total?: number };
  estimate?: SessionCostEstimate | null;
  contextPercent?: number | null;
  /** User turns so far; absent means judge as an established session. */
  turns?: number | null;
}

const CACHE_MAX = 35;
const COST_MAX = 30;
const CONTEXT_MAX = 25;
const UNCACHED_MAX = 10;
/** A session needs this many turns before cache / unit-cost checks mean anything. */
export const MIN_TURNS_FOR_EFFICIENCY = 3;

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

function lineRate(estimate: SessionCostEstimate, key: SessionCostLineKey): number | null {
  return estimate.lines.find((line) => line.key === key)?.ratePerMillion ?? null;
}

function contextScore(percent: number): number {
  if (percent <= 60) return CONTEXT_MAX;
  if (percent <= 70) return CONTEXT_MAX - ((percent - 60) / 10) * 5;
  if (percent < 80) return 20 - ((percent - 70) / 10) * 20;
  return 0;
}

/**
 * Score a conversation's usage 0–100 and say whether a fresh session is advised.
 * Uses cache efficiency, unit-cost efficiency against perfect caching (same
 * model prices, so different models compare fairly), context pressure and the
 * uncached-input share; the thresholds follow the operator's cost analysis
 * (cache hit under 95% with over 5% uncached input is a warning, context
 * 70–80% is the switch line).
 */
export function assessSessionHealth(input: SessionHealthInput | null | undefined): SessionHealth | null {
  if (!input) return null;
  const { tokens } = input;
  const total = typeof tokens.total === "number" && tokens.total > 0
    ? tokens.total
    : tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
  if (!(total > 0)) return null;
  const estimate = input.estimate ?? null;
  const warmingUp = typeof input.turns === "number"
    && Number.isFinite(input.turns)
    && input.turns < MIN_TURNS_FOR_EFFICIENCY;
  const inputClass = tokens.input + tokens.cacheRead + tokens.cacheWrite;
  const cacheHitRate = estimate?.cacheHitRate
    ?? (tokens.cacheRead + tokens.cacheWrite > 0 && inputClass > 0
      ? (tokens.cacheRead / inputClass) * 100
      : null);
  const uncachedShare = total > 0 ? (tokens.input / total) * 100 : null;
  const outputShare = total > 0 ? (tokens.output / total) * 100 : null;

  const components: SessionHealthComponent[] = [];

  if (!warmingUp && cacheHitRate !== null) {
    components.push({
      key: "cache",
      score: clamp01((cacheHitRate - 80) / (99 - 80)) * CACHE_MAX,
      max: CACHE_MAX,
    });
    if (uncachedShare !== null) {
      components.push({
        key: "uncached",
        score: clamp01((5 - uncachedShare) / 4) * UNCACHED_MAX,
        max: UNCACHED_MAX,
      });
    }
  }

  let costRatio: number | null = null;
  const costPerMillion = estimate?.costPerMillion ?? null;
  if (!warmingUp && estimate && estimate.total > 0 && cacheHitRate !== null) {
    const cacheRate = lineRate(estimate, "cacheRead");
    const outputRate = lineRate(estimate, "output");
    if (cacheRate !== null && cacheRate > 0 && (tokens.output <= 0 || outputRate !== null)) {
      const ideal = (
        (tokens.input + tokens.cacheRead) * cacheRate
        + tokens.cacheWrite * (lineRate(estimate, "cacheWrite") ?? 0)
        + tokens.output * (outputRate ?? 0)
      ) / 1_000_000;
      if (ideal > 0) {
        costRatio = ideal / estimate.total;
        components.push({
          key: "cost",
          score: clamp01((costRatio - 0.25) / (0.75 - 0.25)) * COST_MAX,
          max: COST_MAX,
        });
      }
    }
  }

  const contextPercent = typeof input.contextPercent === "number" && Number.isFinite(input.contextPercent)
    ? input.contextPercent
    : null;
  if (contextPercent !== null) {
    components.push({
      key: "context",
      score: contextScore(contextPercent),
      max: CONTEXT_MAX,
    });
  }

  const maxPossible = components.reduce((sum, component) => sum + component.max, 0);
  if (maxPossible <= 0) return null;
  const rawScore = components.reduce((sum, component) => sum + component.score, 0) / maxPossible * 100;
  const score = Math.max(0, Math.min(100, Math.round(rawScore)));

  const reasons: SessionHealthReason[] = [];
  if (contextPercent !== null && contextPercent >= 80) {
    reasons.push({ key: "contextCritical", severity: "danger" });
  } else if (contextPercent !== null && contextPercent >= 70) {
    reasons.push({ key: "contextHigh", severity: "warning" });
  }
  if (
    !warmingUp
    && cacheHitRate !== null && uncachedShare !== null
    && cacheHitRate < 95 && uncachedShare > 5
  ) {
    reasons.push({ key: "costAnomaly", severity: "warning" });
  }
  if (!warmingUp && costRatio !== null && costRatio < 0.45) {
    reasons.push({ key: "unitCostHigh", severity: "warning" });
  }
  if (!warmingUp && maxPossible >= 50 && score < 70) {
    reasons.push({ key: "lowScore", severity: score < 55 ? "danger" : "warning" });
  }

  const level: SessionHealthLevel = score >= 85 ? "good" : score >= 70 ? "fair" : "poor";
  const levelKey = level === "good"
    ? "sessionHealth.level.good"
    : level === "fair"
      ? "sessionHealth.level.fair"
      : "sessionHealth.level.poor";

  return {
    score,
    level,
    levelKey,
    recommendSwitch: reasons.length > 0,
    urgent: (contextPercent !== null && contextPercent >= 80) || (!warmingUp && score < 55),
    components,
    reasons,
    metrics: { cacheHitRate, uncachedShare, outputShare, costRatio, costPerMillion, contextPercent },
    warmingUp,
  };
}
