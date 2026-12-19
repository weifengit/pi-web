import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { sessionRunState, sessionRunStateColor, sessionRunStateLabelKey } = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./session-run-state.ts");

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
