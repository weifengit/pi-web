import { NextResponse } from "next/server";
import { listUserRepos } from "@/lib/github-repos";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

// GET /api/github/repos - the signed-in user's GitHub repositories for the clone dialog.
export async function GET() {
  try {
    const { items, error } = await listUserRepos();
    return NextResponse.json({ items, error }, { headers: NO_STORE });
  } catch (cause) {
    return NextResponse.json({
      items: [],
      error: cause instanceof Error ? cause.message : String(cause),
    }, { status: 500, headers: NO_STORE });
  }
}
