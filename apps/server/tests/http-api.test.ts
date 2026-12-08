import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import type { Ticket } from "@agent-office/protocol";
import { SQLiteOfficeStore } from "../src/adapters/sqlite/sqlite-store.ts";
import { createModelDiscoveryAdapter } from "../src/adapters/runtimes/model-discovery.ts";
import { startOfficeHttpServer } from "../src/adapters/http/server.ts";
import { OfficeOrchestrator } from "../src/application/orchestrator.ts";
import { createOfficeSystem, loadOfficeConfig } from "../src/index.ts";
import type { WorkspacePort } from "../src/ports/index.ts";

const rootDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../.."
);

function createMemoryWorkspace(worktreePath: string): WorkspacePort {
  return {
    ensureWorktree: async (ticketId, roleId) => ({
      worktreePath,
      branch: `agent/${roleId}/${ticketId}`,
    }),
    getDiff: async () => "+export const ok = true;",
    mergeBranchToMain: async () => "merged",
    runShellCommand: async () => ({ exitCode: 0, stdout: "ok", stderr: "" }),
  };
}

test("Full HTTP + WebSocket + Orchestrator lifecycle: pauses for Director merge approval, ships ticket, and never leaks secrets", async () => {
  const sys = createOfficeSystem({ dbPath: ":memory:", stepDelayMs: 5 });
  sys.store.setSecret("ANTHROPIC_API_KEY", "sk-ant-top-secret-value");

  await assert.rejects(() =>
    startOfficeHttpServer({
      orchestrator: sys.orchestrator,
      secrets: sys.store,
      fixturesDir: path.join(rootDir, "apps/server/fixtures"),
      host: "0.0.0.0",
      port: 0,
    })
  );

  const handle = await startOfficeHttpServer({
    orchestrator: sys.orchestrator,
    secrets: sys.store,
    fixturesDir: path.join(rootDir, "apps/server/fixtures"),
    host: "127.0.0.1",
    port: 0,
  });

  try {
    const baseUrl = `http://127.0.0.1:${handle.port}`;

    const settingsRes = await fetch(`${baseUrl}/api/settings`);
    const settingsText = await settingsRes.text();
    assert.equal(
      settingsText.includes("sk-ant-top-secret-value"),
      false,
      "GET /api/settings must never contain raw secret material"
    );
    const settingsJson = JSON.parse(settingsText) as {
      configuredKeys: Record<string, boolean>;
    };
    assert.equal(settingsJson.configuredKeys["ANTHROPIC_API_KEY"], true);

    // CORS never returns wildcard '*' and rejects untrusted origins.
    const evilCors = await fetch(`${baseUrl}/api/health`, {
      headers: { origin: "https://evil-localhost.com" },
    });
    assert.equal(evilCors.headers.get("access-control-allow-origin"), null);
    const localCors = await fetch(`${baseUrl}/api/health`, {
      headers: { origin: "http://localhost:5173" },
    });
    assert.equal(
      localCors.headers.get("access-control-allow-origin"),
      "http://localhost:5173"
    );

    const wsMessages: Array<Record<string, unknown>> = [];
    const ws = new WebSocket(`ws://127.0.0.1:${handle.port}/ws`);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    ws.on("message", (data) => {
      wsMessages.push(JSON.parse(data.toString("utf8")));
    });

    // Zod validation rejects malformed size/authorRole on POST /api/tickets.
    const badTicketRes = await fetch(`${baseUrl}/api/tickets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Bad size", size: "XL" }),
    });
    assert.equal(badTicketRes.status, 400);

    const createRes = await fetch(`${baseUrl}/api/tickets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: "Add divide(a,b) helper",
        description: "Safe division helper in math.ts",
        size: "S",
        authorRole: "fe",
        mode: "scripted",
        autoApproveMerge: false,
      }),
    });
    assert.equal(createRes.status, 201);
    const { ticket } = (await createRes.json()) as { ticket: Ticket };

    let mergeReqId: string | null = null;
    for (let i = 0; i < 60; i++) {
      const snap = sys.orchestrator.getSnapshot();
      const pending = Object.values(snap.approvals).find(
        (a) => a.ticketId === ticket.id && a.kind === "merge"
      );
      if (pending) {
        mergeReqId = pending.reqId;
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.ok(mergeReqId, "Expected ticket to pause for Director merge approval");

    const approveRes = await fetch(`${baseUrl}/api/approvals/${mergeReqId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ approved: true, note: "LGTM, ship to main" }),
    });
    assert.equal(approveRes.status, 200);

    let finalStage = "";
    for (let i = 0; i < 40; i++) {
      finalStage =
        sys.orchestrator.getSnapshot().tickets[ticket.id]?.stage ?? "";
      if (finalStage === "Done") break;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(finalStage, "Done");

    const standupRes = await fetch(`${baseUrl}/api/standup`, {
      method: "POST",
    });
    assert.equal(standupRes.status, 200);
    assert.equal(sys.orchestrator.getSnapshot().agents.em.status, "standup");
    assert.ok(wsMessages.length >= 5);

    ws.close();
  } finally {
    await handle.close();
    sys.store.close();
  }
});

test("HTTP server enforces 413/400 JSON body limits, Cache-Control, ETag/304, Brotli/Gzip, MIME types, and path traversal safety", async () => {
  const tmpStatic = fs.mkdtempSync(path.join(os.tmpdir(), "ao-static-"));
  fs.mkdirSync(path.join(tmpStatic, "assets"), { recursive: true });
  fs.mkdirSync(path.join(tmpStatic, "models"), { recursive: true });
  fs.writeFileSync(path.join(tmpStatic, "index.html"), "<html>Agent Office</html>");
  fs.writeFileSync(
    path.join(tmpStatic, "assets", "app-abc123.js"),
    "console.log(1);\n".repeat(120)
  );
  fs.writeFileSync(path.join(tmpStatic, "assets", "font.woff2"), "wOF2data");
  fs.writeFileSync(path.join(tmpStatic, "models", "dog-corgi.glb"), "glTF");

  const sys = createOfficeSystem({ dbPath: ":memory:" });
  const handle = await startOfficeHttpServer({
    orchestrator: sys.orchestrator,
    secrets: sys.store,
    fixturesDir: path.join(rootDir, "apps/server/fixtures"),
    staticDir: tmpStatic,
    host: "127.0.0.1",
    port: 0,
  });

  try {
    const baseUrl = `http://127.0.0.1:${handle.port}`;

    const badJson = await fetch(`${baseUrl}/api/provider`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{bad-json",
    });
    assert.equal(badJson.status, 400);

    const oversized = await fetch(`${baseUrl}/api/tickets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Big", description: "x".repeat(1_100_000) }),
    });
    assert.equal(oversized.status, 413);

    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    assert.equal(htmlRes.headers.get("cache-control"), "no-cache");
    const etag = htmlRes.headers.get("etag");
    assert.ok(etag);

    const notModified = await fetch(`${baseUrl}/`, {
      headers: { "if-none-match": etag },
    });
    assert.equal(notModified.status, 304);

    const assetRes = await fetch(`${baseUrl}/assets/app-abc123.js`, {
      headers: { "accept-encoding": "br, gzip" },
    });
    assert.equal(assetRes.status, 200);
    assert.equal(
      assetRes.headers.get("cache-control"),
      "public, max-age=31536000, immutable"
    );
    assert.equal(assetRes.headers.get("content-encoding"), "br");

    const fontRes = await fetch(`${baseUrl}/assets/font.woff2`);
    assert.equal(fontRes.status, 200);
    assert.equal(fontRes.headers.get("content-type"), "font/woff2");

    const modelRes = await fetch(`${baseUrl}/models/dog-corgi.glb`);
    assert.equal(modelRes.status, 200);
    assert.equal(modelRes.headers.get("cache-control"), "public, max-age=86400");

    const traversalRes = await fetch(`${baseUrl}/../package.json`);
    assert.equal(traversalRes.status, 404);
  } finally {
    await handle.close();
    sys.store.close();
    fs.rmSync(tmpStatic, { recursive: true, force: true });
  }
});

test("WebSocket hub enforces accessToken authentication and strict Origin hostname matching", async () => {
  const sys = createOfficeSystem({ dbPath: ":memory:" });
  const handle = await startOfficeHttpServer({
    orchestrator: sys.orchestrator,
    secrets: sys.store,
    fixturesDir: path.join(rootDir, "apps/server/fixtures"),
    host: "127.0.0.1",
    port: 0,
    accessToken: "secret-office-token",
  });

  try {
    // Unauthenticated WS connection is closed with 1008.
    const unauthCode = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${handle.port}/ws`);
      ws.on("close", (code) => resolve(code));
    });
    assert.equal(unauthCode, 1008);

    // Spoofed Origin header containing "localhost" as a prefix is closed with 1008.
    const badOriginCode = await new Promise<number>((resolve) => {
      const ws = new WebSocket(
        `ws://127.0.0.1:${handle.port}/ws?token=secret-office-token`,
        { headers: { origin: "http://localhost.evil.example" } }
      );
      ws.on("close", (code) => resolve(code));
    });
    assert.equal(badOriginCode, 1008);

    // Valid token + loopback origin receives snapshot.
    const snapMsg = await new Promise<Record<string, unknown>>(
      (resolve, reject) => {
        const ws = new WebSocket(
          `ws://127.0.0.1:${handle.port}/ws?token=secret-office-token`,
          { headers: { origin: "http://localhost:5173" } }
        );
        ws.once("message", (data) => {
          ws.close();
          resolve(JSON.parse(data.toString("utf8")));
        });
        ws.once("error", reject);
      }
    );
    assert.equal(snapMsg["type"], "snapshot");
  } finally {
    await handle.close();
    sys.store.close();
  }
});

test("HTTP /api/settings & /api/provider validate runtime/model compatibility and orchestrator persists provider.changed over config defaults", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ao-prov-replay-"));
  const dbPath = path.join(tmpDir, "office.sqlite3");

  try {
    const config = {
      ...loadOfficeConfig(path.join(rootDir, "office.config.yaml")),
      activeProvider: "kimi_code" as const,
      activeRuntime: "ai-sdk" as const,
      activeModel: "kimi-init",
    };

    const store1 = new SQLiteOfficeStore(dbPath, "test-replay-key");
    const orch1 = new OfficeOrchestrator({
      config,
      store: store1,
      workspace: createMemoryWorkspace(tmpDir),
      runtimes: new Map(),
    });
    assert.equal(orch1.getSnapshot().activeProvider, "kimi_code");
    assert.equal(orch1.getSnapshot().activeRuntime, "ai-sdk");
    assert.equal(orch1.getSnapshot().activeModel, "kimi-init");

    const handle = await startOfficeHttpServer({
      orchestrator: orch1,
      secrets: store1,
      fixturesDir: path.join(rootDir, "apps/server/fixtures"),
      host: "127.0.0.1",
      port: 0,
    });

    try {
      const baseUrl = `http://127.0.0.1:${handle.port}`;
      const getRes = await fetch(`${baseUrl}/api/settings`);
      assert.equal(getRes.status, 200);
      const settingsJson = (await getRes.json()) as {
        activeProvider: string;
        activeRuntime: string;
        activeModel: string | null;
      };
      assert.equal(settingsJson.activeProvider, "kimi_code");
      assert.equal(settingsJson.activeRuntime, "ai-sdk");
      assert.equal(settingsJson.activeModel, "kimi-init");

      const badRuntime = await fetch(`${baseUrl}/api/provider`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider: "claude", runtime: "bogus-rt" }),
      });
      assert.equal(badRuntime.status, 400);

      const incompatible = await fetch(`${baseUrl}/api/provider`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider: "antigravity", runtime: "ai-sdk" }),
      });
      assert.equal(incompatible.status, 400);

      for (const nonObjectBody of ["null", "[]", '"claude"', "42"]) {
        const nonObjRes = await fetch(`${baseUrl}/api/provider`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: nonObjectBody,
        });
        assert.equal(nonObjRes.status, 400);
        const errJson = (await nonObjRes.json()) as { error?: string };
        assert.equal(errJson.error, "JSON request body must be an object");
      }

      const validSwitch = await fetch(`${baseUrl}/api/provider`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          provider: "claude",
          runtime: "ai-sdk",
          model: "claude-opus-4-1",
        }),
      });
      assert.equal(validSwitch.status, 200);
    } finally {
      await handle.close();
      store1.close();
    }

    const store2 = new SQLiteOfficeStore(dbPath, "test-replay-key");
    const orch2 = new OfficeOrchestrator({
      config,
      store: store2,
      workspace: createMemoryWorkspace(tmpDir),
      runtimes: new Map(),
    });
    assert.equal(orch2.getSnapshot().activeProvider, "claude");
    assert.equal(orch2.getSnapshot().activeRuntime, "ai-sdk");
    assert.equal(orch2.getSnapshot().activeModel, "claude-opus-4-1");
    store2.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("HTTP model catalog and override endpoints validate inputs, persist across SQLite replay, and reset on provider switch", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ao-http-models-"));
  const dbPath = path.join(tmpDir, "office.sqlite3");

  const startSystem = async () => {
    const sys = createOfficeSystem({ dbPath, stepDelayMs: 5 });
    const discovery = createModelDiscoveryAdapter(
      sys.store,
      sys.config.providers,
      {
        execFileFn: async () => ({
          stdout: JSON.stringify({
            routes: [
              { model: "gemini-2.5-pro", available: true },
              { model: "gemini-live-extra", available: true },
            ],
          }),
          stderr: "",
        }),
        fetchFn: async () =>
          new Response(
            JSON.stringify({
              data: [
                { id: "claude-opus-4-5-20251101" },
                { id: "claude-live-new" },
              ],
            }),
            { status: 200 }
          ),
      }
    );
    const srv = await startOfficeHttpServer({
      orchestrator: sys.orchestrator,
      secrets: sys.store,
      fixturesDir: path.join(rootDir, "apps/server/fixtures"),
      host: "127.0.0.1",
      port: 0,
      modelDiscovery: discovery,
    });
    return { sys, srv };
  };

  const ctx1 = await startSystem();
  try {
    const base = `http://127.0.0.1:${ctx1.srv.port}`;

    const allRes = await fetch(`${base}/api/models`);
    assert.equal(allRes.status, 200);
    const allJson = (await allRes.json()) as {
      activeProvider: string;
      providers: Record<
        string,
        { source: string; models: Array<{ id: string }> }
      >;
    };
    assert.equal(allJson.activeProvider, "antigravity");
    assert.equal(Object.keys(allJson.providers).length, 6);
    assert.equal(allJson.providers["antigravity"]?.source, "live");
    assert.ok(
      allJson.providers["antigravity"]?.models.some(
        (m) => m.id === "gemini-live-extra"
      )
    );

    const badProvRes = await fetch(`${base}/api/providers/bogus/models`);
    assert.equal(badProvRes.status, 400);

    const secretRes = await fetch(`${base}/api/settings/secrets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ keyName: "ANTHROPIC_API_KEY", value: "sk-ant-ok" }),
    });
    assert.equal(secretRes.status, 200);

    const claudeCatalogRes = await fetch(`${base}/api/providers/claude/models`);
    assert.equal(claudeCatalogRes.status, 200);
    const claudeCatalog = (await claudeCatalogRes.json()) as {
      source: string;
      models: Array<{ id: string }>;
    };
    assert.equal(claudeCatalog.source, "live");
    assert.ok(claudeCatalog.models.some((m) => m.id === "claude-live-new"));

    const badRoleRes = await fetch(`${base}/api/provider/models`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ roleModels: { hacker: "bad-model" } }),
    });
    assert.equal(badRoleRes.status, 400);

    const badResetRes = await fetch(`${base}/api/provider/models`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ resetRoles: "yes" }),
    });
    assert.equal(badResetRes.status, 400);

    const switchRes = await fetch(`${base}/api/provider`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "claude",
        runtime: "ai-sdk",
        model: "claude-haiku-4-5-20251001",
        roleModels: {
          tl: "claude-opus-4-5-20251101",
          fe: "claude-sonnet-4-5-20250929",
        },
      }),
    });
    assert.equal(switchRes.status, 200);

    const patchRes = await fetch(`${base}/api/provider/models`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        roleModels: { be: "claude-opus-4-1-20250805", fe: null },
      }),
    });
    assert.equal(patchRes.status, 200);
    const patchJson = (await patchRes.json()) as {
      activeModel: string | null;
      roleModels: Record<string, string>;
    };
    assert.equal(patchJson.activeModel, "claude-haiku-4-5-20251001");
    assert.deepEqual(patchJson.roleModels, {
      tl: "claude-opus-4-5-20251101",
      be: "claude-opus-4-1-20250805",
    });

    const badCtrlRes = await fetch(`${base}/api/provider/models`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "claude\x1b[31mevil" }),
    });
    assert.equal(badCtrlRes.status, 400);

    const badUriRes = await fetch(`${base}/api/providers/%ZZ/models`);
    assert.equal(badUriRes.status, 400);

    const sameProvRes = await fetch(`${base}/api/provider`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "claude", runtime: "jcode" }),
    });
    assert.equal(sameProvRes.status, 200);
    assert.equal(
      ctx1.sys.orchestrator.getSnapshot().activeModel,
      "claude-haiku-4-5-20251001"
    );

    ctx1.sys.store.appendBatch(
      Array.from({ length: 2005 }, (_, i) => ({
        id: `replay-bulk-${i}`,
        ts: Date.now() + i,
        t: "agent.text" as const,
        agentId: "fe" as const,
        runId: "run-bulk",
        delta: ".",
      }))
    );
    const postBulkRes = await fetch(`${base}/api/provider`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "claude",
        runtime: "ai-sdk",
        model: "claude-haiku-4-5-20251001",
        roleModels: {
          tl: "claude-opus-4-5-20251101",
          be: "claude-opus-4-1-20250805",
        },
      }),
    });
    assert.equal(postBulkRes.status, 200);
  } finally {
    await ctx1.srv.close();
    ctx1.sys.store.close();
  }

  const ctx2 = await startSystem();
  try {
    const base2 = `http://127.0.0.1:${ctx2.srv.port}`;
    const settingsRes = await fetch(`${base2}/api/settings`);
    assert.equal(settingsRes.status, 200);
    const settings = (await settingsRes.json()) as {
      activeProvider: string;
      activeModel: string | null;
      roleModels: Record<string, string>;
    };
    assert.equal(settings.activeProvider, "claude");
    assert.equal(settings.activeModel, "claude-haiku-4-5-20251001");
    assert.deepEqual(settings.roleModels, {
      tl: "claude-opus-4-5-20251101",
      be: "claude-opus-4-1-20250805",
    });

    const switchGemini = await fetch(`${base2}/api/provider`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "gemini", runtime: "ai-sdk" }),
    });
    assert.equal(switchGemini.status, 200);
    const afterSwitch = ctx2.sys.orchestrator.getSnapshot();
    assert.equal(afterSwitch.activeProvider, "gemini");
    assert.equal(afterSwitch.activeModel, null);
    assert.deepEqual(afterSwitch.roleModels, {});
  } finally {
    await ctx2.srv.close();
    ctx2.sys.store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("HTTP and WS enforce configured allowedOrigins and static server supports HEAD and weak/multi ETag matching", async () => {
  const tmpStatic = fs.mkdtempSync(path.join(os.tmpdir(), "ao-static-etag-"));
  fs.writeFileSync(path.join(tmpStatic, "index.html"), "<html>Agent Office</html>");
  const sys = createOfficeSystem({ dbPath: ":memory:" });
  const handle = await startOfficeHttpServer({
    orchestrator: sys.orchestrator,
    secrets: sys.store,
    fixturesDir: path.join(rootDir, "apps/server/fixtures"),
    staticDir: tmpStatic,
    host: "127.0.0.1",
    port: 0,
    allowedOrigins: ["https://office.internal.example"],
  });

  try {
    const baseUrl = `http://127.0.0.1:${handle.port}`;

    // Configured origin is echoed on HTTP CORS and accepted by WebSocket.
    const allowedCors = await fetch(`${baseUrl}/api/health`, {
      headers: { origin: "https://office.internal.example" },
    });
    assert.equal(
      allowedCors.headers.get("access-control-allow-origin"),
      "https://office.internal.example"
    );

    const deniedCors = await fetch(`${baseUrl}/api/health`, {
      headers: { origin: "https://evil.internal.example" },
    });
    assert.equal(deniedCors.headers.get("access-control-allow-origin"), null);

    const wsSnap = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${handle.port}/ws`, {
        headers: { origin: "https://office.internal.example" },
      });
      ws.once("message", (data) => {
        ws.close();
        resolve(JSON.parse(data.toString("utf8")));
      });
      ws.once("error", reject);
    });
    assert.equal(wsSnap["type"], "snapshot");

    // HEAD returns headers + empty body and weak/comma-separated If-None-Match returns 304.
    const headRes = await fetch(`${baseUrl}/`, { method: "HEAD" });
    assert.equal(headRes.status, 200);
    assert.equal(await headRes.text(), "");
    const etag = headRes.headers.get("etag");
    assert.ok(etag);

    const weakMatch = await fetch(`${baseUrl}/`, {
      headers: { "if-none-match": `"other-tag", ${etag}` },
    });
    assert.equal(weakMatch.status, 304);

    const strongVariantMatch = await fetch(`${baseUrl}/`, {
      headers: { "if-none-match": `"other-tag", ${etag.replace(/^W\//, "")}` },
    });
    assert.equal(strongVariantMatch.status, 304);
  } finally {
    await handle.close();
    sys.store.close();
    fs.rmSync(tmpStatic, { recursive: true, force: true });
  }
});

