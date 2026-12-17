import {
  ALL_PROVIDER_IDS,
  ModelIdValueSchema,
  type ModelCatalogEntry,
  type ModelTier,
  type ProviderId,
} from "@agent-office/protocol";
import { PROVIDER_METADATA } from "./providers.ts";

export { ALL_PROVIDER_IDS };

export const CURATED_MODEL_CATALOG: Record<
  ProviderId,
  readonly ModelCatalogEntry[]
> = {
  antigravity: [
    {
      id: "gemini-4-neon",
      label: "Gemini 4 Neon",
      tier: "flagship",
      capabilitySummary: "Flagship reasoning and multi-file code architecture",
      contextWindow: 1048576,
      maxOutputTokens: 65536,
      isDefault: true,
      source: "curated",
      available: true,
    },
    {
      id: "gemini-4-hydrogen",
      label: "Gemini 4 Hydrogen",
      tier: "balanced",
      capabilitySummary: "Balanced everyday implementation, specs, and review",
      contextWindow: 1048576,
      maxOutputTokens: 65536,
      source: "curated",
      available: true,
    },
    {
      id: "gemini-4-carbon",
      label: "Gemini 4 Carbon",
      tier: "reasoning",
      capabilitySummary: "High-effort architecture and deep code debugging",
      contextWindow: 1048576,
      maxOutputTokens: 32768,
      source: "curated",
      available: true,
    },
    {
      id: "gemini-3.8-flash",
      label: "Gemini 3.8 Flash",
      tier: "fast",
      capabilitySummary: "Low-latency coding, triage, and fast iteration",
      contextWindow: 1048576,
      maxOutputTokens: 65536,
      source: "curated",
      available: true,
    },
    {
      id: "claude-opus-5-5",
      label: "Claude Opus 5.5",
      tier: "flagship",
      capabilitySummary: "High-effort architectural design and security review",
      contextWindow: 1000000,
      maxOutputTokens: 128000,
      source: "curated",
      available: true,
    },
    {
      id: "claude-sonnet-5-5",
      label: "Claude Sonnet 5.5",
      tier: "coding",
      capabilitySummary: "Balanced implementation, tests, and PR review",
      contextWindow: 1000000,
      maxOutputTokens: 128000,
      source: "curated",
      available: true,
    },
    {
      id: "claude-fable-5-2",
      label: "Claude Fable 5.2",
      tier: "reasoning",
      capabilitySummary: "Demanding long-horizon reasoning and engineering",
      contextWindow: 1000000,
      maxOutputTokens: 128000,
      source: "curated",
      available: true,
    },
  ],
  antigravity_oauth: [
    {
      id: "gemini-4-neon",
      label: "Gemini 4 Neon",
      tier: "flagship",
      capabilitySummary: "Flagship reasoning and multi-file code architecture",
      contextWindow: 1048576,
      maxOutputTokens: 65536,
      isDefault: true,
      source: "curated",
      available: true,
    },
    {
      id: "gemini-4-hydrogen",
      label: "Gemini 4 Hydrogen",
      tier: "balanced",
      capabilitySummary: "Balanced everyday implementation, specs, and review",
      contextWindow: 1048576,
      maxOutputTokens: 65536,
      source: "curated",
      available: true,
    },
    {
      id: "gemini-4-carbon",
      label: "Gemini 4 Carbon",
      tier: "reasoning",
      capabilitySummary: "High-effort architecture and deep code debugging",
      contextWindow: 1048576,
      maxOutputTokens: 32768,
      source: "curated",
      available: true,
    },
    {
      id: "gemini-3.8-flash",
      label: "Gemini 3.8 Flash",
      tier: "fast",
      capabilitySummary: "Low-latency coding, triage, and fast iteration",
      contextWindow: 1048576,
      maxOutputTokens: 65536,
      source: "curated",
      available: true,
    },
    {
      id: "claude-opus-5-5",
      label: "Claude Opus 5.5",
      tier: "flagship",
      capabilitySummary: "High-effort architectural design and security review",
      contextWindow: 1000000,
      maxOutputTokens: 128000,
      source: "curated",
      available: true,
    },
    {
      id: "claude-sonnet-5-5",
      label: "Claude Sonnet 5.5",
      tier: "coding",
      capabilitySummary: "Balanced implementation, tests, and PR review",
      contextWindow: 1000000,
      maxOutputTokens: 128000,
      source: "curated",
      available: true,
    },
    {
      id: "claude-fable-5-2",
      label: "Claude Fable 5.2",
      tier: "reasoning",
      capabilitySummary: "Demanding long-horizon reasoning and engineering",
      contextWindow: 1000000,
      maxOutputTokens: 128000,
      source: "curated",
      available: true,
    },
  ],
  claude: [
    {
      id: "claude-sonnet-5-5",
      label: "Claude Sonnet 5.5",
      tier: "balanced",
      capabilitySummary:
        "Primary coding, UI/API implementation, and test authoring",
      contextWindow: 1000000,
      maxOutputTokens: 128000,
      isDefault: true,
      source: "curated",
      available: true,
    },
    {
      id: "claude-fable-5-2",
      label: "Claude Fable 5.2",
      tier: "flagship",
      capabilitySummary:
        "Flagship long-horizon reasoning and complex system design",
      contextWindow: 1000000,
      maxOutputTokens: 128000,
      source: "curated",
      available: true,
    },
    {
      id: "claude-opus-5-5",
      label: "Claude Opus 5.5",
      tier: "reasoning",
      capabilitySummary:
        "Complex architecture, ADR authoring, and security auditing",
      contextWindow: 1000000,
      maxOutputTokens: 128000,
      source: "curated",
      available: true,
    },
    {
      id: "claude-haiku-5-5",
      label: "Claude Haiku 5.5",
      tier: "fast",
      capabilitySummary:
        "Rapid ticket triage, summaries, and lightweight checks",
      contextWindow: 1000000,
      maxOutputTokens: 128000,
      source: "curated",
      available: true,
    },
  ],
  openai_oauth: [
    {
      id: "gpt-6.2-sol",
      label: "GPT-6.2 Sol",
      tier: "balanced",
      capabilitySummary:
        "Balanced coding, instruction following, and tool execution",
      contextWindow: 1050000,
      maxOutputTokens: 128000,
      isDefault: true,
      source: "curated",
      available: true,
    },
    {
      id: "gpt-6.3-astra",
      label: "GPT-6.3 Astra",
      tier: "flagship",
      capabilitySummary:
        "Flagship reasoning, architecture, and complex multi-file edits",
      contextWindow: 1050000,
      maxOutputTokens: 128000,
      source: "curated",
      available: true,
    },
    {
      id: "gpt-6.1-terra",
      label: "GPT-6.1 Terra",
      tier: "coding",
      capabilitySummary:
        "Dedicated software engineering, refactoring, and test runs",
      contextWindow: 1050000,
      maxOutputTokens: 128000,
      source: "curated",
      available: true,
    },
    {
      id: "gpt-6-luna",
      label: "GPT-6 Luna",
      tier: "fast",
      capabilitySummary: "Fast triage, summaries, and lightweight verification",
      contextWindow: 1050000,
      maxOutputTokens: 128000,
      source: "curated",
      available: true,
    },
  ],
  openai_api: [
    {
      id: "gpt-6.2-sol",
      label: "GPT-6.2 Sol",
      tier: "balanced",
      capabilitySummary:
        "Balanced coding, instruction following, and tool execution",
      contextWindow: 1050000,
      maxOutputTokens: 128000,
      isDefault: true,
      source: "curated",
      available: true,
    },
    {
      id: "gpt-6.3-astra",
      label: "GPT-6.3 Astra",
      tier: "flagship",
      capabilitySummary:
        "Flagship reasoning, architecture, and complex multi-file edits",
      contextWindow: 1050000,
      maxOutputTokens: 128000,
      source: "curated",
      available: true,
    },
    {
      id: "gpt-6.1-terra",
      label: "GPT-6.1 Terra",
      tier: "coding",
      capabilitySummary:
        "Dedicated software engineering, refactoring, and test runs",
      contextWindow: 1050000,
      maxOutputTokens: 128000,
      source: "curated",
      available: true,
    },
    {
      id: "gpt-6-luna",
      label: "GPT-6 Luna",
      tier: "fast",
      capabilitySummary: "Fast triage, summaries, and lightweight verification",
      contextWindow: 1050000,
      maxOutputTokens: 128000,
      source: "curated",
      available: true,
    },
  ],
  kimi_code: [
    {
      id: "kimi-k3.1-pro",
      label: "Kimi K3.1 Pro",
      tier: "flagship",
      capabilitySummary:
        "Flagship Kimi engineering, reasoning, and multi-file synthesis",
      contextWindow: 262144,
      maxOutputTokens: 32768,
      isDefault: true,
      source: "curated",
      available: true,
    },
    {
      id: "kimi-k3.1-pro-highspeed",
      label: "Kimi K3.1 Pro Highspeed",
      tier: "fast",
      capabilitySummary:
        "High-throughput coding, triage, and fast test iteration",
      contextWindow: 262144,
      maxOutputTokens: 32768,
      source: "curated",
      available: true,
    },
    {
      id: "kimi-k3",
      label: "Kimi K3",
      tier: "balanced",
      capabilitySummary: "Balanced everyday implementation and review",
      contextWindow: 262144,
      maxOutputTokens: 32768,
      source: "curated",
      available: true,
    },
    {
      id: "kimi-for-coding",
      label: "Kimi for Coding",
      tier: "coding",
      capabilitySummary:
        "Dedicated coding-tuned model for repo edits and tool loops",
      contextWindow: 262144,
      maxOutputTokens: 32768,
      source: "curated",
      available: true,
    },
  ],
  gemini: [
    {
      id: "gemini-4-neon",
      label: "Gemini 4 Neon",
      tier: "flagship",
      capabilitySummary:
        "Flagship reasoning, system design, and deep code review",
      contextWindow: 1048576,
      maxOutputTokens: 65536,
      isDefault: true,
      source: "curated",
      available: true,
    },
    {
      id: "gemini-4-hydrogen",
      label: "Gemini 4 Hydrogen",
      tier: "balanced",
      capabilitySummary:
        "Balanced coding, specs, and everyday tool execution",
      contextWindow: 1048576,
      maxOutputTokens: 65536,
      source: "curated",
      available: true,
    },
    {
      id: "gemini-4-carbon",
      label: "Gemini 4 Carbon",
      tier: "reasoning",
      capabilitySummary:
        "High-effort reasoning, security auditing, and debugging",
      contextWindow: 1048576,
      maxOutputTokens: 32768,
      source: "curated",
      available: true,
    },
    {
      id: "gemini-3.8-flash",
      label: "Gemini 3.8 Flash",
      tier: "fast",
      capabilitySummary: "Low-latency coding and rapid verification",
      contextWindow: 1048576,
      maxOutputTokens: 65536,
      source: "curated",
      available: true,
    },
    {
      id: "gemini-3.5-flash-lite",
      label: "Gemini 3.5 Flash Lite",
      tier: "fast",
      capabilitySummary: "Ultra-lightweight triage and routine checks",
      contextWindow: 1048576,
      maxOutputTokens: 65536,
      source: "curated",
      available: true,
    },
  ],
};

export function getCuratedModelsForProvider(
  provider: ProviderId
): ModelCatalogEntry[] {
  return CURATED_MODEL_CATALOG[provider].map((entry) => ({ ...entry }));
}

function inferTierFromId(lowerId: string): ModelTier {
  if (
    lowerId.includes("codex") ||
    lowerId.includes("coding") ||
    lowerId.includes("terra")
  ) {
    return "coding";
  }
  if (
    lowerId.includes("thinking") ||
    lowerId.includes("reason") ||
    lowerId.includes("carbon") ||
    /^o\d/.test(lowerId) ||
    lowerId.includes("-high")
  ) {
    return "reasoning";
  }
  if (
    lowerId.includes("flash") ||
    lowerId.includes("haiku") ||
    lowerId.includes("mini") ||
    lowerId.includes("nano") ||
    lowerId.includes("lite") ||
    lowerId.includes("turbo") ||
    lowerId.includes("luna") ||
    lowerId.includes("highspeed")
  ) {
    return "fast";
  }
  if (
    lowerId.includes("fable") ||
    lowerId.includes("neon") ||
    lowerId.includes("astra") ||
    lowerId.includes("opus") ||
    lowerId.includes("pro") ||
    lowerId.includes("gpt-5") ||
    lowerId.includes("gpt-6")
  ) {
    return "flagship";
  }
  return "balanced";
}

export interface DiscoveredModelInput {
  id: string;
  label?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  capabilities?: ModelCatalogEntry["capabilities"];
  pricing?: ModelCatalogEntry["pricing"];
  createdAt?: string;
}

export function inferLiveModelMetadata(
  provider: ProviderId,
  modelId: string,
  extra?: Partial<ModelCatalogEntry>
): ModelCatalogEntry {
  const trimmed = modelId.trim();
  const lower = trimmed.toLowerCase();
  const tier = extra?.tier ?? inferTierFromId(lower);
  const summaryByTier: Record<ModelTier, string> = {
    flagship: "Live-discovered flagship model from provider catalog",
    reasoning: "Live-discovered reasoning model from provider catalog",
    coding: "Live-discovered coding model from provider catalog",
    fast: "Live-discovered low-latency model from provider catalog",
    balanced: "Live-discovered general-purpose model from provider catalog",
    custom: "Custom user-specified model ID",
  };
  return {
    id: trimmed,
    label: extra?.label ?? trimmed,
    tier,
    capabilitySummary: extra?.capabilitySummary ?? summaryByTier[tier],
    contextWindow: extra?.contextWindow,
    maxOutputTokens: extra?.maxOutputTokens,
    capabilities: extra?.capabilities,
    pricing: extra?.pricing,
    createdAt: extra?.createdAt,
    isDefault: trimmed === PROVIDER_METADATA[provider].defaultModel,
    source: "live",
    available: true,
    lifecycle: "live",
  };
}

export function mergeCuratedAndDiscoveredModels(
  provider: ProviderId,
  discovered: readonly (string | DiscoveredModelInput)[],
  metadataLookup?: (id: string) => Partial<ModelCatalogEntry> | undefined
): ModelCatalogEntry[] {
  const curated = getCuratedModelsForProvider(provider);
  const curatedById = new Map(curated.map((entry) => [entry.id, entry]));

  const liveEntries: ModelCatalogEntry[] = [];
  const seen = new Set<string>();

  for (const rawItem of discovered) {
    const rawId = typeof rawItem === "string" ? rawItem : rawItem?.id;
    if (typeof rawId !== "string") continue;
    const id = rawId.trim();
    if (!id || id === "default" || seen.has(id)) continue;
    const parsed = ModelIdValueSchema.safeParse(id);
    if (!parsed.success) continue;
    seen.add(parsed.data);

    const extMeta = metadataLookup?.(parsed.data);
    const inputMeta = typeof rawItem === "string" ? undefined : rawItem;
    const curatedMatch = curatedById.get(parsed.data);

    if (curatedMatch) {
      liveEntries.push({
        ...curatedMatch,
        ...extMeta,
        label: inputMeta?.label ?? curatedMatch.label ?? extMeta?.label,
        contextWindow:
          inputMeta?.contextWindow ??
          extMeta?.contextWindow ??
          curatedMatch.contextWindow,
        maxOutputTokens:
          inputMeta?.maxOutputTokens ??
          extMeta?.maxOutputTokens ??
          curatedMatch.maxOutputTokens,
        capabilities:
          inputMeta?.capabilities ??
          extMeta?.capabilities ??
          curatedMatch.capabilities,
        pricing: inputMeta?.pricing ?? extMeta?.pricing ?? curatedMatch.pricing,
        createdAt:
          inputMeta?.createdAt ?? extMeta?.createdAt ?? curatedMatch.createdAt,
        id: curatedMatch.id,
        source: "curated",
        available: true,
        lifecycle: "live",
      });
    } else {
      liveEntries.push(
        inferLiveModelMetadata(provider, parsed.data, {
          ...extMeta,
          label: inputMeta?.label ?? extMeta?.label,
          contextWindow: inputMeta?.contextWindow ?? extMeta?.contextWindow,
          maxOutputTokens:
            inputMeta?.maxOutputTokens ?? extMeta?.maxOutputTokens,
          capabilities: inputMeta?.capabilities ?? extMeta?.capabilities,
          pricing: inputMeta?.pricing ?? extMeta?.pricing,
          createdAt: inputMeta?.createdAt ?? extMeta?.createdAt,
        })
      );
    }
  }

  if (liveEntries.length === 0) {
    return curated.map((entry) => ({
      ...entry,
      ...metadataLookup?.(entry.id),
      id: entry.id,
      source: "curated",
      available: true,
    }));
  }

  for (const curatedEntry of curated) {
    if (seen.has(curatedEntry.id)) continue;
    liveEntries.push({
      ...curatedEntry,
      ...metadataLookup?.(curatedEntry.id),
      id: curatedEntry.id,
      source: "curated",
      available: false,
      lifecycle: "unavailable",
    });
  }

  return liveEntries;
}

export function resolveTierAlias(
  modelSpec: string,
  catalogModels: readonly ModelCatalogEntry[],
  fallbackModel: string
): string {
  if (!modelSpec.startsWith("auto:")) {
    return modelSpec;
  }
  const tier = modelSpec.slice(5) as ModelTier;
  const availableModels = catalogModels.filter((m) => m.available !== false);
  const tierMatch = availableModels.find((m) => m.tier === tier);
  if (tierMatch) return tierMatch.id;
  const defaultMatch = availableModels.find((m) => m.isDefault);
  return defaultMatch?.id ?? availableModels[0]?.id ?? fallbackModel;
}

export function detectPinnedModelDrift(
  catalogModels: readonly ModelCatalogEntry[],
  activeModel: string | null | undefined,
  roleModels: Partial<Record<string, string | null | undefined>> = {}
): string[] {
  const hasLiveCatalog = catalogModels.some((m) => m.lifecycle === "live");
  const entryById = new Map(catalogModels.map((m) => [m.id, m]));
  const drifted: string[] = [];
  const seen = new Set<string>();

  const candidates = [activeModel, ...Object.values(roleModels)];
  for (const raw of candidates) {
    if (typeof raw !== "string") continue;
    const pinned = raw.trim();
    if (!pinned || pinned === "default" || pinned.startsWith("auto:")) {
      continue;
    }
    if (seen.has(pinned)) continue;
    const match = entryById.get(pinned);
    if (match) {
      if (match.available === false) {
        seen.add(pinned);
        drifted.push(pinned);
      }
      continue;
    }
    if (hasLiveCatalog) {
      seen.add(pinned);
      drifted.push(pinned);
    }
  }

  return drifted;
}

export function validateModelString(
  raw: unknown
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (raw === null) {
    return { ok: true, value: null };
  }
  if (typeof raw !== "string") {
    return { ok: false, error: "Invalid model name" };
  }
  if (/[\u0000-\u001f\u007f]/.test(raw)) {
    return { ok: false, error: "Model ID cannot contain control characters" };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: null };
  }
  const parsed = ModelIdValueSchema.safeParse(trimmed);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Invalid model name",
    };
  }
  return { ok: true, value: parsed.data };
}
