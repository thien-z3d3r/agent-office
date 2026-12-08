import type { ProviderId } from "@agent-office/protocol";

export interface ModelDiscoveryResult {
  source: "curated" | "live";
  discoveredIds: string[];
  discoveredAt: string;
}

export interface ModelDiscoveryPort {
  discoverModels(
    provider: ProviderId,
    options?: { forceRefresh?: boolean }
  ): Promise<ModelDiscoveryResult>;
  clearCache(provider?: ProviderId): void;
}
