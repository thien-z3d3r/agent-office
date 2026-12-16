import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ModelCatalogEntry,
  ProviderId,
  RuntimeKind,
} from "@agent-office/protocol";
import type { ModelSyncService } from "./application/model-sync-service.ts";
import { OfficeOrchestrator } from "./application/orchestrator.ts";
import {
  getCuratedModelsForProvider,
  resolveTierAlias,
} from "./domain/model-catalog.ts";
import { PROVIDER_METADATA } from "./domain/providers.ts";
import {
  bootstrapIsolatedSandboxRepo,
  loadOfficeConfig,
  REPO_ROOT_DIR,
  resolveJcodeBinary,
  resolveOrCreateMasterKey,
} from "./config/load-config.ts";
import type { AgentRuntimePort } from "./ports/index.ts";
import { SQLiteOfficeStore } from "./adapters/sqlite/sqlite-store.ts";
import { GitWorktreeAdapter } from "./adapters/git/git-worktree.ts";
import { ObsidianVaultPipelineAdapter } from "./adapters/obsidian/obsidian-vault-adapter.ts";
import { ScriptedRuntimeAdapter } from "./adapters/runtimes/scripted-runtime.ts";
import {
  JcodeRuntimeAdapter,
  createJcodeAuthWatcher,
} from "./adapters/runtimes/jcode/index.ts";
import { AiSdkRuntimeAdapter } from "./adapters/runtimes/ai-sdk/index.ts";
import { DefaultHarnessRuntimeAdapter } from "./adapters/runtimes/default-harness/index.ts";
import { buildDefaultHarnessSystemPrompt } from "./adapters/runtimes/default-harness/role-playbooks.ts";
import { createModelMetadataRegistry } from "./adapters/runtimes/model-metadata-registry.ts";
import { startOfficeHttpServer } from "./adapters/http/server.ts";

export { loadOfficeConfig };

export interface OfficeRuntimeHooks {
  onModelError?: (provider: ProviderId, model: string) => void;
  resolveModelEntry?: (
    provider: ProviderId,
    modelSpec: string
  ) => ModelCatalogEntry | undefined;
}

export function resolveCatalogModelEntry(
  provider: ProviderId,
  modelSpec: string,
  cachedModels?: readonly ModelCatalogEntry[]
): ModelCatalogEntry | undefined {
  const models =
    cachedModels && cachedModels.length > 0
      ? cachedModels
      : getCuratedModelsForProvider(provider);
  const resolvedId = resolveTierAlias(
    modelSpec,
    models,
    PROVIDER_METADATA[provider].defaultModel
  );
  return models.find((m) => m.id === resolvedId);
}

export function createOfficeSystem(options?: {
  dbPath?: string;
  configPath?: string;
  stepDelayMs?: number;
  obsidianWorkflowDir?: string | null;
  targetRepoDir?: string;
  worktreesDir?: string;
  runtimeHooks?: OfficeRuntimeHooks;
}) {
  const config = loadOfficeConfig(options?.configPath);
  const dataDir = path.join(REPO_ROOT_DIR, ".office-data");
  const dbPath = options?.dbPath ?? path.join(dataDir, "office.sqlite3");
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const masterKey = resolveOrCreateMasterKey(dbPath);
  const store = new SQLiteOfficeStore(dbPath, masterKey);

  const seedTargetRepo = path.resolve(
    REPO_ROOT_DIR,
    options?.targetRepoDir ?? config.office.targetRepo
  );
  const targetRepo = bootstrapIsolatedSandboxRepo(
    seedTargetRepo,
    path.join(dataDir, "sandbox-repo")
  );
  const worktreesDir = path.resolve(
    REPO_ROOT_DIR,
    options?.worktreesDir ?? config.office.worktreesDir
  );
  const workspace = new GitWorktreeAdapter(targetRepo, worktreesDir);
  const obsidian = new ObsidianVaultPipelineAdapter(
    options?.obsidianWorkflowDir !== undefined
      ? options.obsidianWorkflowDir
      : config.obsidian?.workflowDir
  );

  const configuredJcodeBin =
    config.providers.antigravity?.binary ?? config.providers.openai_oauth?.binary;

  const jcodeAdapter = new JcodeRuntimeAdapter(
    store,
    resolveJcodeBinary(configuredJcodeBin),
    undefined,
    config.providers,
    options?.runtimeHooks
  );
  const aiSdkAdapter = new AiSdkRuntimeAdapter(
    store,
    workspace,
    undefined,
    config.limits.maxTurnsPerStage,
    config.providers,
    options?.runtimeHooks
  );
  const defaultHarnessDirectAdapter = new AiSdkRuntimeAdapter(
    store,
    workspace,
    undefined,
    config.limits.maxTurnsPerStage,
    config.providers,
    {
      ...options?.runtimeHooks,
      systemPromptBuilder: buildDefaultHarnessSystemPrompt,
      runtimeKindForValidation: "default-harness",
    }
  );

  const runtimes = new Map<RuntimeKind, AgentRuntimePort>();
  runtimes.set(
    "scripted",
    new ScriptedRuntimeAdapter(options?.stepDelayMs ?? 120)
  );
  runtimes.set("jcode", jcodeAdapter);
  runtimes.set("ai-sdk", aiSdkAdapter);
  runtimes.set(
    "default-harness",
    new DefaultHarnessRuntimeAdapter({
      directAdapter: defaultHarnessDirectAdapter,
      jcodeAdapter,
    })
  );

  const orchestrator = new OfficeOrchestrator({
    config,
    store,
    workspace,
    runtimes,
    obsidian,
  });

  return {
    config,
    store,
    workspace,
    obsidian,
    runtimes,
    orchestrator,
  };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  let activeModelSync: ModelSyncService | null = null;
  const sys = createOfficeSystem({
    runtimeHooks: {
      resolveModelEntry: (provider, modelSpec) =>
        resolveCatalogModelEntry(
          provider,
          modelSpec,
          activeModelSync?.getCachedCatalog(provider)?.models
        ),
      onModelError: (provider) => {
        activeModelSync?.onRuntimeModelError(provider);
      },
    },
  });
  const staticDir = path.join(REPO_ROOT_DIR, "apps/web/dist");
  const fixturesDir = path.join(REPO_ROOT_DIR, "apps/server/fixtures");
  const port = Number(process.env["PORT"] ?? sys.config.office.port);
  const host = process.env["HOST"] ?? sys.config.office.host;

  startOfficeHttpServer({
    orchestrator: sys.orchestrator,
    secrets: sys.store,
    fixturesDir,
    staticDir,
    host,
    port,
    accessToken: process.env["OFFICE_ACCESS_TOKEN"],
    metadataRegistry: createModelMetadataRegistry(sys.store),
    catalogCache: {
      get: (p) => sys.store.getModelCatalogCache(p),
      save: (e) => sys.store.saveModelCatalogCache(e),
      list: () => sys.store.listModelCatalogCache(),
    },
    authWatcher: createJcodeAuthWatcher(),
    enableInitialModelSync: true,
  })
    .then((handle) => {
      activeModelSync = handle.modelSync;
      console.log(
        `Agent Office server running at http://${host}:${handle.port}`
      );

      let shuttingDown = false;
      const shutdown = async (signalName: string) => {
        if (shuttingDown) return;
        shuttingDown = true;
        console.log(`Received ${signalName}; shutting down Agent Office...`);
        await sys.orchestrator.shutdown();
        await handle.close();
        sys.store.checkpointAndClose();
        process.exit(0);
      };

      process.once("SIGINT", () => void shutdown("SIGINT"));
      process.once("SIGTERM", () => void shutdown("SIGTERM"));
    })
    .catch((err) => {
      console.error("Failed to start Agent Office server:", err);
      sys.store.checkpointAndClose();
      process.exit(1);
    });
}
