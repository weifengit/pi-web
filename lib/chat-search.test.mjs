import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { searchChatSessions, collectChatCostUsage } = await jiti.import("./chat-search.ts");

const SIDE_BOUNDARY_MESSAGE_TYPE = "pi-web:side-boundary";

function fixture(t, entries, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-chat-search-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "session.jsonl");
  writeFileSync(path, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  return { id: "session", path, cwd: dir, created: "2026-01-01", modified: "2026-01-01", firstMessage: "first", messageCount: entries.length, ...overrides };
}

function entryMessage(role, content, extra = {}) {
  return {
    type: "message",
    id: extra.id ?? `${role}-entry`,
    timestamp: extra.timestamp ?? "2026-01-01T10:00:00.000Z",
    message: { role, content },
    ...extra,
  };
}

test("groups hits by turn, question and paragraph with jump targets", async (t) => {
  const session = fixture(t, [
    entryMessage("user", [{ type: "text", text: "How does refund flow work?" }], { id: "u1", timestamp: "2026-01-01T10:00:00.000Z" }),
    entryMessage("assistant", [
      { type: "thinking", thinking: "refund flow notes" },
      { type: "text", text: "The refund flow starts here.\n\nAnother paragraph mentions refund later but not the other word." },
      { type: "text", text: "Second block: refund flow details." },
    ], { id: "a1", timestamp: "2026-01-01T10:01:00.000Z" }),
    entryMessage("user", [{ type: "text", text: "Thanks" }], { id: "u2", timestamp: "2026-01-01T11:00:00.000Z" }),
    entryMessage("assistant", [{ type: "text", text: "No match here." }], { id: "a2", timestamp: "2026-01-01T11:01:00.000Z" }),
  ], { id: "chat-a", name: "Refund flow notes" });

  const result = await searchChatSessions([session], "refund flow", { filters: { turns: 30 } });
  assert.equal(result.sessions.length, 1);
  const hit = result.sessions[0];
  assert.equal(hit.matched, true);
  assert.equal(hit.questions.length, 1);
  const question = hit.questions[0];
  assert.equal(question.turn, 1);
  assert.equal(question.entryId, "u1");
  assert.equal(question.textMatched, true);
  assert.equal(question.matched, true);
  assert.equal(question.paragraphs.length, 2);
  assert.equal(question.paragraphs[0].entryId, "a1");
  assert.equal(question.paragraphs[0].blockIndex, 1);
  assert.equal(question.paragraphs[0].index, 1);
  assert.match(question.paragraphs[0].text, /refund flow starts here/);
  assert.equal(question.paragraphs[1].entryId, "a1");
  assert.equal(question.paragraphs[1].blockIndex, 2);
  assert.equal(question.paragraphs[1].index, 3);
  assert.equal(result.stats.questions, 1);
  assert.equal(result.stats.paragraphs, 2);
});

test("scopes select which layers match and file hits keep their own row", async (t) => {
  const session = fixture(t, [
    entryMessage("user", [
      { type: "text", text: "Please inspect config.yaml" },
      { type: "file", filename: "/repo/config.yaml" },
    ], { id: "u1" }),
    entryMessage("assistant", [
      { type: "toolCall", id: "t1", name: "read", arguments: { path: "/repo/config.yaml" } },
      { type: "text", text: "I read the settings file." },
    ], { id: "a1" }),
  ], { id: "files", name: "Configuration review" });

  const all = await searchChatSessions([session], "config.yaml");
  assert.equal(all.sessions.length, 1);
  const question = all.sessions[0].questions[0];
  assert.deepEqual(question.matchedFiles, ["config.yaml"]);
  assert.ok(question.paragraphs.some((paragraph) => paragraph.kind === "file" && paragraph.matchedFiles.includes("config.yaml")));

  const titleOnly = await searchChatSessions([session], "configuration", { scope: "session" });
  assert.equal(titleOnly.sessions.length, 1);
  assert.equal(titleOnly.sessions[0].matched, true);
  assert.equal(titleOnly.sessions[0].questions.length, 0);

  const replies = await searchChatSessions([session], "settings", { scope: "paragraph" });
  assert.equal(replies.sessions[0].matched, false);
  assert.equal(replies.sessions[0].questions.length, 1);
  assert.equal(replies.sessions[0].questions[0].matched, false);
  assert.equal(replies.sessions[0].questions[0].paragraphs[0].textMatched, true);

  const sessionQuestion = await searchChatSessions([session], "config settings", { scope: "session-question" });
  assert.equal(sessionQuestion.sessions.length, 0);
  const questionsOnly = await searchChatSessions([session], "inspect", { scope: "question" });
  assert.equal(questionsOnly.sessions[0].questions[0].textMatched, true);
  assert.equal(questionsOnly.sessions[0].questions[0].paragraphs.length, 0);
});

test("file names come from tool paths and apply_patch headers", async (t) => {
  const session = fixture(t, [
    entryMessage("user", "change things", { id: "u1" }),
    entryMessage("assistant", [
      { type: "toolCall", id: "t1", name: "apply_patch", arguments: { patch: "*** Begin Patch\n*** Update File: src/refund-flow.ts\n@@\n+code\n*** End Patch" } },
    ], { id: "a1" }),
  ]);
  const result = await searchChatSessions([session], "refund-flow");
  const row = result.sessions[0].questions[0].paragraphs[0];
  assert.equal(row.kind, "file");
  assert.deepEqual(row.outputFiles, ["refund-flow.ts"]);
  assert.equal(row.entryId, "a1");
  assert.equal(row.blockIndex, 0);
});

test("filters by the last N turns and by date window", async (t) => {
  const session = fixture(t, [
    entryMessage("user", "old needle one", { id: "u1", timestamp: "2026-01-01T10:00:00.000Z" }),
    entryMessage("assistant", [{ type: "text", text: "old needle answer" }], { id: "a1", timestamp: "2026-01-01T10:01:00.000Z" }),
    entryMessage("user", "middle", { id: "u2", timestamp: "2026-01-10T10:00:00.000Z" }),
    entryMessage("assistant", [{ type: "text", text: "middle answer" }], { id: "a2", timestamp: "2026-01-10T10:01:00.000Z" }),
    entryMessage("user", "new needle two", { id: "u3", timestamp: "2026-01-15T10:00:00.000Z" }),
    entryMessage("assistant", [{ type: "text", text: "new needle answer" }], { id: "a3", timestamp: "2026-01-15T10:01:00.000Z" }),
  ]);
  const lastTurn = await searchChatSessions([session], "needle", { filters: { turns: 1 } });
  assert.deepEqual(lastTurn.sessions[0].questions.map((question) => question.turn), [3]);

  const recent = await searchChatSessions([session], "needle", { filters: { since: "2026-01-14", until: "2026-01-15", turns: 30 } });
  assert.deepEqual(recent.sessions[0].questions.map((question) => question.turn), [3]);

  const all = await searchChatSessions([session], "needle", { filters: { turns: 0 } });
  assert.deepEqual(all.sessions[0].questions.map((question) => question.turn), [1, 3]);
});

test("requires every term and keeps quoted phrases literal", async (t) => {
  const session = fixture(t, [
    entryMessage("user", "alpha beta appears together here", { id: "u1" }),
    entryMessage("assistant", [{ type: "text", text: "alpha apart from beta and C++ code (a+)+$" }], { id: "a1" }),
  ]);
  const both = await searchChatSessions([session], '"alpha beta"');
  assert.equal(both.sessions.length, 1);
  assert.equal(both.sessions[0].questions[0].paragraphs.length, 0);
  assert.equal((await searchChatSessions([session], "alpha beta")).sessions[0].questions[0].paragraphs[0].textMatched, true);
  assert.equal((await searchChatSessions([session], "alpha missing")).sessions.length, 0);
  assert.equal((await searchChatSessions([session], "C++")).sessions[0].questions[0].paragraphs[0].textMatched, true);
  assert.equal((await searchChatSessions([session], "(a+)+$")).sessions[0].questions[0].paragraphs[0].textMatched, true);
});

test("a side chat searches only after its boundary; a boundaryless one contributes nothing", async (t) => {
  const boundary = {
    type: "custom_message",
    customType: SIDE_BOUNDARY_MESSAGE_TYPE,
    content: "boundary boilerplate zebraquilt",
    display: false,
    id: "side-boundary",
    timestamp: "2026-01-01T00:00:00.000Z",
  };
  const parent = fixture(t, [entryMessage("user", "inherited words alphainherit", { id: "p1" })], { id: "parent" });
  const side = fixture(t, [
    entryMessage("user", "inherited words alphainherit", { id: "inherited" }),
    boundary,
    entryMessage("user", "side own words betaown", { id: "own" }),
  ], { id: "side", relation: { kind: "side", parentSessionId: "parent" }, name: "Own side" });
  const inherited = await searchChatSessions([parent, side], "alphainherit");
  assert.deepEqual(inherited.sessions.map((item) => item.session.id), ["parent"]);
  const own = await searchChatSessions([parent, side], "betaown");
  assert.deepEqual(own.sessions.map((item) => item.session.id), ["side"]);
  assert.equal(own.sessions[0].questions[0].entryId, "own");
  assert.equal((await searchChatSessions([parent, side], "zebraquilt")).sessions.length, 0);

  const boundaryless = fixture(t, [entryMessage("user", "some words alpha", { id: "own" })], {
    id: "broken",
    relation: { kind: "side", parentSessionId: "parent" },
    name: "Boundaryless title",
  });
  const broken = await searchChatSessions([parent, boundaryless], "boundaryless");
  assert.equal(broken.sessions.length, 0);
});

test("sessionId limits the in-conversation search to one session", async (t) => {
  const one = fixture(t, [entryMessage("user", "shared needle", { id: "u1" })], { id: "one", modified: "2026-02-01" });
  const two = fixture(t, [entryMessage("user", "shared needle", { id: "u2" })], { id: "two", modified: "2026-01-01" });
  const result = await searchChatSessions([one, two], "needle", { sessionId: "two" });
  assert.deepEqual(result.sessions.map((item) => item.session.id), ["two"]);
});

test("caches parsed sessions while the file is unchanged and rereads after growth", async (t) => {
  const session = fixture(t, [entryMessage("user", "alpha first", { id: "u1" })]);
  assert.equal((await searchChatSessions([session], "alpha")).sessions.length, 1);
  appendFileSync(session.path, `${JSON.stringify(entryMessage("user", "beta appended", { id: "u2" }))}\n`);
  const grown = await searchChatSessions([session], "beta appended");
  assert.equal(grown.sessions.length, 1);
  assert.equal(grown.sessions[0].questions[0].entryId, "u2");
});

test("returns caps, empty queries and oversized queries as documented", async (t) => {
  const session = fixture(t, [entryMessage("user", "needle", { id: "u1" })]);
  const empty = await searchChatSessions([session], "  ");
  assert.deepEqual(empty.sessions, []);
  await assert.rejects(searchChatSessions([session], "x".repeat(201)), RangeError);

  const many = Array.from({ length: 31 }, (_, index) => ({
    ...fixture(t, [entryMessage("user", `needle ${index}`, { id: `u${index}` })], { id: String(index), modified: `2026-01-${String(index + 1).padStart(2, "0")}` }),
  }));
  const capped = await searchChatSessions(many, "needle");
  assert.equal(capped.sessions.length, 30);
  assert.equal(capped.stats.truncated, true);
});


test("collectChatCostUsage sums per-turn usage by model inside the date and turn window", async (t) => {
  const usage = (input, output, cacheRead, total) => ({
    input, output, cacheRead, cacheWrite: 0,
    cost: { input: input / 10000, output: output / 1000, cacheRead: cacheRead / 100000, cacheWrite: 0, total },
  });
  const session = fixture(t, [
    { type: "model_change", id: "m1", timestamp: "2026-01-01T09:00:00.000Z", provider: "commandcode", modelId: "deepseek/deepseek-v4.1-flash" },
    entryMessage("user", "old question", { id: "u1", timestamp: "2026-01-01T10:00:00.000Z" }),
    { ...entryMessage("assistant", [{ type: "text", text: "old answer" }], { id: "a1", timestamp: "2026-01-01T10:01:00.000Z" }), message: { role: "assistant", provider: "commandcode", model: "deepseek/deepseek-v4.1-flash", content: [{ type: "text", text: "old answer" }], usage: usage(1000, 100, 9000, 0.31) } },
    { type: "message", id: "tr1", timestamp: "2026-01-01T10:02:00.000Z", message: { role: "toolResult", toolCallId: "tc1", content: [{ type: "text", text: "result" }], usage: usage(500, 0, 5000, 0.055) } },
    { type: "compaction", id: "c1", timestamp: "2026-01-01T10:03:00.000Z", summary: "s", usage: usage(10, 1, 90, 0.004) },
    entryMessage("user", "new question", { id: "u2", timestamp: "2026-01-15T10:00:00.000Z" }),
    { ...entryMessage("assistant", [{ type: "text", text: "new answer" }], { id: "a2", timestamp: "2026-01-15T10:01:00.000Z" }), message: { role: "assistant", provider: "commandcode", model: "deepseek/deepseek-v4.1-flash", content: [{ type: "text", text: "new answer" }], usage: usage(200, 20, 1800, 0.062) } },
  ]);
  const all = await collectChatCostUsage([session], { filters: { turns: 0 } });
  assert.equal(all.sessions.length, 1);
  const first = all.sessions[0];
  assert.equal(first.turns, 2);
  assert.deepEqual(first.tokens, { input: 1710, output: 121, cacheRead: 15890, cacheWrite: 0, total: 17721 });
  assert.ok(Math.abs(first.reportedCost - (0.31 + 0.055 + 0.004 + 0.062)) < 1e-9);
  assert.equal(first.models.length, 1);
  assert.equal(first.models[0].provider, "commandcode");
  assert.equal(first.models[0].modelId, "deepseek/deepseek-v4.1-flash");

  const lastTurn = await collectChatCostUsage([session], { filters: { turns: 1 } });
  assert.equal(lastTurn.sessions.length, 1);
  assert.equal(lastTurn.sessions[0].turns, 1);
  assert.deepEqual(lastTurn.sessions[0].tokens, { input: 200, output: 20, cacheRead: 1800, cacheWrite: 0, total: 2020 });

  const recent = await collectChatCostUsage([session], { filters: { since: "2026-01-14", until: "2026-01-15", turns: 30 } });
  assert.equal(recent.sessions.length, 1);
  assert.deepEqual(recent.sessions[0].tokens, { input: 200, output: 20, cacheRead: 1800, cacheWrite: 0, total: 2020 });
});

test("collectChatCostUsage reads very long lines completely and never reports a search cap", async (t) => {
  const usage = {
    input: 1000, output: 100, cacheRead: 9000, cacheWrite: 0,
    cost: { input: 0.1, output: 0.1, cacheRead: 0.01, cacheWrite: 0, total: 0.21 },
  };
  const session = fixture(t, [
    entryMessage("user", "big line question", { id: "u1", timestamp: "2026-01-01T10:00:00.000Z" }),
    {
      ...entryMessage("assistant", [{ type: "text", text: "x".repeat(1_100_000) }], { id: "a1", timestamp: "2026-01-01T10:01:00.000Z" }),
      message: {
        role: "assistant", provider: "commandcode", model: "deepseek/deepseek-v4.1-flash",
        content: [{ type: "text", text: "x".repeat(1_100_000) }], usage,
      },
    },
  ]);
  const result = await collectChatCostUsage([session], { filters: { turns: 0 } });
  assert.equal(result.truncated, false);
  assert.equal(result.sessions.length, 1);
  assert.deepEqual(result.sessions[0].tokens, { input: 1000, output: 100, cacheRead: 9000, cacheWrite: 0, total: 10100 });
});

test("a usage-only cached parse never breaks conversation search", async (t) => {
  const session = fixture(t, [
    entryMessage("user", "findme question", { id: "u1", timestamp: "2026-01-01T10:00:00.000Z" }),
    {
      ...entryMessage("assistant", [{ type: "text", text: "findme answer" }], { id: "a1", timestamp: "2026-01-01T10:01:00.000Z" }),
      message: {
        role: "assistant", provider: "commandcode", model: "deepseek/deepseek-v4.1-flash",
        content: [{ type: "text", text: "findme answer" }],
        usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.01 } },
      },
    },
  ]);
  await collectChatCostUsage([session], { filters: { turns: 0 } });
  const search = await searchChatSessions([session], "findme");
  assert.equal(search.sessions.length, 1);
  assert.equal(search.sessions[0].questions[0].paragraphs.length, 1);
});
