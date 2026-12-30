import { NextRequest, NextResponse } from "next/server";
import { errorMessage } from "@/lib/errors";
import { cwdAccessRefusal } from "@/lib/file-access";
import { GitOperationError, runGitOperation, type GitOpAction } from "@/lib/git-source-control";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";

export const dynamic = "force-dynamic";

const ACTIONS: readonly GitOpAction[] = ["stage", "unstage", "discard", "commit", "switchBranch", "createBranch", "fetch", "pull", "push", "sync"];

// POST /api/git/ops - body { cwd, action, paths?, message?, name? }: one source-control action.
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
    const action = record.action;
    if (typeof action !== "string" || !(ACTIONS as readonly string[]).includes(action)) {
      return NextResponse.json({ error: "Unknown git action" }, { status: 400 });
    }
    const paths = Array.isArray(record.paths) ? record.paths.filter((item): item is string => typeof item === "string") : undefined;
    const message = typeof record.message === "string" ? record.message : undefined;
    const name = typeof record.name === "string" ? record.name : undefined;
    try {
      const result = await runGitOperation(cwd, action as GitOpAction, { paths, message, name });
      return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      if (error instanceof GitOperationError) return NextResponse.json({ error: error.message }, { status: 409 });
      throw error;
    }
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}
