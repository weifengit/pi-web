import { NextResponse } from "next/server";
import { listAllSessions } from "@/lib/session-reader";
import { collectChatCosts } from "@/lib/chat-costs";

export const dynamic = "force-dynamic";

function localDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function defaultSince(now = new Date()): string {
  return localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 13));
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const since = params.get("since");
  const until = params.get("until");
  const rawTurns = params.get("turns");
  const turns = rawTurns === null || rawTurns.trim() === "" ? 30 : Number(rawTurns);
  const headers = { "Cache-Control": "no-store" };
  try {
    // Every session file on disk, archived ones included: archive is sidebar UI
    // state only, never a filter for cost statistics.
    const sessions = await listAllSessions({ allowStale: true });
    const response = await collectChatCosts(sessions, {
      filters: {
        since: since === null ? defaultSince() : since,
        until: until ?? "",
        turns: Number.isFinite(turns) && turns >= 0 ? Math.floor(turns) : 30,
      },
      refreshPrices: params.get("refresh") === "1",
      requestSignal: request.signal,
    });
    return NextResponse.json(response, { headers });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500, headers });
  }
}
