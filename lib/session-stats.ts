import type { AgentMessage, AgentUsage, SessionContext, SessionEntry, SessionMessageEntry } from "./types";
import { isOffPeakUsageTime } from "./session-cost";
import { estimateContentTokens } from "./token-estimate";

export interface SessionTokenTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
}

export interface SessionTimeTokens {
  peak: SessionTokenTotals;
  offPeak: SessionTokenTotals;
}

export interface SessionContentTokens {
  /** Estimated tokens of the recorded messages by role, for usage detail breakdowns. */
  user: number;
  assistant: number;
  toolResult: number;
  compaction: number;
  other: number;
}

export interface SessionRolePromptStats {
  /** Estimated tokens each message role contributed to model prompts, summed over requests. */
  tokens: SessionContentTokens;
  /** Number of model requests whose context carried at least one message of each role. */
  requests: SessionContentTokens;
}

export interface SessionContentCounts {
  user: number;
  assistant: number;
  toolResult: number;
  compaction: number;
  other: number;
}

export interface SessionOutputTypes {
  thinking: number;
  text: number;
  toolCall: number;
  other: number;
}

/** One model request's billed totals and the estimated context/output composition around it. */
export interface SessionRequestProfile {
  input: number;
  cacheRead: number;
  output: number;
  /** Estimated role tokens in the prompt context (excluding static prompt/tools). */
  activeRoles: SessionContentTokens;
  /** Estimated role tokens newly added since the previous request. */
  newRoles: SessionContentTokens;
  hasSystem: boolean;
  /** Estimated assistant output tokens by content-block type. */
  outputTypes: SessionOutputTypes;
}

export interface SessionFileStats {
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  toolResults: number;
  totalMessages: number;
  tokens: SessionTokenTotals;
  cost: number;
  /** Itemized cost fields as pi reported them for each message (sum of usage.cost). */
  costBreakdown: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
  };
  /** Tokens split by the hour each usage was recorded (DeepSeek peak / off-peak). */
  timeTokens: SessionTimeTokens;
  /** Estimated content tokens by role across the recorded entries. */
  contentTokens: SessionContentTokens;
  /** Recorded content entries by role. */
  contentCounts: SessionContentCounts;
  /** Prompt presence by role, for the context table's Times column. */
  rolePrompt: SessionRolePromptStats;
  /** Number of assistant requests that carried the system prompt. */
  systemRequests: number;
  /** Number of assistant requests whose context carried conversation messages. */
  conversationRequests: number;
  /** Number of assistant requests whose usage reported cache reads. */
  cacheReadRequests: number;
  /** Per-request totals and composition weights, for the unified usage table. */
  requestProfile: SessionRequestProfile[];
}

/** Most session ids one POST /api/sessions/stats takes; the agent switcher sends a larger family in batches. */
export const MAX_SESSION_STATS_IDS = 200;
/** Sessions the stats route reads before it yields the event loop to other requests. */
export const SESSION_STATS_BATCH_SIZE = 20;

/** How full the session's context window is, from the last assistant usage and its model's window. */
export interface SessionContextUsageSummary {
  tokens: number | null;
  contextWindow: number | null;
  percent: number | null;
}

/** One session's totals for the agent switcher (POST /api/sessions/stats). */
export interface SessionUsageSummary {
  tokens: SessionFileStats["tokens"];
  cost: number;
  costBreakdown?: SessionFileStats["costBreakdown"];
  timeTokens?: SessionFileStats["timeTokens"];
  contentTokens?: SessionFileStats["contentTokens"];
  contentCounts?: SessionFileStats["contentCounts"];
  rolePrompt?: SessionFileStats["rolePrompt"];
  systemRequests?: number;
  conversationRequests?: number;
  cacheReadRequests?: number;
  requestProfile?: SessionRequestProfile[];
  toolCalls: number;
  /** Estimated active time across all entries, as the stats popover shows it. */
  totalActiveMs: number;
  /** Recorded settings of this session's active branch, not its profile defaults. */
  model?: SessionContext["model"];
  thinkingLevel?: string;
  /** Context occupancy of the active branch; tokens/percent are null without a usable assistant usage. */
  context?: SessionContextUsageSummary;
}

function emptyTokens(): SessionTokenTotals {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
}

function emptyContentTokens(): SessionContentTokens {
  return { user: 0, assistant: 0, toolResult: 0, compaction: 0, other: 0 };
}

function emptyStats(): SessionFileStats {
  return {
    userMessages: 0,
    assistantMessages: 0,
    toolCalls: 0,
    toolResults: 0,
    totalMessages: 0,
    tokens: emptyTokens(),
    cost: 0,
    costBreakdown: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    timeTokens: { peak: emptyTokens(), offPeak: emptyTokens() },
    contentTokens: emptyContentTokens(),
    contentCounts: emptyContentTokens(),
    rolePrompt: { tokens: emptyContentTokens(), requests: emptyContentTokens() },
    systemRequests: 0,
    conversationRequests: 0,
    cacheReadRequests: 0,
    requestProfile: [],
  };
}

function addUsageTokens(target: SessionTokenTotals, usage: AgentUsage): void {
  target.input += usage.input ?? 0;
  target.output += usage.output ?? 0;
  target.cacheRead += usage.cacheRead ?? 0;
  target.cacheWrite += usage.cacheWrite ?? 0;
}

function addUsage(stats: SessionFileStats, usage?: AgentUsage, timeMs?: number): void {
  if (!usage) return;
  addUsageTokens(stats.tokens, usage);
  const bucket = isOffPeakUsageTime(timeMs) ? stats.timeTokens.offPeak : stats.timeTokens.peak;
  addUsageTokens(bucket, usage);
  stats.cost += usage.cost?.total ?? 0;
  stats.costBreakdown.input += usage.cost?.input ?? 0;
  stats.costBreakdown.output += usage.cost?.output ?? 0;
  stats.costBreakdown.cacheRead += usage.cost?.cacheRead ?? 0;
  stats.costBreakdown.cacheWrite += usage.cost?.cacheWrite ?? 0;
}

function timestampOf(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function entryTime(entry: SessionEntry): number | undefined {
  const record = entry as { timestamp?: unknown; message?: { timestamp?: unknown } };
  return timestampOf(record.timestamp) ?? timestampOf(record.message?.timestamp);
}

/** A session file's message as pi stores it, or one the page shows. */
function addMessage(stats: SessionFileStats, message: SessionMessageEntry["message"] | AgentMessage, timeMs?: number): void {
  // Like the SDK, every message entry counts toward the total, including the
  // transcript system messages that hold the prompt and tool loadout.
  stats.totalMessages += 1;
  if (message.role === "user") {
    stats.userMessages += 1;
    stats.contentCounts.user += 1;
    stats.contentTokens.user += estimateContentTokens((message as { content?: unknown }).content);
  } else if (message.role === "toolResult") {
    stats.toolResults += 1;
    stats.contentCounts.toolResult += 1;
    stats.contentTokens.toolResult += estimateContentTokens((message as { content?: unknown }).content);
    addUsage(stats, message.usage, timeMs);
  } else if (message.role === "assistant") {
    stats.assistantMessages += 1;
    stats.contentCounts.assistant += 1;
    stats.contentTokens.assistant += estimateContentTokens((message as { content?: unknown }).content);
    if (Array.isArray(message.content)) {
      stats.toolCalls += message.content.filter((c) => c.type === "toolCall").length;
    }
    addUsage(stats, message.usage, timeMs);
  } else if (typeof (message as { content?: unknown }).content === "string"
    || Array.isArray((message as { content?: unknown }).content)) {
    stats.contentCounts.other += 1;
    stats.contentTokens.other += estimateContentTokens((message as { content?: unknown }).content);
  }
}

function finishStats(stats: SessionFileStats): SessionFileStats {
  stats.tokens.total = stats.tokens.input + stats.tokens.output + stats.tokens.cacheRead + stats.tokens.cacheWrite;
  for (const bucket of [stats.timeTokens.peak, stats.timeTokens.offPeak]) {
    bucket.total = bucket.input + bucket.output + bucket.cacheRead + bucket.cacheWrite;
  }
  return stats;
}

function computeMessageStats(messages: AgentMessage[]): SessionFileStats {
  const stats = emptyStats();
  for (const message of messages) {
    if (message.role === "custom") {
      if ((message as { customType?: unknown }).customType === "compaction") {
        stats.contentCounts.compaction += 1;
        stats.contentTokens.compaction += estimateContentTokens((message as { content?: unknown }).content);
      } else {
        stats.contentCounts.other += 1;
        stats.contentTokens.other += estimateContentTokens((message as { content?: unknown }).content);
      }
      continue;
    }
    addMessage(stats, message, timestampOf((message as { timestamp?: unknown }).timestamp));
    if (message.role === "assistant" && (message.usage?.cacheRead ?? 0) > 0) stats.cacheReadRequests += 1;
  }
  return finishStats(stats);
}

export function mergeSessionStats(
  fileStats: SessionFileStats | undefined,
  loadedMessages: AgentMessage[],
  currentMessages: AgentMessage[],
): SessionFileStats {
  const current = computeMessageStats(currentMessages);
  if (!fileStats) return current;

  const loaded = computeMessageStats(loadedMessages);
  const delta = (now: number, before: number) => Math.max(0, now - before);
  const fileBreakdown = fileStats.costBreakdown ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const loadedBreakdown = loaded.costBreakdown ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const tokens = {
    input: fileStats.tokens.input + delta(current.tokens.input, loaded.tokens.input),
    output: fileStats.tokens.output + delta(current.tokens.output, loaded.tokens.output),
    cacheRead: fileStats.tokens.cacheRead + delta(current.tokens.cacheRead, loaded.tokens.cacheRead),
    cacheWrite: fileStats.tokens.cacheWrite + delta(current.tokens.cacheWrite, loaded.tokens.cacheWrite),
    total: 0,
  };
  tokens.total = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
  const fileTime: SessionTimeTokens = fileStats.timeTokens ?? { peak: fileStats.tokens, offPeak: emptyTokens() };
  const mergeBucketTokens = (
    before: SessionTokenTotals,
    loadedBefore: SessionTokenTotals,
    now: SessionTokenTotals,
  ): SessionTokenTotals => {
    const merged = {
      input: before.input + delta(now.input, loadedBefore.input),
      output: before.output + delta(now.output, loadedBefore.output),
      cacheRead: before.cacheRead + delta(now.cacheRead, loadedBefore.cacheRead),
      cacheWrite: before.cacheWrite + delta(now.cacheWrite, loadedBefore.cacheWrite),
      total: 0,
    };
    merged.total = merged.input + merged.output + merged.cacheRead + merged.cacheWrite;
    return merged;
  };
  const timeTokens = {
    peak: mergeBucketTokens(fileTime.peak, loaded.timeTokens.peak, current.timeTokens.peak),
    offPeak: mergeBucketTokens(fileTime.offPeak, loaded.timeTokens.offPeak, current.timeTokens.offPeak),
  };
  const fileContent = fileStats.contentTokens ?? { user: 0, assistant: 0, toolResult: 0, compaction: 0, other: 0 };
  const fileCounts = fileStats.contentCounts ?? fileContent;
  const contentCounts = {
    user: fileCounts.user + delta(current.contentCounts.user, loaded.contentCounts.user),
    assistant: fileCounts.assistant + delta(current.contentCounts.assistant, loaded.contentCounts.assistant),
    toolResult: fileCounts.toolResult + delta(current.contentCounts.toolResult, loaded.contentCounts.toolResult),
    compaction: fileCounts.compaction + delta(current.contentCounts.compaction, loaded.contentCounts.compaction),
    other: fileCounts.other + delta(current.contentCounts.other, loaded.contentCounts.other),
  };
  const fileRolePrompt = fileStats.rolePrompt ?? { tokens: fileContent, requests: fileContent };
  const mergeRoleField = (key: keyof SessionContentTokens) => fileRolePrompt.tokens[key];
  const rolePrompt: SessionRolePromptStats = {
    tokens: {
      user: mergeRoleField("user"),
      assistant: mergeRoleField("assistant"),
      toolResult: mergeRoleField("toolResult"),
      compaction: mergeRoleField("compaction"),
      other: mergeRoleField("other"),
    },
    requests: {
      user: fileRolePrompt.requests.user,
      assistant: fileRolePrompt.requests.assistant,
      toolResult: fileRolePrompt.requests.toolResult,
      compaction: fileRolePrompt.requests.compaction,
      other: fileRolePrompt.requests.other,
    },
  };
  const loadedContent = loaded.contentTokens;
  const currentContent = current.contentTokens;
  const contentTokens = {
    user: fileContent.user + delta(currentContent.user, loadedContent.user),
    assistant: fileContent.assistant + delta(currentContent.assistant, loadedContent.assistant),
    toolResult: fileContent.toolResult + delta(currentContent.toolResult, loadedContent.toolResult),
    compaction: fileContent.compaction + delta(currentContent.compaction, loadedContent.compaction),
    other: fileContent.other + delta(currentContent.other, loadedContent.other),
  };
  return {
    userMessages: fileStats.userMessages + delta(current.userMessages, loaded.userMessages),
    assistantMessages: fileStats.assistantMessages + delta(current.assistantMessages, loaded.assistantMessages),
    toolCalls: fileStats.toolCalls + delta(current.toolCalls, loaded.toolCalls),
    toolResults: fileStats.toolResults + delta(current.toolResults, loaded.toolResults),
    totalMessages: fileStats.totalMessages + delta(current.totalMessages, loaded.totalMessages),
    tokens,
    cost: fileStats.cost + delta(current.cost, loaded.cost),
    costBreakdown: {
      input: fileBreakdown.input + delta(current.costBreakdown.input, loadedBreakdown.input),
      output: fileBreakdown.output + delta(current.costBreakdown.output, loadedBreakdown.output),
      cacheRead: fileBreakdown.cacheRead + delta(current.costBreakdown.cacheRead, loadedBreakdown.cacheRead),
      cacheWrite: fileBreakdown.cacheWrite + delta(current.costBreakdown.cacheWrite, loadedBreakdown.cacheWrite),
    },
    timeTokens,
    contentTokens,
    contentCounts,
    rolePrompt,
    systemRequests: fileStats.systemRequests ?? 0,
    conversationRequests: fileStats.conversationRequests ?? 0,
    requestProfile: fileStats.requestProfile ?? [],
    cacheReadRequests: (fileStats.cacheReadRequests ?? loaded.cacheReadRequests) + delta(current.cacheReadRequests, loaded.cacheReadRequests),
  };
}

/**
 * Aggregate usage across ALL entries in a session file.
 *
 * Mirrors the SDK's `AgentSession.getSessionStats()`: besides assistant
 * (and tool-result) messages, this also counts usage recorded on compaction,
 * branch-summary and `usage` entries (prompt-cache warming, which is billed
 * but never enters model context). Compaction only appends a summary entry — the
 * summarized history stays in the file — so these totals grow monotonically
 * for the life of the session. Totals computed over the active context alone
 * (the compaction-aware message list) shrink whenever old history is
 * summarized away, which is what made the UI token/cost counters appear to be
 * reset after compaction.
 */
function estimateOutputTypes(content: unknown): SessionOutputTypes {
  const types: SessionOutputTypes = { thinking: 0, text: 0, toolCall: 0, other: 0 };
  if (typeof content === "string") {
    types.text += estimateContentTokens(content);
    return types;
  }
  if (!Array.isArray(content)) return types;
  for (const value of content) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const block = value as Record<string, unknown>;
    const tokens = estimateContentTokens([block]);
    if (block.type === "thinking") types.thinking += tokens;
    else if (block.type === "text") types.text += tokens;
    else if (block.type === "toolCall") types.toolCall += tokens;
    else types.other += tokens;
  }
  return types;
}

/** One entry after its usage/counters were applied, for cumulative views like the health trace. */
export interface SessionStatsProgress {
  entry: SessionEntry;
  timeMs?: number;
}

export function computeSessionStats(
  entries: readonly SessionEntry[],
  onEntry?: (progress: SessionStatsProgress, stats: SessionFileStats) => void,
): SessionFileStats {
  const stats = emptyStats();
  const active = { tokens: emptyContentTokens(), counts: emptyContentTokens() };
  const pending = emptyContentTokens();
  let systemSeen = false;

  for (const entry of entries) {
    const timeMs = entryTime(entry);
    if (entry.type === "compaction" || entry.type === "branch_summary" || entry.type === "usage") {
      if (entry.type === "compaction" || entry.type === "branch_summary") {
        const summaryTokens = estimateContentTokens((entry as { summary?: unknown }).summary);
        stats.contentTokens.compaction += summaryTokens;
        stats.contentCounts.compaction += 1;
        active.tokens.compaction += summaryTokens;
        active.counts.compaction += 1;
        pending.compaction += summaryTokens;
      }
      addUsage(stats, entry.usage, timeMs);
      onEntry?.({ entry, timeMs }, stats);
      continue;
    }
    if (entry.type !== "message") {
      onEntry?.({ entry, timeMs }, stats);
      continue;
    }
    const message = entry.message;
    if (message.role === "system") {
      systemSeen = true;
      addMessage(stats, message, timeMs);
      onEntry?.({ entry, timeMs }, stats);
      continue;
    }
    if (message.role === "assistant") {
      // A prompt for this request carries the context that existed before this reply.
      if (systemSeen) stats.systemRequests += 1;
      if (active.counts.user + active.counts.assistant + active.counts.toolResult
        + active.counts.compaction + active.counts.other > 0) {
        stats.conversationRequests += 1;
      }
      for (const role of ["user", "assistant", "toolResult", "compaction", "other"] as const) {
        if (active.counts[role] > 0) {
          stats.rolePrompt.requests[role] += 1;
          stats.rolePrompt.tokens[role] += active.tokens[role];
        }
      }
      const usage = message.usage;
      if ((usage?.cacheRead ?? 0) > 0) stats.cacheReadRequests += 1;
      stats.requestProfile.push({
        input: usage?.input ?? 0,
        cacheRead: usage?.cacheRead ?? 0,
        output: usage?.output ?? 0,
        activeRoles: { ...active.tokens },
        newRoles: { ...pending },
        hasSystem: systemSeen,
        outputTypes: estimateOutputTypes((message as { content?: unknown }).content),
      });
      // This reply's own output becomes new context for the next request.
      for (const key of ["user", "assistant", "toolResult", "compaction", "other"] as const) {
        pending[key] = 0;
      }
    }
    addMessage(stats, message, timeMs);
    const tokens = estimateContentTokens((message as { content?: unknown }).content);
    if (message.role === "user") {
      active.counts.user += 1;
      active.tokens.user += tokens;
      pending.user += tokens;
    } else if (message.role === "assistant") {
      active.counts.assistant += 1;
      active.tokens.assistant += tokens;
      pending.assistant += tokens;
    } else if (message.role === "toolResult") {
      active.counts.toolResult += 1;
      active.tokens.toolResult += tokens;
      pending.toolResult += tokens;
    } else {
      active.counts.other += 1;
      active.tokens.other += tokens;
      pending.other += tokens;
    }
    onEntry?.({ entry, timeMs }, stats);
  }

  return finishStats(stats);
}
