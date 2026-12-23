"use client";

import { useSyncExternalStore } from "react";
import { getStreamSpeedSummary, subscribeStreamSpeed, type StreamSpeedSummary } from "@/lib/stream-token-rate";

/** The session overview's max / average output speed from the streaming header's own rates. */
export function useStreamSpeedSummary(sessionId: string | null | undefined): StreamSpeedSummary | null {
  return useSyncExternalStore(
    subscribeStreamSpeed,
    () => getStreamSpeedSummary(sessionId),
    () => null,
  );
}
