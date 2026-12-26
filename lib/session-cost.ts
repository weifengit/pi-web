/**
 * Conversation cost estimates: itemized costs from pi's reported usage cost, and
 * the official DeepSeek V4.1 Flash peak/off-peak price list in CNY. All display
 * formatting is pure, so the toolbar, session info popover and agent switcher
 * show the same numbers.
 */

import { CHINA_PUBLIC_HOLIDAYS } from "./china-public-holidays";

export type SessionCostCurrency = "CNY" | "USD";
export type SessionCostLineKey = "input" | "cacheRead" | "output" | "cacheWrite";

export interface SessionCostRates {
  /** CNY (or USD for a configured model) per million tokens. */
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface OfficialPriceTable extends SessionCostRates {
  currency: SessionCostCurrency;
  /** Off-peak prices are this share of the peak list. */
  offPeakFactor: number;
}

/** One model's live price list, fetched from models.dev or carried in from the route. */
export interface LiveModelPrice extends SessionCostRates {
  source: string;
  currency: SessionCostCurrency;
  modelId: string;
  providerId?: string;
  providerName?: string;
  modelName?: string;
  offPeakFactor?: number;
  /** When the catalog snapshot behind this price was fetched (ms epoch). */
  fetchedAt?: number;
}

/** DeepSeek V4.1 Flash official peak pricing, from the operator's price table. */
export const DEEPSEEK_V41_FLASH_OFFICIAL: OfficialPriceTable = {
  currency: "CNY",
  input: 2,
  cacheRead: 0.04,
  output: 8,
  cacheWrite: 0,
  offPeakFactor: 0.5,
};

export interface SessionCostTokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total?: number;
}

export interface SessionCostModel {
  provider?: string;
  modelId: string;
}

/** Token totals split by DeepSeek's peak / off-peak clock. */
export interface SessionCostTimeTokens {
  peak: SessionCostTokens;
  offPeak: SessionCostTokens;
}

export interface SessionCostInput {
  tokens: SessionCostTokens;
  /** When known, each timestamp's tokens are priced at that hour's rate. */
  timeTokens?: SessionCostTimeTokens | null;
  cost?: number;
  costBreakdown?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
  };
  model?: SessionCostModel | null;
  /** Latest live price for the model (models.dev); wins over the built-in official list. */
  price?: LiveModelPrice | null;
}

export interface SessionCostLine {
  key: SessionCostLineKey;
  tokens: number;
  cost: number | null;
  ratePerMillion: number | null;
  /** This line's share of the total cost (0–100); null when no cost was billed. */
  costShare: number | null;
}

export interface SessionCostEstimate {
  currency: SessionCostCurrency;
  source: "official" | "live" | "usage";
  providerName?: string;
  modelName?: string;
  /** When the live price catalog was fetched (ms epoch). */
  fetchedAt?: number;
  offPeakFactor?: number;
  lines: SessionCostLine[];
  /** Actual total cost after applying each usage's peak or off-peak rate. */
  total: number;
  /** Actual cost of usage that happened during peak hours (official time-of-day pricing only). */
  peakCost?: number;
  /** Actual cost of usage that happened during off-peak hours (official time-of-day pricing only). */
  offPeakCost?: number;
  /** Cache reads over input-class tokens, as a percentage (0–100). */
  cacheHitRate: number | null;
  /** Uncached input over all tokens, as a percentage (0–100). */
  uncachedShare: number | null;
  /** Output over all tokens, as a percentage (0–100). */
  outputShare: number | null;
  /** Cost for one million tokens of all kinds. */
  costPerMillion: number | null;
}

const LINE_KEYS: readonly SessionCostLineKey[] = ["input", "cacheRead", "output", "cacheWrite"];

const BEIJING_OFFSET_MS = 8 * 3_600_000;

function beijingMinuteOfDay(timeMs: number): number {
  const date = new Date(timeMs + BEIJING_OFFSET_MS);
  return date.getUTCHours() * 60 + date.getUTCMinutes();
}

function beijingDateKey(timeMs: number): string {
  const date = new Date(timeMs + BEIJING_OFFSET_MS);
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${date.getUTCFullYear()}-${month}-${day}`;
}

/**
 * DeepSeek's official peak-hours rule (Beijing time, UTC+8):
 * Monday–Friday, excluding Chinese public holidays, 09:00–12:00 and 14:00–18:00
 * are peak; every other time — lunch break, nights, weekends and Chinese public
 * holidays all day (including 调休 rest dates) — is off-peak, at half the peak
 * rate. DeepSeek's rule names Monday–Friday and weekends explicitly, so a 调休
 * make-up workday that falls on a weekend stays off-peak.
 */
export function isOffPeakUsageTime(timeMs: number | null | undefined): boolean {
  if (typeof timeMs !== "number" || !Number.isFinite(timeMs)) return false;
  const date = new Date(timeMs + BEIJING_OFFSET_MS);
  const day = date.getUTCDay();
  if (day === 0 || day === 6) return true;
  if (CHINA_PUBLIC_HOLIDAYS.has(beijingDateKey(timeMs))) return true;
  const minuteOfDay = beijingMinuteOfDay(timeMs);
  const peak = (minuteOfDay >= 9 * 60 && minuteOfDay < 12 * 60)
    || (minuteOfDay >= 14 * 60 && minuteOfDay < 18 * 60);
  return !peak;
}

/** The official price list for a model pi-web knows, or null for another model. */
export function officialPricingForModel(model?: SessionCostModel | null): OfficialPriceTable | null {
  if (!model) return null;
  const id = `${model.provider ?? ""}/${model.modelId ?? ""}`.toLowerCase().replace(/[\s_]+/g, "-");
  if (id.includes("deepseek-v4.1-flash") || id.includes("deepseek-flash")) return DEEPSEEK_V41_FLASH_OFFICIAL;
  return null;
}

function tokenTotal(tokens: SessionCostTokens): number {
  const summed = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
  return typeof tokens.total === "number" && tokens.total > 0 ? tokens.total : summed;
}

function sharesAndRate(tokens: SessionCostTokens, total: number, cost: number) {
  const inputClass = tokens.input + tokens.cacheRead + tokens.cacheWrite;
  return {
    cacheHitRate: tokens.cacheRead + tokens.cacheWrite > 0 && inputClass > 0
      ? (tokens.cacheRead / inputClass) * 100
      : null,
    uncachedShare: total > 0 ? (tokens.input / total) * 100 : null,
    outputShare: total > 0 ? (tokens.output / total) * 100 : null,
    costPerMillion: total > 0 ? (cost / total) * 1_000_000 : null,
  };
}

export function estimateSessionCost(input: SessionCostInput | null | undefined): SessionCostEstimate | null {
  if (!input) return null;
  const tokens: SessionCostTokens = {
    input: input.tokens.input ?? 0,
    output: input.tokens.output ?? 0,
    cacheRead: input.tokens.cacheRead ?? 0,
    cacheWrite: input.tokens.cacheWrite ?? 0,
    ...(input.tokens.total !== undefined ? { total: input.tokens.total } : {}),
  };
  const total = tokenTotal(tokens);
  const reportedCost = input.cost ?? 0;
  if (total <= 0 && !(reportedCost > 0)) return null;

  const live = input.price && (
    input.price.input > 0 || input.price.output > 0 || input.price.cacheRead > 0 || input.price.cacheWrite > 0
  ) ? input.price : null;
  const official = officialPricingForModel(input.model);
  // A gateway re-listing DeepSeek V4.1 Flash does not replace DeepSeek's official
  // CNY peak/off-peak list; only DeepSeek's own models.dev entry may update it live.
  const liveIsOfficialProvider = Boolean(
    official && live && (live.providerId ?? "").trim().toLowerCase() === "deepseek",
  );
  // DeepSeek's own models.dev entry has no off-peak metadata: inherit the
  // built-in half-price window so its live rates still split peak/off-peak by
  // each usage's timestamp instead of billing every token at peak.
  const list = live && (!official || liveIsOfficialProvider)
    ? {
        ...live,
        ...(live.offPeakFactor === undefined && official ? { offPeakFactor: official.offPeakFactor } : {}),
      }
    : official
      ? {
          ...official,
          source: "official",
          modelId: input.model?.modelId ?? "",
          ...(input.model?.provider ? { providerId: input.model.provider } : {}),
        }
      : null;
  if (list && total > 0) {
    const offPeakFactor = list.offPeakFactor;
    const timePricing = offPeakFactor !== undefined;
    const buckets = timePricing && input.timeTokens ? input.timeTokens : null;
    let peakCost = 0;
    let offPeakCost = 0;
    const rawLines: SessionCostLine[] = LINE_KEYS.map((key) => {
      const count = tokens[key];
      const rate = list[key];
      if (!timePricing) {
        const cost = (count * rate) / 1_000_000;
        return { key, tokens: count, cost, ratePerMillion: rate, costShare: null };
      }
      const bucketCount = buckets ? buckets.peak[key] + buckets.offPeak[key] : 0;
      const peakCount = buckets && bucketCount > 0 ? buckets.peak[key] : count;
      const offPeakCount = buckets && bucketCount > 0 ? buckets.offPeak[key] : 0;
      const peakPart = (peakCount * rate) / 1_000_000;
      const offPeakPart = (offPeakCount * rate * offPeakFactor) / 1_000_000;
      peakCost += peakPart;
      offPeakCost += offPeakPart;
      const billedTokens = peakCount + offPeakCount;
      const cost = peakPart + offPeakPart;
      return {
        key,
        tokens: count,
        cost,
        // Effective rate when usage spans both windows; the list rate otherwise.
        ratePerMillion: billedTokens > 0 ? (cost / billedTokens) * 1_000_000 : rate,
        costShare: null,
      };
    });
    const totalCost = rawLines.reduce((sum, line) => sum + (line.cost ?? 0), 0);
    const lines = rawLines.map((line) => ({
      ...line,
      costShare: totalCost > 0 && line.cost !== null ? (line.cost / totalCost) * 100 : null,
    }));
    const officialSource = list.source === "official";
    return {
      currency: list.currency,
      source: officialSource ? "official" : "live",
      ...(list.providerName ? { providerName: list.providerName } : {}),
      ...(list.modelName ? { modelName: list.modelName } : {}),
      ...(list.fetchedAt !== undefined ? { fetchedAt: list.fetchedAt } : {}),
      ...(offPeakFactor !== undefined ? { offPeakFactor } : {}),
      lines,
      total: totalCost,
      ...(buckets && offPeakFactor !== undefined ? { peakCost, offPeakCost } : {}),
      ...sharesAndRate(tokens, total, totalCost),
    };
  }

  const breakdown = input.costBreakdown;
  const breakdownSum = breakdown
    ? breakdown.input + breakdown.output + breakdown.cacheRead + breakdown.cacheWrite
    : 0;
  if (breakdown && breakdownSum > 0) {
    const reportedTotal = reportedCost > 0 ? reportedCost : breakdownSum;
    const lines: SessionCostLine[] = LINE_KEYS.map((key) => {
      const count = tokens[key];
      const cost = breakdown[key];
      return {
        key,
        tokens: count,
        cost,
        // Effective price the provider charged for this line, per million tokens.
        ratePerMillion: count > 0 ? (cost / count) * 1_000_000 : null,
        costShare: reportedTotal > 0 ? (cost / reportedTotal) * 100 : null,
      };
    });
    return {
      currency: "USD",
      source: "usage",
      lines,
      total: reportedTotal,
      ...sharesAndRate(tokens, total, reportedTotal),
    };
  }
  if (reportedCost > 0) {
    return {
      currency: "USD",
      source: "usage",
      lines: [],
      total: reportedCost,
      ...sharesAndRate(tokens, total, reportedCost),
    };
  }
  return null;
}

function symbolOf(currency: SessionCostCurrency): string {
  return currency === "CNY" ? "¥" : "$";
}

function trimNumber(value: number, digits: number): string {
  return String(Number(value.toFixed(digits)));
}

/** ¥14.57 · <¥0.01 · $0.12: null when nothing is billed. */
export function formatSessionCost(value: number, currency: SessionCostCurrency): string | null {
  if (!(value > 0)) return null;
  const symbol = symbolOf(currency);
  return value < 0.01 ? `<${symbol}0.01` : `${symbol}${value.toFixed(2)}`;
}

/** ¥2/M · ¥0.04/M: a price list entry. */
export function formatRatePerMillion(value: number, currency: SessionCostCurrency): string {
  return `${symbolOf(currency)}${trimNumber(value, 4)}/M`;
}

/** ¥0.184/M: one million tokens of all kinds. */
export function formatCostPerMillion(value: number, currency: SessionCostCurrency): string | null {
  if (!(value > 0)) return null;
  return `${symbolOf(currency)}${trimNumber(value, 3)}/M`;
}

/** 5.56%: a share of tokens or cost; `digits` defaults to two decimals. */
export function formatSharePercent(value: number | null | undefined, digits = 2): string | null {
  return typeof value === "number" && Number.isFinite(value) ? `${value.toFixed(digits)}%` : null;
}
