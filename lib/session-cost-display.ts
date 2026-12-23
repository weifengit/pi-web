import type { MessageKey, Translate } from "./i18n/types";
import {
  formatCostPerMillion,
  formatRatePerMillion,
  formatSessionCost,
  formatSharePercent,
  type SessionCostEstimate,
  type SessionCostLineKey,
} from "./session-cost";
import type { SessionContentTokens } from "./session-stats";
import type { ContextBreakdown } from "./context-breakdown";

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
  if (estimate.peakCost !== undefined && estimate.offPeakCost !== undefined) {
    const peak = formatSessionCost(estimate.peakCost, estimate.currency);
    const offPeak = formatSessionCost(estimate.offPeakCost, estimate.currency);
    if (peak) rows.push([t("session.costPeak"), peak]);
    if (offPeak) rows.push([t("session.costOffPeak"), offPeak]);
  } else {
    const total = formatSessionCost(estimate.total, estimate.currency);
    if (total) rows.push([t(estimate.source === "official" ? "session.costPeak" : "session.cost"), total]);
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


export type UsageDetailKey =
  | "piPrompt"
  | "piTools"
  | "piAgents"
  | "piSkills"
  | "projectAgents"
  | "projectSkills"
  | "userMessages"
  | "assistantReplies"
  | "toolResults"
  | "compaction"
  | "other";

export const USAGE_DETAIL_LABEL_KEYS: Record<UsageDetailKey, MessageKey> = {
  piPrompt: "session.context.systemPrompt",
  piTools: "session.context.tools",
  piAgents: "session.context.piAgents",
  piSkills: "session.context.piSkills",
  projectAgents: "session.context.projectAgents",
  projectSkills: "session.context.projectSkills",
  userMessages: "session.breakdown.userMessages",
  assistantReplies: "session.breakdown.assistantReplies",
  toolResults: "session.breakdown.toolResults",
  compaction: "session.breakdown.compaction",
  other: "session.context.other",
};

export interface UsageDetailRow {
  key: UsageDetailKey;
  tokens: number;
  share: number | null;
}

/**
 * Classify one billed input line (uncached input or cache read) into the
 * current context parts and message roles. Input is estimated from the log's
 * content; cache reads are that repeated context weighted by how often each
 * part was provided, scaled to the provider's actual cache-read total. Never
 * the raw message text.
 */
export function buildUsageDetailRows(
  kind: "input" | "cacheRead",
  totalTokens: number,
  contentTokens: SessionContentTokens | null | undefined,
  breakdown: ContextBreakdown | null | undefined,
  requests: number,
): UsageDetailRow[] {
  if (!(totalTokens > 0)) return [];
  const requestsCount = Number.isFinite(requests) && requests > 0 ? requests : 1;
  const weights: [UsageDetailKey, number][] = [];
  const add = (key: UsageDetailKey, weight: number) => {
    if (!(weight > 0)) return;
    const current = weights.find((entry) => entry[0] === key);
    if (current) current[1] += weight;
    else weights.push([key, weight]);
  };
  if (breakdown) {
    const staticParts: [UsageDetailKey, number | null][] = [
      ["piPrompt", breakdown.piPrompt],
      ["piTools", breakdown.piTools],
      ["piAgents", breakdown.piAgents],
      ["piSkills", breakdown.piSkills],
      ["projectAgents", breakdown.projectAgents],
      ["projectSkills", breakdown.projectSkills],
    ];
    for (const [key, tokens] of staticParts) {
      if (typeof tokens !== "number" || tokens <= 0) continue;
      add(key, kind === "cacheRead" ? tokens * Math.max(0, requestsCount - 1) : tokens);
    }
  }
  if (contentTokens) {
    add("userMessages", contentTokens.user);
    add("assistantReplies", contentTokens.assistant);
    add("toolResults", contentTokens.toolResult);
    add("compaction", contentTokens.compaction);
    add("other", contentTokens.other);
  }
  const weightSum = weights.reduce((sum, [, weight]) => sum + weight, 0);
  if (!(weightSum > 0)) return [];
  if (kind === "input" && weightSum < totalTokens) {
    add("other", totalTokens - weightSum);
  }
  const finalSum = weights.reduce((sum, [, weight]) => sum + weight, 0);
  const scale = totalTokens / finalSum;
  return weights.map(([key, weight]): UsageDetailRow => ({
    key,
    tokens: weight * scale,
    share: (weight / finalSum) * 100,
  }));
}
