import type { ModelCatalogEntry } from "./model-catalog";
import type { SessionCostRates, LiveModelPrice } from "./session-cost";

/** Provider aliases a model id prefix or custom provider name can stand for. */
const PROVIDER_ALIASES: Record<string, readonly string[]> = {
  deepseek: ["deepseek"],
  openai: ["openai"],
  gpt: ["openai"],
  azure: ["azure", "azure-cognitive-services"],
  anthropic: ["anthropic"],
  claude: ["anthropic"],
  google: ["google", "google-vertex"],
  gemini: ["google", "google-vertex"],
  alibaba: ["alibaba", "alibaba-cn"],
  qwen: ["alibaba", "alibaba-cn"],
  dashscope: ["alibaba-cn", "alibaba"],
  aliyun: ["alibaba-cn", "alibaba"],
  moonshot: ["moonshotai", "moonshot"],
  moonshotai: ["moonshotai"],
  kimi: ["moonshotai", "moonshot"],
  zhipu: ["zhipuai", "zhipu"],
  zhipuai: ["zhipuai"],
  glm: ["zhipuai"],
  xai: ["xai"],
  mistral: ["mistral"],
  meta: ["meta"],
  llama: ["meta"],
};

/** Official providers preferred when several providers list the same exact model. */
const OFFICIAL_PROVIDER_ORDER = [
  "openai",
  "anthropic",
  "deepseek",
  "google",
  "alibaba",
  "alibaba-cn",
  "moonshotai",
  "moonshot",
  "zhipuai",
  "xai",
  "mistral",
  "meta",
];

function normalizeProvider(value: string | undefined): string {
  return (value ?? "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
}

function normalizeModelId(value: string): string {
  return value.trim().toLowerCase().replace(/^models\//, "");
}

function modelIdCandidates(modelId: string): string[] {
  const normalized = normalizeModelId(modelId);
  if (!normalized) return [];
  const candidates = new Set<string>([normalized]);
  const parts = normalized.split("/").filter(Boolean);
  for (let index = 1; index < parts.length; index++) candidates.add(parts.slice(index).join("/"));
  if (parts.length > 1) candidates.add(parts[parts.length - 1]);
  return [...candidates];
}

function entryMatchesModel(entry: ModelCatalogEntry, candidates: readonly string[]): boolean {
  const id = normalizeModelId(entry.id);
  const full = `${normalizeProvider(entry.providerId)}/${id}`;
  return candidates.some((candidate) => (
    id === candidate
    || `${normalizeProvider(entry.providerId)}/${candidate}` === full
    || full === candidate
  ));
}

function providerRanks(provider: string | undefined, modelId: string): Map<string, number> {
  const ranks = new Map<string, number>();
  const addHint = (hint: string | undefined) => {
    const normalized = normalizeProvider(hint);
    if (!normalized) return;
    const names = [normalized, ...(PROVIDER_ALIASES[normalized] ?? []).map(normalizeProvider)];
    for (const name of names) {
      if (!name) continue;
      const current = ranks.get(name);
      if (current === undefined || current > ranks.size) ranks.set(name, ranks.size);
    }
  };
  addHint(provider);
  const parts = normalizeModelId(modelId).split("/");
  if (parts.length > 1) addHint(parts[0]);
  // A provider hint gets the best rank (0); aliases follow it in listed order.
  return ranks;
}

function entryProviderRank(entry: ModelCatalogEntry, ranks: Map<string, number>, size: number): number {
  const byId = ranks.get(normalizeProvider(entry.providerId));
  const byName = ranks.get(normalizeProvider(entry.providerName));
  const seen = byId !== undefined ? byId : byName !== undefined ? byName : -1;
  return seen >= 0 ? seen : 1000 + size;
}

function validPriced(entry: ModelCatalogEntry): entry is ModelCatalogEntry & {
  cost: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
} {
  return entry.cost.input !== undefined
    && entry.cost.output !== undefined
    && Number.isFinite(entry.cost.input)
    && Number.isFinite(entry.cost.output);
}

function costSignature(entry: ModelCatalogEntry): string {
  return JSON.stringify([
    entry.cost.input ?? null,
    entry.cost.output ?? null,
    entry.cost.cacheRead ?? 0,
    entry.cost.cacheWrite ?? 0,
  ]);
}

function officialProviderRank(entry: ModelCatalogEntry): number {
  const index = OFFICIAL_PROVIDER_ORDER.indexOf(entry.providerId.toLowerCase());
  return index >= 0 ? index : OFFICIAL_PROVIDER_ORDER.length;
}

export interface ResolvedModelPrice extends LiveModelPrice {
  /** The chosen entry came from the provider the model names (or a known alias). */
  matchedProvider: boolean;
}

/**
 * Resolve one model's latest price from the flattened models.dev catalog.
 * Exact model-id matches only (after stripping a gateway prefix such as
 * `deepseek/`); when several providers list the model, the provider named by
 * the model's own provider or id prefix wins, then an official provider, then
 * the largest agreeing price group.
 */
export function resolveModelCatalogPrice(
  entries: readonly ModelCatalogEntry[],
  model: { provider?: string; modelId: string },
  fetchedAt?: number,
): ResolvedModelPrice | null {
  const candidates = modelIdCandidates(model.modelId);
  if (candidates.length === 0) return null;
  const exact = entries.filter((entry) => entryMatchesModel(entry, candidates));
  const priced = exact.filter(validPriced);
  if (priced.length === 0) return null;

  const ranks = providerRanks(model.provider, model.modelId);
  let chosen: ModelCatalogEntry | null = null;
  let matchedProvider = false;

  if (ranks.size > 0) {
    const ranked = [...priced].sort((left, right) => (
      entryProviderRank(left, ranks, ranks.size) - entryProviderRank(right, ranks, ranks.size)
      || officialProviderRank(left) - officialProviderRank(right)
    ));
    const best = ranked[0];
    if (best && entryProviderRank(best, ranks, ranks.size) < 1000 + ranks.size) {
      chosen = best;
      matchedProvider = true;
    }
  }

  if (!chosen) {
    if (priced.length === 1) {
      chosen = priced[0];
    } else {
      const groups = new Map<string, typeof priced>();
      for (const entry of priced) {
        const key = costSignature(entry);
        const group = groups.get(key);
        if (group) group.push(entry);
        else groups.set(key, [entry]);
      }
      const rankedGroups = [...groups.values()].sort((left, right) => (
        right.length - left.length
        || Math.min(...left.map(officialProviderRank)) - Math.min(...right.map(officialProviderRank))
      ));
      const group = rankedGroups[0] ?? [];
      chosen = [...group].sort((left, right) => officialProviderRank(left) - officialProviderRank(right))[0] ?? null;
    }
  }
  if (!chosen || !validPriced(chosen)) return null;

  const rates: SessionCostRates = {
    input: chosen.cost.input,
    output: chosen.cost.output,
    cacheRead: chosen.cost.cacheRead ?? 0,
    cacheWrite: chosen.cost.cacheWrite ?? 0,
  };
  return {
    source: "models.dev",
    currency: "USD",
    providerId: chosen.providerId,
    providerName: chosen.providerName,
    modelId: chosen.id,
    modelName: chosen.name,
    ...rates,
    ...(fetchedAt !== undefined ? { fetchedAt } : {}),
    matchedProvider,
  };
}
