import { NextRequest, NextResponse } from "next/server";
import { errorMessage } from "@/lib/errors";
import { cwdAccessRefusal } from "@/lib/file-access";
import { GitOperationError } from "@/lib/git-source-control";
import { generateCommitMessage } from "@/lib/git-commit-message";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";

export const dynamic = "force-dynamic";

// POST /api/git/commit-message - body { cwd }: draft a commit message with the default model.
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
    const cwd = typeof (body as Record<string, unknown>).cwd === "string" ? ((body as Record<string, unknown>).cwd as string).trim() : "";
    const refusal = await cwdAccessRefusal(cwd);
    if (refusal) return refusal;
    try {
      const result = await generateCommitMessage(cwd);
      return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      if (error instanceof GitOperationError) return NextResponse.json({ error: error.message }, { status: 409 });
      throw error;
    }
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}
