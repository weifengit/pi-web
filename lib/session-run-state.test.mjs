import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { sessionRunState, sessionRunStateColor, sessionRunStateLabelKey, isRunStateSeen, summarizeRunStates, breathingDots, countSessionStatuses, canContinueSession, BREATHING_DOT_LIMIT } = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./session-run-state.ts");

test("running wins over the transcript's last state; a session without one shows nothing", () => {
  const running = new Set(["live"]);
  assert.equal(sessionRunState({ id: "live", lastRunState: "completed" }, running), "running");
  assert.equal(sessionRunState({ id: "done", lastRunState: "completed" }, running), "completed");
  assert.equal(sessionRunState({ id: "stopped", lastRunState: "aborted" }, running), "aborted");
  assert.equal(sessionRunState({ id: "cut", lastRunState: "interrupted" }, running), "interrupted");
  assert.equal(sessionRunState({ id: "new" }, running), null);
});

test("each run state names an existing agent switcher status label and its token colour", () => {
  assert.equal(sessionRunStateLabelKey("running"), "agentSwitcher.status.running");
  assert.equal(sessionRunStateLabelKey("completed"), "agentSwitcher.status.completed");
  assert.equal(sessionRunStateLabelKey("aborted"), "agentSwitcher.status.aborted");
  assert.equal(sessionRunStateLabelKey("failed"), "agentSwitcher.status.failed");
  assert.equal(sessionRunStateLabelKey("interrupted"), "agentSwitcher.status.interrupted");
  assert.equal(sessionRunStateColor("running"), "var(--accent)");
  assert.equal(sessionRunStateColor("completed"), "var(--success)");
  assert.equal(sessionRunStateColor("aborted"), "var(--warning)");
  assert.equal(sessionRunStateColor("failed"), "var(--danger)");
  assert.equal(sessionRunStateColor("interrupted"), "var(--text-dim)");
});

test("the breathing dots count running and attention sessions, capped at three, empty when all settled", () => {
  const sessions = [
    { id: "live1", lastRunState: "completed" },
    { id: "live2", lastRunState: "completed" },
    { id: "cut", lastRunState: "interrupted" },
    { id: "err", lastRunState: "failed" },
    { id: "stopped", lastRunState: "aborted" },
    { id: "done", lastRunState: "completed" },
  ];
  const running = new Set(["live1", "live2"]);
  assert.deepEqual(summarizeRunStates(sessions, running), { running: 2, warn: 2 });
  assert.deepEqual(breathingDots(2, 2), ["running", "running", "warn"]);
  assert.deepEqual(breathingDots(1, 2), ["running", "warn", "warn"]);
  assert.deepEqual(breathingDots(0, 2), ["warn", "warn"]);
  assert.deepEqual(breathingDots(5, 1), ["running", "running", "running"]);
  assert.deepEqual(breathingDots(0, 0), []);
  assert.equal(BREATHING_DOT_LIMIT, 3);
  assert.deepEqual(summarizeRunStates([{ id: "stopped", lastRunState: "aborted" }, { id: "done", lastRunState: "completed" }], new Set()), { running: 0, warn: 0 });
});

test("status badge counts separate running, interrupted/failed attention and unread completed sessions", () => {
  const sessions = [
    { id: "live", lastRunState: "completed" },
    { id: "cut", lastRunState: "interrupted" },
    { id: "err", lastRunState: "failed" },
    { id: "stopped", lastRunState: "aborted" },
    { id: "done", lastRunState: "completed" },
    { id: "read", lastRunState: "completed" },
  ];
  const running = new Set(["live"]);
  const unread = new Set(["done", "live"]);
  assert.deepEqual(countSessionStatuses(sessions, running, unread), { running: 1, attention: 2, unseen: 1 });
  assert.equal(canContinueSession(sessions[1], running), true);
  assert.equal(canContinueSession(sessions[2], running), true);
  assert.equal(canContinueSession(sessions[3], running), false, "a user stop is not continued automatically");
  assert.equal(canContinueSession(sessions[5], running), false);
});

test("attention lasts until the run has been seen since its last message, and a new message brings it back", () => {
  const modified = "2026-01-01T10:00:00.000Z";
  const sessions = [
    { id: "unseen", lastRunState: "interrupted", modified },
    { id: "seen", lastRunState: "failed", modified },
    { id: "older", lastRunState: "interrupted", modified },
  ];
  const readAt = {
    seen: Date.parse("2026-01-01T10:05:00.000Z"),
    older: Date.parse("2026-01-01T09:00:00.000Z"),
  };
  assert.equal(isRunStateSeen(sessions[1], readAt), true);
  assert.equal(isRunStateSeen(sessions[2], readAt), false, "a read before the last message does not settle it");
  assert.equal(isRunStateSeen(sessions[0], readAt), false);
  assert.equal(isRunStateSeen(sessions[1], undefined), false);
  assert.deepEqual(countSessionStatuses(sessions, new Set(), new Set(), readAt), { running: 0, attention: 2, unseen: 0 });
  assert.deepEqual(summarizeRunStates(sessions, new Set(), readAt), { running: 0, warn: 2 });
  const later = [{ ...sessions[1], modified: "2026-01-01T11:00:00.000Z" }];
  assert.equal(isRunStateSeen(later[0], readAt), false, "a newer message moves modified past the read");
});
