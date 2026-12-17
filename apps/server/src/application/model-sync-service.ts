import {
  ALL_PROVIDER_IDS,
  type OfficeStateSnapshot,
  type ProviderId,
  type ProviderModelCatalog,
} from "@agent-office/protocol";
import {
  detectPinnedModelDrift,
  mergeCuratedAndDiscoveredModels,
} from "../domain/model-catalog.ts";
import { PROVIDER_METADATA } from "../domain/providers.ts";
import type {
  ModelCatalogCachePort,
  ModelDiscoveryPort,
  ModelMetadataPort,
  OAuthWatcherPort,
  SecretStorePort,
} from "../ports/index.ts";

const DEFAULT_SWR_POLL_MS = 10 * 60 * 1000;
const ERROR_REFRESH_COOLDOWN_MS = 15_000;

export interface AuthProbeEntry {
  provider: string;
  status: string;
  authKind: string;
  detail: string;
}

export interface ModelSyncServiceDeps {
  modelDiscovery: ModelDiscoveryPort;
  metadataRegistry?: ModelMetadataPort;
  catalogCache?: ModelCatalogCachePort;
  secrets: SecretStorePort;
  authProbe?: (options?: {
    forceRefresh?: boolean;
  }) => Promise<Record<string, AuthProbeEntry>>;
  authWatcher?: OAuthWatcherPort;
  getSnapshot: () => OfficeStateSnapshot;
  getActiveClientCount?: () => number;
  onCatalogUpdated?: (catalog: ProviderModelCatalog) => void;
  onAuthUpdated?: (jcodeAuth: Record<string, AuthProbeEntry>) => void;
  pollIntervalMs?: number;
}

export class ModelSyncService {
  private readonly deps: ModelSyncServiceDeps;
  private readonly catalogs = new Map<ProviderId, ProviderModelCatalog>();
  private readonly lastErrorRefreshAt = new Map<ProviderId, number>();
  private stopWatcher: (() => void) | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;

  constructor(deps: ModelSyncServiceDeps) {
    this.deps = deps;
    this.warmStartFromCache();

    if (deps.authWatcher) {
      this.stopWatcher = deps.authWatcher.start(() => {
        void this.handleOAuthChanged();
      });
    }

    const pollMs = deps.pollIntervalMs ?? DEFAULT_SWR_POLL_MS;
    if (pollMs > 0) {
      this.pollTimer = setInterval(() => {
        if ((this.deps.getActiveClientCount?.() ?? 0) > 0) {
          void this.refreshMetadataAndSyncAll();
        }
      }, pollMs);
      this.pollTimer.unref?.();
    }
  }

  private warmStartFromCache(): void {
    const rows = this.deps.catalogCache?.list() ?? [];
    for (const row of rows) {
      const provider = ALL_PROVIDER_IDS.find((p) => p === row.provider);
      if (!provider) continue;
      try {
        const parsed = JSON.parse(row.payload) as ProviderModelCatalog;
        if (parsed && parsed.provider === provider && Array.isArray(parsed.models)) {
          this.catalogs.set(provider, { ...parsed, stale: true });
        }
      } catch {
        // Corrupt cache entries are replaced on the next sync.
      }
    }
  }

  private async refreshMetadataAndSyncAll(): Promise<void> {
    if (this.disposed) return;
    await this.deps.metadataRegistry?.refresh(false);
    await this.syncAll({ forceRefresh: false });
  }

  private async handleOAuthChanged(): Promise<void> {
    if (this.disposed) return;
    const oauthProviders = ALL_PROVIDER_IDS.filter(
      (p) => PROVIDER_METADATA[p].authMode === "jcode-oauth"
    );
    for (const p of oauthProviders) {
      this.deps.modelDiscovery.clearCache(p);
    }
    if (this.deps.authProbe) {
      const auth = await this.deps.authProbe({ forceRefresh: true });
      this.deps.onAuthUpdated?.(auth);
    }
    await Promise.all(
      oauthProviders.map((p) =>
        this.syncProvider(p, { forceRefresh: true, notify: true })
      )
    );
  }

  getCachedCatalog(provider: ProviderId): ProviderModelCatalog | null {
    return this.catalogs.get(provider) ?? null;
  }

  async syncProvider(
    provider: ProviderId,
    options?: { forceRefresh?: boolean; notify?: boolean }
  ): Promise<ProviderModelCatalog> {
    if (options?.forceRefresh && this.deps.metadataRegistry) {
      try {
        await this.deps.metadataRegistry.refresh(true);
      } catch {
        // Offline or network failure falls back to cached metadata.
      }
    }
    const discovery = await this.deps.modelDiscovery.discoverModels(provider, {
      forceRefresh: options?.forceRefresh,
    });
    const snap = this.deps.getSnapshot();
    const isCurrent = provider === snap.activeProvider;
    const metaLookup = this.deps.metadataRegistry
      ? (id: string) => this.deps.metadataRegistry!.lookup(provider, id)
      : undefined;

    const providerDiscovered =
      discovery.discoveredModels ?? discovery.discoveredIds;
    const registryModels =
      providerDiscovered.length === 0
        ? (this.deps.metadataRegistry?.listModels?.(provider) ?? [])
        : [];
    const discoveredInput =
      providerDiscovered.length > 0 ? providerDiscovered : registryModels;
    const effectiveSource =
      providerDiscovered.length > 0
        ? discovery.source
        : registryModels.length > 0
          ? "live"
          : discovery.source;

    const models = mergeCuratedAndDiscoveredModels(
      provider,
      discoveredInput,
      metaLookup
    );

    const configuredDefault = PROVIDER_METADATA[provider].defaultModel;
    const defaultAvailable = models.some(
      (m) => m.id === configuredDefault && m.available !== false
    );
    const effectiveDefaultModel = defaultAvailable
      ? configuredDefault
      : (models.find((m) => m.available !== false)?.id ?? configuredDefault);

    const activeModel = isCurrent ? snap.activeModel ?? null : null;
    const roleModels = isCurrent ? snap.roleModels : {};
    const deprecatedPinnedModels = detectPinnedModelDrift(
      models,
      activeModel,
      roleModels
    );

    const syncStatus = discovery.syncStatus ?? "ok";
    const stale =
      syncStatus === "network_error" ||
      syncStatus === "rate_limited" ||
      syncStatus === "auth_expired";

    const catalog: ProviderModelCatalog = {
      provider,
      defaultModel: effectiveDefaultModel,
      activeModel,
      roleModels,
      source: effectiveSource,
      models,
      discoveredAt: discovery.discoveredAt,
      syncStatus,
      syncError: discovery.syncError ?? null,
      stale,
      deprecatedPinnedModels:
        deprecatedPinnedModels.length > 0 ? deprecatedPinnedModels : undefined,
    };

    const previous = this.catalogs.get(provider);
    this.catalogs.set(provider, catalog);
    this.deps.catalogCache?.save({
      provider,
      source: catalog.source,
      syncStatus,
      syncError: catalog.syncError ?? null,
      payload: JSON.stringify(catalog),
      syncedAt: Date.now(),
    });

    const changed =
      !previous ||
      previous.source !== catalog.source ||
      previous.syncStatus !== catalog.syncStatus ||
      previous.models.map((m) => `${m.id}:${m.available}`).join(",") !==
        catalog.models.map((m) => `${m.id}:${m.available}`).join(",");

    if (options?.notify || (options?.forceRefresh && changed)) {
      this.deps.onCatalogUpdated?.(catalog);
    }

    return catalog;
  }

  async syncAll(options?: {
    forceRefresh?: boolean;
    notify?: boolean;
  }): Promise<Record<ProviderId, ProviderModelCatalog>> {
    const entries = await Promise.all(
      ALL_PROVIDER_IDS.map((p) => this.syncProvider(p, options))
    );
    const out = {} as Record<ProviderId, ProviderModelCatalog>;
    for (const catalog of entries) {
      out[catalog.provider] = catalog;
    }
    return out;
  }

  async onSecretUpdated(keyName: string): Promise<void> {
    if (this.disposed) return;
    const affected =
      keyName === "ANTHROPIC_BASE_URL"
        ? (["claude"] as const)
        : ALL_PROVIDER_IDS.filter(
            (p) => PROVIDER_METADATA[p].envKey === keyName
          );
    const targets = affected.length > 0 ? affected : ALL_PROVIDER_IDS;
    for (const p of targets) {
      this.deps.modelDiscovery.clearCache(p);
    }
    if (this.deps.authProbe) {
      const auth = await this.deps.authProbe({ forceRefresh: true });
      this.deps.onAuthUpdated?.(auth);
    }
    await Promise.all(
      targets.map((p) =>
        this.syncProvider(p, { forceRefresh: true, notify: true })
      )
    );
  }

  onRuntimeModelError(provider: ProviderId): void {
    if (this.disposed) return;
    const now = Date.now();
    const last = this.lastErrorRefreshAt.get(provider) ?? 0;
    if (now - last < ERROR_REFRESH_COOLDOWN_MS) {
      return;
    }
    this.lastErrorRefreshAt.set(provider, now);
    this.deps.modelDiscovery.clearCache(provider);
    void this.syncProvider(provider, { forceRefresh: true, notify: true });
  }

  dispose(): void {
    this.disposed = true;
    this.stopWatcher?.();
    this.stopWatcher = null;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}
