import { NextRequest, NextResponse } from "next/server";
import { errorMessage } from "@/lib/errors";
import { cwdAccessRefusal } from "@/lib/file-access";
import { getGitCommit, GitOperationError, isValidCommitHash } from "@/lib/git-source-control";

export const dynamic = "force-dynamic";

// GET /api/git/commit?cwd=&hash= - the files one commit changed, for the history rows.
export async function GET(request: NextRequest) {
  try {
    const cwd = request.nextUrl.searchParams.get("cwd") ?? "";
    const refusal = await cwdAccessRefusal(cwd);
    if (refusal) return refusal;
    const hash = request.nextUrl.searchParams.get("hash") ?? "";
    if (!isValidCommitHash(hash)) {
      return NextResponse.json({ error: "Invalid commit hash" }, { status: 400 });
    }
    try {
      return NextResponse.json(await getGitCommit(cwd, hash), { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      if (error instanceof GitOperationError) return NextResponse.json({ error: error.message }, { status: 409 });
      throw error;
    }
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}
