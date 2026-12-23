import type { ChatCostCurrencyGroup, ChatCostItem, ChatCostOverviewResponse, ChatCostSessionResult } from "./chat-cost";
import { collectChatCostUsage, type ChatSearchFilters } from "./chat-search";
import { loadModelsDevCatalog } from "./models-dev-catalog";
import { resolveModelCatalogPrice } from "./model-pricing";
import { estimateSessionCost, type LiveModelPrice, type SessionCostCurrency, type SessionCostLineKey } from "./session-cost";
import type { SessionInfo } from "./types";

const ITEM_KEYS: readonly SessionCostLineKey[] = ["input", "cacheRead", "output", "cacheWrite"];
const CURRENCY_ORDER: readonly SessionCostCurrency[] = ["CNY", "USD"];

interface CurrencyBucket {
  currency: SessionCostCurrency;
  total: number;
  peak: number;
  offPeak: number;
  /** True only while every contributing model has peak / off-peak pricing. */
  timePricing: boolean;
  items: Map<SessionCostLineKey, { tokens: number; cost: number }>;
}

export interface CollectChatCostsOptions {
  filters?: ChatSearchFilters;
  refreshPrices?: boolean;
  requestSignal?: AbortSignal;
}

/**
 * Filter conversations by the same date/turn window as conversation search and
 * price each model's usage with the latest models.dev quote (DeepSeek V4.1
 * Flash keeps its official CNY list), falling back to pi's reported usage cost.
 */
export async function collectChatCosts(
  sessions: readonly SessionInfo[],
  options: CollectChatCostsOptions = {},
): Promise<ChatCostOverviewResponse> {
  const started = Date.now();
  const [usage, catalog] = await Promise.all([
    collectChatCostUsage(sessions, { filters: options.filters, requestSignal: options.requestSignal }),
    loadModelsDevCatalog({ refresh: options.refreshPrices }).catch(() => ({ entries: [], stale: true })),
  ]);
  const entries = catalog.entries;
  const fetchedAt = "fetchedAt" in catalog && typeof catalog.fetchedAt === "number" ? catalog.fetchedAt : undefined;
  const stale = catalog.stale;
  const priceCache = new Map<string, LiveModelPrice | null>();

  const priceFor = (provider: string, modelId: string): LiveModelPrice | null => {
    const key = `${provider}\u0000${modelId}`;
    if (priceCache.has(key)) return priceCache.get(key) ?? null;
    const resolved = resolveModelCatalogPrice(entries, { provider, modelId }, fetchedAt);
    priceCache.set(key, resolved);
    return resolved;
  };

  const results: ChatCostSessionResult[] = [];
  for (const session of usage.sessions) {
    const buckets = new Map<SessionCostCurrency, CurrencyBucket>();
    for (const modelUsage of session.models) {
      const model = modelUsage.modelId
        ? { provider: modelUsage.provider, modelId: modelUsage.modelId }
        : (modelUsage.provider ? { provider: modelUsage.provider, modelId: "" } : null);
      const live = model?.modelId ? priceFor(model.provider, model.modelId) : null;
      const estimate = estimateSessionCost({
        tokens: modelUsage.tokens,
        timeTokens: modelUsage.timeTokens,
        cost: modelUsage.cost,
        costBreakdown: modelUsage.costBreakdown,
        model,
        price: live,
      });
      if (!estimate) continue;
      let bucket = buckets.get(estimate.currency);
      if (!bucket) {
        bucket = { currency: estimate.currency, total: 0, peak: 0, offPeak: 0, timePricing: true, items: new Map() };
        buckets.set(estimate.currency, bucket);
      }
      bucket.total += estimate.total;
      if (estimate.peakCost !== undefined && estimate.offPeakCost !== undefined && bucket.timePricing) {
        bucket.peak += estimate.peakCost;
        bucket.offPeak += estimate.offPeakCost;
      } else {
        bucket.timePricing = false;
      }
      for (const line of estimate.lines) {
        const current = bucket.items.get(line.key) ?? { tokens: 0, cost: 0 };
        current.tokens += line.tokens;
        current.cost += line.cost ?? 0;
        bucket.items.set(line.key, current);
      }
    }
    const cost: ChatCostCurrencyGroup[] = [...buckets.values()]
      .sort((left, right) => CURRENCY_ORDER.indexOf(left.currency) - CURRENCY_ORDER.indexOf(right.currency))
      .map((bucket) => {
        const items: ChatCostItem[] = ITEM_KEYS
          .filter((key) => bucket.items.has(key))
          .map((key) => {
            const item = bucket.items.get(key)!;
            return { key, tokens: item.tokens, cost: item.cost };
          });
        return {
          currency: bucket.currency,
          total: bucket.total,
          ...(bucket.timePricing ? { peak: bucket.peak, offPeak: bucket.offPeak } : {}),
          items,
        };
      });
    results.push({
      sessionId: session.session.id,
      title: session.title,
      models: session.models.map((usageModel) => ({
        provider: usageModel.provider,
        modelId: usageModel.modelId,
      })),
      turns: session.turns,
      tokens: session.tokens,
      reportedCost: session.reportedCost,
      cost,
    });
  }

  return {
    sessions: results,
    ...(fetchedAt !== undefined ? { fetchedAt } : {}),
    stale,
    truncated: usage.truncated,
    indexed: usage.indexed,
    tookMs: Date.now() - started,
  };
}
