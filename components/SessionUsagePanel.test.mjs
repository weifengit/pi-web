import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { SessionUsagePanel } = await jiti.import("./SessionUsagePanel.tsx");
const { buildContextBreakdown } = await jiti.import("@/lib/context-breakdown");

const h = React.createElement;

function stats(tokens, model = { provider: "commandcode", modelId: "deepseek/deepseek-v4.1-flash" }) {
  return {
    sessionId: "s1",
    userMessages: 3,
    assistantMessages: 3,
    toolCalls: 2,
    toolResults: 2,
    totalMessages: 6,
    tokens,
    cost: 0,
    costBreakdown: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    model,
  };
}

const context = (percent) => ({ percent, contextWindow: 1_000_000, tokens: 1_000_000 });

test("the usage panel shows a clear bill table with unit prices, costs and cost shares", () => {
  const usage = stats({ input: 891_370, output: 200_171, cacheRead: 50_618_624, cacheWrite: 0, total: 51_710_165 });
  const html = renderToStaticMarkup(h(I18nProvider, null, h(SessionUsagePanel, {
    stats: usage,
    context: context(51.1),
    onRefreshPrice: () => {},
  })));
  assert.match(html, /Tokens &amp; cost/);
  assert.match(html, /DeepSeek official peak price; off-peak is half price/);
  for (const header of ["Item", "Tokens", "Token share", "Unit price", "Cost", "Cost share"]) {
    assert.ok(html.includes(`>${header}<`), header);
  }
  assert.match(html, /891,370/);
  assert.match(html, /50,618,624/);
  assert.match(html, /200,171/);
  assert.match(html, /¥2\/M/);
  assert.match(html, /¥0\.04\/M/);
  assert.match(html, /¥8\/M/);
  assert.match(html, /¥1\.78/);
  assert.match(html, /¥2\.02/);
  assert.match(html, /¥1\.60/);
  assert.match(html, /¥5\.41/);
  assert.match(html, /33\.0%/);
  assert.match(html, /37\.4%/);
  assert.match(html, /29\.6%/);
  assert.match(html, /Session health/);
  assert.match(html, /Healthy/);
  assert.doesNotMatch(html, /Switch recommended/);
  assert.match(html, /<span class="session-usage-metric-label">Peak cost<\/span><b>¥5\.41<\/b>/);
  assert.equal(html.match(/class="session-usage-metric is-/g)?.length, 6);
  assert.match(html, /<div class="session-usage-metric is-total is-primary"><span class="session-usage-metric-label">Total cost<\/span><b>¥5\.41<\/b><span class="session-usage-metric-strip"/);
  assert.match(html, /<div class="session-usage-metric is-cache-hit is-success is-level-5"><span class="session-usage-metric-label">Avg cache hit rate<\/span><b>98\.3%<\/b><span class="session-usage-metric-meter"/);
  assert.match(html, /<div class="session-usage-metric is-billed-tokens"><span class="session-usage-metric-label">Billed tokens<\/span><b>51,710,165<\/b><span class="session-usage-metric-strip"/);
  const labels = [...html.matchAll(/class="session-usage-metric-label">([^<]+)</g)].map((match) => match[1]);
  assert.deepEqual(labels, ["Total cost", "Peak cost", "Cost per M tokens", "Billed tokens", "Context", "Avg cache hit rate"], "cost cards lead, then usage, then cache");
  assert.match(html, /class="session-usage-metric-meter"/);
  assert.match(html, /class="session-usage-metric-strip"/);
  assert.match(html, /class="session-usage-metric-strip"[^>]*><i class="is-accent"/);
  assert.match(html, /class="session-usage-metric-strip"[^>]*><i class="is-accent"[^>]*><\/i><i class="is-success"/);
  assert.match(html, /class="session-usage-metric-glyph"/);
  assert.doesNotMatch(html, /<span class="session-usage-metric-label">Uncached input share/);
  assert.doesNotMatch(html, /<span class="session-usage-metric-label">Output share/);
  assert.doesNotMatch(html, /session-usage-rate-row/);
  assert.match(html, /51\.1% \/ 1\.0M/);
  assert.match(html, /session-usage-table/);
});

test("the 79.13M / 94% example gets a switch-recommended flag and clear reasons", () => {
  const usage = stats({ input: 4_396_291, output: 350_592, cacheRead: 74_383_360, cacheWrite: 0, total: 79_130_243 });
  const html = renderToStaticMarkup(h(I18nProvider, null, h(SessionUsagePanel, {
    stats: usage,
    context: context(59),
  })));
  assert.match(html, /Switch recommended/);
  assert.match(html, /Needs attention/);
  assert.match(html, /Cache hit rate below 95% with uncached input over 5%/);
  assert.match(html, /Unit token cost is high/);
  assert.match(html, /¥14\.57/);
  assert.match(html, /¥0\.184\/M/);
});

test("a live models.dev price names its provider and prices in USD", () => {
  const usage = stats(
    { input: 1_000_000, output: 100_000, cacheRead: 1_000_000, cacheWrite: 0, total: 2_100_000 },
    { provider: "commandcode", modelId: "openai/gpt-5.4" },
  );
  const html = renderToStaticMarkup(h(I18nProvider, null, h(SessionUsagePanel, {
    stats: usage,
    context: context(30),
    livePrice: {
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
      fetchedAt: Date.now(),
    },
  })));
  assert.match(html, /Live price: models\.dev \(OpenAI\) · updated/);
  assert.match(html, /\$2\.5\/M/);
  assert.match(html, /\$15\/M/);
  assert.match(html, /\$4\.25/);
  assert.match(html, /58\.8%/);
});

test("hideHeader drops the title, price source, health pill and refresh for the composer popover", () => {
  const usage = stats({ input: 891_370, output: 200_171, cacheRead: 50_618_624, cacheWrite: 0, total: 51_710_165 });
  const html = renderToStaticMarkup(h(I18nProvider, null, h(SessionUsagePanel, {
    stats: usage,
    context: context(51.1),
    onRefreshPrice: () => {},
    hideHeader: true,
  })));
  assert.doesNotMatch(html, /session-usage-head|session-usage-title|session-usage-source|session-health-pill|session-usage-refresh/);
  assert.doesNotMatch(html, /DeepSeek official peak price/);
  // The remaining content stays: health card, unified matrix and metrics.
  assert.match(html, /Session health/);
  assert.match(html, /session-usage-table/);
  assert.match(html, /session-usage-item-toggle/);
  assert.match(html, /Uncached input/);
  assert.match(html, /Cache Read/);
  assert.match(html, /Output/);
  assert.match(html, /Avg cache hit rate/);
});

test("the usage panel shows session overview metrics and the context composition breakdown", () => {
  const usage = {
    ...stats({ input: 891_370, output: 200_171, cacheRead: 50_618_624, cacheWrite: 0, total: 51_710_165 }),
    totalActiveMs: 90_000,
    maxOutputSpeed: 21.5,
    averageOutputSpeed: 12.4,
  };
  const breakdown = buildContextBreakdown({
    contextTokens: 100_000,
    contextWindow: 1_000_000,
    systemPrompt: "x".repeat(4000),
    tools: [
      { name: "read", description: "y".repeat(40), active: true, parameters: { type: "object" } },
      { name: "off", description: "not sent", active: false, parameters: {} },
    ],
  });
  const html = renderToStaticMarkup(h(I18nProvider, null, h(SessionUsagePanel, {
    stats: usage,
    context: context(51.1),
    contextBreakdown: breakdown,
  })));
  assert.match(html, /Session overview/);
  assert.match(html, /Turns/);
  assert.match(html, /3 turns/);
  assert.match(html, /Steps/);
  assert.match(html, /3 steps/);
  assert.match(html, /Tool Calls/);
  assert.match(html, /2 calls/);
  assert.match(html, /Duration/);
  assert.match(html, /1m 30s/);
  assert.match(html, /Max output speed/);
  assert.match(html, /Average output speed/);
  assert.match(html, /21\.5 tok\/s/);
  assert.match(html, /12\.4 tok\/s/);
  assert.match(html, /Context composition/);
  assert.match(html, /session-usage-table/);
  assert.match(html, /session-usage-item-toggle/);
  assert.match(html, /100,000/);
});

test("the bill rows fold out the full category breakdown on demand", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("./SessionUsagePanel.tsx", import.meta.url), "utf8");
  assert.match(source, /buildUsageMatrix/);
  assert.match(source, /session-usage-item-toggle/);
  assert.match(source, /aria-expanded=\{expanded\}/);
  assert.match(source, /session-usage-detail/);
  // The whole row toggles; the label button only stops the click from toggling twice.
  assert.match(source, /className="session-usage-row is-expandable"[\s\S]*?onClick=\{\(\) => toggleExpanded\("context"\)\}/);
  assert.match(source, /className=\{`session-usage-row\$\{expandable \? " is-expandable" : ""\}`\}[\s\S]*?onClick=\{expandable \? \(\) => toggleExpanded\(row\.key\)/);
  assert.match(source, /onClick=\{\(event\) => \{\s*event\.stopPropagation\(\);/);
  assert.match(source, /stats\.requestProfile/);
  assert.match(source, /expandedLines/);
  const usage = {
    ...stats({ input: 1_000, output: 100, cacheRead: 10_000, cacheWrite: 0, total: 11_100 }),
    userMessages: 3,
    assistantMessages: 3,
    contentTokens: { user: 100, assistant: 200, toolResult: 300, compaction: 0, other: 0 },
    requestProfile: [
      { input: 1_000, cacheRead: 10_000, output: 100, activeRoles: { user: 100, assistant: 200, toolResult: 300, compaction: 0, other: 0 }, newRoles: { user: 100, assistant: 0, toolResult: 0, compaction: 0, other: 0 }, hasSystem: true, outputTypes: { thinking: 20, text: 50, toolCall: 30, other: 0 } },
    ],
  };
  const html = renderToStaticMarkup(h(I18nProvider, null, h(SessionUsagePanel, {
    stats: usage,
    context: context(30),
    contextBreakdown: buildContextBreakdown({
      contextTokens: 1_000,
      contextWindow: 1_000_000,
      systemPrompt: "x".repeat(400),
      tools: [{ name: "read", description: "y".repeat(40), active: true, parameters: { type: "object" } }],
    }),
  })));
  assert.match(html, /aria-expanded="false"/);
  assert.doesNotMatch(html, /session-usage-detail-rows/);
  assert.match(html, /session-usage-item-toggle/);
  assert.match(html, /Context composition/);
  assert.match(source, /detailRows\("context"\)/);
  assert.match(source, /row\.key\.startsWith\("output"\)/); // output sub-categories feed the folded output breakdown
});

test("the exclusive-expand switch allows multiple rows open when turned off", () => {
  const source = readFileSync(new URL("./SessionUsagePanel.tsx", import.meta.url), "utf8");
  // Default is exclusive; turning it on again keeps only the last open row.
  assert.match(source, /const \[exclusiveExpand, setExclusiveExpand\] = useState\(true\);/);
  assert.match(source, /if \(exclusiveExpand\) next\.clear\(\);/);
  assert.match(source, /if \(current\.size <= 1\) return current;/);
  assert.match(source, /const last = \[\.\.\.current\]\.at\(-1\);/);
  assert.match(source, /window\.localStorage\.setItem\(USAGE_EXPAND_EXCLUSIVE_KEY, String\(checked\)\)/);
  assert.match(source, /window\.localStorage\.getItem\(USAGE_EXPAND_EXCLUSIVE_KEY\)/);
  const html = renderToStaticMarkup(h(I18nProvider, null, h(SessionUsagePanel, {
    stats: stats({ input: 1_000, output: 100, cacheRead: 10_000, cacheWrite: 0, total: 11_100 }),
    context: context(30),
  })));
  assert.match(html, /session-usage-table-tools/);
  assert.match(html, /class="config-switch is-small"/);
  assert.match(html, /role="switch"/);
  assert.match(html, /aria-checked="true"/);
  assert.match(html, /One open at a time/);
});

test("real peak / off-peak split comes from each usage's timestamp and total is their sum", () => {
  const usage = {
    ...stats({ input: 2_000_000, output: 200_000, cacheRead: 20_000_000, cacheWrite: 0, total: 22_200_000 }),
    timeTokens: {
      peak: { input: 1_000_000, output: 100_000, cacheRead: 10_000_000, cacheWrite: 0, total: 11_100_000 },
      offPeak: { input: 1_000_000, output: 100_000, cacheRead: 10_000_000, cacheWrite: 0, total: 11_100_000 },
    },
  };
  const html = renderToStaticMarkup(h(I18nProvider, null, h(SessionUsagePanel, {
    stats: usage,
    context: context(30),
  })));
  assert.match(html, /<span class="session-usage-metric-label">Peak \/ off-peak cost<\/span><b><span class="session-usage-peak">¥3\.20<\/span><span class="session-usage-split"> \/ <\/span><span class="session-usage-offpeak">¥1\.60<\/span><\/b>/);
  assert.match(html, /<span class="session-usage-metric-label">Total cost<\/span><b>¥4\.80<\/b>/);
  assert.doesNotMatch(html, /<span class="session-usage-metric-label">Peak cost<\/span>|<span class="session-usage-metric-label">Off-peak cost<\/span>/);
  assert.equal(html.match(/class="session-usage-metric is-/g)?.length, 6, "combined card keeps the 3x2 grid");
  const labels = [...html.matchAll(/class="session-usage-metric-label">([^<]+)</g)].map((match) => match[1]);
  assert.deepEqual(labels, ["Total cost", "Peak / off-peak cost", "Cost per M tokens", "Billed tokens", "Context", "Avg cache hit rate"]);
  assert.match(html, /¥1\.5\/M/);
  assert.match(html, /¥0\.03\/M/);
  assert.match(html, /¥6\/M/);
});

test("a session with only off-peak usage still shows Peak cost as ¥0.00 beside Off-peak and Total", () => {
  const usage = {
    ...stats({ input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0, total: 1_000_000 }),
    timeTokens: {
      peak: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      offPeak: { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0, total: 1_000_000 },
    },
  };
  const html = renderToStaticMarkup(h(I18nProvider, null, h(SessionUsagePanel, {
    stats: usage,
    context: context(30),
  })));
  assert.match(html, /<span class="session-usage-metric-label">Total cost<\/span><b>¥1\.00<\/b>/);
  assert.match(html, /<span class="session-usage-metric-label">Peak \/ off-peak cost<\/span><b><span class="session-usage-peak">¥0\.00<\/span><span class="session-usage-split"> \/ <\/span><span class="session-usage-offpeak">¥1\.00<\/span><\/b>/);
});

test("context occupancy and cache hit rate step through their bands", () => {
  const renderMetric = (contextPercent, cachePercent) => renderToStaticMarkup(h(I18nProvider, null, h(SessionUsagePanel, {
    stats: stats({ input: (100 - cachePercent) * 1000, output: 0, cacheRead: cachePercent * 1000, cacheWrite: 0, total: 100_000 }),
    context: context(contextPercent),
  })));
  const contextCases = [
    [10, "is-context is-accent is-level-0"],
    [35, "is-context is-accent is-level-1"],
    [55, "is-context is-accent is-level-2"],
    [65, "is-context is-accent is-level-3"],
    [72, "is-context is-accent is-level-4"],
    [80, "is-context is-warning is-level-5"],
    [95, "is-context is-danger is-level-6"],
  ];
  for (const [percent, classes] of contextCases) {
    assert.ok(renderMetric(percent, 80).includes(`class="session-usage-metric ${classes}"`), `context ${percent}% -> ${classes}`);
  }
  const cacheCases = [
    [50, "is-cache-hit is-warning is-level-0"],
    [75, "is-cache-hit is-success is-level-1"],
    [92, "is-cache-hit is-success is-level-2"],
    [96, "is-cache-hit is-success is-level-3"],
    [97.5, "is-cache-hit is-success is-level-4"],
    [98.5, "is-cache-hit is-success is-level-5"],
    [99.2, "is-cache-hit is-success is-level-6"],
  ];
  for (const [percent, classes] of cacheCases) {
    assert.ok(renderMetric(40, percent).includes(`class="session-usage-metric ${classes}"`), `cache ${percent}% -> ${classes}`);
  }
  const gauges = renderMetric(72, 97.5);
  assert.ok(gauges.includes('<i style="clip-path:inset(0 28% 0 0)"></i>'));
  assert.ok(gauges.includes('<i style="clip-path:inset(0 25% 0 0)"></i>'), "cache hit meter starts at 90%: 97.5 maps to 75% of the bar");
  for (const tick of [30, 50, 60, 70, 75, 90]) {
    assert.ok(gauges.includes(`<em style="left:${tick}%"></em>`), `context tick at ${tick}%`);
  }
  // Cache ticks sit on the 90–100 scale: 95→50, 97→70, 98→80, 99→90.
  for (const tick of [50, 70, 80, 90]) {
    assert.ok(gauges.includes(`<em style="left:${tick}%"></em>`), `cache tick at ${tick}%`);
  }
  assert.ok(!gauges.includes("session-usage-metric-meter-scale"), "no floor/ceiling captions take card height");
  const low = renderMetric(40, 50);
  assert.ok(low.includes('<i style="clip-path:inset(0 100% 0 0)"></i>'), "below 90% sits at the cache-hit meter's origin");
});

test("a fresh session is scored from its first turn, including cache and unit cost", () => {
  const usage = {
    ...stats({ input: 4_396_291, output: 350_592, cacheRead: 74_383_360, cacheWrite: 0, total: 79_130_243 }),
    userMessages: 1,
  };
  const html = renderToStaticMarkup(h(I18nProvider, null, h(SessionUsagePanel, {
    stats: usage,
    context: context(20),
  })));
  assert.match(html, /Session health/);
  assert.match(html, /session-health-component"><span>Cache efficiency<\/span>/);
  assert.match(html, /session-health-component"><span>Unit cost<\/span>/);
  assert.match(html, /session-health-component"><span>Uncached input<\/span>/);
  assert.match(html, /session-health-component"><span>Context pressure<\/span>/);
  assert.match(html, /Switch recommended/);
  assert.match(html, /Cache hit rate below 95% with uncached input over 5%/);
  assert.doesNotMatch(html, /The session just started/);
});

test("health history chart records change points from the session trace", () => {
  const usage = {
    ...stats({ input: 100_500, output: 50_500, cacheRead: 800_000, cacheWrite: 0, total: 951_000 }),
    userMessages: 3,
    assistantMessages: 2,
  };
  const stepModel = { provider: "commandcode", modelId: "deepseek/deepseek-v4.1-flash" };
  usage.healthTrace = [
    { kind: "user", turns: 1, steps: 0, model: null, contextTokens: null },
    {
      kind: "assistant",
      turns: 1,
      steps: 1,
      timeMs: Date.parse("2026-10-01T00:02:00.000Z"),
      model: stepModel,
      contextTokens: 600_000,
      usage: {
        input: 500,
        output: 500,
        cacheRead: 100_000,
        cacheWrite: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    },
    { kind: "user", turns: 3, steps: 1, model: stepModel, contextTokens: 600_000 },
    {
      kind: "assistant",
      turns: 3,
      steps: 2,
      timeMs: Date.parse("2026-10-01T00:04:00.000Z"),
      model: stepModel,
      contextTokens: 850_000,
      usage: {
        input: 100_000,
        output: 50_000,
        cacheRead: 700_000,
        cacheWrite: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    },
  ];
  const html = renderToStaticMarkup(h(I18nProvider, null, h(SessionUsagePanel, {
    stats: usage,
    context: context(85),
  })));
  assert.match(html, /Health change/);
  assert.match(html, /session-health-history-line/);
  assert.equal(html.match(/class="session-health-history-point/g)?.length, 2);
  assert.match(html, /Turn 3 · Step 2/);
  assert.match(html, /Context is over 80%/);
  assert.match(html, /Unit cost ratio/);
});
