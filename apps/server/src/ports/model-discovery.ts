import type {
  ModelCapabilities,
  ModelCatalogEntry,
  ModelPricing,
  ModelSyncStatus,
  ProviderId,
} from "@agent-office/protocol";

export interface DiscoveredModelRaw {
  id: string;
  label?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  capabilities?: ModelCapabilities;
  pricing?: ModelPricing;
  createdAt?: string;
}

export interface ModelDiscoveryResult {
  source: "curated" | "live";
  discoveredIds: string[];
  discoveredModels?: DiscoveredModelRaw[];
  discoveredAt: string;
  syncStatus?: ModelSyncStatus;
  syncError?: string | null;
}

export interface ModelDiscoveryPort {
  discoverModels(
    provider: ProviderId,
    options?: { forceRefresh?: boolean }
  ): Promise<ModelDiscoveryResult>;
  clearCache(provider?: ProviderId): void;
}

export interface ModelMetadataPort {
  refresh(force?: boolean): Promise<void>;
  lookup(
    provider: ProviderId,
    modelId: string
  ): Partial<ModelCatalogEntry> | undefined;
  listModels?(provider: ProviderId): DiscoveredModelRaw[];
}

export interface ModelCatalogCacheRow {
  provider: string;
  source: string;
  syncStatus: string;
  syncError: string | null;
  etag: string | null;
  payload: string;
  syncedAt: number;
}

export interface ModelCatalogCachePort {
  get(provider: string): ModelCatalogCacheRow | null;
  save(entry: {
    provider: string;
    source: string;
    syncStatus: string;
    syncError?: string | null;
    etag?: string | null;
    payload: string;
    syncedAt: number;
  }): void;
  list(): ModelCatalogCacheRow[];
}
