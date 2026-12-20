import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  DEEPSEEK_V41_FLASH_OFFICIAL,
  estimateSessionCost,
  formatCostPerMillion,
  formatRatePerMillion,
  formatSessionCost,
  formatSharePercent,
  officialPricingForModel,
} = await jiti.import("./session-cost.ts");

const model = { provider: "commandcode", modelId: "deepseek/deepseek-v4.1-flash" };

test("DeepSeek V4.1 Flash uses the official peak price list and half-price off-peak", () => {
  assert.equal(officialPricingForModel(model), DEEPSEEK_V41_FLASH_OFFICIAL);
  assert.equal(officialPricingForModel({ provider: "x", modelId: "deepseek-v4.1-flash" }), DEEPSEEK_V41_FLASH_OFFICIAL);
  assert.equal(officialPricingForModel({ provider: "x", modelId: "deepseek-v4.1-flash-lite" }), DEEPSEEK_V41_FLASH_OFFICIAL);
  assert.equal(officialPricingForModel({ provider: "x", modelId: "other-model" }), null);
  assert.equal(officialPricingForModel(null), null);

  const estimate = estimateSessionCost({
    model,
    tokens: { input: 4_396_291, output: 350_592, cacheRead: 74_383_360, cacheWrite: 0, total: 79_130_243 },
  });
  assert.ok(estimate);
  assert.equal(estimate.currency, "CNY");
  assert.equal(estimate.source, "official");
  assert.deepEqual(estimate.lines.map((line) => line.key), ["input", "cacheRead", "output", "cacheWrite"]);
  assert.ok(Math.abs(estimate.lines[0].cost - 8.792582) < 1e-9);
  assert.ok(Math.abs(estimate.lines[1].cost - 2.9753344) < 1e-9);
  assert.ok(Math.abs(estimate.lines[2].cost - 2.804736) < 1e-9);
  assert.equal(estimate.lines[3].cost, 0);
  assert.ok(Math.abs(estimate.peakTotal - 14.5726524) < 1e-9);
  assert.ok(Math.abs(estimate.offPeakTotal - 7.2863262) < 1e-9);
  assert.ok(Math.abs(estimate.cacheHitRate - 94.4195) < 1e-3);
  assert.ok(Math.abs(estimate.uncachedShare - 5.5558) < 1e-3);
  assert.ok(Math.abs(estimate.outputShare - 0.4430) < 1e-3);
  assert.ok(Math.abs(estimate.costPerMillion - 0.184160) < 1e-4);
  assert.equal(formatSessionCost(estimate.peakTotal, estimate.currency), "¥14.57");
  assert.equal(formatSessionCost(estimate.offPeakTotal, estimate.currency), "¥7.29");
  assert.equal(formatCostPerMillion(estimate.costPerMillion, estimate.currency), "¥0.184/M");
  assert.equal(formatRatePerMillion(0.04, "CNY"), "¥0.04/M");
  assert.equal(formatRatePerMillion(2, "CNY"), "¥2/M");
  assert.equal(formatSharePercent(estimate.uncachedShare), "5.56%");
});

test("a configured model's itemized usage cost is shown in dollars", () => {
  const estimate = estimateSessionCost({
    model: { provider: "other", modelId: "other-model" },
    tokens: { input: 1_000_000, output: 100_000, cacheRead: 2_000_000, cacheWrite: 0, total: 3_100_000 },
    cost: 0.46,
    costBreakdown: { input: 0.1, output: 0.2, cacheRead: 0.16, cacheWrite: 0 },
  });
  assert.ok(estimate);
  assert.equal(estimate.currency, "USD");
  assert.equal(estimate.source, "usage");
  assert.equal(estimate.peakTotal, 0.46);
  assert.equal(estimate.offPeakTotal, undefined);
  assert.equal(estimate.lines.length, 4);
  assert.equal(estimate.lines[0].cost, 0.1);
  assert.equal(estimate.lines[0].ratePerMillion, 0.1);
  assert.equal(estimate.lines[1].cost, 0.16);
  assert.equal(formatSessionCost(estimate.peakTotal, "USD"), "$0.46");
});

test("a total cost without a breakdown still shows its total, and no cost means no estimate", () => {
  const totalOnly = estimateSessionCost({
    tokens: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, total: 150 },
    cost: 0.004,
  });
  assert.ok(totalOnly);
  assert.deepEqual(totalOnly.lines, []);
  assert.equal(formatSessionCost(totalOnly.peakTotal, "USD"), "<$0.01");

  assert.equal(estimateSessionCost({ tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }), null);
  assert.equal(estimateSessionCost(null), null);
  assert.equal(formatSessionCost(0, "USD"), null);
  assert.equal(formatCostPerMillion(0, "CNY"), null);
  assert.equal(formatSharePercent(null), null);
});

const {
  sessionCostItemDetailLines,
  sessionCostItemValue,
  sessionCostMetricRows,
} = await jiti.import("./session-cost-display.ts");

test("cost display helpers build the item lines, metric rows and tooltips", () => {
  const estimate = estimateSessionCost({
    model,
    tokens: { input: 4_396_291, output: 350_592, cacheRead: 74_383_360, cacheWrite: 0, total: 79_130_243 },
  });
  const labels = {
    "session.uncachedInput": "Uncached input",
    "session.cacheRead": "Cache read",
    "session.output": "Output",
    "session.cacheWrite": "Cache write",
    "session.cost": "Cost",
    "session.costPeak": "Peak cost",
    "session.costOffPeak": "Off-peak cost",
    "session.costPerMillion": "Cost per M tokens",
    "session.uncachedShare": "Uncached input share",
    "session.outputShare": "Output share",
  };
  const t = (key) => labels[key] ?? key;
  assert.equal(sessionCostItemValue(estimate, "input"), "¥8.79");
  assert.equal(sessionCostItemValue(estimate, "cacheRead"), "¥2.98");
  assert.equal(sessionCostItemValue(estimate, "output"), "¥2.80");
  assert.equal(sessionCostItemValue(estimate, "cacheWrite"), null);
  assert.deepEqual(sessionCostItemDetailLines(estimate, t, "en"), [
    "Uncached input: 4,396,291 × ¥2/M = ¥8.79 (60.3%)",
    "Cache read: 74,383,360 × ¥0.04/M = ¥2.98 (20.4%)",
    "Output: 350,592 × ¥8/M = ¥2.80 (19.2%)",
  ]);
  assert.deepEqual(sessionCostMetricRows(estimate, t), [
    ["Peak cost", "¥14.57"],
    ["Off-peak cost", "¥7.29"],
    ["Cost per M tokens", "¥0.184/M"],
    ["Uncached input share", "5.56%"],
    ["Output share", "0.44%"],
  ]);
});


test("a live models.dev price overrides the built-in table and keeps item cost shares", () => {
  const estimate = estimateSessionCost({
    model: { provider: "commandcode", modelId: "openai/gpt-5.4" },
    price: {
      source: "models.dev",
      currency: "USD",
      providerId: "openai",
      providerName: "OpenAI",
      modelId: "gpt-5.4",
      modelName: "GPT-5.4",
      input: 2.5,
      output: 15,
      cacheRead: 0.25,
      cacheWrite: 0,
      fetchedAt: 4567,
    },
    tokens: { input: 1_000_000, output: 100_000, cacheRead: 1_000_000, cacheWrite: 0, total: 2_100_000 },
  });
  assert.ok(estimate);
  assert.equal(estimate.source, "live");
  assert.equal(estimate.currency, "USD");
  assert.equal(estimate.providerName, "OpenAI");
  assert.equal(estimate.modelName, "GPT-5.4");
  assert.equal(estimate.fetchedAt, 4567);
  assert.equal(estimate.offPeakTotal, undefined);
  // 2.5 + 0.25 + 1.5 = 4.25
  assert.ok(Math.abs(estimate.peakTotal - 4.25) < 1e-9);
  assert.ok(Math.abs(estimate.lines[0].costShare - (2.5 / 4.25) * 100) < 1e-9);
  assert.ok(Math.abs(estimate.lines[1].costShare - (0.25 / 4.25) * 100) < 1e-9);
  assert.ok(Math.abs(estimate.lines[2].costShare - (1.5 / 4.25) * 100) < 1e-9);
  assert.equal(formatSharePercent(12.345, 1), "12.3%");
});


test("DeepSeek's official CNY list wins over a gateway's re-listed models.dev quote", () => {
  const tokens = { input: 4_396_291, output: 350_592, cacheRead: 74_383_360, cacheWrite: 0, total: 79_130_243 };
  const gatewayPrice = {
    source: "models.dev",
    currency: "USD",
    providerId: "commandcode",
    providerName: "CommandCode",
    modelId: "deepseek/deepseek-v4.1-flash",
    input: 0.15,
    output: 0.6,
    cacheRead: 0.003,
    cacheWrite: 0,
  };
  const gateway = estimateSessionCost({ model, tokens, price: gatewayPrice });
  assert.equal(gateway.source, "official");
  assert.equal(gateway.currency, "CNY");
  assert.equal(formatSessionCost(gateway.peakTotal, gateway.currency), "¥14.57");

  const officialLive = estimateSessionCost({
    model,
    tokens,
    price: { ...gatewayPrice, providerId: "deepseek", providerName: "DeepSeek" },
  });
  assert.equal(officialLive.source, "live");
  assert.equal(officialLive.currency, "USD");
  assert.equal(officialLive.providerName, "DeepSeek");
});
