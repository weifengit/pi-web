import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { loadModelPrice, modelPriceKey } = await jiti.import("./useModelPrice.ts");

test("model price keys and cached fetches are shared per model", async (t) => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url) => {
    requests.push(String(url));
    return Response.json({
      prices: {
        "test|vendor/model": {
          source: "models.dev",
          currency: "USD",
          providerId: "vendor",
          providerName: "Vendor",
          modelId: "model",
          input: 1,
          output: 2,
          cacheRead: 0.1,
          cacheWrite: 0,
        },
      },
      fetchedAt: 12345,
      stale: false,
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  assert.equal(modelPriceKey({ provider: "test", modelId: "vendor/model" }), "test|vendor/model");
  assert.equal(modelPriceKey(null), "");
  const model = { provider: "test", modelId: "vendor/model" };
  const first = await loadModelPrice(model);
  assert.equal(requests.length, 1);
  assert.match(requests[0], /model=test%7Cvendor%2Fmodel/);
  assert.equal(first.price.input, 1);
  assert.equal(first.price.providerName, "Vendor");
  assert.equal(first.price.fetchedAt, 12345);

  // Within the browser TTL the cached answer is reused without another request.
  await loadModelPrice(model);
  assert.equal(requests.length, 1);

  // A forced refresh asks the route to bypass its catalog cache.
  await loadModelPrice(model, { refresh: true });
  assert.equal(requests.length, 2);
  assert.match(requests[1], /refresh=1/);

  // A later failed refresh keeps serving the last known price.
  globalThis.fetch = async () => new Response("down", { status: 502 });
  const stale = await loadModelPrice(model, { refresh: true });
  assert.equal(stale.price.input, 1);
  assert.equal(stale.stale, true);
});
