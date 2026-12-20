import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { GET } = await jiti.import("./route.ts");

const catalog = {
  openai: {
    name: "OpenAI",
    models: {
      "gpt-5.4": { id: "gpt-5.4", name: "GPT-5.4", cost: { input: 2.5, output: 15, cache_read: 0.25 } },
    },
  },
};

test("the price route answers the requested models and reuses the shared catalog cache", async (t) => {
  const originalFetch = globalThis.fetch;
  const previousCache = globalThis.__piWebModelsDevCatalogCache;
  globalThis.__piWebModelsDevCatalogCache = undefined;
  let fetches = 0;
  globalThis.fetch = async (url) => {
    assert.equal(String(url), "https://models.dev/api.json");
    fetches += 1;
    return Response.json(catalog);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
    globalThis.__piWebModelsDevCatalogCache = previousCache;
  });

  const request = (params) => new Request(`http://localhost/api/model-prices?${params}`);
  const model = encodeURIComponent("commandcode|openai/gpt-5.4");
  const first = await GET(request(`model=${model}`));
  assert.equal(first.status, 200);
  const body = await first.json();
  assert.equal(body.source, "models.dev");
  assert.equal(body.stale, false);
  assert.equal(typeof body.fetchedAt, "number");
  const price = body.prices["commandcode|openai/gpt-5.4"];
  assert.equal(price.providerId, "openai");
  assert.equal(price.currency, "USD");
  assert.equal(price.input, 2.5);
  assert.equal(price.output, 15);
  assert.equal(price.cacheRead, 0.25);
  assert.equal(fetches, 1);

  // Inside the catalog TTL a second request answers from the cache.
  const cached = await (await GET(request(`model=${model}`))).json();
  assert.equal(cached.prices["commandcode|openai/gpt-5.4"].input, 2.5);
  assert.equal(fetches, 1);

  // refresh=1 forces a pass.
  await GET(request(`model=${model}&refresh=1`));
  assert.equal(fetches, 2);

  assert.equal((await GET(new Request("http://localhost/api/model-prices"))).status, 200);
});
