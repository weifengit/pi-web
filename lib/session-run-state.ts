import type { MessageKey } from "./i18n/types";
import type { SessionInfo } from "./types";

/** A session row's run state: live running, or how its last run ended in the transcript. */
export type SessionRunDisplayState = "running" | "completed" | "aborted" | "failed" | "interrupted";

/** Running wins over the transcript's last state (a live run has not written its end yet). */
export function sessionRunState(
  session: Pick<SessionInfo, "id" | "lastRunState">,
  runningIds: ReadonlySet<string>,
): SessionRunDisplayState | null {
  if (runningIds.has(session.id)) return "running";
  return session.lastRunState ?? null;
}

/** The theme token for a run state's label, matching the agent switcher's statuses. */
export function sessionRunStateColor(state: SessionRunDisplayState): string {
  if (state === "running") return "var(--accent)";
  if (state === "completed") return "var(--success)";
  if (state === "failed") return "var(--danger)";
  if (state === "aborted") return "var(--warning)";
  return "var(--text-dim)";
}

const LABEL_KEYS: Record<SessionRunDisplayState, MessageKey> = {
  running: "agentSwitcher.status.running",
  completed: "agentSwitcher.status.completed",
  aborted: "agentSwitcher.status.aborted",
  failed: "agentSwitcher.status.failed",
  interrupted: "agentSwitcher.status.interrupted",
};

/** The existing locale key naming a run state (运行中 / 已完成 / 已中止 / 失败 / 已中断). */
export function sessionRunStateLabelKey(state: SessionRunDisplayState): MessageKey {
  return LABEL_KEYS[state];
}

/**
 * Whether an interrupted or failed last run has been seen since its last
 * message: a read at or after `modified` (the shared `readAt` of
 * `lib/session-ui-state-shared.ts`). Opening the session records one, so a
 * look settles the attention badge without Continue or archive; a new message
 * moves `modified` past the read and the badge comes back.
 */
export function isRunStateSeen(
  session: Pick<SessionInfo, "id" | "modified">,
  readAt: Readonly<Record<string, number>> | undefined,
): boolean {
  if (!readAt || !Object.prototype.hasOwnProperty.call(readAt, session.id)) return false;
  const readTime = readAt[session.id];
  const modifiedMs = Date.parse(session.modified);
  return Number.isFinite(modifiedMs) && readTime >= modifiedMs;
}

/** Whether a session's run still needs a look: interrupted/failed and not seen since. */
function needsAttention(
  session: Pick<SessionInfo, "id" | "lastRunState" | "modified">,
  runningIds: ReadonlySet<string>,
  readAt: Readonly<Record<string, number>> | undefined,
): boolean {
  const state = sessionRunState(session, runningIds);
  if (state !== "interrupted" && state !== "failed") return false;
  return !isRunStateSeen(session, readAt);
}

/** Like the desk sidebar's breathing light: at most three dots for the sessions that need a glance. */
export const BREATHING_DOT_LIMIT = 3;

/** Running sessions and those needing attention (interrupted or failed); settled ones (completed, aborted) stay dark. */
export function summarizeRunStates(
  sessions: readonly Pick<SessionInfo, "id" | "lastRunState" | "modified">[],
  runningIds: ReadonlySet<string>,
  readAt?: Readonly<Record<string, number>>,
): { running: number; warn: number } {
  let running = 0;
  let warn = 0;
  for (const session of sessions) {
    const state = sessionRunState(session, runningIds);
    if (state === "running") running++;
    else if (needsAttention(session, runningIds, readAt)) warn++;
  }
  return { running, warn };
}

export interface SessionStatusCounts {
  /** Running right now. */
  running: number;
  /** Interrupted or failed runs that may need a look or a Continue. */
  attention: number;
  /** Completed but not viewed yet (an unread completed session). */
  unseen: number;
}

/** Status badge counts over any group of sessions (a project, or every project). */
export function countSessionStatuses(
  sessions: readonly Pick<SessionInfo, "id" | "lastRunState" | "modified">[],
  runningIds: ReadonlySet<string>,
  unreadIds: ReadonlySet<string> = new Set(),
  readAt?: Readonly<Record<string, number>>,
): SessionStatusCounts {
  let running = 0;
  let attention = 0;
  let unseen = 0;
  for (const session of sessions) {
    const state = sessionRunState(session, runningIds);
    if (state === "running") running++;
    else if (needsAttention(session, runningIds, readAt)) attention++;
    if (state === "completed" && unreadIds.has(session.id)) unseen++;
  }
  return { running, attention, unseen };
}

/** Whether a session's last run was interrupted/failed and can be nudged with a Continue. */
export function canContinueSession(
  session: Pick<SessionInfo, "id" | "lastRunState">,
  runningIds: ReadonlySet<string>,
): boolean {
  const state = sessionRunState(session, runningIds);
  return state === "interrupted" || state === "failed";
}

/** The dots to draw: running (chasing) first, then warn (breathing), capped at BREATHING_DOT_LIMIT; none when all settled. */
export function breathingDots(running: number, warn: number): ("running" | "warn")[] {
  const dots: ("running" | "warn")[] = [];
  for (let index = 0; index < Math.min(running, BREATHING_DOT_LIMIT); index++) dots.push("running");
  const warnRoom = Math.max(0, BREATHING_DOT_LIMIT - dots.length);
  for (let index = 0; index < Math.min(warn, warnRoom); index++) dots.push("warn");
  return dots;
}
