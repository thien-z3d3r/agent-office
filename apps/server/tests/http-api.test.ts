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
    const unauthStatus = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${handle.port}/ws`);
      ws.once("unexpected-response", (_req, res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      ws.once("open", () => reject(new Error("Expected WS upgrade rejection")));
      ws.once("error", reject);
    });
    assert.equal(unauthStatus, 401);

    const badOriginStatus = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(
        `ws://127.0.0.1:${handle.port}/ws?token=secret-office-token`,
        { headers: { origin: "http://localhost.evil.example" } }
      );
      ws.once("unexpected-response", (_req, res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      ws.once("open", () => reject(new Error("Expected WS origin rejection")));
      ws.once("error", reject);
    });
    assert.equal(badOriginStatus, 403);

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
    assert.equal(Object.keys(allJson.providers).length, 7);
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


test("HTTP security hardening: CSRF Content-Type, Host validation, strict allowedOrigins, static symlink containment, secret validation, and SSRF guard", async () => {
  const { validateUpstreamBaseUrl } = await import(
    "../src/adapters/http/http-utils.ts"
  );
  assert.throws(() => validateUpstreamBaseUrl("http://169.254.169.254/latest/meta-data"));
  assert.throws(() => validateUpstreamBaseUrl("https://127.0.0.1:8080/v1"));
  assert.throws(() => validateUpstreamBaseUrl("http://api.openai.com/v1"));
  assert.equal(
    validateUpstreamBaseUrl("https://api.kimi.com/coding/v1"),
    "https://api.kimi.com/coding/v1"
  );

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ao-http-sec-"));
  const staticDir = path.join(tmpRoot, "static");
  const outsideDir = path.join(tmpRoot, "outside");
  fs.mkdirSync(staticDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(staticDir, "index.html"), "<html>OK</html>");
  fs.writeFileSync(path.join(outsideDir, "secret.txt"), "STATIC_OUTSIDE_SECRET");
  fs.symlinkSync(
    outsideDir,
    path.join(staticDir, "escape"),
    process.platform === "win32" ? "junction" : "dir"
  );

  const sys = createOfficeSystem({ dbPath: ":memory:" });
  const handle = await startOfficeHttpServer({
    orchestrator: sys.orchestrator,
    secrets: sys.store,
    fixturesDir: path.join(rootDir, "apps/server/fixtures"),
    staticDir,
    host: "127.0.0.1",
    port: 0,
    accessToken: "sec-tok",
    allowedOrigins: ["https://office.internal.example"],
  });

  try {
    const base = `http://127.0.0.1:${handle.port}`;

    // Static UI remains accessible without API Bearer token.
    const indexRes = await fetch(`${base}/`);
    assert.equal(indexRes.status, 200);
    assert.equal(indexRes.headers.get("x-content-type-options"), "nosniff");

    // Symlink/junction inside staticDir pointing outside must not be served.
    const symlinkRes = await fetch(`${base}/escape/secret.txt`);
    assert.equal(symlinkRes.status, 404);

    // Explicit allowedOrigins must override loopback origin auto-allow.
    const unapprovedLocalhostCors = await fetch(`${base}/api/health`, {
      headers: {
        authorization: "Bearer sec-tok",
        origin: "http://localhost:9999",
      },
    });
    assert.equal(
      unapprovedLocalhostCors.headers.get("access-control-allow-origin"),
      null
    );

    // Non-JSON Content-Type on non-empty POST must be rejected (415 CSRF guard).
    const csrfRes = await fetch(`${base}/api/provider`, {
      method: "POST",
      headers: {
        authorization: "Bearer sec-tok",
        "content-type": "text/plain",
      },
      body: JSON.stringify({ provider: "claude" }),
    });
    assert.equal(csrfRes.status, 415);

    // Missing secret value must return 400 rather than clearing key.
    const missingSecretRes = await fetch(`${base}/api/settings/secrets`, {
      method: "POST",
      headers: {
        authorization: "Bearer sec-tok",
        "content-type": "application/json",
      },
      body: JSON.stringify({ keyName: "OPENAI_API_KEY" }),
    });
    assert.equal(missingSecretRes.status, 400);

    // Malformed Host header must return 400, not 500.
    const net = await import("node:net");
    const rawResp = await new Promise<string>((resolve, reject) => {
      const sock = net.createConnection({ host: "127.0.0.1", port: handle.port }, () => {
        sock.write(
          "GET /api/health HTTP/1.1\r\nHost: bad host:99999\r\nAuthorization: Bearer sec-tok\r\nConnection: close\r\n\r\n"
        );
      });
      const chunks: Buffer[] = [];
      sock.on("data", (c) => chunks.push(c));
      sock.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      sock.on("error", reject);
    });
    assert.ok(rawResp.startsWith("HTTP/1.1 400 "));
  } finally {
    await handle.close();
    sys.store.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("POST /api/providers/:id/models/sync and secret update broadcast live models.updated via WebSocket", async () => {
  const sys = createOfficeSystem({ dbPath: ":memory:", stepDelayMs: 5 });
  let liveReady = false;
  const mockDiscovery = {
    discoverModels: async (provider: string) => {
      if (provider === "claude" && liveReady) {
        return {
          source: "live" as const,
          syncStatus: "ok" as const,
          discoveredIds: ["claude-sonnet-4-6-20260101"],
          discoveredAt: new Date().toISOString(),
        };
      }
      return {
        source: "curated" as const,
        syncStatus: provider === "claude" ? ("auth_missing" as const) : ("ok" as const),
        discoveredIds: [],
        discoveredAt: new Date().toISOString(),
      };
    },
    clearCache: () => {},
  };

  const handle = await startOfficeHttpServer({
    orchestrator: sys.orchestrator,
    secrets: sys.store,
    fixturesDir: path.join(rootDir, "apps/server/fixtures"),
    host: "127.0.0.1",
    port: 0,
    modelDiscovery: mockDiscovery,
  });

  try {
    const base = `http://127.0.0.1:${handle.port}`;
    const pushed: Array<Record<string, unknown>> = [];
    const ws = new WebSocket(`ws://127.0.0.1:${handle.port}/ws`);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    ws.on("message", (buf) => {
      pushed.push(JSON.parse(buf.toString("utf8")));
    });

    liveReady = true;
    const syncRes = await fetch(`${base}/api/providers/claude/models/sync`, {
      method: "POST",
    });
    assert.equal(syncRes.status, 200);
    const syncJson = (await syncRes.json()) as {
      source: string;
      models: Array<{ id: string }>;
    };
    assert.equal(syncJson.source, "live");
    assert.equal(syncJson.models[0]?.id, "claude-sonnet-4-6-20260101");

    const badSync = await fetch(`${base}/api/providers/not-a-provider/models/sync`, {
      method: "POST",
    });
    assert.equal(badSync.status, 400);

    const secretRes = await fetch(`${base}/api/settings/secrets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        keyName: "ANTHROPIC_API_KEY",
        value: "sk-ant-sync-test",
      }),
    });
    assert.equal(secretRes.status, 200);

    await new Promise((r) => setTimeout(r, 50));
    const modelUpdates = pushed.filter((m) => m["type"] === "models.updated");
    assert.ok(modelUpdates.length >= 2);
    ws.close();
  } finally {
    await handle.close();
    sys.store.close();
  }
});

test("Remote opt-in mode allows 0.0.0.0 without token and restricts CORS to allowedOrigins", async () => {
  const sys = createOfficeSystem({ dbPath: ":memory:", stepDelayMs: 5 });
  const handle = await startOfficeHttpServer({
    orchestrator: sys.orchestrator,
    secrets: sys.store,
    fixturesDir: path.join(rootDir, "apps/server/fixtures"),
    host: "0.0.0.0",
    port: 0,
    allowUnauthenticatedRemote: true,
    allowedOrigins: ["https://demo.vercel.app"],
  });

  try {
    const base = `http://127.0.0.1:${handle.port}`;
    const allowedRes = await fetch(`${base}/api/health`, {
      headers: { origin: "https://demo.vercel.app" },
    });
    assert.equal(allowedRes.status, 200);
    assert.equal(
      allowedRes.headers.get("access-control-allow-origin"),
      "https://demo.vercel.app"
    );

    const blockedRes = await fetch(`${base}/api/health`, {
      headers: { origin: "https://evil.vercel.app" },
    });
    assert.equal(blockedRes.status, 200);
    assert.equal(blockedRes.headers.get("access-control-allow-origin"), null);
  } finally {
    await handle.close();
    sys.store.close();
  }
});

test("POST /api/settings/secrets validates and stores ANTHROPIC_BASE_URL and allows clearing it", async () => {
  const sys = createOfficeSystem({ dbPath: ":memory:", stepDelayMs: 5 });
  const handle = await startOfficeHttpServer({
    orchestrator: sys.orchestrator,
    secrets: sys.store,
    fixturesDir: path.join(rootDir, "apps/server/fixtures"),
    host: "127.0.0.1",
    port: 0,
  });

  try {
    const base = `http://127.0.0.1:${handle.port}`;

    const badUrl = await fetch(`${base}/api/settings/secrets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        keyName: "ANTHROPIC_BASE_URL",
        value: "http://127.0.0.1:8080",
      }),
    });
    assert.equal(badUrl.status, 400);

    const saveUrl = await fetch(`${base}/api/settings/secrets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        keyName: "ANTHROPIC_BASE_URL",
        value: "https://proxy.example.com/",
      }),
    });
    assert.equal(saveUrl.status, 200);
    const saveBody = (await saveUrl.json()) as {
      configuredKeys: Record<string, boolean>;
    };
    assert.equal(saveBody.configuredKeys["ANTHROPIC_BASE_URL"], true);
    assert.equal(sys.store.getSecret("ANTHROPIC_BASE_URL"), "https://proxy.example.com");

    const clearUrl = await fetch(`${base}/api/settings/secrets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        keyName: "ANTHROPIC_BASE_URL",
        value: "",
      }),
    });
    assert.equal(clearUrl.status, 200);
    const clearBody = (await clearUrl.json()) as {
      configuredKeys: Record<string, boolean>;
    };
    assert.equal(clearBody.configuredKeys["ANTHROPIC_BASE_URL"], false);
  } finally {
    await handle.close();
    sys.store.close();
  }
});

test("Workspace routes grant local folder access, read files safely, reject traversal, and block remote folder select", async () => {
  const tmpProject = fs.mkdtempSync(path.join(os.tmpdir(), "ao-ws-local-"));
  fs.writeFileSync(path.join(tmpProject, "README.md"), "# Local Project\n", "utf8");
  fs.mkdirSync(path.join(tmpProject, "src"));
  fs.writeFileSync(path.join(tmpProject, "src", "app.ts"), "export const x = 1;\n", "utf8");

  const sys = createOfficeSystem({ dbPath: ":memory:", stepDelayMs: 5 });
  const handle = await startOfficeHttpServer({
    orchestrator: sys.orchestrator,
    secrets: sys.store,
    fixturesDir: path.join(rootDir, "apps/server/fixtures"),
    host: "127.0.0.1",
    port: 0,
  });

  const remoteSys = createOfficeSystem({ dbPath: ":memory:", stepDelayMs: 5 });
  const remoteHandle = await startOfficeHttpServer({
    orchestrator: remoteSys.orchestrator,
    secrets: remoteSys.store,
    fixturesDir: path.join(rootDir, "apps/server/fixtures"),
    host: "0.0.0.0",
    port: 0,
    allowUnauthenticatedRemote: true,
    allowedOrigins: ["https://demo.vercel.app"],
  });

  try {
    const base = `http://127.0.0.1:${handle.port}`;
    const missingRes = await fetch(`${base}/api/workspace/select`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: path.join(tmpProject, "does-not-exist") }),
    });
    assert.equal(missingRes.status, 400);

    const selectRes = await fetch(`${base}/api/workspace/select`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: tmpProject }),
    });
    assert.equal(selectRes.status, 200);
    const selectJson = (await selectRes.json()) as {
      workspace: { root: string; fileApprovalMode: string; isLocalMode: boolean };
    };
    assert.equal(selectJson.workspace.root, fs.realpathSync(tmpProject));
    assert.equal(selectJson.workspace.fileApprovalMode, "ask");
    assert.equal(selectJson.workspace.isLocalMode, true);

    const listRes = await fetch(`${base}/api/workspace/files?dir=.`);
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as {
      entries: Array<{ name: string; kind: string }>;
    };
    assert.equal(listJson.entries[0]?.name, "src");
    assert.equal(listJson.entries[1]?.name, "README.md");

    const fileRes = await fetch(`${base}/api/workspace/file?path=${encodeURIComponent("src/app.ts")}`);
    assert.equal(fileRes.status, 200);
    const fileJson = (await fileRes.json()) as { content: string };
    assert.equal(fileJson.content, "export const x = 1;\n");

    const traversalRes = await fetch(
      `${base}/api/workspace/file?path=${encodeURIComponent("../../package.json")}`
    );
    assert.equal(traversalRes.status, 403);

    const modeRes = await fetch(`${base}/api/workspace/mode`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fileApprovalMode: "auto" }),
    });
    assert.equal(modeRes.status, 200);
    assert.equal(sys.workspace.getFileApprovalMode(), "auto");

    const remoteSelect = await fetch(`http://127.0.0.1:${remoteHandle.port}/api/workspace/select`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: tmpProject }),
    });
    assert.equal(remoteSelect.status, 403);
  } finally {
    await remoteHandle.close();
    await handle.close();
    remoteSys.store.close();
    sys.store.close();
    fs.rmSync(tmpProject, { recursive: true, force: true });
  }
});

test("OAuth SSO endpoints expose status, start PKCE URL, reject invalid callback state, and disconnect", async () => {
  const sys = createOfficeSystem({ dbPath: ":memory:", stepDelayMs: 5 });
  const handle = await startOfficeHttpServer({
    orchestrator: sys.orchestrator,
    secrets: sys.store,
    fixturesDir: path.join(rootDir, "apps/server/fixtures"),
    host: "127.0.0.1",
    port: 0,
  });

  try {
    const base = `http://127.0.0.1:${handle.port}`;
    const unconfStatus = await (await fetch(`${base}/api/auth/oauth/status`)).json() as {
      configured: boolean;
      connected: boolean;
    };
    assert.equal(unconfStatus.configured, false);

    await fetch(`${base}/api/settings/secrets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        keyName: "ANTIGRAVITY_OAUTH_CLIENT_ID",
        value: "student-sso-id.apps.googleusercontent.com",
      }),
    });

    const startRes = await fetch(`${base}/api/auth/oauth/start`, { method: "POST" });
    assert.equal(startRes.status, 200);
    const startJson = (await startRes.json()) as { authorizeUrl: string; state: string };
    assert.ok(startJson.authorizeUrl.includes("code_challenge="));
    assert.ok(startJson.state.length > 10);

    const badCallback = await fetch(`${base}/api/auth/oauth/callback?code=abc&state=invalid-state`);
    assert.equal(badCallback.status, 400);

    const disconnectRes = await fetch(`${base}/api/auth/oauth/disconnect`, { method: "POST" });
    assert.equal(disconnectRes.status, 200);
  } finally {
    await handle.close();
    sys.store.close();
  }
});
