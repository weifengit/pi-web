import { NextRequest, NextResponse } from "next/server";
import { cwdAccessRefusal } from "@/lib/file-access";
import { errorMessage } from "@/lib/errors";
import { SearchError, searchWorkspace } from "@/lib/workspace-search";

export const dynamic = "force-dynamic";

// GET /api/search?cwd=&q=&case=1&word=1&regex=1&include=&exclude= - full-text search in a project.
export async function GET(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams;
    const cwd = params.get("cwd") ?? "";
    const refusal = await cwdAccessRefusal(cwd);
    if (refusal) return refusal;
    const query = params.get("q") ?? "";
    if (!query) return NextResponse.json({ error: "Search query required" }, { status: 400 });
    const result = await searchWorkspace(cwd, query, {
      matchCase: params.get("case") === "1",
      wholeWord: params.get("word") === "1",
      regex: params.get("regex") === "1",
      include: params.get("include") ?? undefined,
      exclude: params.get("exclude") ?? undefined,
    });
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof SearchError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}
