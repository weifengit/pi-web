import { NextResponse } from "next/server";
import { loadModelsDevCatalog } from "@/lib/models-dev-catalog";
import { resolveModelCatalogPrice } from "@/lib/model-pricing";
import { errorMessage } from "@/lib/errors";

export const dynamic = "force-dynamic";

const MAX_MODELS = 50;

/**
 * Latest published prices for the requested models (GET ?model=provider|modelId,
 * repeated). models.dev is the shared live price catalog; `refresh=1` bypasses
 * the five-minute cache.
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const requested: { provider: string; modelId: string; key: string }[] = [];
  for (const raw of params.getAll("model")) {
    if (requested.length >= MAX_MODELS) break;
    const value = raw.trim().slice(0, 300);
    if (!value) continue;
    const separator = value.indexOf("|");
    const provider = separator >= 0 ? value.slice(0, separator).trim() : "";
    const modelId = separator >= 0 ? value.slice(separator + 1).trim() : value;
    if (!modelId) continue;
    requested.push({ provider, modelId, key: `${provider}|${modelId}` });
  }
  if (requested.length === 0) {
    const singleProvider = (params.get("provider") ?? "").trim().slice(0, 120);
    const singleModel = (params.get("modelId") ?? "").trim().slice(0, 200);
    if (singleModel) requested.push({ provider: singleProvider, modelId: singleModel, key: `${singleProvider}|${singleModel}` });
  }
  const refresh = params.get("refresh") === "1";
  try {
    const snapshot = await loadModelsDevCatalog({ refresh });
    const prices: Record<string, unknown> = {};
    for (const model of requested) {
      prices[model.key] = resolveModelCatalogPrice(snapshot.entries, model, snapshot.fetchedAt);
    }
    return NextResponse.json(
      { prices, fetchedAt: snapshot.fetchedAt, stale: snapshot.stale, source: "models.dev" },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, {
      status: 502,
      headers: { "Cache-Control": "no-store" },
    });
  }
}
