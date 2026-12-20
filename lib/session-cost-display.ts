import type { MessageKey, Translate } from "./i18n/types";
import {
  formatCostPerMillion,
  formatRatePerMillion,
  formatSessionCost,
  formatSharePercent,
  type SessionCostEstimate,
  type SessionCostLineKey,
} from "./session-cost";

const TOKEN_LABEL_KEYS: Record<SessionCostLineKey, MessageKey> = {
  input: "session.uncachedInput",
  cacheRead: "session.cacheRead",
  output: "session.output",
  cacheWrite: "session.cacheWrite",
};

export function sessionTokenLabelKey(key: SessionCostLineKey): MessageKey {
  return TOKEN_LABEL_KEYS[key];
}

/** One line's formatted cost in the estimate's currency, or null when the line is free/unknown. */
export function sessionCostItemValue(estimate: SessionCostEstimate, key: SessionCostLineKey): string | null {
  const line = estimate.lines.find((item) => item.key === key);
  if (!line || line.cost === null) return null;
  return formatSessionCost(line.cost, estimate.currency);
}

/** "4,396,291 × ¥2/M = ¥8.79": one tooltip line for each billed category. */
export function sessionCostItemDetailLines(estimate: SessionCostEstimate, t: Translate, locale: string): string[] {
  const out: string[] = [];
  for (const line of estimate.lines) {
    if (!(line.tokens > 0) || line.cost === null) continue;
    const cost = formatSessionCost(line.cost, estimate.currency);
    if (!cost) continue;
    const count = line.tokens.toLocaleString(locale);
    const rate = line.ratePerMillion !== null && line.ratePerMillion > 0
      ? formatRatePerMillion(line.ratePerMillion, estimate.currency)
      : null;
    const share = formatSharePercent(line.costShare, 1);
    out.push(`${t(TOKEN_LABEL_KEYS[line.key])}: ${rate ? `${count} × ${rate} = ${cost}` : `${count} = ${cost}`}${share ? ` (${share})` : ""}`);
  }
  return out;
}

/**
 * The cost totals and share lines shared by the session info popover and tooltips:
 * peak/off-peak (official price list) or total cost (provider usage), cost per M,
 * uncached-input share and output share.
 */
export function sessionCostMetricRows(estimate: SessionCostEstimate, t: Translate): [string, string][] {
  const rows: [string, string][] = [];
  const total = formatSessionCost(estimate.peakTotal, estimate.currency);
  if (total) rows.push([t(estimate.source === "official" ? "session.costPeak" : "session.cost"), total]);
  if (estimate.offPeakTotal !== undefined) {
    const offPeak = formatSessionCost(estimate.offPeakTotal, estimate.currency);
    if (offPeak) rows.push([t("session.costOffPeak"), offPeak]);
  }
  if (estimate.costPerMillion !== null) {
    const perM = formatCostPerMillion(estimate.costPerMillion, estimate.currency);
    if (perM) rows.push([t("session.costPerMillion"), perM]);
  }
  const uncached = formatSharePercent(estimate.uncachedShare);
  if (uncached) rows.push([t("session.uncachedShare"), uncached]);
  const output = formatSharePercent(estimate.outputShare);
  if (output) rows.push([t("session.outputShare"), output]);
  return rows;
}
