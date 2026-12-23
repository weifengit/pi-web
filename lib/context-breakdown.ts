import type { ToolEntry } from "./tool-presets";

export interface ContextBreakdown {
  /** Current context tokens (from the model's last usage), or the sum of estimated parts. */
  total: number | null;
  contextWindow: number | null;
  piPrompt: number | null;
  piTools: number | null;
  piAgents: number | null;
  piSkills: number | null;
  projectAgents: number | null;
  projectSkills: number | null;
  conversation: number | null;
  other: number | null;
  shares: {
    piPrompt: number | null;
    piTools: number | null;
    piAgents: number | null;
    piSkills: number | null;
    projectAgents: number | null;
    projectSkills: number | null;
    conversation: number | null;
    other: number | null;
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

function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "");
}

function isWithin(root: string | null | undefined, path: string): boolean {
  if (!root) return false;
  const normalizedRoot = normalizePath(root);
  const normalizedPath = normalizePath(path);
  return normalizedPath === normalizedRoot || normalizedPath.startsWith(`${normalizedRoot}/`);
}

function decodeXml(text: string): string {
  return text
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function isGlobalAgentsPath(path: string, agentDir: string | null | undefined): boolean {
  if (isWithin(agentDir, path)) return true;
  return /(?:^|\/)\.pi\/agent\/(?:AGENTS\.override\.md|AGENTS\.md|CLAUDE\.md)$/i.test(normalizePath(path));
}

/** Splits the rendered system prompt into pi prompt, pi/project AGENTS files and skills. */
function splitSystemPrompt(
  systemPrompt: string | null | undefined,
  projectRoot: string | null | undefined,
  agentDir: string | null | undefined,
): {
  piPrompt: number | null;
  piAgents: number | null;
  piSkills: number | null;
  projectAgents: number | null;
  projectSkills: number | null;
} {
  if (systemPrompt === null || systemPrompt === undefined) {
    return { piPrompt: null, piAgents: null, piSkills: null, projectAgents: null, projectSkills: null };
  }
  let remaining = systemPrompt;
  let piAgentsChars = 0;
  let projectAgentsChars = 0;
  let piSkillsChars = 0;
  let projectSkillsChars = 0;

  remaining = remaining.replace(/<project_instructions path="([^"]*)">[\s\S]*?<\/project_instructions>/g, (block, rawPath: string) => {
    const path = decodeXml(rawPath);
    if (isGlobalAgentsPath(path, agentDir)) piAgentsChars += block.length;
    else projectAgentsChars += block.length;
    return "";
  });

  remaining = remaining.replace(/<skills>[\s\S]*?<\/skills>/g, (block) => {
    let entryChars = 0;
    block.replace(/<skill>[\s\S]*?<\/skill>/g, (entry) => {
      entryChars += entry.length;
      const location = /<location>([\s\S]*?)<\/location>/.exec(entry);
      const path = location ? decodeXml(location[1].trim()) : "";
      if (projectRoot && isWithin(projectRoot, path)) projectSkillsChars += entry.length;
      else piSkillsChars += entry.length;
      return entry;
    });
    piSkillsChars += Math.max(0, block.length - entryChars);
    return "";
  });

  return {
    piPrompt: estimateTextTokens(remaining),
    piAgents: Math.ceil(piAgentsChars / 4),
    piSkills: Math.ceil(piSkillsChars / 4),
    projectAgents: Math.ceil(projectAgentsChars / 4),
    projectSkills: Math.ceil(projectSkillsChars / 4),
  };
}

function share(part: number | null, total: number | null): number | null {
  if (part === null || total === null || total <= 0) return null;
  return part / total * 100;
}

/**
 * Split the current context into pi's prompt sections, the global/project
 * AGENTS.md instructions and skills, declared tool definitions and conversation
 * messages. Uses the reported context token total when present, otherwise the
 * sum of the estimates, and reserves `other` for any remaining reported tokens.
 */
export function buildContextBreakdown(input: {
  contextTokens?: number | null;
  contextWindow?: number | null;
  systemPrompt?: string | null;
  tools?: readonly ToolEntry[] | null;
  projectRoot?: string | null;
  agentDir?: string | null;
}): ContextBreakdown | null {
  const prompt = splitSystemPrompt(input.systemPrompt, input.projectRoot, input.agentDir);
  const piTools = estimateToolDefinitionsTokens(input.tools);
  const reportedTotal = typeof input.contextTokens === "number" && input.contextTokens > 0
    ? input.contextTokens
    : null;
  const knownParts = [prompt.piPrompt, piTools, prompt.piAgents, prompt.piSkills, prompt.projectAgents, prompt.projectSkills]
    .filter((value): value is number => value !== null);
  if (knownParts.length === 0 && reportedTotal === null) return null;
  const known = knownParts.reduce((sum, value) => sum + value, 0);
  const total = reportedTotal ?? (known > 0 ? known : null);
  const conversation = reportedTotal !== null ? Math.max(0, reportedTotal - known) : null;
  const other = reportedTotal !== null ? Math.max(0, reportedTotal - known - (conversation ?? 0)) : null;
  return {
    total,
    contextWindow: input.contextWindow ?? null,
    ...prompt,
    piTools,
    conversation,
    other,
    shares: {
      piPrompt: share(prompt.piPrompt, total),
      piTools: share(piTools, total),
      piAgents: share(prompt.piAgents, total),
      piSkills: share(prompt.piSkills, total),
      projectAgents: share(prompt.projectAgents, total),
      projectSkills: share(prompt.projectSkills, total),
      conversation: share(conversation, total),
      other: share(other, total),
    },
  };
}
