import { NextResponse } from "next/server";
import { getDesktopOrbState, setDesktopOrbTheme, setDesktopOrbWebActive, startDesktopOrb, stopDesktopOrb, type DesktopOrbState } from "@/lib/desktop-orb-host";
import { isResolvedTheme } from "@/lib/theme";
import { loopbackDesktopOrbUrl } from "@/lib/desktop-orb-runtime";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";

export const dynamic = "force-dynamic";

function noStore(state: DesktopOrbState): NextResponse {
  return NextResponse.json(state, { headers: { "Cache-Control": "no-store" } });
}

export async function GET() {
  return noStore(getDesktopOrbState());
}

/**
 * Start or stop the desktop orb helper. Start returns at once with the current
 * status (downloading/extracting/starting/running); the settings row polls GET
 * until the helper is running or failed.
 */
export async function POST(request: Request) {
  if (!isApiRequestAllowed(request)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }
  if (!hasJsonContentType(request)) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const action = body && typeof body === "object" && !Array.isArray(body)
    ? (body as { action?: unknown }).action
    : undefined;
  if (action === "start") {
    let baseUrl: string;
    try {
      baseUrl = loopbackDesktopOrbUrl(request.url);
    } catch (error) {
      return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
    }
    return noStore(startDesktopOrb(baseUrl));
  }
  if (action === "stop") {
    return noStore(await stopDesktopOrb());
  }
  if (action === "presence") {
    const record = body as { active?: unknown; pageId?: unknown };
    if (typeof record.active !== "boolean" || typeof record.pageId !== "string" || !record.pageId || record.pageId.length > 100) {
      return NextResponse.json({ error: "presence needs active and pageId" }, { status: 400 });
    }
    return noStore(setDesktopOrbWebActive(record.active, record.pageId));
  }
  if (action === "theme") {
    const theme = (body as { theme?: unknown }).theme;
    if (!isResolvedTheme(theme)) {
      return NextResponse.json({ error: "theme must be a resolved palette" }, { status: 400 });
    }
    return noStore(setDesktopOrbTheme(theme));
  }
  return NextResponse.json({ error: "Provide action \"start\", \"stop\", \"presence\" or \"theme\"" }, { status: 400 });
}
