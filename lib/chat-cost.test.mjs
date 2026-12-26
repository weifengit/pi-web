import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { summarizeChatCosts } = await jiti.import("./chat-cost.ts");
const { collectChatCosts } = await jiti.import("./chat-costs.ts");

function fixture(t, entries, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-chat-cost-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "session.jsonl");
  writeFileSync(path, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  return { id: "session", path, cwd: dir, created: "2026-01-01", modified: "2026-01-01", firstMessage: "first", messageCount: entries.length, ...overrides };
}

test("summarizeChatCosts adds cost shares, token shares and per-million cost per currency", () => {
  const summary = summarizeChatCosts([
    {
      sessionId: "a",
      title: "A",
      models: [{ provider: "commandcode", modelId: "deepseek/deepseek-v4.1-flash" }],
      turns: 9,
      tokens: { input: 4_396_291, output: 350_592, cacheRead: 74_383_360, cacheWrite: 0, total: 79_130_243 },
      reportedCost: 0,
      cost: [{
        currency: "CNY",
        total: 14.5726524,
        peak: 10,
        offPeak: 4.5726524,
        items: [
          { key: "input", tokens: 4_396_291, cost: 8.792582 },
          { key: "cacheRead", tokens: 74_383_360, cost: 2.9753344 },
          { key: "output", tokens: 350_592, cost: 2.804736 },
          { key: "cacheWrite", tokens: 0, cost: 0 },
        ],
      }],
    },
  ]);
  assert.equal(summary.sessionCount, 1);
  assert.equal(summary.turns, 9);
  assert.deepEqual(summary.tokens, { input: 4_396_291, output: 350_592, cacheRead: 74_383_360, cacheWrite: 0, total: 79_130_243 });
  assert.ok(Math.abs(summary.cacheHitRate - 94.4195) < 1e-3);
  assert.ok(Math.abs(summary.uncachedShare - 5.5558) < 1e-3);
  assert.ok(Math.abs(summary.outputShare - 0.4431) < 1e-3);
  const cny = summary.currencies[0];
  assert.equal(cny.currency, "CNY");
  assert.ok(Math.abs(cny.total - 14.5726524) < 1e-9);
  assert.ok(Math.abs(cny.peak - 10) < 1e-9);
  assert.ok(Math.abs(cny.offPeak - 4.5726524) < 1e-9);
  assert.ok(Math.abs(cny.costPerMillion - 0.18416) < 1e-4);
  assert.ok(Math.abs(cny.items[0].share - 60.335) < 0.01);
  assert.ok(Math.abs(cny.items[1].share - 20.417) < 0.01);
  assert.ok(Math.abs(cny.items[2].share - 19.248) < 0.01);
});

test("summarizeChatCosts keeps currencies apart and drops off-peak if a model lacks it", () => {
  const summary = summarizeChatCosts([
    { sessionId: "a", title: "A", models: [], turns: 1, tokens: { input: 100, output: 0, cacheRead: 0, cacheWrite: 0, total: 100 }, reportedCost: 0, cost: [{ currency: "USD", total: 1, items: [{ key: "input", tokens: 100, cost: 1 }] }] },
    { sessionId: "b", title: "B", models: [], turns: 1, tokens: { input: 200, output: 0, cacheRead: 0, cacheWrite: 0, total: 200 }, reportedCost: 0, cost: [
      { currency: "USD", total: 2, peak: 1.5, offPeak: 0.5, items: [{ key: "input", tokens: 200, cost: 2 }] },
      { currency: "CNY", total: 3, items: [] },
    ] },
  ]);
  assert.deepEqual(summary.currencies.map((item) => item.currency), ["CNY", "USD"]);
  assert.equal(summary.currencies[0].total, 3);
  assert.equal(summary.currencies[1].total, 3);
  assert.equal(summary.currencies[1].peak, undefined);
  assert.equal(summary.currencies[1].offPeak, undefined);
  assert.equal(summary.currencies[1].costPerMillion, 3 / 300 * 1_000_000);
});

test("collectChatCosts prices per session with live models.dev rates and DeepSeek's official CNY list", async (t) => {
  const originalFetch = globalThis.fetch;
  const previousCache = globalThis.__piWebModelsDevCatalogCache;
  globalThis.__piWebModelsDevCatalogCache = undefined;
  globalThis.fetch = async () => Response.json({
    openai: { name: "OpenAI", models: { "gpt-5.4": { id: "gpt-5.4", name: "GPT-5.4", cost: { input: 2.5, output: 15, cache_read: 0.25 } } } },
  });
  t.after(() => {
    globalThis.fetch = originalFetch;
    globalThis.__piWebModelsDevCatalogCache = previousCache;
  });

  // Monday 2026-01-05, Beijing 10:01: peak hours (2026-01-01 was a public holiday).
  const deepseek = fixture(t, [
    { type: "model_change", id: "m1", timestamp: "2026-01-05T01:00:00.000Z", provider: "commandcode", modelId: "deepseek/deepseek-v4.1-flash" },
    { type: "message", id: "u1", timestamp: "2026-01-05T02:00:00.000Z", message: { role: "user", content: "hi" } },
    { type: "message", id: "a1", timestamp: "2026-01-05T02:01:00.000Z", message: { role: "assistant", provider: "commandcode", model: "deepseek/deepseek-v4.1-flash", content: [{ type: "text", text: "ok" }], usage: { input: 4_396_291, output: 350_592, cacheRead: 74_383_360, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } },
  ], { id: "deepseek", modified: "2026-01-15" });
  const gpt = fixture(t, [
    { type: "model_change", id: "m1", timestamp: "2026-01-05T01:00:00.000Z", provider: "commandcode", modelId: "openai/gpt-5.4" },
    { type: "message", id: "u1", timestamp: "2026-01-05T02:00:00.000Z", message: { role: "user", content: "hi" } },
    { type: "message", id: "a1", timestamp: "2026-01-05T02:01:00.000Z", message: { role: "assistant", provider: "commandcode", model: "openai/gpt-5.4", content: [{ type: "text", text: "ok" }], usage: { input: 1_000_000, output: 100_000, cacheRead: 1_000_000, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } },
  ], { id: "gpt", modified: "2026-01-14" });

  const result = await collectChatCosts([deepseek, gpt], { filters: { since: "", until: "", turns: 30 } });
  assert.equal(result.sessions.length, 2);
  assert.equal(result.stale, false);
  assert.equal(typeof result.fetchedAt, "number");
  const ds = result.sessions.find((session) => session.sessionId === "deepseek");
  assert.equal(ds.cost.length, 1);
  assert.equal(ds.cost[0].currency, "CNY");
  assert.ok(Math.abs(ds.cost[0].total - 14.5726524) < 1e-9);
  assert.ok(Math.abs(ds.cost[0].peak - 14.5726524) < 1e-9);
  assert.ok(Math.abs(ds.cost[0].offPeak) < 1e-9);
  assert.equal(ds.cost[0].items.find((item) => item.key === "input").cost, 8.792582);
  const openai = result.sessions.find((session) => session.sessionId === "gpt");
  assert.equal(openai.cost[0].currency, "USD");
  assert.ok(Math.abs(openai.cost[0].total - 4.25) < 1e-9);
  assert.equal(openai.cost[0].peak, undefined);
  assert.equal(openai.cost[0].offPeak, undefined);
  assert.equal(openai.cost[0].items.find((item) => item.key === "cacheRead").cost, 0.25);

  const summary = summarizeChatCosts(result.sessions);
  assert.equal(summary.sessionCount, 2);
  assert.equal(summary.turns, 2);
});


test("collectChatCosts prices each usage at its own timestamp's peak or off-peak rate", async (t) => {
  const originalFetch = globalThis.fetch;
  const previousCache = globalThis.__piWebModelsDevCatalogCache;
  globalThis.__piWebModelsDevCatalogCache = undefined;
  globalThis.fetch = async () => Response.json({});
  t.after(() => {
    globalThis.fetch = originalFetch;
    globalThis.__piWebModelsDevCatalogCache = previousCache;
  });
  const usage = {
    input: 1_000_000, output: 100_000, cacheRead: 1_000_000, cacheWrite: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
  const session = fixture(t, [
    { type: "model_change", id: "m1", timestamp: "2026-01-05T01:00:00.000Z", provider: "commandcode", modelId: "deepseek/deepseek-v4.1-flash" },
    { type: "message", id: "u1", timestamp: "2026-01-05T02:00:00.000Z", message: { role: "user", content: "hi" } },
    // Monday Beijing 10:01, peak.
    { type: "message", id: "a1", timestamp: "2026-01-05T02:01:00.000Z", message: { role: "assistant", provider: "commandcode", model: "deepseek/deepseek-v4.1-flash", content: [{ type: "text", text: "ok" }], usage } },
    // Monday Beijing 12:45 lunch break, off-peak (half price).
    { type: "message", id: "a2", timestamp: "2026-01-05T04:45:00.000Z", message: { role: "assistant", provider: "commandcode", model: "deepseek/deepseek-v4.1-flash", content: [{ type: "text", text: "ok" }], usage } },
  ]);
  const result = await collectChatCosts([session], { filters: { since: "", until: "", turns: 30 } });
  const group = result.sessions[0].cost[0];
  assert.equal(group.currency, "CNY");
  // peak: 2 + 0.04 + 0.8 = 2.84; off-peak: half of that = 1.42.
  assert.ok(Math.abs(group.peak - 2.84) < 1e-9);
  assert.ok(Math.abs(group.offPeak - 1.42) < 1e-9);
  assert.ok(Math.abs(group.total - 4.26) < 1e-9);
  const items = Object.fromEntries(group.items.map((item) => [item.key, item.cost]));
  assert.ok(Math.abs(items.input - 3) < 1e-9);
  assert.ok(Math.abs(items.cacheRead - 0.06) < 1e-9);
  assert.ok(Math.abs(items.output - 1.2) < 1e-9);
});
