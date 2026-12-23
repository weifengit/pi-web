/**
 * Where a streaming reply's tokens-per-second measurement starts: when its first
 * tokens showed, and how many there were. Kept per reply outside the message
 * view, because switching sessions remounts the chat, and a measurement started
 * over would divide every token streamed so far by the time since the remount.
 */
export interface StreamRateStart {
  at: number;
  tokens: number;
}

// A reply that finishes while its chat is not shown is never looked up again;
// only the newest few are kept.
const MAX_TRACKED_REPLIES = 32;
const starts = new Map<string, StreamRateStart>();

/** A streaming reply's identity: pi stamps its message when the request starts. */
export function streamRateKey(message: { provider?: string; model?: string; timestamp?: number }): string | null {
  if (typeof message.timestamp !== "number") return null;
  return `${message.provider ?? ""}/${message.model ?? ""}@${message.timestamp}`;
}

export function streamRateStart(key: string | null, tokens: number, now: number): StreamRateStart {
  const known = key === null ? undefined : starts.get(key);
  if (known) return known;
  // Joining a reply already under way with no record (a page reload): the
  // tokens already there took an unknown time, so only later ones count.
  const start = { at: now, tokens };
  if (key !== null) {
    starts.set(key, start);
    if (starts.size > MAX_TRACKED_REPLIES) starts.delete(starts.keys().next().value!);
  }
  return start;
}

export function streamTokensPerSecond(start: StreamRateStart, tokens: number, now: number): number | null {
  const elapsedSeconds = (now - start.at) / 1000;
  return elapsedSeconds > 0.5 ? (tokens - start.tokens) / elapsedSeconds : null;
}

/** The per-reply streaming rates a session showed; max and average are the overview's speeds. */
export interface StreamSpeedSummary {
  /** Fastest reply streaming rate (tokens/second). */
  max: number;
  /** Token-weighted average of each reply's latest streaming rate (tokens/second). */
  average: number;
  /** Replies with a recorded rate. */
  replies: number;
}

interface ReplySpeed {
  rate: number;
  tokens: number;
  at: number;
}

const STORAGE_PREFIX = "pi-web:stream-speed:";
const MAX_REPLIES_PER_SESSION = 200;
const STORE_DELAY_MS = 500;
const sessionReplies = new Map<string, Map<string, ReplySpeed>>();
const loadedSessions = new Set<string>();
const summaryCache = new Map<string, StreamSpeedSummary>();
const listeners = new Set<() => void>();
const pendingStore = new Set<string>();
let storeTimer: ReturnType<typeof setTimeout> | null = null;
let flushListenersAdded = false;

function browserStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

function storageKey(sessionId: string): string {
  return `${STORAGE_PREFIX}${sessionId}`;
}

function loadSessionReplies(sessionId: string): Map<string, ReplySpeed> {
  const known = sessionReplies.get(sessionId);
  if (known) return known;
  const replies = new Map<string, ReplySpeed>();
  sessionReplies.set(sessionId, replies);
  if (loadedSessions.has(sessionId)) return replies;
  loadedSessions.add(sessionId);
  const storage = browserStorage();
  if (!storage) return replies;
  try {
    const raw = storage.getItem(storageKey(sessionId));
    if (!raw) return replies;
    const parsed: unknown = JSON.parse(raw);
    const record = parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as { replies?: unknown }).replies
      : null;
    if (!record || typeof record !== "object" || Array.isArray(record)) return replies;
    for (const [key, value] of Object.entries(record as Record<string, unknown>)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const rate = (value as { r?: unknown }).r;
      const tokens = (value as { k?: unknown }).k;
      const at = (value as { t?: unknown }).t;
      if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) continue;
      replies.set(key, {
        rate,
        tokens: typeof tokens === "number" && Number.isFinite(tokens) && tokens > 0 ? tokens : 1,
        at: typeof at === "number" && Number.isFinite(at) ? at : 0,
      });
    }
  } catch {
    // A corrupt entry starts fresh.
  }
  return replies;
}

function computeSummary(replies: Map<string, ReplySpeed>): StreamSpeedSummary | null {
  if (replies.size === 0) return null;
  let max = 0;
  let weightedSum = 0;
  let totalTokens = 0;
  let count = 0;
  for (const reply of replies.values()) {
    if (!(reply.rate > 0) || !Number.isFinite(reply.rate)) continue;
    const weight = reply.tokens > 0 ? reply.tokens : 1;
    max = Math.max(max, reply.rate);
    weightedSum += reply.rate * weight;
    totalTokens += weight;
    count += 1;
  }
  if (count === 0 || totalTokens <= 0) return null;
  return { max, average: weightedSum / totalTokens, replies: count };
}

/** Remove the oldest replies when a long session streams many responses. */
function pruneReplies(replies: Map<string, ReplySpeed>): void {
  if (replies.size <= MAX_REPLIES_PER_SESSION) return;
  const ordered = [...replies.entries()].sort((left, right) => left[1].at - right[1].at);
  for (let index = 0; index < ordered.length - MAX_REPLIES_PER_SESSION; index++) {
    replies.delete(ordered[index][0]);
  }
}

function writeSessionReplies(sessionId: string): void {
  const storage = browserStorage();
  if (!storage) return;
  const replies = sessionReplies.get(sessionId);
  try {
    if (!replies || replies.size === 0) {
      storage.removeItem(storageKey(sessionId));
      return;
    }
    const record: Record<string, { r: number; k: number; t: number }> = {};
    for (const [key, reply] of replies) record[key] = { r: reply.rate, k: reply.tokens, t: reply.at };
    storage.setItem(storageKey(sessionId), JSON.stringify({ replies: record }));
  } catch {
    // Storage is best-effort; the in-memory summary still stands.
  }
}

export function flushStreamSpeed(): void {
  if (storeTimer !== null) clearTimeout(storeTimer);
  storeTimer = null;
  const sessions = [...pendingStore];
  pendingStore.clear();
  for (const sessionId of sessions) writeSessionReplies(sessionId);
}

function scheduleStore(sessionId: string): void {
  if (typeof window === "undefined") return;
  pendingStore.add(sessionId);
  if (!flushListenersAdded) {
    flushListenersAdded = true;
    window.addEventListener("pagehide", flushStreamSpeed);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") flushStreamSpeed();
      });
    }
  }
  if (storeTimer === null) storeTimer = setTimeout(flushStreamSpeed, STORE_DELAY_MS);
}

/** A streaming reply's current rate (what its header badge shows), kept for the session overview. */
export function recordStreamReplySpeed(sessionId: string | null | undefined, replyKey: string | null, rate: number, tokens = 1): void {
  if (!sessionId || !replyKey || !Number.isFinite(rate) || rate <= 0) return;
  const weight = Number.isFinite(tokens) && tokens > 0 ? tokens : 1;
  const replies = loadSessionReplies(sessionId);
  const previous = replies.get(replyKey);
  if (previous && Math.abs(previous.rate - rate) < 1e-9 && previous.tokens === weight) return;
  replies.set(replyKey, { rate, tokens: weight, at: Date.now() });
  pruneReplies(replies);
  const summary = computeSummary(replies);
  if (summary) summaryCache.set(sessionId, summary);
  else summaryCache.delete(sessionId);
  scheduleStore(sessionId);
  for (const listener of listeners) listener();
}

/** The session's recorded streaming speeds, or null until some reply streamed here. */
export function getStreamSpeedSummary(sessionId: string | null | undefined): StreamSpeedSummary | null {
  if (!sessionId) return null;
  const cached = summaryCache.get(sessionId);
  if (cached) return cached;
  const summary = computeSummary(loadSessionReplies(sessionId));
  if (summary) summaryCache.set(sessionId, summary);
  return summary;
}

export function subscribeStreamSpeed(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Test seam: drop in-memory state and pending writes. */
export function resetStreamSpeedForTests(): void {
  if (storeTimer !== null) clearTimeout(storeTimer);
  storeTimer = null;
  pendingStore.clear();
  starts.clear();
  sessionReplies.clear();
  loadedSessions.clear();
  summaryCache.clear();
  listeners.clear();
}
