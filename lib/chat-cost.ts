import type { SessionCostCurrency, SessionCostLineKey } from "./session-cost";

export interface ChatCostTokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
}

export interface ChatCostModelUsage {
  provider: string;
  modelId: string;
  tokens: ChatCostTokens;
  /** Token totals split by the hour each usage was recorded (DeepSeek peak / off-peak). */
  timeTokens?: {
    peak: ChatCostTokens;
    offPeak: ChatCostTokens;
  };
  /** Cost pi reported from each message's usage, in USD. */
  cost: number;
  costBreakdown: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
  };
}

export interface ChatCostItem {
  key: SessionCostLineKey;
  tokens: number;
  cost: number;
}

export interface ChatCostCurrencyGroup {
  currency: SessionCostCurrency;
  /** Actual total cost after applying each usage's peak or off-peak rate. */
  total: number;
  /** Actual peak-hour cost when every contributing model has time-of-day pricing. */
  peak?: number;
  /** Actual off-peak-hour cost when every contributing model has time-of-day pricing. */
  offPeak?: number;
  items: ChatCostItem[];
}

/** One conversation's filtered usage and estimated cost. */
export interface ChatCostSessionResult {
  sessionId: string;
  title: string;
  models: { provider: string; modelId: string }[];
  /** Turns that fall inside the active date/turn window and carry usage. */
  turns: number;
  tokens: ChatCostTokens;
  /** Cost reported by the provider (USD); kept for fallback when no price list matches. */
  reportedCost: number;
  cost: ChatCostCurrencyGroup[];
}

export interface ChatCostOverviewResponse {
  sessions: ChatCostSessionResult[];
  fetchedAt?: number;
  stale: boolean;
  truncated: boolean;
  indexed: number;
  tookMs: number;
}

export interface ChatCostCurrencySummary {
  currency: SessionCostCurrency;
  total: number;
  peak?: number;
  offPeak?: number;
  costPerMillion: number | null;
  items: { key: SessionCostLineKey; tokens: number; cost: number; share: number | null }[];
}

export interface ChatCostSummary {
  sessionCount: number;
  turns: number;
  tokens: ChatCostTokens;
  cacheHitRate: number | null;
  uncachedShare: number | null;
  outputShare: number | null;
  currencies: ChatCostCurrencySummary[];
}

const ITEM_KEYS: readonly SessionCostLineKey[] = ["input", "cacheRead", "output", "cacheWrite"];

function emptyTokens(): ChatCostTokens {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
}

/** Sum selected conversations' costs and token shares, grouped by currency. */
export function summarizeChatCosts(sessions: readonly ChatCostSessionResult[]): ChatCostSummary {
  const tokens = emptyTokens();
  let turns = 0;
  const currencies = new Map<SessionCostCurrency, {
    total: number;
    peak: number;
    offPeak: number;
    timePricing: boolean;
    items: Map<SessionCostLineKey, { tokens: number; cost: number }>;
  }>();

  for (const session of sessions) {
    turns += session.turns;
    tokens.input += session.tokens.input;
    tokens.output += session.tokens.output;
    tokens.cacheRead += session.tokens.cacheRead;
    tokens.cacheWrite += session.tokens.cacheWrite;
    for (const group of session.cost) {
      let bucket = currencies.get(group.currency);
      if (!bucket) {
        bucket = { total: 0, peak: 0, offPeak: 0, timePricing: true, items: new Map() };
        currencies.set(group.currency, bucket);
      }
      bucket.total += group.total;
      if (group.peak !== undefined && group.offPeak !== undefined && bucket.timePricing) {
        bucket.peak += group.peak;
        bucket.offPeak += group.offPeak;
      } else {
        bucket.timePricing = false;
      }
      for (const item of group.items) {
        const current = bucket.items.get(item.key) ?? { tokens: 0, cost: 0 };
        current.tokens += item.tokens;
        current.cost += item.cost;
        bucket.items.set(item.key, current);
      }
    }
  }
  tokens.total = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
  const inputClass = tokens.input + tokens.cacheRead + tokens.cacheWrite;
  const cacheHitRate = tokens.cacheRead + tokens.cacheWrite > 0 && inputClass > 0
    ? (tokens.cacheRead / inputClass) * 100
    : null;
  const uncachedShare = tokens.total > 0 ? (tokens.input / tokens.total) * 100 : null;
  const outputShare = tokens.total > 0 ? (tokens.output / tokens.total) * 100 : null;
  const order: SessionCostCurrency[] = ["CNY", "USD"];
  const currencySummaries = [...currencies.entries()]
    .sort(([left], [right]) => order.indexOf(left) - order.indexOf(right))
    .map(([currency, bucket]): ChatCostCurrencySummary => ({
      currency,
      total: bucket.total,
      ...(bucket.timePricing ? { peak: bucket.peak, offPeak: bucket.offPeak } : {}),
      costPerMillion: tokens.total > 0 ? (bucket.total / tokens.total) * 1_000_000 : null,
      items: ITEM_KEYS
        .filter((key) => bucket.items.has(key))
        .map((key) => {
          const item = bucket.items.get(key)!;
          return {
            key,
            tokens: item.tokens,
            cost: item.cost,
            share: bucket.total > 0 ? (item.cost / bucket.total) * 100 : null,
          };
        }),
    }));
  return {
    sessionCount: sessions.length,
    turns,
    tokens,
    cacheHitRate,
    uncachedShare,
    outputShare,
    currencies: currencySummaries,
  };
}
