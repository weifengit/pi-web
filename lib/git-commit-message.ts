import { randomUUID } from "node:crypto";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { getSupportedThinkingLevels, normalizeContext } from "@earendil-works/pi-ai";
import { createSettingsManagerForCwd, getModelRuntimeForCwd } from "./model-runtime";
import { selectInitialModelScope, resolveVisibleModels } from "./model-scope";
import { withDeferredProviderModels } from "./deferred-provider-models";
import { oneShotCacheRetention } from "./one-shot-request";
import { getGitChangeContext, GitOperationError, type GitChangeContext } from "./git-source-control";

const SYSTEM_PROMPT = "You write Git commit messages from working-tree changes. Reply with the commit message only.";
const REQUEST_TIMEOUT_MS = 45_000;
const MAX_MESSAGE_LENGTH = 2000;
const MAX_DIFF_CHARS = 12_000;
const MAX_STAT_CHARS = 1_500;
const MAX_STATUS_LINES = 120;

function clipEnd(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n… [truncated]`;
}

export function buildCommitMessagePrompt(context: GitChangeContext): string {
  const status = context.status.slice(0, MAX_STATUS_LINES).join("\n");
  const recent = context.recentCommits.length > 0
    ? context.recentCommits.map((subject) => `- ${subject}`).join("\n")
    : "(none)";
  const stat = clipEnd(context.diffStat.trim(), MAX_STAT_CHARS) || "(diff stat unavailable)";
  const diff = clipEnd(context.diff.trim(), MAX_DIFF_CHARS) || "(no textual diff: only new or untracked files)";
  return [
    "Write a Git commit message for the changes below.",
    "",
    "Requirements:",
    "- First line: concise imperative summary, at most 72 characters, no trailing period.",
    "- Add a short body after a blank line only when the change needs explanation.",
    "- Match the style and language of the recent commit subjects when they are consistent; otherwise reply in English.",
    "- Do not call any tools. Return only the commit message as plain text, with no quotes, label, markdown, or explanation.",
    "",
    `Branch: ${context.branch || "(detached or unborn)"}`,
    `Diff source: ${context.staged ? "staged changes" : "unstaged working tree changes"}`,
    "",
    "Status:",
    status || "(clean)",
    "",
    "Recent commits:",
    recent,
    "",
    "Diff stat:",
    stat,
    "",
    "Diff:",
    diff,
  ].join("\n");
}

function stripWrappingQuotes(value: string): string {
  const pairs: Array<[string, string]> = [
    ['"', '"'],
    ["'", "'"],
    ["`", "`"],
    ["\u201c", "\u201d"],
    ["\u300c", "\u300d"],
    ["\u300e", "\u300f"],
  ];
  for (const [start, end] of pairs) {
    if (value.startsWith(start) && value.endsWith(end) && value.length > start.length + end.length) {
      return value.slice(start.length, -end.length).trim();
    }
  }
  return value;
}

export function parseGeneratedCommitMessage(raw: string): string {
  let value = raw.trim();
  const fenced = value.match(/^```(?:[^\s`]*[ \t]*\r?\n|json|text)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) value = fenced[1].trim();

  if (value.startsWith("{")) {
    try {
      const parsed = JSON.parse(value) as { message?: unknown; commitMessage?: unknown };
      const candidate = typeof parsed.message === "string"
        ? parsed.message
        : typeof parsed.commitMessage === "string"
          ? parsed.commitMessage
          : null;
      if (candidate !== null) value = candidate.trim();
    } catch {
      // Fall back to plain-text cleanup below.
    }
  }

  value = value.split(/\r?\n/).map((line) => line.trimEnd()).join("\n").trim();
  value = value.replace(/^(?:commit\s*m(?:essage)?|提交信息|提交消息)\s*[:：-]\s*/i, "").trim();
  value = stripWrappingQuotes(value).trim();
  if (!/[\p{L}\p{N}]/u.test(value)) {
    throw new Error("The model did not return a usable commit message");
  }
  const characters = Array.from(value);
  return characters.length > MAX_MESSAGE_LENGTH ? characters.slice(0, MAX_MESSAGE_LENGTH).join("").trim() : value;
}

export function resolveCommitThinkingLevel(model: Parameters<typeof getSupportedThinkingLevels>[0]): ThinkingLevel {
  if (!model.reasoning) return "off";
  const supported = getSupportedThinkingLevels(model);
  // `supported` lists "off" first for reasoning models; picking it as the first
  // usable level made generation take the non-reasoning path (maxTokens: 512),
  // where a model that still emits reasoning tokens spent the whole budget on
  // thinking and returned no message (stopReason "length"). A reasoning model
  // must be asked for a non-off thinking level and left its provider's output budget.
  const reasoningLevels = supported.filter((level) => level !== "off");
  const rejectsMinimal = model.api === "google-generative-ai" || /gemini/i.test(model.id);
  const usable = rejectsMinimal ? reasoningLevels.filter((level) => level !== "minimal") : reasoningLevels;
  return usable[0] ?? reasoningLevels[0] ?? "off";
}

export interface GeneratedCommitMessage {
  message: string;
  model: { provider: string; id: string };
}

export async function generateCommitMessage(cwd: string): Promise<GeneratedCommitMessage> {
  const context = await getGitChangeContext(cwd);
  if (context.status.length === 0) {
    throw new GitOperationError("No uncommitted changes to describe");
  }

  const settings = createSettingsManagerForCwd(cwd);
  const runtime = await getModelRuntimeForCwd(cwd, settings);
  const runtimeError = runtime.getError();
  if (runtimeError) throw new Error(runtimeError);

  const scope = await resolveVisibleModels(withDeferredProviderModels(runtime), settings.getEnabledModels());
  const defaultProvider = settings.getDefaultProvider();
  const defaultModelId = settings.getDefaultModel();
  const initial = selectInitialModelScope(scope, {
    ...(defaultProvider && defaultModelId
      ? { defaultModel: { provider: defaultProvider, modelId: defaultModelId } }
      : {}),
  });
  const model = initial.model;
  if (!model) throw new Error("No model is available for commit message generation");

  const thinkingLevel = resolveCommitThinkingLevel(model);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const requestContext = normalizeContext({
      systemPrompt: SYSTEM_PROMPT,
      messages: [{
        role: "user",
        content: [{ type: "text", text: buildCommitMessagePrompt(context) }],
        timestamp: Date.now(),
      }],
    });
    const requestOptions = {
      cacheRetention: oneShotCacheRetention(model),
      sessionId: randomUUID(),
      signal: controller.signal,
      timeoutMs: REQUEST_TIMEOUT_MS,
      maxRetries: 0,
      // Reasoning models keep the provider's output budget (their thinking
      // still uses tokens even when the level is "off" on some providers).
      ...(model.reasoning ? {} : { maxTokens: 512 }),
      ...(model.reasoning && thinkingLevel !== "off" ? { reasoning: thinkingLevel } : {}),
    };
    const request = () => runtime.completeSimple(model, requestContext, requestOptions);
    const readText = (message: Awaited<ReturnType<typeof request>>) => message.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n")
      .trim();
    const assertNotFailed = (message: Awaited<ReturnType<typeof request>>) => {
      if (message.stopReason === "error") {
        throw new Error(message.errorMessage || "The commit message request failed");
      }
      if (message.stopReason === "aborted") {
        throw new Error("Commit message generation timed out");
      }
    };

    let message = await request();
    assertNotFailed(message);
    let text = readText(message);
    if (!text && message.stopReason === "length" && !model.reasoning) {
      // A provider that emits reasoning tokens for a model not marked as
      // reasoning can exhaust the small 512-token budget; retry once with room.
      message = await runtime.completeSimple(model, requestContext, { ...requestOptions, maxTokens: 2048 });
      assertNotFailed(message);
      text = readText(message);
    }
    if (!text) {
      throw new Error(
        message.stopReason === "length"
          ? "The model reached its output limit before writing a commit message"
          : "The model did not return a commit message",
      );
    }
    return {
      message: parseGeneratedCommitMessage(text),
      model: { provider: model.provider, id: model.id },
    };
  } finally {
    clearTimeout(timeout);
  }
}
