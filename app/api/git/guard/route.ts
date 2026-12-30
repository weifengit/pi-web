import { NextRequest, NextResponse } from "next/server";
import { errorMessage } from "@/lib/errors";
import { cwdAccessRefusal } from "@/lib/file-access";
import { getGitOverview } from "@/lib/git-source-control";
import { isGitGuardEnabled, setGitGuardEnabled } from "@/lib/git-repo-guard";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";

export const dynamic = "force-dynamic";

async function repositoryRootFor(cwd: string): Promise<string | null> {
  const overview = await getGitOverview(cwd);
  return overview.isGitRepository ? overview.repositoryRoot : null;
}

// GET /api/git/guard?cwd= - whether the project-level Git guard is on for this repository.
export async function GET(request: NextRequest) {
  try {
    const cwd = request.nextUrl.searchParams.get("cwd") ?? "";
    const refusal = await cwdAccessRefusal(cwd);
    if (refusal) return refusal;
    const repositoryRoot = await repositoryRootFor(cwd);
    const enabled = repositoryRoot ? isGitGuardEnabled(repositoryRoot) : false;
    return NextResponse.json({ repositoryRoot, enabled }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}

// POST /api/git/guard - body { cwd, enabled }: switch the guard for this repository.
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
    if (typeof record.enabled !== "boolean") {
      return NextResponse.json({ error: "enabled must be a boolean" }, { status: 400 });
    }
    const repositoryRoot = await repositoryRootFor(cwd);
    if (!repositoryRoot) return NextResponse.json({ error: "Not a git repository" }, { status: 409 });
    const enabled = setGitGuardEnabled(repositoryRoot, record.enabled);
    return NextResponse.json({ repositoryRoot, enabled }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}
