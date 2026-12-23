import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { AgentSessionWrapper } = await jiti.import("./agent-session-wrapper.ts");

function fakeWrapper() {
  let running = false;
  let alive = true;
  let reloads = 0;
  const wrapper = Object.create(AgentSessionWrapper.prototype);
  Object.assign(wrapper, {
    _alive: alive,
    sessionReplacement: null,
    reloadWhenIdleRequested: false,
    agentRunNeedsCompletion: false,
  });
  wrapper.isSessionRunningForReplacement = () => running;
  wrapper.isRunning = () => running;
  wrapper.runReload = async () => { reloads += 1; };
  return {
    wrapper,
    calls: () => reloads,
    setRunning: (value) => { running = value; },
    setAlive: (value) => { alive = value; wrapper._alive = value; },
  };
}

test("a skills reload on an idle session runs immediately", async () => {
  const fake = fakeWrapper();
  const promise = fake.wrapper.requestReloadWhenIdle();
  assert.ok(promise instanceof Promise);
  await promise;
  assert.equal(fake.calls(), 1);
  assert.equal(fake.wrapper.reloadWhenIdleRequested, false);
});

test("a skills reload on a running session waits for its turn to settle", async () => {
  const fake = fakeWrapper();
  fake.setRunning(true);
  assert.equal(fake.wrapper.requestReloadWhenIdle(), null);
  assert.equal(fake.calls(), 0);
  assert.equal(fake.wrapper.reloadWhenIdleRequested, true);

  fake.setRunning(false);
  fake.wrapper.notifyAgentRunCompleteIfIdle();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(fake.calls(), 1);
  assert.equal(fake.wrapper.reloadWhenIdleRequested, false);
});

test("a dead session ignores the request", () => {
  const fake = fakeWrapper();
  fake.setAlive(false);
  assert.equal(fake.wrapper.requestReloadWhenIdle(), null);
  assert.equal(fake.calls(), 0);
});
