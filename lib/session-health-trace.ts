import type { SessionEntry } from "./types";
import type {
  SessionHealthTraceStep,
  SessionHealthTraceUsage,
} from "./session-health-history";
import { computeSessionStats } from "./session-stats";

type TraceModel = { provider: string; modelId: string };

export interface SessionHealthTraceOptions {
  /** Context window for a model, when it can be read synchronously (an open wrapper's runtime). */
  contextWindowFor?: (model: TraceModel) => number | null | undefined;
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function numberField(record: Record<string, unknown> | null, key: string): number {
  const value = record?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function traceUsage(value: unknown): SessionHealthTraceUsage | undefined {
  const record = recordOf(value);
  if (!record) return undefined;
  const costRecord = recordOf(record.cost);
  const cost = costRecord ? {
    input: numberField(costRecord, "input"),
    output: numberField(costRecord, "output"),
    cacheRead: numberField(costRecord, "cacheRead"),
    cacheWrite: numberField(costRecord, "cacheWrite"),
    total: numberField(costRecord, "total"),
  } : null;
  const usage: SessionHealthTraceUsage = {
    input: numberField(record, "input"),
    output: numberField(record, "output"),
    cacheRead: numberField(record, "cacheRead"),
    cacheWrite: numberField(record, "cacheWrite"),
    ...(cost ? { cost } : {}),
  };
  const tokens = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
  const costTotal = cost?.total ?? 0;
  if (tokens <= 0 && costTotal <= 0) return undefined;
  return usage;
}

/** Context tokens as pi's `calculateContextTokens()` reads an assistant usage. */
function contextTokensOf(value: unknown): number {
  const record = recordOf(value);
  if (!record) return 0;
  const total = numberField(record, "totalTokens");
  if (total > 0) return total;
  return numberField(record, "input")
    + numberField(record, "output")
    + numberField(record, "cacheRead")
    + numberField(record, "cacheWrite");
}

function modelOfMessage(message: unknown): TraceModel | null {
  const record = recordOf(message);
  const provider = record?.provider;
  const model = record?.model;
  return typeof provider === "string" && provider && typeof model === "string" && model
    ? { provider, modelId: model }
    : null;
}

function sameModel(a: TraceModel | null, b: TraceModel | null): boolean {
  return a?.provider === b?.provider && a?.modelId === b?.modelId;
}

/**
 * Turn a session file's entries into compact input-changing steps for the
 * health history. Uses `computeSessionStats()`'s own walk so turns, steps and
 * billed usage match the stats panel exactly.
 */
export function computeSessionHealthTrace(
  entries: readonly SessionEntry[],
  options: SessionHealthTraceOptions = {},
): SessionHealthTraceStep[] {
  const steps: SessionHealthTraceStep[] = [];
  let model: TraceModel | null = null;
  let contextTokens: number | null = null;

  const contextWindowFor = (current: TraceModel | null): number | null => {
    if (!current || !options.contextWindowFor) return null;
    try {
      const window = options.contextWindowFor(current);
      return typeof window === "number" && Number.isFinite(window) && window > 0 ? window : null;
    } catch {
      return null;
    }
  };

  const push = (
    kind: SessionHealthTraceStep["kind"],
    stats: { userMessages: number; assistantMessages: number },
    extra: { timeMs?: number; usage?: SessionHealthTraceUsage } = {},
  ) => {
    const currentModel = model ? { ...model } : null;
    steps.push({
      kind,
      ...(typeof extra.timeMs === "number" ? { timeMs: extra.timeMs } : {}),
      ...(extra.usage ? { usage: extra.usage } : {}),
      turns: stats.userMessages,
      steps: stats.assistantMessages,
      model: currentModel,
      contextTokens,
      contextWindow: contextWindowFor(currentModel),
    });
  };

  computeSessionStats(entries, ({ entry, timeMs }, stats) => {
    if (entry.type === "model_change") {
      const next = { provider: entry.provider, modelId: entry.modelId };
      if (!sameModel(model, next)) {
        model = next;
        push("model", stats, { timeMs });
      }
      return;
    }
    if (entry.type === "compaction") {
      contextTokens = null;
      const usage = traceUsage(entry.usage);
      push("compaction", stats, { timeMs, ...(usage ? { usage } : {}) });
      return;
    }
    if (entry.type === "branch_summary" || entry.type === "usage") {
      const usage = traceUsage(entry.usage);
      if (usage) push("usage", stats, { timeMs, usage });
      return;
    }
    if (entry.type !== "message") return;
    const message = entry.message;
    if (message.role === "assistant") {
      const messageModel = modelOfMessage(message);
      if (messageModel && !sameModel(model, messageModel)) model = messageModel;
      const usage = traceUsage(message.usage);
      if (usage && message.stopReason !== "aborted" && message.stopReason !== "error") {
        const tokens = contextTokensOf(message.usage);
        if (tokens > 0) contextTokens = tokens;
      }
      push("assistant", stats, { timeMs, ...(usage ? { usage } : {}) });
      return;
    }
    if (message.role === "user") {
      push("user", stats, { timeMs });
      return;
    }
    if (message.role === "toolResult") {
      const usage = traceUsage(message.usage);
      if (usage) push("usage", stats, { timeMs, usage });
    }
  });

  return steps;
}
