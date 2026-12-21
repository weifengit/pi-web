import { NextResponse } from "next/server";
import { readCloneStatus } from "@/lib/github-clone";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

// GET /api/github/clone-status?taskId=... - one clone task's progress and the
// output lines since the previous poll.
export async function GET(request: Request) {
  try {
    const taskId = new URL(request.url).searchParams.get("taskId")?.trim() ?? "";
    if (!taskId) return NextResponse.json({ error: "taskId is required" }, { status: 400 });
    const status = readCloneStatus(taskId);
    if (!status) return NextResponse.json({ error: "Clone task not found" }, { status: 404 });
    return NextResponse.json(status, { headers: NO_STORE });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
