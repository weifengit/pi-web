import { NextResponse, type NextRequest } from "next/server";
import { errorMessage } from "@/lib/errors";
import { startClone } from "@/lib/github-clone";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

// POST /api/github/clone - body { parent, url, name? }: starts cloning a repository into
// parent/name and answers at once with the task id; GET /api/github/clone-status polls it.
export async function POST(request: NextRequest) {
  try {
    if (!isApiRequestAllowed(request)) {
      return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
    }
    if (!hasJsonContentType(request)) {
      return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
    }
    const body = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Expected a JSON object" }, { status: 400 });
    }
    const result = await startClone({ parent: body.parent, url: body.url, name: body.name });
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json({
      taskId: result.taskId,
      path: result.path,
      name: result.name,
      url: result.url,
    }, { headers: NO_STORE });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}
