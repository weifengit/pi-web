import { NextRequest, NextResponse } from "next/server";
import { cwdAccessRefusal } from "@/lib/file-access";
import { detectPreview } from "@/lib/preview-probe";

export const dynamic = "force-dynamic";

// GET /api/preview?cwd= → { url, candidates }: the project's live dev server address, if any.
export async function GET(request: NextRequest) {
  const cwd = request.nextUrl.searchParams.get("cwd")?.trim() ?? "";
  const refusal = await cwdAccessRefusal(cwd);
  if (refusal) return refusal;
  const result = await detectPreview(cwd);
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}
