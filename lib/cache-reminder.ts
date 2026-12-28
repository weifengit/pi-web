// Prompt-cache idle reminders, shared by the server's history/live notice
// derivation and the composer's pre-send hint. pi's model data carries
// `promptCache` lifetimes only for some providers; every other model falls back
// to a conservative five-minute estimate, and the reply's reported usage
// confirms or corrects it afterwards.

import type { TranscriptNotice } from "./transcript-notices";

export type PromptCacheRetention = "short" | "long";

export interface PromptCacheModel {
  api?: string;
  promptCache?: { short?: number; long?: number };
}

export interface ResolvedPromptCacheTtl {
  ttlMs: number;
  /** True when the lifetime is the conservative default, not the model's own. */
  estimated: boolean;
  retention: PromptCacheRetention;
}

/** The conservative default: Anthropic's short TTL and the usual OpenAI idle window. */
export const DEFAULT_PROMPT_CACHE_TTL_MS = 5 * 60_000;

function serverRetention(): PromptCacheRetention {
  return typeof process !== "undefined" && process.env?.PI_CACHE_RETENTION === "long" ? "long" : "short";
}

export function resolvePromptCacheTtl(
  model: PromptCacheModel | undefined,
  retention: PromptCacheRetention = serverRetention(),
): ResolvedPromptCacheTtl {
  const seconds = model?.promptCache?.[retention];
  if (typeof seconds === "number" && seconds > 0) {
    return { ttlMs: seconds * 1000, estimated: false, retention };
  }
  // Anthropic-family endpoints use 5m (1h with the long tier) even when the
  // runtime lookup lacks the model's data.
  if (model?.api === "anthropic-messages" || model?.api === "bedrock-converse-stream") {
    return { ttlMs: (retention === "long" ? 3600 : 300) * 1000, estimated: false, retention };
  }
  return { ttlMs: DEFAULT_PROMPT_CACHE_TTL_MS, estimated: true, retention };
}

export interface CacheGapRequest {
  provider: string;
  model: string;
  /** When the last request that refreshed the cache finished. */
  endAt: number;
}

export interface CacheGapTarget {
  provider: string;
  modelId: string;
}

export interface CacheGapHint {
  lastRequest: CacheGapRequest;
  target: CacheGapTarget;
  ttl: { ttlMs: number; estimated: boolean };
}

export type CacheGapWarningNotice = Extract<TranscriptNotice, { kind: "cache_gap_warning" }>;
export type CacheGapResultNotice = Extract<TranscriptNotice, { kind: "cache_gap_result" }>;

/** The pre-send warning for a prompt continuing a session after the model's cache lifetime. */
export function cacheGapWarningNotice(
  lastRequest: CacheGapRequest | undefined,
  target: CacheGapTarget | null | undefined,
  ttl: { ttlMs: number; estimated: boolean },
  now: number = Date.now(),
): CacheGapWarningNotice | undefined {
  if (!lastRequest || !target) return undefined;
  // A model switch starts a new cache anyway; only the same model's idle gap is a warning.
  if (lastRequest.provider !== target.provider || lastRequest.model !== target.modelId) return undefined;
  const idleMs = now - lastRequest.endAt;
  if (!Number.isFinite(idleMs) || idleMs <= ttl.ttlMs) return undefined;
  return { kind: "cache_gap_warning", idleMs, ttlMs: ttl.ttlMs, estimated: ttl.estimated };
}

/** What the first reply after a warned prompt actually read from the cache. */
export function cacheGapResultNotice(
  usage: { input: number; cacheRead: number; cacheWrite: number },
): CacheGapResultNotice | undefined {
  const promptTokens = usage.input + usage.cacheRead + usage.cacheWrite;
  if (promptTokens <= 0) return undefined;
  return {
    kind: "cache_gap_result",
    missed: usage.cacheRead === 0,
    cachedTokens: usage.cacheRead,
    promptTokens,
  };
}

export interface LastAssistantRequestOptions {
  role?: unknown;
  provider?: unknown;
  model?: unknown;
  timestamp?: unknown;
  durationMs?: unknown;
  stopReason?: unknown;
}

/** The last finished assistant request in the page's messages, for the pre-send hint. */
export function lastAssistantRequestFromMessages(
  messages: readonly LastAssistantRequestOptions[],
): CacheGapRequest | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (!message || message.role !== "assistant") continue;
    if (typeof message.provider !== "string" || typeof message.model !== "string") continue;
    if (typeof message.timestamp !== "number" || !Number.isFinite(message.timestamp)) continue;
    if (message.stopReason === "error" || message.stopReason === "aborted") continue;
    const duration = typeof message.durationMs === "number" && message.durationMs > 0 ? message.durationMs : 0;
    return { provider: message.provider, model: message.model, endAt: message.timestamp + duration };
  }
  return undefined;
}

export interface PromptCacheModelEntry {
  provider: string;
  id: string;
  cacheTtlMs?: number;
  cacheTtlEstimated?: boolean;
}

/** The model list's server-resolved TTL, or the conservative default when absent. */
export function promptCacheTtlForModel(
  target: CacheGapTarget,
  ...lists: readonly (readonly PromptCacheModelEntry[] | null | undefined)[]
): ResolvedPromptCacheTtl {
  for (const list of lists) {
    if (!list) continue;
    const entry = list.find((candidate) => candidate.provider === target.provider && candidate.id === target.modelId);
    if (entry && typeof entry.cacheTtlMs === "number" && entry.cacheTtlMs > 0) {
      return { ttlMs: entry.cacheTtlMs, estimated: entry.cacheTtlEstimated === true, retention: "short" };
    }
  }
  return resolvePromptCacheTtl(undefined);
}
