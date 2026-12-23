import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { computeSessionTotalActiveMs, computeSessionTimingStats, computeLiveSessionTotalActiveMs } = await jiti.import("./session-timing.ts");

const base = Date.parse("2026-01-01T00:00:00.000Z");
const timestamp = (ms) => new Date(base + ms).toISOString();
let nextId = 0;

function entry(type, ms, extra = {}) {
  return {
    type,
    id: String(++nextId),
    parentId: null,
    timestamp: timestamp(ms),
    ...extra,
  };
}
function message(role, ms, extra = {}) {
  return entry("message", ms, { ...extra, message: { role, content: [] } });
}

test("empty or single-entry session yields zero", () => {
  assert.equal(computeSessionTotalActiveMs([]), 0);
  assert.equal(computeSessionTotalActiveMs([message("user", 1000)]), 0);
});

test("counts active gaps within a turn", () => {
  const entries = [
    message("user", 1000),
    message("assistant", 4000),
    message("toolResult", 7000),
    message("assistant", 9000),
  ];
  assert.equal(computeSessionTotalActiveMs(entries), 8000);
});

test("drops human idle before the next user message", () => {
  const entries = [
    message("user", 0),
    message("assistant", 3000),
    message("user", 20000),
    message("assistant", 23000),
  ];
  assert.equal(computeSessionTotalActiveMs(entries), 6000);
});

test("keeps compacted history and compaction time in append order", () => {
  const entries = [
    message("user", 0),
    message("assistant", 3000),
    message("user", 20000),
    message("assistant", 25000),
    entry("compaction", 27000),
    message("assistant", 30000),
  ];
  assert.equal(computeSessionTotalActiveMs(entries), 13000);
});

test("counts work appended on every branch exactly once", () => {
  const root = message("user", 0);
  const shared = message("assistant", 2000, { parentId: root.id });
  const branchAUser = message("user", 10000, { parentId: shared.id });
  const branchAResult = message("assistant", 13000, { parentId: branchAUser.id });
  const branchBUser = message("user", 20000, { parentId: shared.id });
  const branchBResult = message("assistant", 24000, { parentId: branchBUser.id });
  const entries = [root, shared, branchAUser, branchAResult, branchBUser, branchBResult];
  assert.equal(computeSessionTotalActiveMs(entries), 9000);
});

test("treats user-initiated bash as a boundary", () => {
  const entries = [
    message("user", 0),
    message("assistant", 2000),
    message("bashExecution", 100000),
    message("user", 110000),
    message("assistant", 113000),
  ];
  assert.equal(computeSessionTotalActiveMs(entries), 5000);
});

test("ignores metadata without breaking the active interval", () => {
  const entries = [
    message("user", 0),
    entry("model_change", 1000),
    message("assistant", 4000),
  ];
  assert.equal(computeSessionTotalActiveMs(entries), 4000);
});

test("counts branch summaries and custom messages", () => {
  const entries = [
    message("user", 0),
    entry("branch_summary", 2000),
    entry("custom_message", 3000),
    message("assistant", 5000),
  ];
  assert.equal(computeSessionTotalActiveMs(entries), 5000);
});

test("skips invalid timestamps and ignores negative gaps", () => {
  const invalid = { ...message("assistant", 2000), timestamp: "invalid" };
  const entries = [message("user", 5000), invalid, message("assistant", 3000)];
  assert.equal(computeSessionTotalActiveMs(entries), 0);
});

test("a live session's active time is reused until it gains an entry", () => {
  const entries = [message("user", 0), message("assistant", 3000)];
  const manager = { getEntries: () => entries };

  assert.equal(computeLiveSessionTotalActiveMs(manager), 3000);

  // Unchanged entries come from the cache, not another scan.
  entries[1].timestamp = timestamp(9_000_000);
  assert.equal(computeLiveSessionTotalActiveMs(manager), 3000);

  // A new entry recomputes, picking up what the array now holds.
  entries.push(message("assistant", 10_000_000));
  assert.equal(computeLiveSessionTotalActiveMs(manager), 10_000_000);
});

test("system prompt messages (large idle gaps) stay out of the active time", () => {
  const entries = [
    message("user", 0),
    message("assistant", 3000),
    message("system", 3 * 86_400_000),
    message("user", 3 * 86_400_000 + 1000),
    message("assistant", 3 * 86_400_000 + 5000),
  ];
  const stats = computeSessionTimingStats(entries);
  assert.equal(stats.totalActiveMs, 7000);
});

test("output speed reports the fastest turn and the average over turn active time", () => {
  const withOutput = (role, ms, output) => ({
    ...message(role, ms),
    message: { role, content: [], usage: { output } },
  });
  const entries = [
    message("user", 0),
    withOutput("assistant", 2000, 1000),
    message("user", 100000),
    withOutput("assistant", 104000, 500),
    withOutput("assistant", 105000, 500),
  ];
  const stats = computeSessionTimingStats(entries);
  assert.equal(stats.totalActiveMs, 7000);
  assert.ok(Math.abs(stats.maxOutputSpeed - 500) < 1e-9); // turn 1: 1000 / 2s
  assert.ok(Math.abs(stats.averageOutputSpeed - 2000 / 7) < 1e-9); // 2000 / 7s
  assert.equal(computeSessionTotalActiveMs(entries), 7000);
});

test("reply output speed uses the streaming estimate over each reply's generation time", () => {
  const reply = (ms, durationMs, text, output) => ({
    ...message("assistant", ms),
    message: { role: "assistant", content: [{ type: "text", text }], durationMs, usage: { output } },
  });
  const entries = [
    message("user", 0),
    reply(1000, 2000, "一".repeat(10), 10), // 10 tokens / 2s = 5 t/s
    message("user", 100000),
    reply(101000, 1000, "二".repeat(6), 6), // 6 tokens / 1s = 6 t/s
  ];
  const stats = computeSessionTimingStats(entries);
  assert.ok(Math.abs(stats.maxOutputSpeed - 6) < 1e-9);
  assert.ok(Math.abs(stats.averageOutputSpeed - (5 * 10 + 6 * 6) / 16) < 1e-9); // token-weighted reply rates
  assert.equal(stats.totalActiveMs, 2000);
});
