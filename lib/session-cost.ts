/**
 * Conversation cost estimates: itemized costs from pi's reported usage cost, and
 * the official DeepSeek V4.1 Flash peak/off-peak price list in CNY. All display
 * formatting is pure, so the toolbar, session info popover and agent switcher
 * show the same numbers.
 */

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

export interface SessionCostInput {
  tokens: SessionCostTokens;
  cost?: number;
  costBreakdown?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
  };
  model?: SessionCostModel | null;
}

export interface SessionCostLine {
  key: SessionCostLineKey;
  tokens: number;
  cost: number | null;
  ratePerMillion: number | null;
}

export interface SessionCostEstimate {
  currency: SessionCostCurrency;
  source: "official" | "usage";
  lines: SessionCostLine[];
  peakTotal: number;
  offPeakTotal?: number;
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

/** The official price list for a model pi-web knows, or null for another model. */
export function officialPricingForModel(model?: SessionCostModel | null): OfficialPriceTable | null {
  if (!model) return null;
  const id = `${model.provider ?? ""}/${model.modelId ?? ""}`.toLowerCase().replace(/[\s_]+/g, "-");
  if (id.includes("deepseek-v4.1-flash")) return DEEPSEEK_V41_FLASH_OFFICIAL;
  return null;
}

function tokenTotal(tokens: SessionCostTokens): number {
  const summed = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
  return typeof tokens.total === "number" && tokens.total > 0 ? tokens.total : summed;
}

function sharesAndRate(tokens: SessionCostTokens, total: number, peakTotal: number) {
  const inputClass = tokens.input + tokens.cacheRead + tokens.cacheWrite;
  return {
    cacheHitRate: inputClass > 0 ? (tokens.cacheRead / inputClass) * 100 : null,
    uncachedShare: total > 0 ? (tokens.input / total) * 100 : null,
    outputShare: total > 0 ? (tokens.output / total) * 100 : null,
    costPerMillion: total > 0 ? (peakTotal / total) * 1_000_000 : null,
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

  const official = officialPricingForModel(input.model);
  if (official && total > 0) {
    const lines: SessionCostLine[] = LINE_KEYS.map((key) => {
      const count = tokens[key];
      const rate = official[key];
      return {
        key,
        tokens: count,
        cost: (count * rate) / 1_000_000,
        ratePerMillion: rate,
      };
    });
    const peakTotal = lines.reduce((sum, line) => sum + (line.cost ?? 0), 0);
    return {
      currency: official.currency,
      source: "official",
      lines,
      peakTotal,
      offPeakTotal: peakTotal * official.offPeakFactor,
      ...sharesAndRate(tokens, total, peakTotal),
    };
  }

  const breakdown = input.costBreakdown;
  const breakdownSum = breakdown
    ? breakdown.input + breakdown.output + breakdown.cacheRead + breakdown.cacheWrite
    : 0;
  if (breakdown && breakdownSum > 0) {
    const lines: SessionCostLine[] = LINE_KEYS.map((key) => {
      const count = tokens[key];
      const cost = breakdown[key];
      return {
        key,
        tokens: count,
        cost,
        // Effective price the provider charged for this line, per million tokens.
        ratePerMillion: count > 0 ? (cost / count) * 1_000_000 : null,
      };
    });
    const peakTotal = reportedCost > 0 ? reportedCost : breakdownSum;
    return {
      currency: "USD",
      source: "usage",
      lines,
      peakTotal,
      ...sharesAndRate(tokens, total, peakTotal),
    };
  }
  if (reportedCost > 0) {
    return {
      currency: "USD",
      source: "usage",
      lines: [],
      peakTotal: reportedCost,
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

/** 5.56%: a share of tokens. */
export function formatSharePercent(value: number | null | undefined): string | null {
  return typeof value === "number" && Number.isFinite(value) ? `${value.toFixed(2)}%` : null;
}
