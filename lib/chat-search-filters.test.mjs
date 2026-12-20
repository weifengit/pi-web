import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  chatSearchRange,
  chatSearchTerms,
  daysAgo,
  defaultChatSearchFilters,
  normalizeChatSearchFilters,
} = await jiti.import("./chat-search-filters.ts");
const { countMatchSpans, findMatchSpans, highlightSegments } = await jiti.import("./chat-search-match.ts");

test("the default filter window is the last 14 days and the latest 30 turns", () => {
  const filters = defaultChatSearchFilters();
  assert.deepEqual(filters, { mode: "days", days: 14, since: "", until: "", turns: 30 });
  const now = new Date(2026, 4, 20, 12, 0, 0);
  assert.deepEqual(chatSearchRange(filters, now), { since: "2026-05-07", until: "2026-05-20", turns: 30 });
});

test("relative windows follow today while custom ranges stay fixed", () => {
  const now = new Date(2026, 4, 20, 12, 0, 0);
  assert.deepEqual(
    chatSearchRange({ mode: "days", days: 7, since: "", until: "", turns: 0 }, now),
    { since: "2026-05-14", until: "2026-05-20", turns: 0 },
  );
  assert.deepEqual(
    chatSearchRange({ mode: "all", days: 14, since: "", until: "", turns: 0 }, now),
    { since: "", until: "", turns: 0 },
  );
  assert.deepEqual(
    chatSearchRange({ mode: "custom", days: 14, since: "2026-04-02", until: "2026-04-01", turns: 5 }, now),
    { since: "2026-04-01", until: "2026-04-02", turns: 5 },
  );
});

test("normalizes stored filters and empty turn counts mean unlimited", () => {
  assert.deepEqual(normalizeChatSearchFilters(null), defaultChatSearchFilters());
  assert.deepEqual(normalizeChatSearchFilters({ mode: "days", days: 7, turns: 0 }), {
    mode: "days", days: 7, since: "", until: "", turns: 0,
  });
  assert.deepEqual(normalizeChatSearchFilters({ mode: "custom", since: "2026-02-02", until: "2026-02-01", turns: "12" }), {
    mode: "custom", days: 14, since: "2026-02-01", until: "2026-02-02", turns: 12,
  });
  assert.equal(normalizeChatSearchFilters({ turns: -3 }).turns, 0);
  assert.equal(normalizeChatSearchFilters({ turns: 99999 }).turns, 5000);
});

test("daysAgo counts local calendar days", () => {
  assert.equal(daysAgo("2026-05-19", new Date(2026, 4, 20, 1, 0, 0)), 1);
  assert.equal(daysAgo("2026-05-20", new Date(2026, 4, 20, 23, 0, 0)), 0);
  assert.equal(daysAgo("not-a-day"), null);
});

test("terms honor quoted phrases and drop case-insensitive duplicates", () => {
  assert.deepEqual(chatSearchTerms('  Alpha "beta gamma" alpha  '), ["Alpha", "beta gamma"]);
  assert.deepEqual(chatSearchTerms('""'), ['""']);
  assert.deepEqual(chatSearchTerms("   "), []);
});

test("match spans merge overlaps and highlight segments keep the original text", () => {
  const text = "Needle and needle, then NEEDLE.";
  assert.deepEqual(findMatchSpans(text, ["needle"]), [
    { start: 0, end: 6 },
    { start: 11, end: 17 },
    { start: 24, end: 30 },
  ]);
  assert.deepEqual(findMatchSpans("aaaa", ["aa", "aaa"]), [{ start: 0, end: 4 }]);
  assert.equal(countMatchSpans("abc", ["zzz"]), 0);
  assert.deepEqual(highlightSegments("x needle y", ["needle"]), [
    { text: "x ", match: false },
    { text: "needle", match: true },
    { text: " y", match: false },
  ]);
  assert.deepEqual(highlightSegments("plain", ["zzz"]), [{ text: "plain", match: false }]);
});
