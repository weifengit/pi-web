import { NextRequest, NextResponse } from "next/server";
import { cwdAccessRefusal } from "@/lib/file-access";
import { errorMessage } from "@/lib/errors";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { replaceInWorkspace, SearchError } from "@/lib/workspace-search";

export const dynamic = "force-dynamic";

// POST /api/search/replace - body { cwd, query, replacement, matchCase?, wholeWord?, regex?, include?, exclude? }.
// Replaces every match in the files the same search would return.
export async function POST(request: NextRequest) {
  try {
    if (!isApiRequestAllowed(request)) return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
    if (!hasJsonContentType(request)) return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Expected a JSON object" }, { status: 400 });
    }
    const record = body as Record<string, unknown>;
    const cwd = typeof record.cwd === "string" ? record.cwd.trim() : "";
    const refusal = await cwdAccessRefusal(cwd);
    if (refusal) return refusal;
    const query = typeof record.query === "string" ? record.query : "";
    if (!query) return NextResponse.json({ error: "Search query required" }, { status: 400 });
    if (typeof record.replacement !== "string") {
      return NextResponse.json({ error: "replacement must be a string" }, { status: 400 });
    }
    const result = await replaceInWorkspace(cwd, query, record.replacement, {
      matchCase: record.matchCase === true,
      wholeWord: record.wholeWord === true,
      regex: record.regex === true,
      include: typeof record.include === "string" ? record.include : undefined,
      exclude: typeof record.exclude === "string" ? record.exclude : undefined,
    });
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof SearchError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}
