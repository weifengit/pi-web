import { estimateContentTokens } from "./token-estimate";

interface TimingEntry {
  type: string;
  id?: string;
  timestamp: string;
  message?: { role?: string; usage?: { output?: number }; durationMs?: number; content?: unknown };
  usage?: { output?: number };
}

interface TimingEntriesSource {
  getEntries(): readonly TimingEntry[];
}

export interface SessionTimingStats {
  /** Sum of every turn's own active duration (from its user message to the turn's last entry). */
  totalActiveMs: number;
  /** Highest reply output speed, as the streaming header measures it (estimated tokens per second). */
  maxOutputSpeed: number | null;
  /** Average reply output speed over reply generation time, as the streaming header measures it. */
  averageOutputSpeed: number | null;
}

/**
 * Per-turn active time and output speed from the append-only session log.
 *
 * A turn starts at a user message and ends at its last recorded conversation
 * entry (assistant/tool/compaction, …); the gap before the next user message is
 * human idle and never counts. Transcript system messages (prompt/tool loadout)
 * are skipped too: they are not the model working and their timestamps can sit
 * days after the previous turn. Raw entries preserve compacted history and every
 * branch exactly once; user-initiated bash entries are boundaries as well.
 */
export function computeSessionTimingStats(entries: readonly TimingEntry[]): SessionTimingStats {
  let totalActiveMs = 0;
  let totalOutputTokens = 0;
  let maxOutputSpeed: number | null = null;
  let turnStart: number | undefined;
  let turnLast: number | undefined;
  let turnOutput = 0;
  // Per-reply native speed (pi-web's streaming header): estimated output tokens
  // over the response's own generation time, not over the turn's wall clock.
  let replyMaxSpeed: number | null = null;
  let replyTokens = 0;
  let replyWeightedSpeed = 0;
  let hasReplyTiming = false;

  const finishTurn = () => {
    if (turnStart === undefined) return;
    const duration = Math.max(0, (turnLast ?? turnStart) - turnStart);
    totalActiveMs += duration;
    totalOutputTokens += turnOutput;
    if (duration > 0 && turnOutput > 0) {
      const speed = turnOutput / (duration / 1000);
      if (maxOutputSpeed === null || speed > maxOutputSpeed) maxOutputSpeed = speed;
    }
    turnStart = undefined;
    turnLast = undefined;
    turnOutput = 0;
  };

  for (const entry of entries) {
    if (!isTimingEntry(entry.type)) continue;
    const timestamp = Date.parse(entry.timestamp);
    if (!Number.isFinite(timestamp)) continue;
    const role = entry.type === "message" ? entry.message?.role : undefined;
    if (role === "system") continue;
    if (role === "user" || role === "bashExecution") {
      finishTurn();
      turnStart = timestamp;
      turnLast = timestamp;
      turnOutput = 0;
      continue;
    }
    if (turnStart === undefined) continue;
    if (timestamp > (turnLast ?? turnStart)) turnLast = timestamp;
    const output = entry.message?.usage?.output ?? entry.usage?.output ?? 0;
    if (Number.isFinite(output) && output > 0) turnOutput += output;
    if (role === "assistant" && typeof entry.message?.durationMs === "number"
      && Number.isFinite(entry.message.durationMs) && entry.message.durationMs > 0) {
      const estimated = estimateContentTokens(entry.message.content);
      const tokens = estimated > 0 ? estimated : (Number.isFinite(output) && output > 0 ? output : 0);
      if (tokens > 0) {
        hasReplyTiming = true;
        replyTokens += tokens;
        const speed = tokens / (entry.message.durationMs / 1000);
        // Average speed is weighted by output tokens, so a tiny slow tool step
        // does not drag the session average as much as the long replies do.
        replyWeightedSpeed += speed * tokens;
        if (replyMaxSpeed === null || speed > replyMaxSpeed) replyMaxSpeed = speed;
      }
    }
  }
  finishTurn();

  return {
    totalActiveMs,
    maxOutputSpeed: hasReplyTiming ? replyMaxSpeed : maxOutputSpeed,
    averageOutputSpeed: hasReplyTiming && replyTokens > 0
      ? replyWeightedSpeed / replyTokens
      : totalActiveMs > 0 && totalOutputTokens > 0
        ? totalOutputTokens / (totalActiveMs / 1000)
        : null,
  };
}

export function computeSessionTotalActiveMs(entries: readonly TimingEntry[]): number {
  return computeSessionTimingStats(entries).totalActiveMs;
}

function isTimingEntry(type: string): boolean {
  return type === "message"
    || type === "compaction"
    || type === "branch_summary"
    || type === "custom_message"
    || type === "usage";
}

const timingBySession = new WeakMap<TimingEntriesSource, { entryCount: number; lastEntryId: string | undefined; stats: SessionTimingStats }>();

/**
 * `computeSessionTimingStats()` over a live session manager, reused until the
 * session gains an entry.
 *
 * The status reads that carry the value to the Session Info panel poll every
 * 600 ms while a prompt settles and every 15 s while a run is active, so
 * walking and parsing the whole entry list on each of them would block the
 * server's event loop on a long transcript (#1334). `POST /api/sessions/stats`
 * caches its summaries the same way. Entries are only appended and a rewritten
 * file keeps the session's manager, so the count and the last id identify a
 * state; a rewrite that shortens the list recomputes on the next read.
 */
export function computeLiveSessionTimingStats(manager: TimingEntriesSource): SessionTimingStats {
  const entries = manager.getEntries();
  const lastEntryId = entries[entries.length - 1]?.id;
  const cached = timingBySession.get(manager);
  if (cached && cached.entryCount === entries.length && cached.lastEntryId === lastEntryId) {
    return cached.stats;
  }
  const stats = computeSessionTimingStats(entries);
  timingBySession.set(manager, { entryCount: entries.length, lastEntryId, stats });
  return stats;
}

export function computeLiveSessionTotalActiveMs(manager: TimingEntriesSource): number {
  return computeLiveSessionTimingStats(manager).totalActiveMs;
}
