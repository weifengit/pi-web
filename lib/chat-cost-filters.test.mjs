import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  CHAT_COST_FILTERS_STORAGE_KEY,
  chatCostRange,
  defaultChatCostFilters,
  normalizeChatCostFilters,
} = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./chat-cost-filters.ts");

const now = new Date(2026, 11, 19, 12, 0, 0); // 2026-12-19 local

test("cost preset ranges resolve to inclusive local calendar days", () => {
  assert.equal(CHAT_COST_FILTERS_STORAGE_KEY, "pi-web-chat-cost-filters");
  assert.equal(defaultChatCostFilters().preset, "last30");
  assert.deepEqual(chatCostRange({ preset: "today", since: "", until: "" }, now), { since: "2026-12-19", until: "2026-12-19" });
  assert.deepEqual(chatCostRange({ preset: "yesterday", since: "", until: "" }, now), { since: "2026-12-18", until: "2026-12-18" });
  assert.deepEqual(chatCostRange({ preset: "last7", since: "", until: "" }, now), { since: "2026-12-13", until: "2026-12-19" });
  assert.deepEqual(chatCostRange({ preset: "last30", since: "", until: "" }, now), { since: "2026-11-20", until: "2026-12-19" });
  assert.deepEqual(chatCostRange({ preset: "thisMonth", since: "", until: "" }, now), { since: "2026-12-01", until: "2026-12-19" });
  assert.deepEqual(chatCostRange({ preset: "lastMonth", since: "", until: "" }, now), { since: "2026-11-01", until: "2026-11-30" });
  assert.deepEqual(chatCostRange({ preset: "custom", since: "2026-12-10", until: "2026-12-01" }, now), { since: "2026-12-01", until: "2026-12-10" });
  assert.deepEqual(chatCostRange({ preset: "custom", since: "", until: "" }, now), { since: "", until: "" });
});

test("cost filters normalize bad stored values to the default last-30-day window", () => {
  assert.deepEqual(normalizeChatCostFilters(null), { preset: "last30", since: "", until: "" });
  assert.deepEqual(normalizeChatCostFilters({ preset: "bogus", since: "x", until: "y" }), { preset: "last30", since: "", until: "" });
  assert.deepEqual(normalizeChatCostFilters({ preset: "custom", since: "2026-12-05", until: "2026-12-01" }), { preset: "custom", since: "2026-12-01", until: "2026-12-05" });
  assert.deepEqual(normalizeChatCostFilters({ preset: "today", since: "2026-12-05", until: "2026-12-01" }), { preset: "today", since: "", until: "" });
});
