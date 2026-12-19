import { NextRequest, NextResponse } from "next/server";
import { cwdAccessRefusal } from "@/lib/file-access";
import { detectPreviewForHost } from "@/lib/preview-probe";

export const dynamic = "force-dynamic";

// GET /api/preview?cwd= → { url, candidates, loopbackOnly }: the project's live
// dev server address, rewritten for the address this browser reached Pi Web by,
// plus the loopback address of a server that cannot be reached from another device.
export async function GET(request: NextRequest) {
  const cwd = request.nextUrl.searchParams.get("cwd")?.trim() ?? "";
  const refusal = await cwdAccessRefusal(cwd);
  if (refusal) return refusal;
  const result = await detectPreviewForHost(cwd, request.nextUrl.hostname);
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}
