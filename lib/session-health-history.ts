import {
  assessSessionHealth,
  type SessionHealth,
  type SessionHealthComponent,
  type SessionHealthComponentKey,
  type SessionHealthLevel,
  type SessionHealthMetrics,
  type SessionHealthReason,
  type SessionHealthReasonKey,
} from "./session-health";
import {
  estimateSessionCost,
  isOffPeakUsageTime,
  type LiveModelPrice,
  type SessionCostCurrency,
  type SessionCostTokens,
  type SessionCostTimeTokens,
} from "./session-cost";

/** One step's recorded usage, shaped like pi's message usage and safe for older/partial files. */
export interface SessionHealthTraceUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost?: {
    input?: number;
    output?: number;
    cacheRead?: number;
    cacheWrite?: number;
    total?: number;
  } | null;
}

export type SessionHealthTraceKind = "user" | "assistant" | "usage" | "model" | "compaction";

/**
 * One input-changing entry of the session file, as recorded by the server
 * (`lib/session-health-trace.ts`) and replayed on the client. Steps stay compact:
 * the client accumulates the totals and runs the same cost/health functions as
 * the current score, so the chart and the big score agree even with live prices.
 */
export interface SessionHealthTraceStep {
  kind: SessionHealthTraceKind;
  /** Entry time (ms) for peak / off-peak pricing, matching session stats. */
  timeMs?: number;
  usage?: SessionHealthTraceUsage;
  turns: number;
  steps: number;
  model: { provider: string; modelId: string } | null;
  /** Context tokens of the latest usable assistant reply at this step; null after compaction before a new reply. */
  contextTokens: number | null;
  /** Context window for the step's model when known synchronously on the server. */
  contextWindow?: number | null;
}

export interface SessionHealthPoint {
  /** Position in the recorded history, used as a stable selection key. */
  order: number;
  kind: SessionHealthTraceKind | "live";
  turns: number;
  steps: number;
  timestamp?: number;
  score: number;
  /** Score before rounding to an integer; component deltas sum to its changes. */
  rawScore: number;
  level: SessionHealthLevel;
  levelKey: SessionHealth["levelKey"];
  recommendSwitch: boolean;
  urgent: boolean;
  components: SessionHealthComponent[];
  reasons: SessionHealthReason[];
  metrics: SessionHealthMetrics;
  totalTokens: number;
  /** Cumulative session cost at this point, in `currency`. */
  cost: number | null;
  currency: SessionCostCurrency | null;
}

export interface SessionHealthHistoryLive {
  health: SessionHealth;
  turns: number;
  steps: number;
  totalTokens: number;
  cost: number | null;
  currency?: SessionCostCurrency | null;
}

export interface SessionHealthHistoryOptions {
  price?: LiveModelPrice | null;
  model?: { provider: string; modelId: string } | null;
  contextWindow?: number | null;
  live?: SessionHealthHistoryLive | null;
}

export interface SessionHealthComponentChange {
  key: SessionHealthComponentKey;
  /** Contribution to the 0–100 score before/after (each component's score over the total weight × 100). */
  before: number;
  after: number;
  delta: number;
  rawBefore: number | null;
  rawAfter: number | null;
}

export interface SessionHealthReasonChange {
  key: SessionHealthReasonKey;
  before: SessionHealthReason["severity"] | null;
  after: SessionHealthReason["severity"] | null;
}

export interface SessionHealthMetricChange {
  key: "cacheHitRate" | "uncachedShare" | "contextPercent" | "costRatio";
  before: number | null;
  after: number | null;
  delta: number | null;
}

export interface SessionHealthPointChange {
  scoreDelta: number;
  rawScoreDelta: number;
  componentChanges: SessionHealthComponentChange[];
  reasonChanges: SessionHealthReasonChange[];
  metricChanges: SessionHealthMetricChange[];
}

const COMPONENT_ORDER: readonly SessionHealthComponentKey[] = ["cache", "uncached", "cost", "context"];
const REASON_ORDER: readonly SessionHealthReasonKey[] = [
  "contextCritical",
  "contextHigh",
  "costAnomaly",
  "unitCostHigh",
  "lowScore",
];
const METRIC_KEYS: readonly SessionHealthMetricChange["key"][] = [
  "cacheHitRate",
  "uncachedShare",
  "contextPercent",
  "costRatio",
];

const finite = (value: unknown): number => (
  typeof value === "number" && Number.isFinite(value) ? value : 0
);
const finiteOrNull = (value: unknown): number | null => (
  typeof value === "number" && Number.isFinite(value) ? value : null
);

function emptyTokens(): SessionCostTokens {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
}

function addTokens(target: SessionCostTokens, usage: SessionHealthTraceUsage): void {
  target.input += finite(usage.input);
  target.output += finite(usage.output);
  target.cacheRead += finite(usage.cacheRead);
  target.cacheWrite += finite(usage.cacheWrite);
  target.total = target.input + target.output + target.cacheRead + target.cacheWrite;
}

function rawScoreOf(health: SessionHealth): number {
  const max = health.components.reduce((sum, component) => sum + component.max, 0);
  if (!(max > 0)) return health.score;
  const score = health.components.reduce((sum, component) => sum + component.score, 0);
  return (score / max) * 100;
}

function componentContribution(point: SessionHealthPoint, key: SessionHealthComponentKey): {
  contribution: number;
  raw: number | null;
} {
  const max = point.components.reduce((sum, component) => sum + component.max, 0);
  const component = point.components.find((item) => item.key === key);
  if (!component || !(max > 0)) return { contribution: 0, raw: null };
  return { contribution: (component.score / max) * 100, raw: component.score };
}

function pointStateKey(point: Pick<SessionHealthPoint, "score" | "components" | "reasons">): string {
  const components = point.components
    .map((component) => `${component.key}:${Math.round(component.score)}/${component.max}`)
    .join(",");
  const reasons = point.reasons
    .map((reason) => `${reason.key}:${reason.severity}`)
    .join(",");
  return `${point.score}|${components}|${reasons}`;
}

function makePoint(
  health: SessionHealth,
  meta: {
    order: number;
    kind: SessionHealthPoint["kind"];
    turns: number;
    steps: number;
    timestamp?: number;
    totalTokens: number;
    cost: number | null;
    currency: SessionCostCurrency | null;
    contextPercent: number | null;
  },
): SessionHealthPoint {
  const metrics = { ...health.metrics };
  if (meta.contextPercent !== null) metrics.contextPercent = meta.contextPercent;
  return {
    order: meta.order,
    kind: meta.kind,
    turns: meta.turns,
    steps: meta.steps,
    ...(typeof meta.timestamp === "number" && Number.isFinite(meta.timestamp) ? { timestamp: meta.timestamp } : {}),
    score: health.score,
    rawScore: rawScoreOf(health),
    level: health.level,
    levelKey: health.levelKey,
    recommendSwitch: health.recommendSwitch,
    urgent: health.urgent,
    components: health.components.map((component) => ({ ...component })),
    reasons: health.reasons.map((reason) => ({ ...reason })),
    metrics,
    totalTokens: meta.totalTokens,
    cost: meta.cost,
    currency: meta.currency,
  };
}

/**
 * Replay the session's recorded usage steps into the health-score history the
 * card chart shows. Only points whose visible state changed (score, component
 * chips or reasons) are kept; the live reading replaces or extends the tail so
 * the chart always ends on the current score.
 */
export function buildSessionHealthHistory(
  trace: readonly SessionHealthTraceStep[] | null | undefined,
  options: SessionHealthHistoryOptions = {},
): SessionHealthPoint[] {
  const points: SessionHealthPoint[] = [];
  const tokens = emptyTokens();
  const timeTokens: SessionCostTimeTokens = { peak: emptyTokens(), offPeak: emptyTokens() };
  const costBreakdown = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let cost = 0;
  let trackedModel = options.model ?? null;
  let contextTokens: number | null = null;
  let turns = 0;
  let steps = 0;
  let previousKey: string | null = null;

  for (const step of trace ?? []) {
    if (step.model) trackedModel = step.model;
    if (step.usage) {
      addTokens(tokens, step.usage);
      addTokens(isOffPeakUsageTime(step.timeMs) ? timeTokens.offPeak : timeTokens.peak, step.usage);
      const usageCost = step.usage.cost;
      const breakdownInput = finite(usageCost?.input);
      const breakdownOutput = finite(usageCost?.output);
      const breakdownCacheRead = finite(usageCost?.cacheRead);
      const breakdownCacheWrite = finite(usageCost?.cacheWrite);
      cost += finite(usageCost?.total);
      costBreakdown.input += breakdownInput;
      costBreakdown.output += breakdownOutput;
      costBreakdown.cacheRead += breakdownCacheRead;
      costBreakdown.cacheWrite += breakdownCacheWrite;
    }
    turns = typeof step.turns === "number" && Number.isFinite(step.turns) ? step.turns : turns;
    steps = typeof step.steps === "number" && Number.isFinite(step.steps) ? step.steps : steps;
    if (step.kind === "compaction") contextTokens = null;
    else if (step.contextTokens !== null && step.contextTokens !== undefined) {
      contextTokens = Number.isFinite(step.contextTokens) ? step.contextTokens : null;
    }
    const contextWindow = finiteOrNull(step.contextWindow) ?? finiteOrNull(options.contextWindow);
    const contextPercent = contextTokens !== null && contextWindow !== null && contextWindow > 0
      ? (contextTokens / contextWindow) * 100
      : null;
    const estimate = estimateSessionCost({
      tokens,
      timeTokens,
      cost,
      costBreakdown,
      model: trackedModel,
      price: options.price ?? null,
    });
    const health = assessSessionHealth({ tokens, estimate, contextPercent });
    if (!health) continue;
    const candidate = makePoint(health, {
      order: points.length,
      kind: step.kind,
      turns,
      steps,
      timestamp: step.timeMs,
      totalTokens: tokens.total ?? 0,
      cost: estimate?.total ?? cost,
      currency: estimate?.currency ?? null,
      contextPercent,
    });
    const key = pointStateKey(candidate);
    if (key === previousKey) continue;
    points.push(candidate);
    previousKey = key;
  }

  const live = options.live;
  if (live?.health) {
    const candidate = makePoint(live.health, {
      order: points.length,
      kind: "live",
      turns: live.turns,
      steps: live.steps,
      totalTokens: live.totalTokens,
      cost: live.cost,
      currency: live.currency ?? null,
      contextPercent: live.health.metrics.contextPercent,
    });
    const last = points[points.length - 1];
    // Same turn/step, or the same visible score/components/reasons: the tail
    // takes the live reading's current steps, cost and metrics instead of
    // keeping an earlier change point (the chart would otherwise end at an old
    // step and its tooltip total would disagree with the usage table).
    if (last && (last.turns === candidate.turns && last.steps === candidate.steps
      || pointStateKey(candidate) === pointStateKey(last))) {
      candidate.order = last.order;
      points[points.length - 1] = candidate;
    } else if (!last || pointStateKey(candidate) !== pointStateKey(last)) {
      candidate.order = points.length;
      points.push(candidate);
    }
  }

  return points;
}

/** The visible differences between two history points, for the detail line under the chart. */
export function describeSessionHealthChange(
  point: SessionHealthPoint,
  previous: SessionHealthPoint | null | undefined,
): SessionHealthPointChange {
  if (!previous) {
    const metricChanges: SessionHealthMetricChange[] = METRIC_KEYS
      .map((key) => ({
        key,
        before: null,
        after: point.metrics[key],
        delta: null,
      }))
      .filter((change) => change.after !== null);
    return {
      scoreDelta: 0,
      rawScoreDelta: 0,
      componentChanges: [],
      reasonChanges: [],
      metricChanges,
    };
  }

  const componentChanges: SessionHealthComponentChange[] = [];
  for (const key of COMPONENT_ORDER) {
    const before = componentContribution(previous, key);
    const after = componentContribution(point, key);
    const existedBefore = before.raw !== null;
    const existsAfter = after.raw !== null;
    const delta = after.contribution - before.contribution;
    if (!existedBefore && !existsAfter) continue;
    if (existedBefore === existsAfter && Math.abs(delta) < 0.05) continue;
    componentChanges.push({
      key,
      before: before.contribution,
      after: after.contribution,
      delta,
      rawBefore: before.raw,
      rawAfter: after.raw,
    });
  }

  const reasonChanges: SessionHealthReasonChange[] = [];
  for (const key of REASON_ORDER) {
    const before = previous.reasons.find((reason) => reason.key === key)?.severity ?? null;
    const after = point.reasons.find((reason) => reason.key === key)?.severity ?? null;
    if (before === after) continue;
    reasonChanges.push({ key, before, after });
  }

  const metricChanges: SessionHealthMetricChange[] = [];
  for (const key of METRIC_KEYS) {
    const before = previous.metrics[key];
    const after = point.metrics[key];
    if (before === after) continue;
    if (before !== null && after !== null && Math.abs(after - before) < 0.005) continue;
    metricChanges.push({
      key,
      before,
      after,
      delta: before !== null && after !== null ? after - before : null,
    });
  }

  return {
    scoreDelta: point.score - previous.score,
    rawScoreDelta: point.rawScore - previous.rawScore,
    componentChanges,
    reasonChanges,
    metricChanges,
  };
}
