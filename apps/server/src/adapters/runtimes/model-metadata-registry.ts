import type {
  ModelApiStyle,
  ModelCatalogEntry,
  ProviderId,
} from "@agent-office/protocol";
import type {
  DiscoveredModelRaw,
  ModelMetadataPort,
} from "../../ports/index.ts";
import { validateUpstreamBaseUrl } from "../http/http-utils.ts";

const DEFAULT_MODELS_DEV_URL = "https://models.dev/api.json";
const DEFAULT_METADATA_TTL_MS = 6 * 60 * 60 * 1000;
const METADATA_CACHE_KEY = "models.dev";

export interface MetadataCacheStore {
  getMetadataCache(cacheKey: string): {
    cacheKey: string;
    etag: string | null;
    payload: string;
    updatedAt: number;
  } | null;
  saveMetadataCache(entry: {
    cacheKey: string;
    etag?: string | null;
    payload: string;
    updatedAt: number;
  }): void;
}

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

interface RemoteModelRecord {
  name?: string;
  release_date?: string;
  limit?: { context?: number; output?: number };
  cost?: { input?: number; output?: number; cache_read?: number };
  tool_call?: boolean;
  reasoning?: boolean;
  attachment?: boolean;
  status?: string;
}

const EXCLUDED_PUBLIC_MODEL_RE =
  /(healthcare|image|audio|live|tts|whisper|embed|moderation|dall-e|sora|realtime|transcribe|translate)/i;
const MAX_PUBLIC_REGISTRY_MODELS = 25;

interface RemoteProviderRecord {
  models?: Record<string, RemoteModelRecord>;
}

const PROVIDER_SECTION_KEYS: Record<ProviderId, readonly string[]> = {
  claude: ["anthropic"],
  openai_api: ["openai"],
  openai_oauth: ["openai"],
  gemini: ["google", "google-vertex", "gemini"],
  antigravity: ["google", "anthropic"],
  antigravity_oauth: ["google", "anthropic"],
  kimi_code: ["moonshotai", "kimi", "kimi-for-coding"],
};

function defaultApiStyle(provider: ProviderId, modelId: string): ModelApiStyle {
  if (provider === "claude" || modelId.startsWith("claude-")) {
    return "anthropic-messages";
  }
  if (provider === "gemini" || modelId.startsWith("gemini-")) {
    return "gemini-generateContent";
  }
  if (provider === "openai_api" || provider === "openai_oauth") {
    return "openai-responses";
  }
  return "openai-chat";
}

function normalizeModelLookupKeys(modelId: string): string[] {
  const bare = modelId.trim().replace(/^models\//, "").toLowerCase();
  const keys = [bare];
  const withoutDate = bare.replace(/-(?:\d{8}|\d{4}-\d{2}-\d{2}|latest)$/, "");
  if (withoutDate !== bare) keys.push(withoutDate);
  const withoutPreview = withoutDate.replace(/-(?:preview|exp)$/, "");
  if (withoutPreview !== withoutDate) keys.push(withoutPreview);
  return keys;
}

function toCatalogMetadata(
  provider: ProviderId,
  modelId: string,
  rec: RemoteModelRecord
): Partial<ModelCatalogEntry> {
  const hasPricing =
    typeof rec.cost?.input === "number" &&
    typeof rec.cost?.output === "number" &&
    rec.cost.input >= 0 &&
    rec.cost.output >= 0;
  return {
    label: typeof rec.name === "string" && rec.name.trim() ? rec.name : undefined,
    contextWindow:
      typeof rec.limit?.context === "number" && rec.limit.context > 0
        ? Math.trunc(rec.limit.context)
        : undefined,
    maxOutputTokens:
      typeof rec.limit?.output === "number" && rec.limit.output > 0
        ? Math.trunc(rec.limit.output)
        : undefined,
    pricing: hasPricing
      ? {
          inputPer1M: rec.cost!.input!,
          outputPer1M: rec.cost!.output!,
          cachedInputPer1M:
            typeof rec.cost!.cache_read === "number" &&
            rec.cost!.cache_read >= 0
              ? rec.cost!.cache_read
              : undefined,
        }
      : undefined,
    capabilities: {
      tools: rec.tool_call !== false,
      reasoning: Boolean(rec.reasoning),
      vision: Boolean(rec.attachment),
      promptCaching: typeof rec.cost?.cache_read === "number",
      streaming: true,
      apiStyle: defaultApiStyle(provider, modelId),
    },
    lifecycle: rec.status === "deprecated" ? "deprecated" : undefined,
  };
}

export function createModelMetadataRegistry(
  store: MetadataCacheStore,
  options?: {
    remoteUrl?: string;
    fetchFn?: FetchFn;
    ttlMs?: number;
  }
): ModelMetadataPort {
  const fetchFn: FetchFn =
    options?.fetchFn ?? ((input, init) => fetch(input, init));
  const ttlMs = options?.ttlMs ?? DEFAULT_METADATA_TTL_MS;
  const remoteUrl = options?.remoteUrl ?? DEFAULT_MODELS_DEV_URL;

  let cachedData: Record<string, RemoteProviderRecord> = {};
  let loadedAtMs = 0;

  const hydrateFromStore = (): { etag: string | null } => {
    const row = store.getMetadataCache(METADATA_CACHE_KEY);
    if (!row) return { etag: null };
    try {
      const parsed = JSON.parse(row.payload) as Record<
        string,
        RemoteProviderRecord
      >;
      if (parsed && typeof parsed === "object") {
        cachedData = parsed;
        loadedAtMs = Number.isFinite(row.updatedAt) ? row.updatedAt : Date.now();
      }
    } catch {
      // Ignore corrupt cache payload; remote refresh will overwrite it.
    }
    return { etag: row.etag };
  };

  hydrateFromStore();

  return {
    async refresh(force = false): Promise<void> {
      if (process.env["OFFICE_DISABLE_REMOTE_METADATA"] === "1") {
        return;
      }
      const now = Date.now();
      if (
        !force &&
        loadedAtMs > 0 &&
        now - loadedAtMs < ttlMs &&
        Object.keys(cachedData).length > 0
      ) {
        return;
      }

      const { etag } = hydrateFromStore();
      try {
        const safeUrl = validateUpstreamBaseUrl(remoteUrl);
        const headers: Record<string, string> = {};
        if (etag) {
          headers["if-none-match"] = etag;
        }
        const res = await fetchFn(safeUrl, {
          headers,
          signal: AbortSignal.timeout(8_000),
        });
        if (res.status === 304) {
          loadedAtMs = Date.now();
          store.saveMetadataCache({
            cacheKey: METADATA_CACHE_KEY,
            etag,
            payload: JSON.stringify(cachedData),
            updatedAt: loadedAtMs,
          });
          return;
        }
        if (!res.ok) return;
        const bodyText = await res.text();
        const parsed = JSON.parse(bodyText) as Record<
          string,
          RemoteProviderRecord
        >;
        if (!parsed || typeof parsed !== "object") return;
        cachedData = parsed;
        loadedAtMs = Date.now();
        store.saveMetadataCache({
          cacheKey: METADATA_CACHE_KEY,
          etag: res.headers.get("etag"),
          payload: bodyText,
          updatedAt: loadedAtMs,
        });
      } catch {
        // Offline or network failure falls back to SQLite-cached metadata and heuristics.
      }
    },

    lookup(
      provider: ProviderId,
      modelId: string
    ): Partial<ModelCatalogEntry> | undefined {
      const sectionKeys = PROVIDER_SECTION_KEYS[provider];
      const candidates = normalizeModelLookupKeys(modelId);
      for (const section of sectionKeys) {
        const models = cachedData[section]?.models;
        if (!models) continue;
        for (const key of candidates) {
          const exact = models[key];
          if (exact) {
            return toCatalogMetadata(provider, modelId, exact);
          }
        }
      }
      return undefined;
    },

    listModels(provider: ProviderId): DiscoveredModelRaw[] {
      const sectionKeys = PROVIDER_SECTION_KEYS[provider];
      const seen = new Set<string>();
      const collected: Array<{
        releaseDate: string;
        item: DiscoveredModelRaw;
      }> = [];

      for (const section of sectionKeys) {
        const models = cachedData[section]?.models;
        if (!models) continue;
        for (const [rawId, rec] of Object.entries(models)) {
          const id = rawId.trim();
          if (!id || seen.has(id)) continue;
          if (rec.status === "deprecated" || EXCLUDED_PUBLIC_MODEL_RE.test(id)) {
            continue;
          }
          seen.add(id);
          const mapped = toCatalogMetadata(provider, id, rec);
          collected.push({
            releaseDate:
              typeof rec.release_date === "string" ? rec.release_date : "",
            item: {
              id,
              label: mapped.label,
              contextWindow: mapped.contextWindow,
              maxOutputTokens: mapped.maxOutputTokens,
              capabilities: mapped.capabilities,
              pricing: mapped.pricing,
              createdAt:
                typeof rec.release_date === "string"
                  ? rec.release_date
                  : undefined,
            },
          });
        }
      }

      collected.sort((a, b) => b.releaseDate.localeCompare(a.releaseDate));
      return collected
        .slice(0, MAX_PUBLIC_REGISTRY_MODELS)
        .map((entry) => entry.item);
    },
  };
}
