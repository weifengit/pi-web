"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { LiveModelPrice, SessionCostModel } from "@/lib/session-cost";

const CLIENT_PRICE_TTL_MS = 30_000;
const PRICE_POLL_MS = 60_000;

interface CachedPrice {
  price: LiveModelPrice | null;
  fetchedAt: number;
  stale: boolean;
  /** When this browser last asked the route. */
  clientAt: number;
}

const priceCache = new Map<string, CachedPrice>();
const inFlight = new Map<string, Promise<CachedPrice>>();

export function modelPriceKey(model?: SessionCostModel | null): string {
  return model?.modelId ? `${model.provider ?? ""}|${model.modelId}` : "";
}

async function fetchPrice(model: SessionCostModel, key: string, refresh: boolean): Promise<CachedPrice> {
  const params = new URLSearchParams({ model: key });
  if (refresh) params.set("refresh", "1");
  const response = await fetch(`/api/model-prices?${params}`, { cache: "no-store" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = await response.json() as {
    prices?: Record<string, LiveModelPrice | null>;
    fetchedAt?: number;
    stale?: boolean;
  };
  const fetchedAt = typeof data.fetchedAt === "number" ? data.fetchedAt : Date.now();
  const raw = data.prices?.[key] ?? null;
  const price = raw ? { ...raw, fetchedAt: raw.fetchedAt ?? fetchedAt } : null;
  return { price, fetchedAt, stale: Boolean(data.stale), clientAt: Date.now() };
}

/** Load a model's latest published price; the cache and in-flight request are shared by every hook. */
export function loadModelPrice(model: SessionCostModel | null | undefined, options: { refresh?: boolean } = {}): Promise<CachedPrice> {
  const key = modelPriceKey(model);
  if (!key || !model) return Promise.resolve({ price: null, fetchedAt: 0, stale: false, clientAt: 0 });
  const cached = priceCache.get(key);
  if (!options.refresh && cached && Date.now() - cached.clientAt < CLIENT_PRICE_TTL_MS) {
    return Promise.resolve(cached);
  }
  const running = inFlight.get(key);
  if (running) return running;
  const tracked = fetchPrice(model, key, Boolean(options.refresh))
    .then((entry) => {
      priceCache.set(key, entry);
      return entry;
    })
    .catch((error) => {
      if (cached) return { ...cached, stale: true };
      throw error;
    });
  inFlight.set(key, tracked);
  return tracked.finally(() => {
    if (inFlight.get(key) === tracked) inFlight.delete(key);
  });
}

/**
 * Latest price for a model, refreshed when the model changes and rechecked on
 * focus and every minute while the component stays mounted. `refresh()` forces a
 * fresh network pass through the server's price cache.
 */
export function useModelPrice(model?: SessionCostModel | null) {
  const key = modelPriceKey(model);
  const modelRef = useRef(model);
  modelRef.current = model;
  const [snapshot, setSnapshot] = useState<{ key: string; entry: CachedPrice | null }>(() => ({
    key,
    entry: key ? priceCache.get(key) ?? null : null,
  }));
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    if (!key) {
      setSnapshot({ key, entry: null });
      return;
    }
    let cancelled = false;
    const current = modelRef.current;
    const cached = priceCache.get(key);
    setSnapshot({ key, entry: cached ?? null });
    const apply = (entry: CachedPrice) => {
      if (!cancelled) setSnapshot({ key, entry });
    };
    const run = (refresh = false) => {
      void loadModelPrice(modelRef.current ?? current, { refresh }).then(apply).catch(() => {
        // Keep the last price (or fall back to built-in price lists) when offline.
      });
    };
    if (!cached || Date.now() - cached.clientAt >= CLIENT_PRICE_TTL_MS) run(false);
    const timer = setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") run(false);
    }, PRICE_POLL_MS);
    const onFocus = () => {
      const latest = priceCache.get(key);
      if (!latest || Date.now() - latest.clientAt >= CLIENT_PRICE_TTL_MS) run(false);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") onFocus();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [key]);

  const refresh = useCallback(() => {
    if (!key || !modelRef.current) return;
    setRefreshing(true);
    void loadModelPrice(modelRef.current, { refresh: true })
      .then((entry) => setSnapshot({ key, entry }))
      .catch(() => {})
      .finally(() => setRefreshing(false));
  }, [key]);

  const entry = snapshot.key === key ? snapshot.entry : priceCache.get(key) ?? null;
  return {
    price: entry?.price ?? null,
    fetchedAt: entry?.fetchedAt ?? null,
    stale: entry?.stale ?? false,
    refreshing,
    refresh,
  };
}
