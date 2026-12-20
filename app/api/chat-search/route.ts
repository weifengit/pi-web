import { NextResponse } from "next/server";
import { listAllSessions } from "@/lib/session-reader";
import { isChatSearchScope, searchChatSessions, type ChatSearchFilters } from "@/lib/chat-search";

export const dynamic = "force-dynamic";

function localDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** The same default window the page starts with: the last 14 days, the latest 30 turns. */
function defaultSince(now = new Date()): string {
  return localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 13));
}

function parseFilters(params: URLSearchParams): ChatSearchFilters {
  const since = params.get("since");
  const until = params.get("until");
  const rawTurns = params.get("turns");
  const turns = rawTurns === null || rawTurns.trim() === "" ? 30 : Number(rawTurns);
  return {
    since: since === null ? defaultSince() : since,
    until: until ?? "",
    turns: Number.isFinite(turns) && turns >= 0 ? Math.floor(turns) : 30,
  };
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const query = params.get("q") ?? "";
  const headers = { "Cache-Control": "no-store" };
  if (query.trim().length > 200) {
    return NextResponse.json({ error: "Search query exceeds 200 characters" }, { status: 400, headers });
  }
  try {
    const sessions = query.trim() && !request.signal.aborted
      ? await listAllSessions({ allowStale: true })
      : [];
    const scopeParam = params.get("scope");
    const response = await searchChatSessions(sessions, query, {
      scope: isChatSearchScope(scopeParam) ? scopeParam : "all",
      filters: parseFilters(params),
      sessionId: params.get("session") || undefined,
      requestSignal: request.signal,
    });
    return NextResponse.json(response, { headers });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500, headers });
  }
}
