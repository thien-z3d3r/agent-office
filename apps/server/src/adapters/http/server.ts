import http from "node:http";
import path from "node:path";
import { ModelSyncService } from "../../application/model-sync-service.ts";
import type { OfficeOrchestrator } from "../../application/orchestrator.ts";
import { resolveJcodeBinary } from "../../config/load-config.ts";
import type {
  ModelCatalogCachePort,
  ModelDiscoveryPort,
  ModelMetadataPort,
  OAuthWatcherPort,
  SecretStorePort,
} from "../../ports/index.ts";
import { probeJcodeAuthStatus } from "../runtimes/jcode/index.ts";
import { createModelDiscoveryAdapter } from "../runtimes/model-discovery.ts";
import { createOAuthSsoManager } from "../runtimes/oauth-sso.ts";
import {
  HttpError,
  isHostHeaderValid,
  isLoopbackHostname,
  parseAllowedOrigins,
  readJsonBody,
  sendJson,
  tokensEqual,
  type CorsContext,
} from "./http-utils.ts";
import { handleObsidianRoutes } from "./routes/obsidian.ts";
import { handleProviderRoutes } from "./routes/providers.ts";
import { handleSystemRoutes } from "./routes/system.ts";
import { handleTicketRoutes } from "./routes/tickets.ts";
import { handleWorkspaceRoutes } from "./routes/workspace.ts";
import { tryServeStaticFile } from "./static-files.ts";
import { attachWebSocketHub, type WebSocketHubHandle } from "./ws-hub.ts";

export { HttpError, readJsonBody };

export interface OfficeServerHandle {
  server: http.Server;
  port: number;
  modelSync: ModelSyncService;
  close: () => Promise<void>;
}

export async function startOfficeHttpServer(args: {
  orchestrator: OfficeOrchestrator;
  secrets: SecretStorePort;
  fixturesDir: string;
  staticDir?: string;
  host?: string;
  port?: number;
  accessToken?: string;
  allowUnauthenticatedRemote?: boolean;
  allowedOrigins?: readonly string[];
  modelDiscovery?: ModelDiscoveryPort;
  metadataRegistry?: ModelMetadataPort;
  catalogCache?: ModelCatalogCachePort;
  authWatcher?: OAuthWatcherPort;
  modelSync?: ModelSyncService;
  enableInitialModelSync?: boolean;
}): Promise<OfficeServerHandle> {
  const { orchestrator, secrets, fixturesDir, staticDir } = args;
  const modelDiscovery =
    args.modelDiscovery ??
    createModelDiscoveryAdapter(secrets, orchestrator.getConfig().providers);
  const oauthSso = createOAuthSsoManager(secrets);
  let wsHub: WebSocketHubHandle | null = null;
  const configuredJcodeBin =
    orchestrator.getConfig().providers.antigravity?.binary ??
    orchestrator.getConfig().providers.openai_oauth?.binary;

  const modelSync =
    args.modelSync ??
    new ModelSyncService({
      modelDiscovery,
      metadataRegistry: args.metadataRegistry,
      catalogCache: args.catalogCache,
      secrets,
      authProbe: (opts) =>
        probeJcodeAuthStatus(resolveJcodeBinary(configuredJcodeBin), opts),
      authWatcher: args.authWatcher,
      getSnapshot: () => orchestrator.getSnapshot(),
      getActiveClientCount: () => wsHub?.getClientCount() ?? 0,
      onCatalogUpdated: (catalog) => {
        wsHub?.broadcast({ type: "models.updated", catalog });
      },
      onAuthUpdated: (jcodeAuth) => {
        wsHub?.broadcast({ type: "auth.updated", jcodeAuth });
      },
    });
  const resolvedStaticDir = staticDir ? path.resolve(staticDir) : null;
  const host = args.host ?? orchestrator.getConfig().office.host ?? "127.0.0.1";
  const requestedPort =
    args.port ?? orchestrator.getConfig().office.port ?? 4173;
  const isLoopback = isLoopbackHostname(host);
  const allowedOrigins =
    args.allowedOrigins ??
    parseAllowedOrigins(process.env["OFFICE_ALLOWED_ORIGIN"]);
  const allowUnauthenticatedRemote =
    args.allowUnauthenticatedRemote ??
    process.env["OFFICE_ALLOW_UNAUTHENTICATED_REMOTE"] === "1";
  const cors: CorsContext = { host, isLoopback, allowedOrigins };

  if (!isLoopback && !args.accessToken && !allowUnauthenticatedRemote) {
    throw new Error(
      `Binding to non-loopback host "${host}" requires OFFICE_ACCESS_TOKEN to be set`
    );
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === "OPTIONS") {
        sendJson(req, res, 204, {}, cors);
        return;
      }

      if (!isHostHeaderValid(req.headers.host, host, isLoopback)) {
        sendJson(req, res, 400, { error: "Invalid Host header" }, cors);
        return;
      }

      let url: URL;
      try {
        url = new URL(
          req.url ?? "/",
          `http://${req.headers.host ?? "localhost"}`
        );
      } catch {
        sendJson(req, res, 400, { error: "Invalid request URL or Host header" }, cors);
        return;
      }

      if (
        args.accessToken &&
        url.pathname.startsWith("/api/") &&
        url.pathname !== "/api/health" &&
        url.pathname !== "/api/auth/oauth/callback"
      ) {
        const auth = req.headers["authorization"];
        if (!tokensEqual(auth, `Bearer ${args.accessToken}`)) {
          sendJson(
            req,
            res,
            401,
            { error: "Unauthorized: valid Bearer token required" },
            cors
          );
          return;
        }
      }

      if (
        await handleSystemRoutes({
          req,
          res,
          url,
          orchestrator,
          fixturesDir,
          cors,
        })
      ) {
        return;
      }
      if (
        await handleProviderRoutes({
          req,
          res,
          url,
          orchestrator,
          secrets,
          modelDiscovery,
          modelSync,
          oauthSso,
          cors,
        })
      ) {
        return;
      }
      if (
        await handleWorkspaceRoutes({
          req,
          res,
          url,
          workspace: orchestrator.getWorkspace(),
          isLoopback,
          hasAccessToken: Boolean(args.accessToken),
          cors,
        })
      ) {
        return;
      }
      if (
        await handleObsidianRoutes({
          req,
          res,
          url,
          orchestrator,
          cors,
        })
      ) {
        return;
      }
      if (
        await handleTicketRoutes({
          req,
          res,
          url,
          orchestrator,
          cors,
        })
      ) {
        return;
      }

      if (
        (req.method === "GET" || req.method === "HEAD") &&
        resolvedStaticDir
      ) {
        const served = await tryServeStaticFile(
          req,
          res,
          resolvedStaticDir,
          url.pathname
        );
        if (served) return;
      }

      sendJson(req, res, 404, { error: "Not found" }, cors);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      sendJson(
        req,
        res,
        status,
        { error: err instanceof Error ? err.message : String(err) },
        cors
      );
    }
  });

  wsHub = attachWebSocketHub({
    server,
    orchestrator,
    host,
    isLoopback,
    accessToken: args.accessToken,
    allowedOrigins,
  });

  if (args.enableInitialModelSync) {
    void args.metadataRegistry
      ?.refresh(false)
      .then(() => modelSync.syncAll({ forceRefresh: false, notify: true }))
      .catch(() => {
        // Initial boot sync falls back to warm-started cache or curated catalog.
      });
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(requestedPort, host, () => resolve());
  });

  const addr = server.address();
  const actualPort =
    typeof addr === "object" && addr ? addr.port : requestedPort;

  return {
    server,
    port: actualPort,
    modelSync,
    close: async () => {
      if (!args.modelSync) {
        modelSync.dispose();
      }
      await wsHub?.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
