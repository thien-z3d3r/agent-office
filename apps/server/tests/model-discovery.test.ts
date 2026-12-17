import test from "node:test";
import assert from "node:assert/strict";
import { SQLiteOfficeStore } from "../src/adapters/sqlite/sqlite-store.ts";
import { createModelDiscoveryAdapter } from "../src/adapters/runtimes/model-discovery.ts";

test("createModelDiscoveryAdapter caches live results, deduplicates concurrent calls, and falls back to curated on timeout/missing key", async () => {
  const store = new SQLiteOfficeStore(":memory:");
  store.setSecret("ANTHROPIC_API_KEY", "sk-ant-live-key");

  let now = 1_000_000;
  let fetchCalls = 0;
  let jcodeCalls = 0;
  let shouldFailFetch = false;

  const discovery = createModelDiscoveryAdapter(store, undefined, {
    nowFn: () => now,
    ttlMs: 30_000,
    errorTtlMs: 5_000,
    execFileFn: async (_bin, args) => {
      jcodeCalls += 1;
      assert.equal(args[0], "model");
      assert.equal(args[1], "list");
      return {
        stdout: JSON.stringify({
          models: ["default", "gemini-2.5-pro", "gemini-3-flash"],
          routes: [
            { model: "gemini-2.5-pro", available: true },
            { model: "gemini-3-flash", available: true },
            { model: "unavailable-model", available: false },
          ],
        }),
        stderr: "",
      };
    },
    fetchFn: async (url) => {
      fetchCalls += 1;
      assert.equal(url, "https://api.anthropic.com/v1/models");
      if (shouldFailFetch) {
        throw new Error("Simulated timeout");
      }
      return new Response(
        JSON.stringify({
          data: [
            { id: "claude-sonnet-4-5-20250929" },
            { id: "claude-opus-4-6-preview" },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    },
  });

  const [c1, c2] = await Promise.all([
    discovery.discoverModels("claude"),
    discovery.discoverModels("claude"),
  ]);
  assert.equal(fetchCalls, 1);
  assert.equal(c1.source, "live");
  assert.deepEqual(c1.discoveredIds, [
    "claude-sonnet-4-5-20250929",
    "claude-opus-4-6-preview",
  ]);
  assert.deepEqual(c2, c1);

  now += 10_000;
  const c3 = await discovery.discoverModels("claude");
  assert.equal(fetchCalls, 1);
  assert.deepEqual(c3, c1);

  const c4 = await discovery.discoverModels("claude", { forceRefresh: true });
  assert.equal(fetchCalls, 2);
  assert.equal(c4.source, "live");

  shouldFailFetch = true;
  discovery.clearCache("claude");
  const fallback = await discovery.discoverModels("claude");
  assert.equal(fetchCalls, 3);
  assert.equal(fallback.source, "curated");
  assert.deepEqual(fallback.discoveredIds, []);

  const openaiNoKey = await discovery.discoverModels("openai_api");
  assert.equal(fetchCalls, 3);
  assert.equal(openaiNoKey.source, "curated");

  const ag = await discovery.discoverModels("antigravity");
  assert.equal(jcodeCalls, 1);
  assert.equal(ag.source, "live");
  assert.deepEqual(ag.discoveredIds, ["gemini-2.5-pro", "gemini-3-flash"]);

  store.close();
});

test("Model discovery supports pagination, custom baseUrl, Gemini x-goog-api-key + limits, OpenAI sorting/filtering, and structured syncStatus", async () => {
  const store = new SQLiteOfficeStore(":memory:");
  store.setSecret("ANTHROPIC_API_KEY", "sk-ant-paginated");
  store.setSecret("GEMINI_API_KEY", "AIza-gemini-key");
  store.setSecret("OPENAI_API_KEY", "sk-openai-key");
  store.setSecret("KIMI_API_KEY", "sk-kimi-key");

  const requestedUrls: string[] = [];
  const discovery = createModelDiscoveryAdapter(
    store,
    {
      claude: {
        authMode: "api-key",
        baseUrl: "https://proxy.anthropic.example/v1",
        jcodeProvider: "anthropic-api",
      },
      gemini: {
        authMode: "api-key",
        baseUrl: "https://proxy.gemini.example/v1beta",
        jcodeProvider: "gemini-api",
      },
      openai_api: {
        authMode: "api-key",
        baseUrl: "https://proxy.openai.example/v1",
        jcodeProvider: "openai-api",
      },
      kimi_code: {
        authMode: "api-key",
        baseUrl: "https://api.kimi.com/coding/v1",
        jcodeProvider: "kimi",
      },
    },
    {
      execFileFn: async () => {
        const err = Object.assign(new Error("spawn jcode ENOENT"), {
          code: "ENOENT",
        });
        throw err;
      },
      fetchFn: async (url, init) => {
        requestedUrls.push(url);
        const headers = new Headers(init?.headers);
        if (url.startsWith("https://proxy.anthropic.example/v1/models")) {
          if (!url.includes("after_id=")) {
            return new Response(
              JSON.stringify({
                data: [{ id: "claude-sonnet-4-5-20250929", display_name: "Claude Sonnet 4.5" }],
                has_more: true,
                last_id: "claude-sonnet-4-5-20250929",
              }),
              { status: 200 }
            );
          }
          return new Response(
            JSON.stringify({
              data: [{ id: "claude-haiku-4-5-20251001", display_name: "Claude Haiku 4.5" }],
              has_more: false,
            }),
            { status: 200 }
          );
        }
        if (url.startsWith("https://proxy.gemini.example/v1beta/models")) {
          assert.equal(url.includes("key="), false);
          assert.equal(headers.get("x-goog-api-key"), "AIza-gemini-key");
          if (!url.includes("pageToken=")) {
            return new Response(
              JSON.stringify({
                models: [
                  {
                    name: "models/gemini-2.5-pro",
                    displayName: "Gemini 2.5 Pro",
                    inputTokenLimit: 1048576,
                    outputTokenLimit: 65536,
                    supportedGenerationMethods: ["generateContent"],
                  },
                ],
                nextPageToken: "page-2",
              }),
              { status: 200 }
            );
          }
          return new Response(
            JSON.stringify({
              models: [
                {
                  name: "models/gemini-3-pro-preview",
                  displayName: "Gemini 3 Pro Preview",
                  inputTokenLimit: 2000000,
                  outputTokenLimit: 65536,
                  supportedGenerationMethods: ["generateContent"],
                },
                {
                  name: "models/embedding-001",
                  supportedGenerationMethods: ["embedContent"],
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (url.startsWith("https://proxy.openai.example/v1/models")) {
          return new Response(
            JSON.stringify({
              data: [
                { id: "gpt-4o", created: 1715000000 },
                { id: "whisper-1", created: 1720000000 },
                { id: "gpt-5.2", created: 1760000000 },
                { id: "text-embedding-3-large", created: 1750000000 },
              ],
            }),
            { status: 200 }
          );
        }
        if (url === "https://api.kimi.com/coding/v1/models") {
          return new Response(
            JSON.stringify({ data: [{ id: "kimi-for-coding" }] }),
            { status: 200 }
          );
        }
        return new Response("Not found", { status: 404 });
      },
    }
  );

  try {
    const claude = await discovery.discoverModels("claude");
    assert.equal(claude.source, "live");
    assert.deepEqual(claude.discoveredIds, [
      "claude-sonnet-4-5-20250929",
      "claude-haiku-4-5-20251001",
    ]);

    const gemini = await discovery.discoverModels("gemini");
    assert.equal(gemini.source, "live");
    assert.deepEqual(gemini.discoveredIds, [
      "gemini-2.5-pro",
      "gemini-3-pro-preview",
    ]);
    assert.equal(
      gemini.discoveredModels?.[1]?.contextWindow,
      2000000
    );

    const openai = await discovery.discoverModels("openai_api");
    assert.equal(openai.source, "live");
    assert.deepEqual(openai.discoveredIds, ["gpt-5.2", "gpt-4o"]);

    const kimi = await discovery.discoverModels("kimi_code");
    assert.equal(kimi.source, "live");
    assert.deepEqual(kimi.discoveredIds, ["kimi-for-coding"]);

    const agMissingCli = await discovery.discoverModels("antigravity");
    assert.equal(agMissingCli.source, "curated");
    assert.equal(agMissingCli.syncStatus, "cli_missing");
    assert.ok(requestedUrls.some((u) => u.includes("proxy.anthropic.example")));
  } finally {
    store.close();
  }
});

test("ModelMetadataRegistry, live-truth merge, auto:<tier> aliases, drift detection, and ModelSyncService real-time sync", async () => {
  const { createModelMetadataRegistry } = await import(
    "../src/adapters/runtimes/model-metadata-registry.ts"
  );
  const { ModelSyncService } = await import(
    "../src/application/model-sync-service.ts"
  );
  const {
    detectPinnedModelDrift,
    mergeCuratedAndDiscoveredModels,
    resolveTierAlias,
  } = await import("../src/domain/model-catalog.ts");
  const { createInitialOfficeState } = await import("@agent-office/protocol");

  const store = new SQLiteOfficeStore(":memory:");
  let metaFetches = 0;
  const registry = createModelMetadataRegistry(store, {
    remoteUrl: "https://models.dev/api.json",
    fetchFn: async (_url, init) => {
      metaFetches++;
      const headers = new Headers(init?.headers);
      if (headers.get("if-none-match") === '"v1"') {
        return new Response(null, { status: 304 });
      }
      return new Response(
        JSON.stringify({
          anthropic: {
            models: {
              "claude-sonnet-4-6": {
                name: "Claude Sonnet 4.6",
                limit: { context: 200000, output: 64000 },
                cost: { input: 3, output: 15, cache_read: 0.3 },
                tool_call: true,
                reasoning: true,
              },
            },
          },
        }),
        { status: 200, headers: { etag: '"v1"' } }
      );
    },
  });

  await registry.refresh(true);
  assert.equal(metaFetches, 1);
  const meta = registry.lookup("claude", "claude-sonnet-4-6-20260101");
  assert.equal(meta?.contextWindow, 200000);
  assert.equal(meta?.maxOutputTokens, 64000);
  assert.equal(meta?.pricing?.inputPer1M, 3);

  const merged = mergeCuratedAndDiscoveredModels(
    "claude",
    [{ id: "claude-sonnet-4-6-20260101" }],
    (id) => registry.lookup("claude", id)
  );
  // Live models appear first; unconfirmed curated entries are marked unavailable.
  assert.equal(merged[0]?.id, "claude-sonnet-4-6-20260101");
  assert.equal(merged[0]?.available, true);
  assert.equal(merged[0]?.lifecycle, "live");
  const unconfirmed = merged.find((m) => m.id === "claude-opus-5-5");
  assert.equal(unconfirmed?.available, false);
  assert.equal(unconfirmed?.lifecycle, "unavailable");

  assert.equal(
    resolveTierAlias("auto:reasoning", merged, "claude-sonnet-5-5"),
    "claude-sonnet-4-6-20260101"
  );
  const drift = detectPinnedModelDrift(merged, "claude-opus-5-5", {
    be: "claude-sonnet-4-6-20260101",
  });
  assert.deepEqual(drift, ["claude-opus-5-5"]);

  let authChangeCallback: (() => void) | null = null;
  const pushedCatalogs: string[] = [];
  const pushedAuths: number[] = [];
  let claudeHasKey = false;
  const syncService = new ModelSyncService({
    modelDiscovery: {
      discoverModels: async (provider) => {
        if (provider === "claude" && claudeHasKey) {
          return {
            source: "live",
            syncStatus: "ok",
            discoveredIds: ["claude-sonnet-4-6-20260101"],
            discoveredModels: [{ id: "claude-sonnet-4-6-20260101" }],
            discoveredAt: new Date().toISOString(),
          };
        }
        return {
          source: "curated",
          syncStatus: provider === "claude" ? "auth_missing" : "ok",
          discoveredIds: [],
          discoveredAt: new Date().toISOString(),
        };
      },
      clearCache: () => {},
    },
    metadataRegistry: registry,
    catalogCache: {
      get: (p) => store.getModelCatalogCache(p),
      save: (e) => store.saveModelCatalogCache(e),
      list: () => store.listModelCatalogCache(),
    },
    secrets: {
      setSecret: (k, v) => store.setSecret(k, v),
      getSecret: (k) => store.getSecret(k),
      listConfiguredKeys: () => store.listConfiguredKeys(),
    },
    authProbe: async () => ({}),
    authWatcher: {
      start: (onChange) => {
        authChangeCallback = onChange;
        return () => {};
      },
    },
    getSnapshot: () => ({
      ...createInitialOfficeState(),
      activeProvider: "claude",
    }),
    getActiveClientCount: () => 1,
    onCatalogUpdated: (cat) => pushedCatalogs.push(`${cat.provider}:${cat.source}`),
    onAuthUpdated: () => pushedAuths.push(Date.now()),
  });

  claudeHasKey = true;
  store.setSecret("ANTHROPIC_API_KEY", "sk-ant-new");
  await syncService.onSecretUpdated("ANTHROPIC_API_KEY");
  assert.ok(pushedCatalogs.includes("claude:live"));
  assert.ok(pushedAuths.length >= 1);
  assert.ok(store.getModelCatalogCache("claude"));

  assert.ok(authChangeCallback);
  (authChangeCallback as () => void)();
  await new Promise((r) => setTimeout(r, 30));
  syncService.dispose();
  store.close();
});

test("antigravity_oauth discovers models via Bearer auth on Gemini default or OpenAI-compatible baseUrl", async () => {
  const store = new SQLiteOfficeStore(":memory:");
  store.setSecret("ANTIGRAVITY_OAUTH_TOKEN", "ag-oauth-token");

  const defaultDiscovery = createModelDiscoveryAdapter(store, undefined, {
    fetchFn: async (input, init) => {
      assert.ok(
        String(input).startsWith(
          "https://generativelanguage.googleapis.com/v1beta/models"
        )
      );
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("authorization"), "Bearer ag-oauth-token");
      assert.equal(headers.get("x-goog-api-key"), null);
      return new Response(
        JSON.stringify({
          models: [{ name: "models/gemini-2.5-pro", displayName: "Gemini 2.5 Pro" }],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    },
  });
  const defaultRes = await defaultDiscovery.discoverModels("antigravity_oauth");
  assert.equal(defaultRes.source, "live");
  assert.deepEqual(defaultRes.discoveredIds, ["gemini-2.5-pro"]);

  const proxyDiscovery = createModelDiscoveryAdapter(
    store,
    {
      antigravity_oauth: {
        authMode: "oauth",
        envKey: "ANTIGRAVITY_OAUTH_TOKEN",
        baseUrl: "https://proxy.example.com/v1",
      },
    },
    {
      fetchFn: async (input, init) => {
        assert.equal(input, "https://proxy.example.com/v1/models");
        const headers = new Headers(init?.headers);
        assert.equal(headers.get("authorization"), "Bearer ag-oauth-token");
        return new Response(
          JSON.stringify({
            data: [
              { id: "claude-opus-5-5-high", created: 2000 },
              { id: "gemini-3-flash", created: 1000 },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      },
    }
  );
  const proxyRes = await proxyDiscovery.discoverModels("antigravity_oauth");
  assert.equal(proxyRes.source, "live");
  assert.deepEqual(proxyRes.discoveredIds, [
    "claude-opus-5-5-high",
    "gemini-3-flash",
  ]);
  store.close();
});

test("ModelMetadataRegistry.listModels filters deprecated/healthcare models, sorts newest first, and ModelSyncService uses it when auth is missing", async () => {
  const { createModelMetadataRegistry } = await import(
    "../src/adapters/runtimes/model-metadata-registry.ts"
  );
  const { ModelSyncService } = await import(
    "../src/application/model-sync-service.ts"
  );
  const { createInitialOfficeState } = await import("@agent-office/protocol");

  const store = new SQLiteOfficeStore(":memory:");
  let fetchCount = 0;
  const registry = createModelMetadataRegistry(store, {
    fetchFn: async () => {
      fetchCount++;
      return new Response(
        JSON.stringify({
          anthropic: {
            models: {
              "claude-fable-5-2": {
                name: "Claude Fable 5.2",
                release_date: "2026-11-09",
                limit: { context: 1000000, output: 128000 },
                cost: { input: 8, output: 40, cache_read: 0.2 },
                reasoning: true,
              },
              "claude-sonnet-5-5": {
                name: "Claude Sonnet 5.5",
                release_date: "2026-09-28",
                limit: { context: 1000000, output: 128000 },
                cost: { input: 2, output: 10, cache_read: 0.1 },
              },
              "claude-haiku-legacy": {
                name: "Claude Legacy",
                release_date: "2024-01-01",
                status: "deprecated",
              },
            },
          },
          openai: {
            models: {
              "gpt-6.3-astra-healthcare": {
                name: "GPT-6.3 Astra Healthcare",
                release_date: "2026-12-11",
              },
              "gpt-6.3-astra": {
                name: "GPT-6.3 Astra",
                release_date: "2026-12-10",
                limit: { context: 1050000, output: 128000 },
              },
            },
          },
        }),
        { status: 200 }
      );
    },
  });

  await registry.refresh(true);
  const listedClaude = registry.listModels?.("claude") ?? [];
  assert.deepEqual(
    listedClaude.map((m) => m.id),
    ["claude-fable-5-2", "claude-sonnet-5-5"]
  );
  const listedOpenAi = registry.listModels?.("openai_api") ?? [];
  assert.deepEqual(
    listedOpenAi.map((m) => m.id),
    ["gpt-6.3-astra"]
  );

  const syncService = new ModelSyncService({
    modelDiscovery: {
      discoverModels: async () => ({
        source: "curated",
        syncStatus: "auth_missing",
        syncError: "ANTHROPIC_API_KEY is not configured",
        discoveredIds: [],
        discoveredAt: new Date().toISOString(),
      }),
      clearCache: () => {},
    },
    metadataRegistry: registry,
    secrets: store,
    getSnapshot: () => createInitialOfficeState(),
  });

  const cat = await syncService.syncProvider("claude", { forceRefresh: true });
  assert.equal(fetchCount, 2);
  assert.equal(cat.source, "live");
  assert.equal(cat.syncStatus, "auth_missing");
  assert.equal(cat.models[0]?.id, "claude-fable-5-2");
  assert.equal(cat.models[0]?.lifecycle, "live");
  assert.equal(cat.defaultModel, "claude-sonnet-5-5");

  syncService.dispose();
  store.close();
});
