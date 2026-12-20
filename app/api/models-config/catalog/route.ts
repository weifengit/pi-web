import { NextResponse } from "next/server";
import {
  recommendModelCatalogPreset,
  searchModelCatalog,
} from "@/lib/model-catalog";
import { loadModelsDevCatalog, MODELS_DEV_URL } from "@/lib/models-dev-catalog";
import { errorMessage } from "@/lib/errors";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const query = (searchParams.get("q") ?? "").slice(0, 120);
  const provider = (searchParams.get("provider") ?? "").slice(0, 120);
  const baseUrl = (searchParams.get("baseUrl") ?? "").slice(0, 500);
  const parsedLimit = Number.parseInt(searchParams.get("limit") ?? "50", 10);
  const limit = Number.isFinite(parsedLimit) ? parsedLimit : 50;
  const refresh = searchParams.get("refresh") === "1";

  try {
    const { entries } = await loadModelsDevCatalog({ refresh });
    const models = searchModelCatalog(entries, query, provider, limit);
    const recommendation = recommendModelCatalogPreset(entries, query, provider, baseUrl);
    return NextResponse.json({ models, recommendation, source: MODELS_DEV_URL });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 502 });
  }
}
