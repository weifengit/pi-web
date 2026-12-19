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

/** Like the desk sidebar's breathing light: at most three dots for the sessions that need a glance. */
export const BREATHING_DOT_LIMIT = 3;

/** Running sessions and those needing attention (interrupted or failed); settled ones (completed, aborted) stay dark. */
export function summarizeRunStates(
  sessions: readonly Pick<SessionInfo, "id" | "lastRunState">[],
  runningIds: ReadonlySet<string>,
): { running: number; warn: number } {
  let running = 0;
  let warn = 0;
  for (const session of sessions) {
    const state = sessionRunState(session, runningIds);
    if (state === "running") running++;
    else if (state === "interrupted" || state === "failed") warn++;
  }
  return { running, warn };
}

/** The dots to draw: running (chasing) first, then warn (breathing), capped at BREATHING_DOT_LIMIT; none when all settled. */
export function breathingDots(running: number, warn: number): ("running" | "warn")[] {
  const dots: ("running" | "warn")[] = [];
  for (let index = 0; index < Math.min(running, BREATHING_DOT_LIMIT); index++) dots.push("running");
  const warnRoom = Math.max(0, BREATHING_DOT_LIMIT - dots.length);
  for (let index = 0; index < Math.min(warn, warnRoom); index++) dots.push("warn");
  return dots;
}
