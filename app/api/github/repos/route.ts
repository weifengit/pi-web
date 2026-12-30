import { NextRequest, NextResponse } from "next/server";
import { inferGitHubOwnerFromCwd, listUserRepos } from "@/lib/github-repos";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

// GET /api/github/repos - the signed-in user's GitHub repositories for the clone dialog.
export async function GET(request: NextRequest) {
  try {
    let owner = request.nextUrl.searchParams.get("owner") ?? "";
    if (!owner) {
      const cwd = request.nextUrl.searchParams.get("cwd") ?? "";
      owner = (cwd ? await inferGitHubOwnerFromCwd(cwd) : "") || await inferGitHubOwnerFromCwd(process.cwd());
    }
    const { items, error } = await listUserRepos(owner || undefined);
    return NextResponse.json({ items, error }, { headers: NO_STORE });
  } catch (cause) {
    return NextResponse.json({
      items: [],
      error: cause instanceof Error ? cause.message : String(cause),
    }, { status: 500, headers: NO_STORE });
  }
}
