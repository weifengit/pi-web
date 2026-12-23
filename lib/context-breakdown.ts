import type { ToolEntry } from "./tool-presets";

export interface ContextBreakdown {
  /** Current context tokens (from the model's last usage), or the sum of estimated parts. */
  total: number | null;
  contextWindow: number | null;
  systemPrompt: number | null;
  toolDefinitions: number | null;
  conversation: number | null;
  shares: {
    systemPrompt: number | null;
    toolDefinitions: number | null;
    conversation: number | null;
  };
}

/** pi's own estimateTokens heuristic: ~4 characters per token, rounded up. */
export function estimateTextTokens(text: string | null | undefined): number | null {
  if (text === null || text === undefined) return null;
  if (text.length === 0) return 0;
  return Math.ceil(text.length / 4);
}

/** The token estimate for the tools the model is sent (active, not declaration-hidden). */
export function estimateToolDefinitionsTokens(tools: readonly ToolEntry[] | null | undefined): number | null {
  if (tools === null || tools === undefined) return null;
  const declared = tools.filter((tool) => tool.active && !tool.declarationHidden);
  if (declared.length === 0) return 0;
  let chars = 0;
  for (const tool of declared) {
    chars += JSON.stringify({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters ?? {},
      ...(tool.promptGuidelines?.length ? { promptGuidelines: tool.promptGuidelines } : {}),
    }).length;
  }
  return Math.ceil(chars / 4);
}

function share(part: number | null, total: number | null): number | null {
  if (part === null || total === null || total <= 0) return null;
  return part / total * 100;
}

/**
 * Split the current context into the system prompt, tool definitions and
 * conversation messages. The breakdown uses the model's context token count
 * when available, deriving the conversation remainder from the other two
 * estimates (pi's estimateTokens heuristic, 4 chars/token).
 */
export function buildContextBreakdown(input: {
  contextTokens?: number | null;
  contextWindow?: number | null;
  systemPrompt?: string | null;
  tools?: readonly ToolEntry[] | null;
}): ContextBreakdown | null {
  const systemPrompt = estimateTextTokens(input.systemPrompt);
  const toolDefinitions = estimateToolDefinitionsTokens(input.tools);
  const reportedTotal = typeof input.contextTokens === "number" && input.contextTokens > 0
    ? input.contextTokens
    : null;
  if (systemPrompt === null && toolDefinitions === null && reportedTotal === null) return null;

  let conversation: number | null = null;
  let total = reportedTotal;
  if (total !== null) {
    if (systemPrompt !== null && toolDefinitions !== null) {
      conversation = Math.max(0, total - systemPrompt - toolDefinitions);
    } else {
      const known = (systemPrompt ?? 0) + (toolDefinitions ?? 0);
      conversation = known > 0 ? Math.max(0, total - known) : null;
    }
  } else {
    const known = (systemPrompt ?? 0) + (toolDefinitions ?? 0);
    total = known > 0 ? known : null;
  }
  return {
    total,
    contextWindow: input.contextWindow ?? null,
    systemPrompt,
    toolDefinitions,
    conversation,
    shares: {
      systemPrompt: share(systemPrompt, total),
      toolDefinitions: share(toolDefinitions, total),
      conversation: share(conversation, total),
    },
  };
}
