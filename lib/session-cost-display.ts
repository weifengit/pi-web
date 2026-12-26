import type { MessageKey, Translate } from "./i18n/types";
import {
  formatCostPerMillion,
  formatRatePerMillion,
  formatSessionCost,
  formatSharePercent,
  type SessionCostEstimate,
  type SessionCostLineKey,
} from "./session-cost";
import type { SessionContentCounts, SessionContentTokens, SessionOutputTypes, SessionRequestProfile, SessionRolePromptStats } from "./session-stats";
import type { SessionCostTokens } from "./session-cost";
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
  const symbol = estimate.currency === "CNY" ? "¥" : "$";
  const costText = (value: number) => formatSessionCost(value, estimate.currency) ?? `${symbol}0.00`;
  if (estimate.peakCost !== undefined && estimate.offPeakCost !== undefined) {
    rows.push([t("session.totalCost"), costText(estimate.total)]);
    rows.push([t("session.costPeak"), costText(estimate.peakCost)]);
    rows.push([t("session.costOffPeak"), costText(estimate.offPeakCost)]);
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


export type UsageCategoryKey =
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
  | "outputThinking"
  | "outputText"
  | "outputToolCalls"
  | "outputOther";

export const USAGE_CATEGORY_LABEL_KEYS: Record<UsageCategoryKey, MessageKey> = {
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
  outputThinking: "session.output.thinking",
  outputText: "session.output.text",
  outputToolCalls: "session.output.toolCalls",
  outputOther: "session.output.other",
};

export const USAGE_CATEGORY_ORDER: readonly UsageCategoryKey[] = [
  "piPrompt",
  "piTools",
  "piAgents",
  "piSkills",
  "projectAgents",
  "projectSkills",
  "userMessages",
  "assistantReplies",
  "toolResults",
  "compaction",
  "other",
  "outputThinking",
  "outputText",
  "outputToolCalls",
  "outputOther",
];

export const INPUT_CATEGORY_KEYS: readonly UsageCategoryKey[] = [
  "piPrompt",
  "piTools",
  "piAgents",
  "piSkills",
  "projectAgents",
  "projectSkills",
  "userMessages",
  "assistantReplies",
  "toolResults",
  "compaction",
  "other",
];

export const OUTPUT_CATEGORY_KEYS: readonly UsageCategoryKey[] = [
  "outputThinking",
  "outputText",
  "outputToolCalls",
  "outputOther",
];

export interface UsageMatrixCell {
  tokens: number;
  /** Average tokens per request/occurrence; null for the current-context snapshot. */
  singleTokens: number | null;
  times: number;
}

export interface UsageMatrixRow {
  key: UsageCategoryKey;
  labelKey: MessageKey;
  /** Output sub-rows sit under the assistant reply row. */
  indent: boolean;
  cells: {
    context: UsageMatrixCell;
    input: UsageMatrixCell;
    cacheRead: UsageMatrixCell;
    output: UsageMatrixCell;
  };
}

export interface UsageMatrix {
  rows: UsageMatrixRow[];
  totals: {
    context: number | null;
    input: number;
    cacheRead: number;
    output: number;
  };
}

export interface UsageMatrixInput {
  tokens: SessionCostTokens;
  breakdown?: ContextBreakdown | null;
  contentTokens?: SessionContentTokens | null;
  contentCounts?: SessionContentCounts | null;
  requestProfile?: SessionRequestProfile[] | null;
  rolePrompt?: SessionRolePromptStats | null;
  systemRequests?: number | null;
  conversationRequests?: number | null;
  requests?: number | null;
  cacheReadRequests?: number | null;
}

const ROLE_KEY: Record<keyof SessionContentTokens, UsageCategoryKey> = {
  user: "userMessages",
  assistant: "assistantReplies",
  toolResult: "toolResults",
  compaction: "compaction",
  other: "other",
};
const ROLES: readonly (keyof SessionContentTokens)[] = ["user", "assistant", "toolResult", "compaction", "other"];
const STATIC_KEYS: readonly UsageCategoryKey[] = [
  "piPrompt",
  "piTools",
  "piAgents",
  "piSkills",
  "projectAgents",
  "projectSkills",
];

function emptyRoleTokens(): SessionContentTokens {
  return { user: 0, assistant: 0, toolResult: 0, compaction: 0, other: 0 };
}

/** Integer apportionment: rows sum exactly to `total` (largest remainder method). */
function apportion(
  total: number,
  parts: { key: UsageCategoryKey; weight: number; times: number }[],
): { key: UsageCategoryKey; tokens: number; times: number }[] {
  const active = parts.filter((part) => part.weight > 0);
  const weightSum = active.reduce((sum, part) => sum + part.weight, 0);
  if (!(total > 0) || !(weightSum > 0)) return [];
  const target = Math.round(total);
  const exact = active.map((part) => ({ part, value: (part.weight / weightSum) * target }));
  const rows = exact.map(({ part, value }) => ({
    key: part.key,
    tokens: Math.floor(value),
    times: part.times > 0 ? part.times : 1,
    remainder: value - Math.floor(value),
  }));
  let remaining = target - rows.reduce((sum, row) => sum + row.tokens, 0);
  const order = [...rows].sort((left, right) => right.remainder - left.remainder);
  for (let index = 0; remaining > 0 && index < order.length; index++, remaining--) {
    order[index % order.length].tokens += 1;
  }
  return rows.map(({ key, tokens, times }) => ({ key, tokens, times }));
}

function addAllocation(
  weights: Map<UsageCategoryKey, number>,
  times: Map<UsageCategoryKey, number>,
  requestWeights: { key: UsageCategoryKey; weight: number }[],
  amount: number,
): void {
  if (!(amount > 0)) return;
  const active = requestWeights.filter((part) => part.weight > 0);
  const sum = active.reduce((total, part) => total + part.weight, 0);
  if (!(sum > 0)) return;
  const touched = new Set<UsageCategoryKey>();
  for (const part of active) {
    const share = amount * (part.weight / sum);
    weights.set(part.key, (weights.get(part.key) ?? 0) + share);
    touched.add(part.key);
  }
  for (const key of touched) times.set(key, (times.get(key) ?? 0) + 1);
}

function staticPartWeights(breakdown: ContextBreakdown | null | undefined): { key: UsageCategoryKey; tokens: number }[] {
  if (!breakdown) return [];
  const values: [UsageCategoryKey, number | null][] = [
    ["piPrompt", breakdown.piPrompt],
    ["piTools", breakdown.piTools],
    ["piAgents", breakdown.piAgents],
    ["piSkills", breakdown.piSkills],
    ["projectAgents", breakdown.projectAgents],
    ["projectSkills", breakdown.projectSkills],
  ];
  return values
    .filter((part): part is [UsageCategoryKey, number] => typeof part[1] === "number" && part[1] > 0)
    .map(([key, tokens]) => ({ key, tokens }));
}

function finalizeColumn(
  totalTokens: number,
  weights: Map<UsageCategoryKey, number>,
  times: Map<UsageCategoryKey, number>,
): { cells: Map<UsageCategoryKey, UsageMatrixCell>; total: number } {
  const rows = apportion(
    totalTokens,
    [...weights.entries()].map(([key, weight]) => ({ key, weight, times: times.get(key) ?? 1 })),
  );
  const cells = new Map<UsageCategoryKey, UsageMatrixCell>();
  const total = Math.round(totalTokens);
  for (const row of rows) {
    const count = row.times;
    cells.set(row.key, {
      tokens: row.tokens,
      singleTokens: count > 0 ? row.tokens / count : null,
      times: count,
    });
  }
  return { cells, total };
}

/**
 * One unified table for the session: the same full category list across the
 * current context, uncached input, cache reads and output. Uncached input and
 * cache reads are allocated per model request from `requestProfile` (new content,
 * then cache-miss re-reads), output from the assistant's block types, and the
 * current context from the context breakdown plus its role shares. Every column
 * is apportioned to its billed integer total, so rows always sum exactly.
 */
export function buildUsageMatrix(input: UsageMatrixInput): UsageMatrix {
  const breakdown = input.breakdown ?? null;
  const contentTokens = input.contentTokens ?? emptyRoleTokens();
  const staticParts = staticPartWeights(breakdown);
  const staticSum = staticParts.reduce((sum, part) => sum + part.tokens, 0);
  const requestProfiles = input.requestProfile ?? [];
  const requests = input.requests && input.requests > 0
    ? input.requests
    : Math.max(1, requestProfiles.length);
  const systemRequests = input.systemRequests && input.systemRequests > 0 ? input.systemRequests : requests;
  const conversationRequests = input.conversationRequests && input.conversationRequests > 0
    ? input.conversationRequests
    : requests;

  // Context snapshot shares: static parts plus role shares of reported conversation.
  const contextValues = new Map<UsageCategoryKey, UsageCellSeed>();
  for (const part of staticParts) contextValues.set(part.key, { tokens: part.tokens, times: systemRequests });
  const contextConversation = breakdown ? (breakdown.conversation ?? 0) : 0;
  const roleCounts = input.contentCounts ?? emptyRoleTokens();
  const roleWeights = ROLES.map((role) => contentTokens[role] ?? 0);
  const roleWeightSum = roleWeights.reduce((sum, value) => sum + value, 0);
  const contextRoles = apportion(
    contextConversation,
    ROLES.map((role, index) => ({
      key: ROLE_KEY[role],
      weight: roleWeightSum > 0 ? roleWeights[index] : roleCounts[role],
      times: input.rolePrompt?.requests[role] && input.rolePrompt.requests[role] > 0
        ? input.rolePrompt.requests[role]
        : conversationRequests,
    })),
  );
  for (const row of contextRoles) contextValues.set(row.key, { tokens: row.tokens, times: row.times });

  // Accumulate per-request allocations for the three billed lines.
  const inputWeights = new Map<UsageCategoryKey, number>();
  const inputTimes = new Map<UsageCategoryKey, number>();
  const cacheWeights = new Map<UsageCategoryKey, number>();
  const cacheTimes = new Map<UsageCategoryKey, number>();
  const outputWeights = new Map<UsageCategoryKey, number>();
  const outputTimes = new Map<UsageCategoryKey, number>();
  const outputKeyMap: Record<keyof SessionOutputTypes, UsageCategoryKey> = {
    thinking: "outputThinking",
    text: "outputText",
    toolCall: "outputToolCalls",
    other: "outputOther",
  };

  for (const request of requestProfiles) {
    const active = request.activeRoles ?? emptyRoleTokens();
    const newRoles = request.newRoles ?? emptyRoleTokens();
    const activeSum = ROLES.reduce((sum, role) => sum + (active[role] ?? 0), 0);
    const newSum = ROLES.reduce((sum, role) => sum + (newRoles[role] ?? 0), 0);
    const staticPresent = request.hasSystem && staticParts.length > 0;
    const staticWeights = staticPresent ? staticParts.map((part) => ({ key: part.key, weight: part.tokens })) : [];
    const activeWeights = ROLES.map((role) => ({ key: ROLE_KEY[role], weight: active[role] ?? 0 }));
    const fullContextWeights = [...staticWeights, ...activeWeights].filter((part) => part.weight > 0);
    const promptActual = request.input + request.cacheRead;
    const estimatedPrompt = (staticPresent ? staticSum : 0) + activeSum;
    const scale = estimatedPrompt > 0 && promptActual > 0 ? promptActual / estimatedPrompt : 1;
    const firstRequest = requestProfiles.indexOf(request) === 0;
    const freshStatic = firstRequest && staticPresent ? staticParts.map((part) => ({ key: part.key, weight: part.tokens })) : [];
    const freshRoleWeights = ROLES.map((role) => ({ key: ROLE_KEY[role], weight: newRoles[role] ?? 0 }));
    const freshWeights = [...freshStatic, ...freshRoleWeights].filter((part) => part.weight > 0);
    const freshSum = freshWeights.reduce((sum, part) => sum + part.weight, 0);
    if (request.input > 0) {
      if (freshSum > 0) {
        const freshActual = Math.min(request.input, freshSum * scale);
        addAllocation(inputWeights, inputTimes, freshWeights, freshActual);
        const miss = request.input - freshActual;
        if (miss > 0) addAllocation(inputWeights, inputTimes, fullContextWeights, miss);
      } else {
        addAllocation(inputWeights, inputTimes, fullContextWeights, request.input);
      }
    }
    if (request.cacheRead > 0) {
      const cachedRoles = ROLES.map((role) => ({
        key: ROLE_KEY[role],
        weight: Math.max(0, (active[role] ?? 0) - (newRoles[role] ?? 0)),
      }));
      const cachedWeights = [...staticWeights, ...cachedRoles].filter((part) => part.weight > 0);
      addAllocation(
        cacheWeights,
        cacheTimes,
        cachedWeights.length > 0 ? cachedWeights : fullContextWeights,
        request.cacheRead,
      );
    }
    if (request.output > 0) {
      const types = request.outputTypes ?? { thinking: 0, text: 0, toolCall: 0, other: 0 };
      const outputWeightsForRequest = (Object.keys(outputKeyMap) as (keyof SessionOutputTypes)[])
        .map((type) => ({ key: outputKeyMap[type], weight: types[type] ?? 0 }))
        .filter((part) => part.weight > 0);
      addAllocation(
        outputWeights,
        outputTimes,
        outputWeightsForRequest.length > 0
          ? outputWeightsForRequest
          : [{ key: "outputOther", weight: 1 }],
        request.output,
      );
    }
  }

  const inputColumn = finalizeColumn(input.tokens.input, inputWeights, inputTimes);
  const cacheColumn = finalizeColumn(input.tokens.cacheRead, cacheWeights, cacheTimes);
  const outputColumn = finalizeColumn(input.tokens.output, outputWeights, outputTimes);

  const tokenOf = (seed: UsageCellSeed | undefined): UsageMatrixCell => ({
    tokens: seed?.tokens ?? 0,
    singleTokens: null,
    times: seed?.times ?? 0,
  });
  const cellOf = (map: Map<UsageCategoryKey, UsageMatrixCell>, key: UsageCategoryKey): UsageMatrixCell => (
    map.get(key) ?? { tokens: 0, singleTokens: null, times: 0 }
  );

  const rows: UsageMatrixRow[] = USAGE_CATEGORY_ORDER.map((key) => {
    const isOutput = key.startsWith("output");
    return {
      key,
      labelKey: USAGE_CATEGORY_LABEL_KEYS[key],
      indent: isOutput,
      cells: {
        context: tokenOf(contextValues.get(key)),
        input: isOutput ? { tokens: 0, singleTokens: null, times: 0 } : cellOf(inputColumn.cells, key),
        cacheRead: isOutput ? { tokens: 0, singleTokens: null, times: 0 } : cellOf(cacheColumn.cells, key),
        output: isOutput ? cellOf(outputColumn.cells, key) : { tokens: 0, singleTokens: null, times: 0 },
      },
    };
  });
  const contextTotal = breakdown && typeof breakdown.total === "number" ? breakdown.total : null;
  return {
    rows,
    totals: {
      context: contextTotal,
      input: inputColumn.total,
      cacheRead: cacheColumn.total,
      output: outputColumn.total,
    },
  };
}

interface UsageCellSeed {
  tokens: number;
  times: number;
}

export interface UsageDetailRow {
  key: UsageCategoryKey;
  tokens: number;
  singleTokens: number;
  times: number;
  share: number | null;
}

export function buildUsageDetailRows(input: UsageMatrixInput & { kind: "input" | "cacheRead" }): UsageDetailRow[] {
  const matrix = buildUsageMatrix(input);
  const column = input.kind === "input" ? "input" : "cacheRead";
  const total = column === "input" ? matrix.totals.input : matrix.totals.cacheRead;
  const roleKeys = new Set<UsageCategoryKey>([
    "userMessages", "assistantReplies", "toolResults", "compaction", "other",
  ]);
  return matrix.rows
    .filter((row) => roleKeys.has(row.key) && row.cells[column].tokens > 0)
    .map((row) => ({
      key: row.key,
      tokens: row.cells[column].tokens,
      singleTokens: row.cells[column].singleTokens ?? row.cells[column].tokens,
      times: row.cells[column].times,
      share: total > 0 ? (row.cells[column].tokens / total) * 100 : null,
    }));
}
