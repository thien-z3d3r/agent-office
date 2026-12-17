import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  ALL_PROVIDER_IDS,
  type ModelSyncStatus,
  type ProviderConfig,
  type ProviderId,
} from "@agent-office/protocol";
import { resolveJcodeBinary } from "../../config/load-config.ts";
import { PROVIDER_METADATA } from "../../domain/providers.ts";
import type {
  DiscoveredModelRaw,
  ModelDiscoveryPort,
  ModelDiscoveryResult,
  SecretStorePort,
} from "../../ports/index.ts";
import { validateUpstreamBaseUrl } from "../http/http-utils.ts";
import {
  buildAnthropicAuthHeaders,
  resolveAnthropicApiRoot,
} from "../runtimes/ai-sdk/provider-invokers.ts";
import { buildScrubbedJcodeEnv } from "../runtimes/jcode/auth-probe.ts";
import { ensureFreshAntigravityOAuthToken } from "../oauth/oauth-sso.ts";

const execFileAsync = promisify(execFile);

const DEFAULT_TTL_MS = 60_000;
const DEFAULT_ERROR_TTL_MS = 10_000;
const DEFAULT_TIMEOUT_MS = 8_000;
const MAX_PAGINATION_PAGES = 10;

const DEFAULT_ANTHROPIC_BASE_URL = "https://api.anthropic.com/v1";
const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_KIMI_BASE_URL = "https://api.kimi.com/coding/v1";
const DEFAULT_GEMINI_BASE_URL =
  "https://generativelanguage.googleapis.com/v1beta";

export type ExecFileFn = (
  file: string,
  args: readonly string[],
  options: { timeout?: number; env?: NodeJS.ProcessEnv }
) => Promise<{ stdout: string; stderr: string }>;

export type FetchFn = (
  input: string,
  init?: RequestInit
) => Promise<Response>;

export interface ModelDiscoveryDeps {
  execFileFn?: ExecFileFn;
  fetchFn?: FetchFn;
  nowFn?: () => number;
  ttlMs?: number;
  errorTtlMs?: number;
  timeoutMs?: number;
}

class UpstreamHttpError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

function dedupeDiscoveredModels(
  entries: readonly DiscoveredModelRaw[]
): DiscoveredModelRaw[] {
  const seen = new Set<string>();
  const out: DiscoveredModelRaw[] = [];
  for (const entry of entries) {
    const trimmed = entry.id.trim();
    if (!trimmed || trimmed === "default" || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push({ ...entry, id: trimmed });
  }
  return out;
}

function parseJcodeModelsOutput(stdout: string): DiscoveredModelRaw[] {
  const parsed = JSON.parse(stdout) as {
    models?: unknown[];
    routes?: Array<{ model?: unknown; available?: unknown }>;
  };
  if (Array.isArray(parsed.routes) && parsed.routes.length > 0) {
    const availableRoutes = parsed.routes
      .filter((r) => r && r.available !== false && typeof r.model === "string")
      .map((r) => ({ id: String(r.model) }));
    const dedupedRoutes = dedupeDiscoveredModels(availableRoutes);
    if (dedupedRoutes.length > 0) {
      return dedupedRoutes;
    }
  }
  if (!Array.isArray(parsed.models)) return [];
  return dedupeDiscoveredModels(
    parsed.models
      .filter((id): id is string => typeof id === "string")
      .map((id) => ({ id }))
  );
}

function parseOpenAiStyleModels(
  data: unknown,
  options: { filterChatFamilies: boolean; sortByCreated: boolean }
): DiscoveredModelRaw[] {
  const obj = data as {
    data?: Array<{
      id?: unknown;
      display_name?: unknown;
      created?: unknown;
      created_at?: unknown;
    }>;
  };
  if (!Array.isArray(obj.data)) return [];

  const items = obj.data
    .filter((m): m is NonNullable<typeof m> & { id: string } =>
      Boolean(m && typeof m.id === "string")
    )
    .map((m, idx) => ({
      id: m.id,
      label: typeof m.display_name === "string" ? m.display_name : undefined,
      createdAt:
        typeof m.created_at === "string"
          ? m.created_at
          : typeof m.created === "number"
            ? new Date(m.created * 1000).toISOString()
            : undefined,
      createdEpoch: typeof m.created === "number" ? m.created : -idx,
    }));

  if (options.sortByCreated) {
    items.sort((a, b) => b.createdEpoch - a.createdEpoch);
  }

  const deduped = dedupeDiscoveredModels(
    items.map(({ id, label, createdAt }) => ({ id, label, createdAt }))
  );
  if (!options.filterChatFamilies) return deduped;

  const filtered = deduped.filter((m) =>
    /^(gpt-|o\d+\b|o\d+-|chatgpt-|codex)/i.test(m.id)
  );
  return filtered.length > 0 ? filtered : deduped;
}

function parseGeminiPage(data: unknown): {
  models: DiscoveredModelRaw[];
  nextPageToken?: string;
} {
  const obj = data as {
    models?: Array<{
      name?: unknown;
      displayName?: unknown;
      inputTokenLimit?: unknown;
      outputTokenLimit?: unknown;
      supportedGenerationMethods?: unknown[];
    }>;
    nextPageToken?: unknown;
  };
  if (!Array.isArray(obj.models)) return { models: [] };
  const models: DiscoveredModelRaw[] = [];
  for (const entry of obj.models) {
    if (!entry || typeof entry.name !== "string") continue;
    if (
      Array.isArray(entry.supportedGenerationMethods) &&
      !entry.supportedGenerationMethods.includes("generateContent")
    ) {
      continue;
    }
    const id = entry.name.replace(/^models\//, "").trim();
    if (!id) continue;
    models.push({
      id,
      label: typeof entry.displayName === "string" ? entry.displayName : undefined,
      contextWindow:
        typeof entry.inputTokenLimit === "number" && entry.inputTokenLimit > 0
          ? Math.trunc(entry.inputTokenLimit)
          : undefined,
      maxOutputTokens:
        typeof entry.outputTokenLimit === "number" && entry.outputTokenLimit > 0
          ? Math.trunc(entry.outputTokenLimit)
          : undefined,
    });
  }
  return {
    models: dedupeDiscoveredModels(models),
    nextPageToken:
      typeof obj.nextPageToken === "string" && obj.nextPageToken.trim()
        ? obj.nextPageToken.trim()
        : undefined,
  };
}

function classifyDiscoveryError(
  err: unknown,
  isJcode: boolean
): { syncStatus: ModelSyncStatus; syncError: string } {
  const message = err instanceof Error ? err.message : String(err);
  const code =
    err && typeof err === "object" && "code" in err
      ? String((err as { code?: unknown }).code)
      : undefined;

  if (isJcode && code === "ENOENT") {
    return { syncStatus: "cli_missing", syncError: "jcode CLI binary not found" };
  }
  if (err instanceof UpstreamHttpError) {
    if (err.status === 401 || err.status === 403) {
      return {
        syncStatus: "auth_expired",
        syncError: `Provider rejected credentials (HTTP ${err.status})`,
      };
    }
    if (err.status === 429) {
      return {
        syncStatus: "rate_limited",
        syncError: "Provider rate limited model discovery (HTTP 429)",
      };
    }
    return { syncStatus: "network_error", syncError: message };
  }
  if (
    isJcode &&
    /auth|login|expired|unauthorized|credential/i.test(message)
  ) {
    return { syncStatus: "auth_expired", syncError: message };
  }
  return { syncStatus: "network_error", syncError: message };
}

export function createModelDiscoveryAdapter(
  secrets: SecretStorePort,
  providerConfigs?: Partial<Record<ProviderId, ProviderConfig>>,
  deps?: ModelDiscoveryDeps
): ModelDiscoveryPort {
  const execFileFn: ExecFileFn =
    deps?.execFileFn ??
    ((file, args, options) => execFileAsync(file, [...args], options));
  const fetchFn: FetchFn =
    deps?.fetchFn ?? ((input, init) => fetch(input, init));
  const nowFn = deps?.nowFn ?? (() => Date.now());
  const ttlMs = deps?.ttlMs ?? DEFAULT_TTL_MS;
  const errorTtlMs = deps?.errorTtlMs ?? DEFAULT_ERROR_TTL_MS;
  const timeoutMs = deps?.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const cache = new Map<
    ProviderId,
    { expiresAt: number; result: ModelDiscoveryResult }
  >();
  const inFlight = new Map<ProviderId, Promise<ModelDiscoveryResult>>();
  const generationByProvider = new Map<ProviderId, number>();

  const getGeneration = (provider: ProviderId): number =>
    generationByProvider.get(provider) ?? 0;

  async function fetchJson(
    url: string,
    init: RequestInit
  ): Promise<unknown> {
    const res = await fetchFn(url, init);
    if (!res.ok) {
      throw new UpstreamHttpError(res.status);
    }
    return res.json();
  }

  async function probeProvider(
    provider: ProviderId
  ): Promise<ModelDiscoveryResult> {
    const discoveredAt = new Date(nowFn()).toISOString();
    const meta = PROVIDER_METADATA[provider];
    const cfg = providerConfigs?.[provider];
    const isJcode = meta.authMode === "jcode-oauth";

    try {
      if (isJcode) {
        const binary = resolveJcodeBinary(cfg?.binary);
        const jcodeProvider = cfg?.jcodeProvider ?? meta.jcodeProvider;
        const { stdout } = await execFileFn(
          binary,
          [
            "model",
            "list",
            "--quiet",
            "--no-update",
            "--no-selfdev",
            "-p",
            jcodeProvider,
            "--json",
          ],
          { timeout: timeoutMs, env: buildScrubbedJcodeEnv() }
        );
        const discoveredModels = parseJcodeModelsOutput(stdout);
        return {
          source: discoveredModels.length > 0 ? "live" : "curated",
          discoveredIds: discoveredModels.map((m) => m.id),
          discoveredModels,
          discoveredAt,
          syncStatus: "ok",
          syncError: null,
        };
      }

      const apiKey =
        provider === "antigravity_oauth"
          ? (await ensureFreshAntigravityOAuthToken(secrets))?.trim()
          : secrets.getSecret(meta.envKey)?.trim();
      if (!apiKey) {
        return {
          source: "curated",
          discoveredIds: [],
          discoveredAt,
          syncStatus: "auth_missing",
          syncError: `${meta.envKey} is not configured`,
        };
      }

      const signal = AbortSignal.timeout(timeoutMs);
      let discoveredModels: DiscoveredModelRaw[] = [];

      if (provider === "claude") {
        const rawBase =
          secrets.getSecret("ANTHROPIC_BASE_URL")?.trim() || cfg?.baseUrl;
        const { root: baseUrl, isCustomBase } = resolveAnthropicApiRoot(rawBase);
        const headers = buildAnthropicAuthHeaders(apiKey, isCustomBase);
        const allPages: DiscoveredModelRaw[] = [];
        let afterId: string | undefined;
        for (let page = 0; page < MAX_PAGINATION_PAGES; page++) {
          const pageUrl = afterId
            ? `${baseUrl}/models?after_id=${encodeURIComponent(afterId)}&limit=100`
            : `${baseUrl}/models`;
          const payload = (await fetchJson(pageUrl, { headers, signal })) as {
            has_more?: unknown;
            last_id?: unknown;
          };
          allPages.push(
            ...parseOpenAiStyleModels(payload, {
              filterChatFamilies: false,
              sortByCreated: false,
            })
          );
          if (
            payload.has_more === true &&
            typeof payload.last_id === "string" &&
            payload.last_id.trim()
          ) {
            afterId = payload.last_id.trim();
          } else {
            break;
          }
        }
        discoveredModels = dedupeDiscoveredModels(allPages);
      } else if (provider === "openai_api") {
        const baseUrl = validateUpstreamBaseUrl(
          cfg?.baseUrl ?? DEFAULT_OPENAI_BASE_URL
        );
        const payload = await fetchJson(`${baseUrl}/models`, {
          headers: { authorization: `Bearer ${apiKey}` },
          signal,
        });
        discoveredModels = parseOpenAiStyleModels(payload, {
          filterChatFamilies: true,
          sortByCreated: true,
        });
      } else if (provider === "kimi_code") {
        const baseUrl = validateUpstreamBaseUrl(
          cfg?.baseUrl ?? DEFAULT_KIMI_BASE_URL
        );
        const payload = await fetchJson(`${baseUrl}/models`, {
          headers: { authorization: `Bearer ${apiKey}` },
          signal,
        });
        discoveredModels = parseOpenAiStyleModels(payload, {
          filterChatFamilies: false,
          sortByCreated: true,
        });
      } else if (provider === "gemini" || provider === "antigravity_oauth") {
        const isOAuth = provider === "antigravity_oauth";
        const configuredBase = isOAuth
          ? (cfg?.baseUrl ?? process.env["ANTIGRAVITY_BASE_URL"]?.trim())
          : cfg?.baseUrl;
        const isCustomOpenAiStyle =
          isOAuth &&
          Boolean(configuredBase) &&
          !configuredBase!.includes("generativelanguage.googleapis.com");

        if (isCustomOpenAiStyle) {
          const baseUrl = validateUpstreamBaseUrl(configuredBase!);
          const payload = await fetchJson(`${baseUrl}/models`, {
            headers: { authorization: `Bearer ${apiKey}` },
            signal,
          });
          discoveredModels = parseOpenAiStyleModels(payload, {
            filterChatFamilies: false,
            sortByCreated: true,
          });
        } else {
          const baseUrl = validateUpstreamBaseUrl(
            configuredBase || DEFAULT_GEMINI_BASE_URL
          );
          const headers: Record<string, string> = isOAuth
            ? { authorization: `Bearer ${apiKey}` }
            : { "x-goog-api-key": apiKey };
          const allPages: DiscoveredModelRaw[] = [];
          let pageToken: string | undefined;
          for (let page = 0; page < MAX_PAGINATION_PAGES; page++) {
            const pageUrl = pageToken
              ? `${baseUrl}/models?pageToken=${encodeURIComponent(pageToken)}&pageSize=100`
              : `${baseUrl}/models`;
            const parsedPage = parseGeminiPage(
              await fetchJson(pageUrl, { headers, signal })
            );
            allPages.push(...parsedPage.models);
            if (parsedPage.nextPageToken) {
              pageToken = parsedPage.nextPageToken;
            } else {
              break;
            }
          }
          discoveredModels = dedupeDiscoveredModels(allPages);
        }
      }

      return {
        source: discoveredModels.length > 0 ? "live" : "curated",
        discoveredIds: discoveredModels.map((m) => m.id),
        discoveredModels,
        discoveredAt,
        syncStatus: "ok",
        syncError: null,
      };
    } catch (err) {
      const classified = classifyDiscoveryError(err, isJcode);
      return {
        source: "curated",
        discoveredIds: [],
        discoveredAt,
        syncStatus: classified.syncStatus,
        syncError: classified.syncError,
      };
    }
  }

  return {
    async discoverModels(
      provider: ProviderId,
      options?: { forceRefresh?: boolean }
    ): Promise<ModelDiscoveryResult> {
      const now = nowFn();
      if (!options?.forceRefresh) {
        const cached = cache.get(provider);
        if (cached && cached.expiresAt > now) {
          return cached.result;
        }
        const pending = inFlight.get(provider);
        if (pending) {
          return pending;
        }
      } else {
        generationByProvider.set(provider, getGeneration(provider) + 1);
      }

      const startGen = getGeneration(provider);
      const runProbe = async (): Promise<ModelDiscoveryResult> => {
        try {
          const result = await probeProvider(provider);
          if (getGeneration(provider) === startGen) {
            const ttl = result.source === "live" ? ttlMs : errorTtlMs;
            cache.set(provider, {
              expiresAt: nowFn() + ttl,
              result,
            });
          }
          return result;
        } finally {
          if (inFlight.get(provider) === promise) {
            inFlight.delete(provider);
          }
        }
      };
      const promise = runProbe();

      inFlight.set(provider, promise);
      return promise;
    },

    clearCache(provider?: ProviderId): void {
      if (provider) {
        generationByProvider.set(provider, getGeneration(provider) + 1);
        cache.delete(provider);
        inFlight.delete(provider);
        return;
      }
      for (const key of ALL_PROVIDER_IDS) {
        generationByProvider.set(key, getGeneration(key) + 1);
      }
      cache.clear();
      inFlight.clear();
    },
  };
}
