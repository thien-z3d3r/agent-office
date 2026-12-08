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
