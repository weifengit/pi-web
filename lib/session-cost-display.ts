import type { MessageKey, Translate } from "./i18n/types";
import {
  formatCostPerMillion,
  formatRatePerMillion,
  formatSessionCost,
  formatSharePercent,
  type SessionCostEstimate,
  type SessionCostLineKey,
} from "./session-cost";
import type { SessionContentCounts, SessionContentTokens, SessionRolePromptStats } from "./session-stats";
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
  | "other"
  | "residual";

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
  residual: "session.breakdown.residual",
};

export interface UsageDetailRow {
  key: UsageDetailKey;
  tokens: number;
  /** Average tokens per occurrence / request for this row. */
  singleTokens: number;
  times: number;
  share: number | null;
}

export interface UsageDetailInput {
  kind: "input" | "cacheRead";
  totalTokens: number;
  contentTokens?: SessionContentTokens | null;
  counts?: SessionContentCounts | null;
  breakdown?: ContextBreakdown | null;
  rolePrompt?: SessionRolePromptStats | null;
  cacheReadRequests?: number;
  requests?: number;
}

type DetailPartKey = UsageDetailKey;
interface PartWeight {
  key: DetailPartKey;
  weight: number;
  times: number;
}

/** Integer apportionment: rows sum exactly to `total` (largest remainder method). */
function apportion(total: number, parts: { key: UsageDetailKey; weight: number; times: number }[]): { key: UsageDetailKey; tokens: number; times: number }[] {
  const active = parts.filter((part) => part.weight > 0 && part.times > 0);
  const weightSum = active.reduce((sum, part) => sum + part.weight, 0);
  if (!(total > 0) || !(weightSum > 0)) return [];
  const target = Math.round(total);
  const exact = active.map((part) => ({ part, value: (part.weight / weightSum) * target }));
  const rows = exact.map(({ part, value }) => ({
    key: part.key,
    tokens: Math.floor(value),
    times: part.times,
    remainder: value - Math.floor(value),
  }));
  let remaining = target - rows.reduce((sum, row) => sum + row.tokens, 0);
  const order = [...rows].sort((left, right) => right.remainder - left.remainder);
  for (let index = 0; remaining > 0 && index < order.length; index++, remaining--) {
    order[index % order.length].tokens += 1;
  }
  return rows.map(({ key, tokens, times }) => ({ key, tokens, times }));
}

/**
 * Classify one billed input line (uncached input or cache read) into the
 * current context parts and message roles, with each row's average tokens per
 * occurrence and its occurrence count. Input rows sum to the billed line; the
 * conversation roles share the reported conversation context total and the
 * remaining uncached tokens are listed as cache misses / unclassified. Cache
 * reads scale the repeated context weights to the billed cache-read total.
 * Never the raw message text.
 */
export function buildUsageDetailRows(input: UsageDetailInput): UsageDetailRow[] {
  const { kind, totalTokens, breakdown, contentTokens, counts, rolePrompt, requests } = input;
  if (!(totalTokens > 0)) return [];
  const cacheReadRequests = input.cacheReadRequests && input.cacheReadRequests > 0 ? input.cacheReadRequests : 0;
  const requestCount = requests && requests > 0 ? requests : 1;
  const roleCounts: SessionContentCounts = counts ?? {
    user: contentTokens?.user ? 1 : 0,
    assistant: contentTokens?.assistant ? 1 : 0,
    toolResult: contentTokens?.toolResult ? 1 : 0,
    compaction: contentTokens?.compaction ? 1 : 0,
    other: contentTokens?.other ? 1 : 0,
  };
  const roleTokens = contentTokens ?? { user: 0, assistant: 0, toolResult: 0, compaction: 0, other: 0 };
  const staticParts: { key: UsageDetailKey; value: number | null }[] = [
    { key: "piPrompt", value: breakdown?.piPrompt ?? null },
    { key: "piTools", value: breakdown?.piTools ?? null },
    { key: "piAgents", value: breakdown?.piAgents ?? null },
    { key: "piSkills", value: breakdown?.piSkills ?? null },
    { key: "projectAgents", value: breakdown?.projectAgents ?? null },
    { key: "projectSkills", value: breakdown?.projectSkills ?? null },
  ];
  const staticSum = staticParts.reduce((sum, part) => sum + (typeof part.value === "number" && part.value > 0 ? part.value : 0), 0);
  const roleKeyFor = {
    user: "userMessages" as const,
    assistant: "assistantReplies" as const,
    toolResult: "toolResults" as const,
    compaction: "compaction" as const,
    other: "other" as const,
  };
  const roles: readonly (keyof SessionContentTokens)[] = ["user", "assistant", "toolResult", "compaction", "other"];
  if (kind === "input") {
    const staticWeights = staticParts
      .filter((part): part is { key: UsageDetailKey; value: number } => typeof part.value === "number" && part.value > 0)
      .map((part) => ({
        key: part.key,
        value: part.value,
        times: 1,
      }));
    const conversationRaw = breakdown?.conversation ?? null;
    const rawRoleWeights = roles.map((role) => roleTokens[role] ?? 0);
    const rawRoleSum = rawRoleWeights.reduce((sum, value) => sum + value, 0);
    const conversation = conversationRaw !== null ? conversationRaw : rawRoleSum;
    const known = staticSum + conversation;
    const useContextTargets = breakdown !== null && breakdown !== undefined && known > 0;
    let staticTarget = staticSum;
    let conversationTarget = conversation;
    let residual = 0;
    if (useContextTargets && known <= totalTokens) {
      residual = totalTokens - known;
    } else if (useContextTargets && known > totalTokens && known > 0) {
      const scale = totalTokens / known;
      staticTarget *= scale;
      conversationTarget *= scale;
    } else {
      // No context breakdown: classify the billed line from content weights and
      // leave the unestimated remainder unclassified.
      staticTarget = 0;
      conversationTarget = Math.min(totalTokens, rawRoleSum);
      residual = Math.max(0, totalTokens - conversationTarget);
    }
    const parts: PartWeight[] = [];
    if (staticTarget > 0 && staticWeights.length > 0) {
      for (const part of staticWeights) {
        parts.push({
          key: part.key,
          weight: staticTarget * (part.value / staticSum),
          times: 1,
        });
      }
    }
    const roleWeightTotal = rawRoleSum > 0
      ? rawRoleSum
      : roles.reduce((sum, role) => sum + Math.max(0, roleCounts[role]), 0);
    if (conversationTarget > 0 && roleWeightTotal > 0) {
      for (const [index, role] of roles.entries()) {
        const raw = rawRoleSum > 0 ? rawRoleWeights[index] : Math.max(0, roleCounts[role]);
        if (!(raw > 0)) continue;
        parts.push({
          key: roleKeyFor[role],
          weight: conversationTarget * (raw / roleWeightTotal),
          times: Math.max(1, roleCounts[role]),
        });
      }
    }
    if (residual > 0) parts.push({ key: "residual", weight: residual, times: 1 });
    const allocated = apportion(totalTokens, parts);
    return allocated.map((row) => ({
      key: row.key,
      tokens: row.tokens,
      times: row.times,
      singleTokens: row.times > 0 ? row.tokens / row.times : row.tokens,
      share: (row.tokens / Math.round(totalTokens)) * 100,
    }));
  }

  // Cache read: static components once per cached request plus each role's
  // share of accumulated prompt tokens, scaled to the billed cache-read total.
  const cachedRequests = Math.max(1, cacheReadRequests);
  const staticWeights = staticParts
    .filter((part): part is { key: UsageDetailKey; value: number } => typeof part.value === "number" && part.value > 0)
    .map((part) => ({
      key: part.key,
      weight: part.value * cachedRequests,
      times: cachedRequests,
    }));
  const promptTokens = rolePrompt?.tokens;
  const promptRequests = rolePrompt?.requests;
  const roleFallback = Math.max(1, requestCount - 1);
  const roleWeights = roles
    .map((role) => {
      const raw = promptTokens?.[role] && promptTokens[role] > 0
        ? promptTokens[role]
        : (roleTokens[role] ?? 0) * Math.max(1, Math.min(roleFallback, requestCount - 1));
      const totalRaw = raw > 0 ? raw : (roleTokens[role] ?? 0);
      const times = promptRequests?.[role] && promptRequests[role] > 0
        ? promptRequests[role]
        : Math.max(1, roleCounts[role]);
      return { key: roleKeyFor[role], weight: totalRaw, times };
    })
    .filter((part) => part.weight > 0);
  const staticTotal = staticWeights.reduce((sum, part) => sum + part.weight, 0);
  const round = (value: number) => Math.round(value);
  if (staticWeights.length === 0 && roleWeights.length === 0) {
    return [{
      key: "residual",
      tokens: round(totalTokens),
      singleTokens: totalTokens,
      times: 1,
      share: 100,
    }];
  }
  if (staticTotal >= totalTokens) {
    const allocated = apportion(totalTokens, [...staticWeights, ...roleWeights]);
    return allocated.map((row) => ({
      key: row.key,
      tokens: row.tokens,
      times: row.times,
      singleTokens: row.times > 0 ? row.tokens / row.times : row.tokens,
      share: (row.tokens / round(totalTokens)) * 100,
    }));
  }
  const staticRows = staticWeights.map((part) => ({
    key: part.key,
    tokens: round(part.weight),
    times: part.times,
  }));
  const usedStatic = staticRows.reduce((sum, row) => sum + row.tokens, 0);
  const remaining = round(totalTokens) - usedStatic;
  const roleRows = roleWeights.length > 0 && remaining > 0
    ? apportion(remaining, roleWeights)
    : [];
  const rows = [...staticRows, ...roleRows];
  return rows.map((row) => ({
    key: row.key,
    tokens: row.tokens,
    times: row.times,
    singleTokens: row.times > 0 ? row.tokens / row.times : row.tokens,
    share: (row.tokens / round(totalTokens)) * 100,
  }));
}
