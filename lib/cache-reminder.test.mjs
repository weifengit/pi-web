import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const {
  DEFAULT_PROMPT_CACHE_TTL_MS,
  cacheGapResultNotice,
  cacheGapWarningNotice,
  lastAssistantRequestFromMessages,
  promptCacheTtlForModel,
  resolvePromptCacheTtl,
} = await jiti.import("./cache-reminder.ts");

test("prompt-cache TTL comes from the model's promptCache tier, then the API fallback, then 5 minutes estimated", () => {
  assert.deepEqual(resolvePromptCacheTtl({ promptCache: { short: 300, long: 3600 } }, "short"), { ttlMs: 300_000, estimated: false, retention: "short" });
  assert.deepEqual(resolvePromptCacheTtl({ promptCache: { short: 300, long: 3600 } }, "long"), { ttlMs: 3_600_000, estimated: false, retention: "long" });
  assert.deepEqual(resolvePromptCacheTtl({ api: "anthropic-messages" }, "short"), { ttlMs: 300_000, estimated: false, retention: "short" });
  assert.deepEqual(resolvePromptCacheTtl({ api: "anthropic-messages" }, "long"), { ttlMs: 3_600_000, estimated: false, retention: "long" });
  assert.deepEqual(resolvePromptCacheTtl({ api: "openai-completions" }, "short"), { ttlMs: DEFAULT_PROMPT_CACHE_TTL_MS, estimated: true, retention: "short" });
  assert.deepEqual(resolvePromptCacheTtl(undefined, "short"), { ttlMs: 300_000, estimated: true, retention: "short" });
});

test("the warning needs the same model and an idle gap past the TTL", () => {
  const last = { provider: "design", model: "gpt-x", endAt: 1_000_000 };
  const target = { provider: "design", modelId: "gpt-x" };
  assert.equal(cacheGapWarningNotice(last, target, { ttlMs: 300_000, estimated: true }, 1_300_000), undefined);
  assert.deepEqual(cacheGapWarningNotice(last, target, { ttlMs: 300_000, estimated: true }, 1_300_001), {
    kind: "cache_gap_warning",
    idleMs: 300_001,
    ttlMs: 300_000,
    estimated: true,
  });
  assert.equal(cacheGapWarningNotice(last, { provider: "design", modelId: "other" }, { ttlMs: 300_000, estimated: true }, 9_000_000), undefined);
  assert.equal(cacheGapWarningNotice(undefined, target, { ttlMs: 300_000, estimated: true }, 9_000_000), undefined);
});

test("the result notice reports the reported cache read", () => {
  assert.deepEqual(cacheGapResultNotice({ input: 60_000, cacheRead: 0, cacheWrite: 0 }), {
    kind: "cache_gap_result", missed: true, cachedTokens: 0, promptTokens: 60_000,
  });
  assert.deepEqual(cacheGapResultNotice({ input: 100, cacheRead: 60_000, cacheWrite: 0 }), {
    kind: "cache_gap_result", missed: false, cachedTokens: 60_000, promptTokens: 60_100,
  });
  assert.equal(cacheGapResultNotice({ input: 0, cacheRead: 0, cacheWrite: 0 }), undefined);
});

test("finds the last finished assistant request, skipping errors and aborts", () => {
  const messages = [
    { role: "user", content: "a" },
    { role: "assistant", provider: "p", model: "m1", timestamp: 1000, durationMs: 200 },
    { role: "assistant", provider: "p", model: "m2", timestamp: 2000, stopReason: "error" },
    { role: "assistant", provider: "p", model: "m3", timestamp: 3000 },
  ];
  assert.deepEqual(lastAssistantRequestFromMessages(messages), { provider: "p", model: "m3", endAt: 3000 });
  assert.equal(lastAssistantRequestFromMessages([{ role: "user" }]), undefined);
});

test("the model list's resolved TTL is preferred, else the estimated default", () => {
  const target = { provider: "design", modelId: "gpt-x" };
  const list = [{ provider: "design", id: "gpt-x", cacheTtlMs: 1_800_000, cacheTtlEstimated: false }];
  assert.deepEqual(promptCacheTtlForModel(target, list), { ttlMs: 1_800_000, estimated: false, retention: "short" });
  assert.deepEqual(promptCacheTtlForModel(target, []), { ttlMs: 300_000, estimated: true, retention: "short" });
});
