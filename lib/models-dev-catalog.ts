import { flattenModelsDevCatalog, type ModelCatalogEntry } from "./model-catalog";

export const MODELS_DEV_URL = "https://models.dev/api.json";
/** Prices change rarely; a short cache keeps live lookups fresh without hammering models.dev. */
export const MODELS_DEV_CATALOG_TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15_000;

export interface ModelsDevCatalogSnapshot {
  entries: ModelCatalogEntry[];
  /** When this snapshot was fetched (ms epoch). */
  fetchedAt: number;
  /** A refresh failed and the previous snapshot is being served. */
  stale: boolean;
}

interface CatalogCache {
  value?: { entries: ModelCatalogEntry[]; fetchedAt: number };
  expiresAt: number;
  inFlight?: Promise<{ entries: ModelCatalogEntry[]; fetchedAt: number }>;
}

declare global {
  var __piWebModelsDevCatalogCache: CatalogCache | undefined;
}

function cacheState(): CatalogCache {
  globalThis.__piWebModelsDevCatalogCache ??= { expiresAt: 0 };
  return globalThis.__piWebModelsDevCatalogCache;
}

async function fetchCatalogSnapshot(): Promise<{ entries: ModelCatalogEntry[]; fetchedAt: number }> {
  const response = await fetch(MODELS_DEV_URL, {
    cache: "no-store",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`models.dev returned HTTP ${response.status}`);
  const entries = flattenModelsDevCatalog(await response.json());
  if (entries.length === 0) throw new Error("models.dev returned an empty catalog");
  return { entries, fetchedAt: Date.now() };
}

/**
 * Load the latest models.dev catalog, reusing the cached snapshot for five
 * minutes. `refresh` forces a network pass (the price panel's refresh button);
 * a failed pass keeps serving the last snapshot as stale.
 */
export async function loadModelsDevCatalog(options: { refresh?: boolean } = {}): Promise<ModelsDevCatalogSnapshot> {
  const cache = cacheState();
  const now = Date.now();
  if (!options.refresh && cache.value && cache.expiresAt > now) {
    return { ...cache.value, stale: false };
  }
  if (!cache.inFlight) {
    const tracked = fetchCatalogSnapshot().then((snapshot) => {
      cache.value = snapshot;
      cache.expiresAt = snapshot.fetchedAt + MODELS_DEV_CATALOG_TTL_MS;
      return snapshot;
    });
    cache.inFlight = tracked;
  }
  const active = cache.inFlight;
  try {
    const snapshot = await active;
    return { ...snapshot, stale: false };
  } catch (error) {
    if (cache.value) return { ...cache.value, stale: true };
    throw error;
  } finally {
    if (cache.inFlight === active) cache.inFlight = undefined;
  }
}
