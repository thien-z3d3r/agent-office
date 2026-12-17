import type http from "node:http";
import {
  ALL_PROVIDER_IDS,
  ProviderIdSchema,
  RoleModelOverridesSchema,
  RoleRuntimeOverridesSchema,
  RuntimeKindSchema,
  type AgentRoleId,
  type ProviderId,
  type ProviderModelCatalog,
  type RuntimeKind,
} from "@agent-office/protocol";
import type { ModelSyncService } from "../../../application/model-sync-service.ts";
import type { OfficeOrchestrator } from "../../../application/orchestrator.ts";
import { resolveJcodeBinary } from "../../../config/load-config.ts";
import {
  detectPinnedModelDrift,
  mergeCuratedAndDiscoveredModels,
  validateModelString,
} from "../../../domain/model-catalog.ts";
import {
  MANAGED_SECRET_KEY_SET,
  PROVIDER_METADATA,
} from "../../../domain/providers.ts";
import type {
  ModelDiscoveryPort,
  SecretStorePort,
} from "../../../ports/index.ts";
import { probeJcodeAuthStatus } from "../../runtimes/jcode/index.ts";
import type { OAuthSsoManager } from "../../runtimes/oauth-sso.ts";
import {
  HttpError,
  isPlainObject,
  readJsonBody,
  sendJson,
  validateUpstreamBaseUrl,
  type CorsContext,
} from "../http-utils.ts";

function deriveOAuthRedirectUri(req: http.IncomingMessage): string {
  const protoHeader = req.headers["x-forwarded-proto"];
  const rawProto = Array.isArray(protoHeader)
    ? protoHeader[0]
    : protoHeader?.split(",")[0];
  const proto = rawProto?.trim() === "https" ? "https" : "http";
  const host = req.headers.host ?? "127.0.0.1:4173";
  return `${proto}://${host}/api/auth/oauth/callback`;
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function sendOAuthPopupHtml(
  res: http.ServerResponse,
  status: number,
  ok: boolean,
  message: string
): void {
  const safeMsg = escapeHtml(message);
  const payload = JSON.stringify({
    type: "agent-office:oauth-complete",
    ok,
    message,
  });
  const html = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Agent Office OAuth</title></head>
<body style="font-family:system-ui,sans-serif;padding:24px;background:#18181b;color:#f4f4f5">
  <h3>${ok ? "Signed in to Antigravity OAuth" : "OAuth Sign-In Failed"}</h3>
  <p>${safeMsg}</p>
  <script>
    try { if (window.opener) { window.opener.postMessage(${payload}, "*"); } } catch (e) {}
    ${ok ? "setTimeout(function(){ window.close(); }, 600);" : ""}
  </script>
</body>
</html>`;
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(html);
}

export async function handleProviderRoutes(args: {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  url: URL;
  orchestrator: OfficeOrchestrator;
  secrets: SecretStorePort;
  modelDiscovery: ModelDiscoveryPort;
  modelSync?: ModelSyncService;
  oauthSso?: OAuthSsoManager;
  cors: CorsContext;
}): Promise<boolean> {
  const {
    req,
    res,
    url,
    orchestrator,
    secrets,
    modelDiscovery,
    modelSync,
    oauthSso,
    cors,
  } = args;

  const buildProviderCatalog = async (
    provider: ProviderId,
    forceRefresh: boolean
  ): Promise<ProviderModelCatalog> => {
    if (modelSync) {
      return modelSync.syncProvider(provider, {
        forceRefresh,
        notify: forceRefresh,
      });
    }
    const snap = orchestrator.getSnapshot();
    const discovery = await modelDiscovery.discoverModels(provider, {
      forceRefresh,
    });
    const isCurrent = provider === snap.activeProvider;
    const models = mergeCuratedAndDiscoveredModels(
      provider,
      discovery.discoveredModels ?? discovery.discoveredIds
    );
    const activeModel = isCurrent ? snap.activeModel ?? null : null;
    const roleModels = isCurrent ? snap.roleModels : {};
    const deprecatedPinnedModels = detectPinnedModelDrift(
      models,
      activeModel,
      roleModels
    );
    return {
      provider,
      defaultModel: PROVIDER_METADATA[provider].defaultModel,
      activeModel,
      roleModels,
      source: discovery.source,
      models,
      discoveredAt: discovery.discoveredAt,
      syncStatus: discovery.syncStatus,
      syncError: discovery.syncError ?? null,
      deprecatedPinnedModels:
        deprecatedPinnedModels.length > 0 ? deprecatedPinnedModels : undefined,
    };
  };

  if (req.method === "GET" && url.pathname === "/api/auth/oauth/status" && oauthSso) {
    const redirectUri = deriveOAuthRedirectUri(req);
    sendJson(req, res, 200, oauthSso.getStatus(redirectUri), cors);
    return true;
  }

  if (req.method === "POST" && url.pathname === "/api/auth/oauth/start" && oauthSso) {
    const redirectUri = deriveOAuthRedirectUri(req);
    const started = oauthSso.startAuthorization(redirectUri);
    sendJson(req, res, 200, started, cors);
    return true;
  }

  if (req.method === "GET" && url.pathname === "/api/auth/oauth/callback" && oauthSso) {
    const errorParam = url.searchParams.get("error");
    if (errorParam) {
      sendOAuthPopupHtml(res, 400, false, `Provider returned error: ${errorParam}`);
      return true;
    }
    const code = url.searchParams.get("code")?.trim() ?? "";
    const state = url.searchParams.get("state")?.trim() ?? "";
    if (!code || !state) {
      sendOAuthPopupHtml(res, 400, false, "Missing OAuth code or state parameter.");
      return true;
    }
    try {
      await oauthSso.handleCallback(code, state);
      if (modelSync) {
        await modelSync.onSecretUpdated("ANTIGRAVITY_OAUTH_TOKEN");
      } else {
        modelDiscovery.clearCache("antigravity_oauth");
      }
      sendOAuthPopupHtml(
        res,
        200,
        true,
        "Authentication complete. You can close this window."
      );
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      sendOAuthPopupHtml(
        res,
        status,
        false,
        err instanceof Error ? err.message : String(err)
      );
    }
    return true;
  }

  if (req.method === "POST" && url.pathname === "/api/auth/oauth/disconnect" && oauthSso) {
    oauthSso.disconnect();
    if (modelSync) {
      await modelSync.onSecretUpdated("ANTIGRAVITY_OAUTH_TOKEN");
    } else {
      modelDiscovery.clearCache("antigravity_oauth");
    }
    const redirectUri = deriveOAuthRedirectUri(req);
    sendJson(
      req,
      res,
      200,
      {
        ok: true,
        status: oauthSso.getStatus(redirectUri),
        configuredKeys: secrets.listConfiguredKeys(),
      },
      cors
    );
    return true;
  }

  if (req.method === "GET" && url.pathname === "/api/settings") {
    const snap = orchestrator.getSnapshot();
    const providersCfg = orchestrator.getConfig().providers;
    const configuredBinary =
      providersCfg.antigravity?.binary ?? providersCfg.openai_oauth?.binary;
    const jcodeAuth = await probeJcodeAuthStatus(
      resolveJcodeBinary(configuredBinary)
    );
    sendJson(
      req,
      res,
      200,
      {
        activeProvider: snap.activeProvider,
        activeRuntime: snap.activeRuntime,
        activeModel: snap.activeModel ?? null,
        roleModels: snap.roleModels,
        roleRuntimes: snap.roleRuntimes,
        configuredKeys: secrets.listConfiguredKeys(),
        jcodeAuth,
        providers: providersCfg,
      },
      cors
    );
    return true;
  }

  if (req.method === "GET" && url.pathname === "/api/models") {
    const forceRefresh = url.searchParams.get("refresh") === "1";
    const snap = orchestrator.getSnapshot();
    const catalogs = await Promise.all(
      ALL_PROVIDER_IDS.map((providerId) =>
        buildProviderCatalog(providerId, forceRefresh)
      )
    );
    const providers = {} as Record<ProviderId, ProviderModelCatalog>;
    for (const cat of catalogs) {
      providers[cat.provider] = cat;
    }
    sendJson(
      req,
      res,
      200,
      {
        activeProvider: snap.activeProvider,
        activeRuntime: snap.activeRuntime,
        activeModel: snap.activeModel ?? null,
        roleModels: snap.roleModels,
        roleRuntimes: snap.roleRuntimes,
        providers,
      },
      cors
    );
    return true;
  }

  const providerModelsMatch = url.pathname.match(
    /^\/api\/providers\/([^/]+)\/models$/
  );
  if (req.method === "GET" && providerModelsMatch) {
    let rawProvider = "";
    try {
      rawProvider = decodeURIComponent(providerModelsMatch[1] ?? "");
    } catch {
      sendJson(req, res, 400, { error: "Invalid provider id" }, cors);
      return true;
    }
    const parsedProvider = ProviderIdSchema.safeParse(rawProvider);
    if (!parsedProvider.success) {
      sendJson(req, res, 400, { error: "Invalid provider id" }, cors);
      return true;
    }
    const forceRefresh = url.searchParams.get("refresh") === "1";
    const snap = orchestrator.getSnapshot();
    const catalog = await buildProviderCatalog(
      parsedProvider.data,
      forceRefresh
    );
    sendJson(
      req,
      res,
      200,
      {
        ...catalog,
        activeProvider: snap.activeProvider,
        activeRuntime: snap.activeRuntime,
      },
      cors
    );
    return true;
  }

  const providerSyncMatch = url.pathname.match(
    /^\/api\/providers\/([^/]+)\/models\/sync$/
  );
  if (req.method === "POST" && providerSyncMatch) {
    let rawProvider = "";
    try {
      rawProvider = decodeURIComponent(providerSyncMatch[1] ?? "");
    } catch {
      sendJson(req, res, 400, { error: "Invalid provider id" }, cors);
      return true;
    }
    const parsedProvider = ProviderIdSchema.safeParse(rawProvider);
    if (!parsedProvider.success) {
      sendJson(req, res, 400, { error: "Invalid provider id" }, cors);
      return true;
    }
    const snap = orchestrator.getSnapshot();
    const catalog = await buildProviderCatalog(parsedProvider.data, true);
    sendJson(
      req,
      res,
      200,
      {
        ...catalog,
        activeProvider: snap.activeProvider,
        activeRuntime: snap.activeRuntime,
      },
      cors
    );
    return true;
  }

  if (req.method === "POST" && url.pathname === "/api/settings/secrets") {
    const body = await readJsonBody(req);
    const keyName = String(body["keyName"] ?? "");
    if (!MANAGED_SECRET_KEY_SET.has(keyName)) {
      sendJson(
        req,
        res,
        400,
        { error: `Unsupported secret key "${keyName}"` },
        cors
      );
      return true;
    }
    if (typeof body["value"] !== "string") {
      sendJson(
        req,
        res,
        400,
        { error: "Secret value must be a string" },
        cors
      );
      return true;
    }
    let secretValue = body["value"];
    if (keyName === "ANTHROPIC_BASE_URL") {
      const trimmed = secretValue.trim();
      secretValue = trimmed.length > 0 ? validateUpstreamBaseUrl(trimmed) : "";
    }
    secrets.setSecret(keyName, secretValue);
    if (modelSync) {
      await modelSync.onSecretUpdated(keyName);
    } else {
      modelDiscovery.clearCache();
    }
    sendJson(
      req,
      res,
      200,
      {
        ok: true,
        configuredKeys: secrets.listConfiguredKeys(),
      },
      cors
    );
    return true;
  }

  if (req.method === "POST" && url.pathname === "/api/provider") {
    const body = await readJsonBody(req);
    const parsedProvider = ProviderIdSchema.safeParse(body["provider"]);
    if (!parsedProvider.success) {
      sendJson(req, res, 400, { error: "Invalid provider id" }, cors);
      return true;
    }
    let runtime: RuntimeKind | undefined;
    if (body["runtime"] !== undefined && body["runtime"] !== null) {
      const parsedRuntime = RuntimeKindSchema.safeParse(body["runtime"]);
      if (!parsedRuntime.success) {
        sendJson(req, res, 400, { error: "Invalid runtime kind" }, cors);
        return true;
      }
      runtime = parsedRuntime.data;
    }
    let model: string | null | undefined;
    if (body["model"] !== undefined) {
      const modelCheck = validateModelString(body["model"]);
      if (!modelCheck.ok) {
        sendJson(req, res, 400, { error: modelCheck.error }, cors);
        return true;
      }
      model = modelCheck.value;
    }
    let roleModels: Partial<Record<AgentRoleId, string | null>> | undefined;
    if (body["roleModels"] !== undefined) {
      if (!isPlainObject(body["roleModels"])) {
        sendJson(req, res, 400, { error: "Invalid roleModels map" }, cors);
        return true;
      }
      const parsedRoles = RoleModelOverridesSchema.safeParse(body["roleModels"]);
      if (!parsedRoles.success) {
        sendJson(req, res, 400, { error: "Invalid roleModels map" }, cors);
        return true;
      }
      roleModels = parsedRoles.data;
    }
    let roleRuntimes:
      | Partial<Record<AgentRoleId, RuntimeKind | null>>
      | undefined;
    if (body["roleRuntimes"] !== undefined) {
      if (!isPlainObject(body["roleRuntimes"])) {
        sendJson(req, res, 400, { error: "Invalid roleRuntimes map" }, cors);
        return true;
      }
      const parsedRuntimes = RoleRuntimeOverridesSchema.safeParse(
        body["roleRuntimes"]
      );
      if (!parsedRuntimes.success) {
        sendJson(req, res, 400, { error: "Invalid roleRuntimes map" }, cors);
        return true;
      }
      roleRuntimes = parsedRuntimes.data;
    }
    try {
      const event = orchestrator.setActiveProvider(
        parsedProvider.data,
        runtime,
        model,
        roleModels,
        roleRuntimes
      );
      sendJson(req, res, 200, { ok: true, event }, cors);
    } catch (err) {
      throw new HttpError(
        400,
        err instanceof Error ? err.message : String(err)
      );
    }
    return true;
  }

  if (
    (req.method === "POST" || req.method === "PATCH") &&
    (url.pathname === "/api/provider/models" ||
      (req.method === "POST" && url.pathname === "/api/models"))
  ) {
    const body = await readJsonBody(req);
    let model: string | null | undefined;
    if (body["model"] !== undefined) {
      const modelCheck = validateModelString(body["model"]);
      if (!modelCheck.ok) {
        sendJson(req, res, 400, { error: modelCheck.error }, cors);
        return true;
      }
      model = modelCheck.value;
    }

    let roleModels: Partial<Record<AgentRoleId, string | null>> | undefined;
    if (body["roleModels"] !== undefined) {
      if (!isPlainObject(body["roleModels"])) {
        sendJson(
          req,
          res,
          400,
          { error: "Invalid roleModels override map" },
          cors
        );
        return true;
      }
      const parsedRoles = RoleModelOverridesSchema.safeParse(body["roleModels"]);
      if (!parsedRoles.success) {
        sendJson(
          req,
          res,
          400,
          { error: "Invalid roleModels override map" },
          cors
        );
        return true;
      }
      roleModels = parsedRoles.data;
    }

    let roleRuntimes:
      | Partial<Record<AgentRoleId, RuntimeKind | null>>
      | undefined;
    if (body["roleRuntimes"] !== undefined) {
      if (!isPlainObject(body["roleRuntimes"])) {
        sendJson(
          req,
          res,
          400,
          { error: "Invalid roleRuntimes override map" },
          cors
        );
        return true;
      }
      const parsedRuntimes = RoleRuntimeOverridesSchema.safeParse(
        body["roleRuntimes"]
      );
      if (!parsedRuntimes.success) {
        sendJson(
          req,
          res,
          400,
          { error: "Invalid roleRuntimes override map" },
          cors
        );
        return true;
      }
      roleRuntimes = parsedRuntimes.data;
    }

    let resetRoles: boolean | undefined;
    if (body["resetRoles"] !== undefined) {
      if (typeof body["resetRoles"] !== "boolean") {
        sendJson(req, res, 400, { error: "resetRoles must be a boolean" }, cors);
        return true;
      }
      resetRoles = body["resetRoles"];
    }

    try {
      const event = orchestrator.setModelConfig({
        model,
        roleModels,
        roleRuntimes,
        resetRoles,
      });
      const snap = orchestrator.getSnapshot();
      sendJson(
        req,
        res,
        200,
        {
          ok: true,
          activeProvider: snap.activeProvider,
          activeRuntime: snap.activeRuntime,
          activeModel: snap.activeModel ?? null,
          roleModels: snap.roleModels,
          roleRuntimes: snap.roleRuntimes,
          event,
        },
        cors
      );
    } catch (err) {
      throw new HttpError(
        400,
        err instanceof Error ? err.message : String(err)
      );
    }
    return true;
  }

  return false;
}
