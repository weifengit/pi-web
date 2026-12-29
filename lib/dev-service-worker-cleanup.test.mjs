import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { DEV_SERVICE_WORKER_CLEANUP_SCRIPT } from "./dev-service-worker-cleanup.ts";

const settle = () => new Promise((resolve) => setImmediate(resolve));

function fixture({ controller = true, cacheKeys = ["pi-web-static-0.23.0", "other-app"], session = new Map() } = {}) {
  const unregistered = [];
  const deleted = [];
  let reloads = 0;
  const context = {
    navigator: {
      serviceWorker: {
        controller: controller ? {} : null,
        getRegistrations: async () => [
          { unregister: async () => { unregistered.push(1); return true; } },
        ],
      },
    },
    caches: {
      keys: async () => cacheKeys,
      delete: async (key) => { deleted.push(key); return true; },
    },
    sessionStorage: {
      getItem: (key) => session.get(key) ?? null,
      setItem: (key, value) => { session.set(key, value); },
      removeItem: (key) => { session.delete(key); },
    },
    location: { reload: () => { reloads += 1; } },
  };
  return { context, session, unregistered, deleted, reloads: () => reloads };
}

test("development drops a stale service worker and its pi-web caches, then reloads once", async () => {
  const f = fixture();
  runInNewContext(DEV_SERVICE_WORKER_CLEANUP_SCRIPT, f.context);
  await settle();

  assert.deepEqual(f.unregistered, [1]);
  assert.deepEqual(f.deleted, ["pi-web-static-0.23.0"]);
  assert.equal(f.reloads(), 1);
  assert.equal(f.session.get("pi-dev-service-worker-cleaned"), "1");
});

test("the cleanup reload happens at most once per tab when the worker survives", async () => {
  const f = fixture();
  runInNewContext(DEV_SERVICE_WORKER_CLEANUP_SCRIPT, f.context);
  await settle();
  runInNewContext(DEV_SERVICE_WORKER_CLEANUP_SCRIPT, f.context);
  await settle();

  assert.equal(f.reloads(), 1);
  assert.deepEqual(f.unregistered, [1], "second pass does not repeat the cleanup");
});

test("after the worker is gone, cleanup still clears caches and never reloads", async () => {
  const session = new Map([["pi-dev-service-worker-cleaned", "1"]]);
  const f = fixture({ controller: false, session });
  runInNewContext(DEV_SERVICE_WORKER_CLEANUP_SCRIPT, f.context);
  await settle();

  assert.deepEqual(f.unregistered, [1]);
  assert.deepEqual(f.deleted, ["pi-web-static-0.23.0"]);
  assert.equal(f.reloads(), 0);
  assert.equal(session.has("pi-dev-service-worker-cleaned"), false);
});

test("a browser without service workers is left alone", () => {
  assert.doesNotThrow(() => runInNewContext(DEV_SERVICE_WORKER_CLEANUP_SCRIPT, {}));
});
