import { NextRequest, NextResponse } from "next/server";
import { errorMessage } from "@/lib/errors";
import { cwdAccessRefusal } from "@/lib/file-access";
import { getGitOverview } from "@/lib/git-source-control";

export const dynamic = "force-dynamic";

// GET /api/git/overview?cwd= - branch, upstream ahead/behind, branches and recent commits.
export async function GET(request: NextRequest) {
  try {
    const cwd = request.nextUrl.searchParams.get("cwd") ?? "";
    const refusal = await cwdAccessRefusal(cwd);
    if (refusal) return refusal;
    return NextResponse.json(await getGitOverview(cwd), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}
