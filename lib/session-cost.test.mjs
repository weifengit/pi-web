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
  isOffPeakUsageTime,
  officialPricingForModel,
} = await jiti.import("./session-cost.ts");

const model = { provider: "commandcode", modelId: "deepseek/deepseek-v4.1-flash" };

test("DeepSeek V4.1 Flash uses the official peak price list and half-price off-peak", () => {
  assert.equal(officialPricingForModel(model), DEEPSEEK_V41_FLASH_OFFICIAL);
  assert.equal(officialPricingForModel({ provider: "x", modelId: "deepseek-v4.1-flash" }), DEEPSEEK_V41_FLASH_OFFICIAL);
  assert.equal(officialPricingForModel({ provider: "x", modelId: "deepseek-v4.1-flash-lite" }), DEEPSEEK_V41_FLASH_OFFICIAL);
  assert.equal(officialPricingForModel({ provider: "x", modelId: "other-model" }), null);
  assert.equal(officialPricingForModel(null), null);

  const tokens = { input: 4_396_291, output: 350_592, cacheRead: 74_383_360, cacheWrite: 0, total: 79_130_243 };
  const unclassified = estimateSessionCost({ model, tokens });
  assert.ok(unclassified);
  assert.equal(unclassified.currency, "CNY");
  assert.equal(unclassified.source, "official");
  assert.deepEqual(unclassified.lines.map((line) => line.key), ["input", "cacheRead", "output", "cacheWrite"]);
  assert.ok(Math.abs(unclassified.lines[0].cost - 8.792582) < 1e-9);
  assert.ok(Math.abs(unclassified.lines[1].cost - 2.9753344) < 1e-9);
  assert.ok(Math.abs(unclassified.lines[2].cost - 2.804736) < 1e-9);
  assert.equal(unclassified.lines[3].cost, 0);
  // Without timestamps every token is priced at peak; no off-peak split is invented.
  assert.ok(Math.abs(unclassified.total - 14.5726524) < 1e-9);
  assert.equal(unclassified.peakCost, undefined);
  assert.equal(unclassified.offPeakCost, undefined);
  assert.ok(Math.abs(unclassified.cacheHitRate - 94.4195) < 1e-3);
  assert.ok(Math.abs(unclassified.uncachedShare - 5.5558) < 1e-3);
  assert.ok(Math.abs(unclassified.outputShare - 0.4430) < 1e-3);
  assert.ok(Math.abs(unclassified.costPerMillion - 0.184160) < 1e-4);
  assert.equal(formatSessionCost(unclassified.total, unclassified.currency), "¥14.57");
  assert.equal(formatCostPerMillion(unclassified.costPerMillion, unclassified.currency), "¥0.184/M");
  assert.equal(formatRatePerMillion(0.04, "CNY"), "¥0.04/M");
  assert.equal(formatRatePerMillion(2, "CNY"), "¥2/M");
  assert.equal(formatSharePercent(unclassified.uncachedShare), "5.56%");
});

test("DeepSeek peak hours are Beijing Mon-Fri 09:00–12:00 and 14:00–18:00, excluding weekends and Chinese public holidays", () => {
  const beijing = (y, m, d, h, min) => Date.UTC(y, m - 1, d, h - 8, min);
  // Monday 2026-01-05, a regular working day.
  assert.equal(isOffPeakUsageTime(beijing(2026, 1, 5, 8, 59)), true);
  assert.equal(isOffPeakUsageTime(beijing(2026, 1, 5, 9, 0)), false);
  assert.equal(isOffPeakUsageTime(beijing(2026, 1, 5, 11, 59)), false);
  assert.equal(isOffPeakUsageTime(beijing(2026, 1, 5, 12, 0)), true);
  assert.equal(isOffPeakUsageTime(beijing(2026, 1, 5, 13, 59)), true);
  assert.equal(isOffPeakUsageTime(beijing(2026, 1, 5, 14, 0)), false);
  assert.equal(isOffPeakUsageTime(beijing(2026, 1, 5, 17, 59)), false);
  assert.equal(isOffPeakUsageTime(beijing(2026, 1, 5, 18, 0)), true);
  // Same boundaries in UTC: Beijing 09:00 = 01:00 UTC, 12:00 = 04:00, 14:00 = 06:00, 18:00 = 10:00.
  assert.equal(isOffPeakUsageTime(Date.UTC(2026, 0, 5, 0, 59)), true);
  assert.equal(isOffPeakUsageTime(Date.UTC(2026, 0, 5, 1, 0)), false);
  assert.equal(isOffPeakUsageTime(Date.UTC(2026, 0, 5, 4, 0)), true);
  assert.equal(isOffPeakUsageTime(Date.UTC(2026, 0, 5, 6, 0)), false);
  assert.equal(isOffPeakUsageTime(Date.UTC(2026, 0, 5, 10, 0)), true);
  // Weekends are always off-peak, including the 2026-01-04 Sunday make-up workday.
  assert.equal(isOffPeakUsageTime(beijing(2026, 1, 3, 10, 0)), true);
  assert.equal(isOffPeakUsageTime(beijing(2026, 1, 4, 10, 0)), true);
  // A weekday 调休 holiday and statutory holidays are off-peak all day.
  assert.equal(isOffPeakUsageTime(beijing(2026, 1, 2, 10, 0)), true); // New Year 调休 rest day
  assert.equal(isOffPeakUsageTime(beijing(2026, 2, 20, 10, 0)), true); // Spring Festival
  assert.equal(isOffPeakUsageTime(beijing(2026, 10, 1, 10, 0)), true); // National Day
  assert.equal(isOffPeakUsageTime(undefined), false);
});

test("each timestamp pays its own peak or off-peak rate, splitting the real total", () => {
  const half = { input: 1_000_000, output: 100_000, cacheRead: 10_000_000, cacheWrite: 0 };
  const tokens = {
    input: 2_000_000, output: 200_000, cacheRead: 20_000_000, cacheWrite: 0, total: 22_200_000,
  };
  const estimate = estimateSessionCost({
    model,
    tokens,
    timeTokens: {
      peak: { ...half, total: 11_100_000 },
      offPeak: { ...half, total: 11_100_000 },
    },
  });
  assert.ok(estimate);
  assert.ok(Math.abs(estimate.peakCost - 3.2) < 1e-9);
  assert.ok(Math.abs(estimate.offPeakCost - 1.6) < 1e-9);
  assert.ok(Math.abs(estimate.total - 4.8) < 1e-9);
  const byKey = Object.fromEntries(estimate.lines.map((line) => [line.key, line]));
  assert.ok(Math.abs(byKey.input.cost - 3) < 1e-9);
  assert.ok(Math.abs(byKey.input.ratePerMillion - 1.5) < 1e-9);
  assert.ok(Math.abs(byKey.cacheRead.cost - 0.6) < 1e-9);
  assert.ok(Math.abs(byKey.cacheRead.ratePerMillion - 0.03) < 1e-9);
  assert.ok(Math.abs(byKey.output.cost - 1.2) < 1e-9);
  assert.ok(Math.abs(byKey.output.ratePerMillion - 6) < 1e-9);
  assert.ok(Math.abs(byKey.input.costShare - (3 / 4.8) * 100) < 1e-9);
  assert.ok(Math.abs(estimate.costPerMillion - (4.8 / 22_200_000) * 1_000_000) < 1e-9);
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
  assert.equal(estimate.total, 0.46);
  assert.equal(estimate.peakCost, undefined);
  assert.equal(estimate.offPeakCost, undefined);
  assert.equal(estimate.lines.length, 4);
  assert.equal(estimate.lines[0].cost, 0.1);
  assert.equal(estimate.lines[0].ratePerMillion, 0.1);
  assert.equal(estimate.lines[1].cost, 0.16);
  assert.equal(formatSessionCost(estimate.total, "USD"), "$0.46");
});

test("a total cost without a breakdown still shows its total, and no cost means no estimate", () => {
  const totalOnly = estimateSessionCost({
    tokens: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, total: 150 },
    cost: 0.004,
  });
  assert.ok(totalOnly);
  assert.deepEqual(totalOnly.lines, []);
  assert.equal(formatSessionCost(totalOnly.total, "USD"), "<$0.01");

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
    "session.totalCost": "Total cost",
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
    ["Cost per M tokens", "¥0.184/M"],
    ["Uncached input share", "5.56%"],
    ["Output share", "0.44%"],
  ]);
  const mixed = estimateSessionCost({
    model,
    tokens: { input: 2_000_000, output: 200_000, cacheRead: 20_000_000, cacheWrite: 0, total: 22_200_000 },
    timeTokens: {
      peak: { input: 1_000_000, output: 100_000, cacheRead: 10_000_000, cacheWrite: 0, total: 11_100_000 },
      offPeak: { input: 1_000_000, output: 100_000, cacheRead: 10_000_000, cacheWrite: 0, total: 11_100_000 },
    },
  });
  assert.deepEqual(sessionCostMetricRows(mixed, t).slice(0, 3), [
    ["Total cost", "¥4.80"],
    ["Peak cost", "¥3.20"],
    ["Off-peak cost", "¥1.60"],
  ]);
  const peakOnly = estimateSessionCost({
    model,
    tokens: { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0, total: 1_000_000 },
    timeTokens: {
      peak: { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0, total: 1_000_000 },
      offPeak: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  });
  assert.deepEqual(sessionCostMetricRows(peakOnly, t).slice(0, 3), [
    ["Total cost", "¥2.00"],
    ["Peak cost", "¥2.00"],
    ["Off-peak cost", "¥0.00"],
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
  assert.equal(estimate.offPeakCost, undefined);
  // 2.5 + 0.25 + 1.5 = 4.25
  assert.ok(Math.abs(estimate.total - 4.25) < 1e-9);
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
  assert.equal(formatSessionCost(gateway.total, gateway.currency), "¥14.57");

  const officialLive = estimateSessionCost({
    model,
    tokens,
    price: { ...gatewayPrice, providerId: "deepseek", providerName: "DeepSeek" },
  });
  assert.equal(officialLive.source, "live");
  assert.equal(officialLive.currency, "USD");
  assert.equal(officialLive.providerName, "DeepSeek");
});

test("a live official DeepSeek quote still splits peak and off-peak by usage timestamp", () => {
  const half = { input: 1_000_000, output: 100_000, cacheRead: 10_000_000, cacheWrite: 0, total: 11_100_000 };
  const estimate = estimateSessionCost({
    model,
    price: {
      source: "models.dev",
      currency: "USD",
      providerId: "deepseek",
      providerName: "DeepSeek",
      modelId: "deepseek-v4.1-flash",
      input: 2,
      output: 8,
      cacheRead: 0.04,
      cacheWrite: 0,
    },
    tokens: {
      input: 2_000_000, output: 200_000, cacheRead: 20_000_000, cacheWrite: 0, total: 22_200_000,
    },
    timeTokens: { peak: half, offPeak: half },
  });
  assert.ok(estimate);
  assert.equal(estimate.source, "live");
  assert.equal(estimate.currency, "USD");
  assert.equal(estimate.offPeakFactor, 0.5);
  // Peak bill: 2 + 0.4 + 0.8 = 3.2; off-peak is half of it, and the total is their sum.
  assert.ok(Math.abs(estimate.peakCost - 3.2) < 1e-9);
  assert.ok(Math.abs(estimate.offPeakCost - 1.6) < 1e-9);
  assert.ok(Math.abs(estimate.total - 4.8) < 1e-9);
});

const { buildUsageMatrix } = await jiti.import("./session-cost-display.ts");

test("the unified usage matrix keeps categories aligned and columns summing exactly", () => {
  const content = { user: 100, assistant: 200, toolResult: 300, compaction: 0, other: 0 };
  const breakdown = {
    piPrompt: 40, piTools: 60, piAgents: null, piSkills: null, projectAgents: null, projectSkills: null,
    conversation: 600, total: 700, shares: {},
  };
  const matrix = buildUsageMatrix({
    tokens: { input: 1000, cacheRead: 5000, output: 600, cacheWrite: 0, total: 6600 },
    breakdown,
    contentTokens: content,
    contentCounts: { user: 2, assistant: 3, toolResult: 2, compaction: 0, other: 0 },
    requests: 4,
    systemRequests: 4,
    conversationRequests: 4,
    cacheReadRequests: 3,
    rolePrompt: {
      tokens: content,
      requests: { user: 4, assistant: 3, toolResult: 3, compaction: 0, other: 0 },
    },
    requestProfile: [
      {
        input: 300, cacheRead: 0, output: 200,
        activeRoles: { user: 100, assistant: 0, toolResult: 0, compaction: 0, other: 0 },
        newRoles: { user: 100, assistant: 0, toolResult: 0, compaction: 0, other: 0 },
        hasSystem: true,
        outputTypes: { thinking: 100, text: 50, toolCall: 50, other: 0 },
      },
      {
        input: 600, cacheRead: 2000, output: 200,
        activeRoles: { user: 100, assistant: 200, toolResult: 200, compaction: 0, other: 0 },
        newRoles: { user: 0, assistant: 200, toolResult: 200, compaction: 0, other: 0 },
        hasSystem: true,
        outputTypes: { thinking: 50, text: 100, toolCall: 50, other: 0 },
      },
      {
        input: 100, cacheRead: 1500, output: 100,
        activeRoles: { user: 100, assistant: 200, toolResult: 300, compaction: 0, other: 0 },
        newRoles: { user: 0, assistant: 0, toolResult: 100, compaction: 0, other: 0 },
        hasSystem: true,
        outputTypes: { thinking: 0, text: 100, toolCall: 0, other: 0 },
      },
      {
        input: 0, cacheRead: 1500, output: 100,
        activeRoles: { user: 100, assistant: 200, toolResult: 300, compaction: 0, other: 0 },
        newRoles: { user: 0, assistant: 0, toolResult: 0, compaction: 0, other: 0 },
        hasSystem: true,
        outputTypes: { thinking: 100, text: 0, toolCall: 0, other: 0 },
      },
    ],
  });
  const row = (key) => matrix.rows.find((item) => item.key === key);
  assert.equal(matrix.totals.context, 700);
  assert.equal(matrix.totals.input, 1000);
  assert.equal(matrix.totals.cacheRead, 5000);
  assert.equal(matrix.totals.output, 600);
  for (const column of ["input", "cacheRead", "output"]) {
    const sum = matrix.rows.reduce((total, item) => total + item.cells[column].tokens, 0);
    assert.equal(sum, matrix.totals[column], column);
  }
  const contextSum = matrix.rows.reduce((total, item) => total + item.cells.context.tokens, 0);
  assert.equal(contextSum, 700);
  assert.equal(row("piPrompt").cells.context.tokens, 40);
  assert.equal(row("piPrompt").cells.context.times, 4);
  assert.equal(row("piPrompt").cells.input.tokens, 60); // first-request static portion, scaled to the billed input
  assert.equal(row("piPrompt").cells.input.times, 1);
  assert.equal(row("userMessages").cells.context.tokens, 100);
  assert.equal(row("outputThinking").cells.output.tokens + row("outputText").cells.output.tokens
    + row("outputToolCalls").cells.output.tokens + row("outputOther").cells.output.tokens, 600);
  assert.equal(row("outputThinking").cells.output.tokens, 250);
  assert.equal(row("outputText").cells.output.tokens, 250);
  assert.equal(row("outputToolCalls").cells.output.tokens, 100);
  assert.equal(row("outputThinking").indent, true);
  // Grid dots for output sub-rows only; input rows stay full categories.
  assert.equal(row("outputOther").indent, true);
});
