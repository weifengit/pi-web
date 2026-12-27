import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { computeSessionHealthTrace } = await jiti.import("./session-health-trace.ts");
const {
  buildSessionHealthHistory,
  describeSessionHealthChange,
} = await jiti.import("./session-health-history.ts");
const { computeSessionStats } = await jiti.import("./session-stats.ts");
const { assessSessionHealth } = await jiti.import("./session-health.ts");
const { estimateSessionCost } = await jiti.import("./session-cost.ts");

const START = Date.parse("2026-10-01T00:00:00.000Z");
const DEEPSEEK = { provider: "deepseek", modelId: "deepseek/deepseek-v4.1-flash" };
const WINDOW = 1_000_000;

function at(seconds) {
  return new Date(START + seconds * 1000).toISOString();
}

function usage(input, output, cacheRead) {
  return {
    input,
    output,
    cacheRead,
    cacheWrite: 0,
    totalTokens: input + output + cacheRead,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function exchange(id, parentId, second, tokens) {
  return [
    {
      type: "message",
      id: `${id}-u`,
      parentId,
      timestamp: at(second),
      message: { role: "user", content: "go", timestamp: START + second * 1000 },
    },
    {
      type: "message",
      id: `${id}-a`,
      parentId: `${id}-u`,
      timestamp: at(second + 10),
      message: {
        role: "assistant",
        content: [{ type: "text", text: "ok" }],
        provider: DEEPSEEK.provider,
        model: DEEPSEEK.modelId,
        stopReason: "stop",
        usage: tokens,
        timestamp: START + (second + 10) * 1000,
      },
    },
  ];
}

function conversation() {
  // Four turns; context crosses 70% then 80%.
  const turns = [
    usage(5_000, 20_000, 500_000),
    usage(5_000, 20_000, 575_000),
    usage(5_000, 20_000, 725_000),
    usage(5_000, 20_000, 825_000),
  ];
  const entries = [];
  let parentId = null;
  turns.forEach((tokens, index) => {
    const pair = exchange(`t${index + 1}`, parentId, index * 60, tokens);
    entries.push(...pair);
    parentId = pair[1].id;
  });
  return entries;
}

test("the trace records each input-changing entry and matches the stats totals", () => {
  const entries = conversation();
  const trace = computeSessionHealthTrace(entries);
  assert.deepEqual(trace.map((step) => step.kind), [
    "user", "assistant", "user", "assistant", "user", "assistant", "user", "assistant",
  ]);
  const firstAssistant = trace[1];
  assert.equal(firstAssistant.turns, 1);
  assert.equal(firstAssistant.steps, 1);
  assert.equal(firstAssistant.model.provider, "deepseek");
  assert.equal(firstAssistant.contextTokens, 525_000);
  const last = trace.at(-1);
  const stats = computeSessionStats(entries);
  assert.equal(last.turns, stats.userMessages);
  assert.equal(last.steps, stats.assistantMessages);
  const summed = trace.reduce((total, step) => total + (step.usage?.input ?? 0), 0);
  assert.equal(summed, stats.tokens.input);
  const cost = trace.reduce((total, step) => total + (step.usage?.cost?.total ?? 0), 0);
  assert.equal(cost, stats.cost);
});

test("health history keeps visible change points and explains component and reason deltas", () => {
  const entries = conversation();
  const trace = computeSessionHealthTrace(entries);
  const points = buildSessionHealthHistory(trace, { model: DEEPSEEK, contextWindow: WINDOW });
  assert.ok(points.length >= 3, `expected several change points, got ${points.length}`);
  assert.equal(points[0].turns, 1);
  assert.equal(points[0].steps, 1);
  assert.deepEqual(points[0].components.map((component) => component.key), ["cache", "uncached", "cost", "context"]);
  for (let index = 1; index < points.length; index += 1) {
    assert.ok(points[index].order > points[index - 1].order);
    assert.ok(points[index].turns >= points[index - 1].turns);
    assert.ok(points[index].steps >= points[index - 1].steps);
  }
  const stats = computeSessionStats(entries);
  assert.equal(points.at(-1).totalTokens, stats.tokens.total);
  assert.equal(points.at(-1).currency, "CNY");
  assert.ok(points.at(-1).cost > 0, "each point carries the cumulative cost");
  assert.ok(points.at(-1).metrics.contextPercent > 80, "last point sees critical context");
  assert.ok(points.at(-1).reasons.some((reason) => reason.key === "contextCritical"));
  assert.ok(points.at(-1).score < points[0].score, "the score drops as context fills");

  const highPointIndex = points.findIndex((point) => point.reasons.some((reason) => reason.key === "contextHigh"));
  assert.notEqual(highPointIndex, -1);
  const highChange = describeSessionHealthChange(points[highPointIndex], points[highPointIndex - 1]);
  assert.ok(highChange.reasonChanges.some((change) => change.key === "contextHigh" && change.after === "warning"));

  const criticalPointIndex = points.findIndex((point) => point.reasons.some((reason) => reason.key === "contextCritical"));
  const criticalChange = describeSessionHealthChange(points[criticalPointIndex], points[criticalPointIndex - 1]);
  assert.ok(criticalChange.reasonChanges.some((change) => (
    change.key === "contextCritical" || change.key === "contextHigh"
  )));

  for (let index = 1; index < points.length; index += 1) {
    const change = describeSessionHealthChange(points[index], points[index - 1]);
    const summed = change.componentChanges.reduce((sum, item) => sum + item.delta, 0);
    assert.ok(
      Math.abs(summed - change.rawScoreDelta) < 1e-6,
      `component contributions must add up to the raw score delta at point ${index}`,
    );
  }
});

test("the live reading replaces or extends the tail so the chart ends on the current score", () => {
  const trace = computeSessionHealthTrace(conversation());
  const base = buildSessionHealthHistory(trace, { model: DEEPSEEK, contextWindow: WINDOW });
  const finalPoint = base.at(-1);
  const tokens = {
    input: 300_000, output: 80_000, cacheRead: 3_000_000, cacheWrite: 0, total: 3_380_000,
  };
  const estimate = estimateSessionCost({ tokens, model: DEEPSEEK });
  const health = assessSessionHealth({
    tokens, estimate, contextPercent: 92,
  });
  assert.ok(health);
  const live = buildSessionHealthHistory(trace, {
    model: DEEPSEEK,
    contextWindow: WINDOW,
    live: {
      health,
      turns: 5,
      steps: finalPoint.steps + 1,
      totalTokens: tokens.total,
      cost: estimate.total,
      currency: estimate.currency,
    },
  });
  const last = live.at(-1);
  assert.equal(last.kind, "live");
  assert.equal(last.score, health.score);
  assert.equal(last.turns, 5);
  assert.equal(last.metrics.contextPercent, 92);
  assert.equal(last.order, base.length);

  // Same turn/step as the trace tail: the live point replaces it instead of duplicating.
  const replaced = buildSessionHealthHistory(trace, {
    model: DEEPSEEK,
    contextWindow: WINDOW,
    live: {
      health,
      turns: finalPoint.turns,
      steps: finalPoint.steps,
      totalTokens: tokens.total,
      cost: estimate.total,
      currency: estimate.currency,
    },
  });
  assert.equal(replaced.length, base.length);
  assert.equal(replaced.at(-1).kind, "live");
  assert.equal(replaced.at(-1).score, health.score);

  // The live progress advanced (more steps, more cost, same visible
  // score/components/reasons): the chart tail must show today's totals, not
  // the step where the score last changed.
  const baseLast = base.at(-1);
  const sameVisibleHealth = {
    score: baseLast.score,
    level: baseLast.level,
    levelKey: baseLast.levelKey,
    recommendSwitch: baseLast.recommendSwitch,
    urgent: baseLast.urgent,
    components: baseLast.components,
    reasons: baseLast.reasons,
    metrics: { ...baseLast.metrics, contextPercent: 39.9 },
  };
  const advancedCost = 2.14;
  const advanced = buildSessionHealthHistory(trace, {
    model: DEEPSEEK,
    contextWindow: WINDOW,
    live: {
      health: sameVisibleHealth,
      turns: baseLast.turns,
      steps: baseLast.steps + 94,
      totalTokens: tokens.total,
      cost: advancedCost,
      currency: "CNY",
    },
  });
  const advancedTail = advanced.at(-1);
  assert.equal(advancedTail.kind, "live");
  assert.equal(advancedTail.steps, baseLast.steps + 94);
  assert.equal(advancedTail.cost, advancedCost);
  assert.equal(advancedTail.metrics.contextPercent, 39.9);
  assert.equal(advancedTail.order, baseLast.order);
  assert.equal(advanced.length, base.length, "unchanged visible score keeps one tail point");
});

test("compaction clears the recorded context until a post-compaction reply", () => {
  const entries = conversation();
  const lastId = entries.at(-1).id;
  entries.push({
    type: "compaction",
    id: "compact-1",
    parentId: lastId,
    timestamp: at(300),
    summary: "summary",
    firstKeptEntryId: "compact-1",
    tokensBefore: 900_000,
  });
  const trace = computeSessionHealthTrace(entries);
  const compaction = trace.find((step) => step.kind === "compaction");
  assert.ok(compaction);
  assert.equal(compaction.contextTokens, null);
  const points = buildSessionHealthHistory(trace, { model: DEEPSEEK, contextWindow: WINDOW });
  const last = points.at(-1);
  assert.equal(last.kind, "compaction");
  assert.equal(last.metrics.contextPercent, null);
  assert.ok(!last.components.some((component) => component.key === "context"));
});

test("an empty trace builds no points", () => {
  assert.deepEqual(buildSessionHealthHistory([], {}), []);
  assert.deepEqual(buildSessionHealthHistory(null, {}), []);
});
