import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { assessSessionHealth } = await jiti.import("./session-health.ts");
const { estimateSessionCost } = await jiti.import("./session-cost.ts");

const deepseek = { provider: "commandcode", modelId: "deepseek/deepseek-v4.1-flash" };

function healthFor(tokens, contextPercent, model = deepseek, price = null) {
  const estimate = estimateSessionCost({ tokens, model, price });
  return assessSessionHealth({ tokens, estimate, contextPercent });
}

test("a highly cached, low-context session scores healthy and does not suggest switching", () => {
  const health = healthFor(
    { input: 891_370, output: 200_171, cacheRead: 50_618_624, cacheWrite: 0, total: 51_710_165 },
    51,
  );
  assert.ok(health);
  assert.equal(health.level, "good");
  assert.ok(health.score >= 85, `score ${health.score}`);
  assert.equal(health.recommendSwitch, false);
  assert.deepEqual(health.reasons, []);
  assert.ok(health.metrics.cacheHitRate > 98);
  assert.ok(health.metrics.costRatio > 0.6);
  assert.deepEqual(health.components.map((c) => c.key), ["cache", "uncached", "cost", "context"]);
});

test("the 79.13M / 94% / 5.56% example scores poorly and flags a switch", () => {
  const tokens = { input: 4_396_291, output: 350_592, cacheRead: 74_383_360, cacheWrite: 0, total: 79_130_243 };
  const health = healthFor(tokens, 59);
  assert.ok(health);
  assert.ok(health.score < 70, `score ${health.score}`);
  assert.equal(health.level, "poor");
  assert.equal(health.recommendSwitch, true);
  const keys = health.reasons.map((reason) => reason.key);
  assert.ok(keys.includes("costAnomaly"));
  assert.ok(keys.includes("unitCostHigh"));
  assert.ok(keys.includes("lowScore"));
  assert.equal(health.urgent, false);
  const cache = health.components.find((c) => c.key === "cache");
  assert.ok(cache && cache.score < 30);
  const uncached = health.components.find((c) => c.key === "uncached");
  assert.equal(uncached.score, 0);
});

test("context at 70–80% warns and 80%+ is urgent", () => {
  const tokens = { input: 10, output: 90, cacheRead: 900, cacheWrite: 0, total: 1000 };
  const high = healthFor(tokens, 75);
  assert.ok(high);
  assert.ok(high.reasons.some((r) => r.key === "contextHigh"));
  assert.equal(high.recommendSwitch, true);
  assert.equal(high.urgent, false);
  const critical = healthFor(tokens, 85);
  assert.ok(critical);
  assert.ok(critical.reasons.some((r) => r.key === "contextCritical" && r.severity === "danger"));
  assert.equal(critical.recommendSwitch, true);
  assert.equal(critical.urgent, true);
});

test("without cached tokens the cache/cost components are skipped, not scored as zero", () => {
  const tokens = { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0, total: 1100 };
  const health = healthFor(tokens, 20);
  assert.ok(health);
  assert.deepEqual(health.components.map((c) => c.key), ["context"]);
  assert.equal(health.score, 100);
  assert.equal(health.recommendSwitch, false);
});

test("empty or missing usage has no score", () => {
  assert.equal(assessSessionHealth(null), null);
  assert.equal(assessSessionHealth({ tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }), null);
});


test("a newly started session is warming up and is not told to switch", () => {
  const tokens = { input: 4_396_291, output: 350_592, cacheRead: 74_383_360, cacheWrite: 0, total: 79_130_243 };
  const estimate = estimateSessionCost({ tokens, model: deepseek, price: null });
  for (const turns of [0, 1, 2]) {
    const health = assessSessionHealth({ tokens, estimate, contextPercent: 20, turns });
    assert.ok(health);
    assert.equal(health.warmingUp, true);
    assert.equal(health.recommendSwitch, false);
    assert.equal(health.urgent, false);
    assert.equal(health.level, "good");
    assert.deepEqual(health.reasons, []);
    assert.deepEqual(health.components.map((c) => c.key), ["context"]);
  }
  // From the third turn on, the cost / cache checks apply.
  const mature = assessSessionHealth({ tokens, estimate, contextPercent: 20, turns: 3 });
  assert.ok(mature);
  assert.equal(mature.warmingUp, false);
  assert.equal(mature.recommendSwitch, true);
});
