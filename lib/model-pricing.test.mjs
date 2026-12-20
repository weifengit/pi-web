import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { flattenModelsDevCatalog } = await jiti.import("./model-catalog.ts");
const { resolveModelCatalogPrice } = await jiti.import("./model-pricing.ts");

const entries = flattenModelsDevCatalog({
  openai: {
    name: "OpenAI",
    models: {
      "gpt-5.4": { id: "gpt-5.4", name: "GPT-5.4", cost: { input: 2.5, output: 15, cache_read: 0.25 } },
    },
  },
  openrouter: {
    name: "OpenRouter",
    api: "https://openrouter.ai/api/v1",
    models: {
      "openai/gpt-5.4": { id: "openai/gpt-5.4", name: "GPT-5.4 via OpenRouter", cost: { input: 2.6, output: 15.5, cache_read: 0.26 } },
    },
  },
  alibaba: {
    name: "Alibaba",
    models: {
      "qwen3.7-max": { id: "qwen3.7-max", name: "Qwen3.7 Max", cost: { input: 2.5, output: 7.5, cache_read: 0.5, cache_write: 3.125 } },
    },
  },
  deepseek: {
    name: "DeepSeek",
    models: {
      "deepseek-v4-flash": { id: "deepseek-v4-flash", name: "DeepSeek V4 Flash", cost: { input: 0.15, output: 0.6, cache_read: 0.003 } },
    },
  },
  reseller: {
    name: "Reseller",
    models: {
      "qwen3.7-max": { id: "qwen3.7-max", name: "Qwen via reseller", cost: { input: 3, output: 9 } },
    },
  },
});

test("resolves a gateway model id to the official provider's latest models.dev price", () => {
  const gpt = resolveModelCatalogPrice(entries, { provider: "commandcode", modelId: "openai/gpt-5.4" }, 1234);
  assert.ok(gpt);
  assert.equal(gpt.providerId, "openai");
  assert.equal(gpt.modelId, "gpt-5.4");
  assert.equal(gpt.currency, "USD");
  assert.equal(gpt.input, 2.5);
  assert.equal(gpt.output, 15);
  assert.equal(gpt.cacheRead, 0.25);
  assert.equal(gpt.cacheWrite, 0);
  assert.equal(gpt.fetchedAt, 1234);
  assert.equal(gpt.matchedProvider, true);

  // An explicit provider of openrouter uses that gateway's price list instead.
  const viaOpenRouter = resolveModelCatalogPrice(entries, { provider: "openrouter", modelId: "openai/gpt-5.4" });
  assert.equal(viaOpenRouter.providerId, "openrouter");
  assert.equal(viaOpenRouter.input, 2.6);
});

test("Qwen and DeepSeek prefixes prefer their official provider entries", () => {
  const qwen = resolveModelCatalogPrice(entries, { provider: "commandcode", modelId: "qwen/qwen3.7-max" });
  assert.equal(qwen.providerId, "alibaba");
  assert.equal(qwen.input, 2.5);
  assert.equal(qwen.cacheWrite, 3.125);

  const dashscope = resolveModelCatalogPrice(entries, { provider: "dashscope", modelId: "qwen3.7-max" });
  assert.equal(dashscope.providerId, "alibaba");
  assert.equal(dashscope.matchedProvider, true);

  const deepseek = resolveModelCatalogPrice(entries, { provider: "commandcode", modelId: "deepseek/deepseek-v4-flash" });
  assert.equal(deepseek.providerId, "deepseek");
  assert.equal(deepseek.input, 0.15);
  assert.equal(deepseek.cacheRead, 0.003);
});

test("unknown, unmatched or unpriced models resolve to null so built-in lists can take over", () => {
  assert.equal(resolveModelCatalogPrice(entries, { provider: "commandcode", modelId: "deepseek/deepseek-v4.1-flash" }), null);
  assert.equal(resolveModelCatalogPrice(entries, { provider: "x", modelId: "missing-model" }), null);
  assert.equal(resolveModelCatalogPrice([], { modelId: "gpt-5.4" }), null);
});

test("a single exact match without a provider hint is still used, marked as not provider-matched", () => {
  const single = flattenModelsDevCatalog({
    only: { name: "Only", models: { "only-model": { id: "only-model", cost: { input: 1, output: 2 } } } },
  });
  const price = resolveModelCatalogPrice(single, { provider: "commandcode", modelId: "only-model" });
  assert.equal(price.providerId, "only");
  assert.equal(price.matchedProvider, false);
  assert.equal(price.input, 1);
  assert.equal(price.cacheRead, 0);
});

test("conflicting gateway prices use the largest agreeing group and then an official provider", () => {
  const catalog = flattenModelsDevCatalog({
    g1: { models: { "m": { cost: { input: 1, output: 2 } } } },
    g2: { models: { "m": { cost: { input: 1, output: 2 } } } },
    g3: { models: { "m": { cost: { input: 3, output: 6 } } } },
  });
  const price = resolveModelCatalogPrice(catalog, { provider: "custom", modelId: "m" });
  assert.equal(price.input, 1);
  assert.equal(price.matchedProvider, false);
});
