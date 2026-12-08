import http from "node:http";
import path from "node:path";
import type { OfficeOrchestrator } from "../../application/orchestrator.ts";
import type {
  ModelDiscoveryPort,
  SecretStorePort,
} from "../../ports/index.ts";
import { createModelDiscoveryAdapter } from "../runtimes/model-discovery.ts";
import {
  HttpError,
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
import { tryServeStaticFile } from "./static-files.ts";
import { attachWebSocketHub } from "./ws-hub.ts";

export { HttpError, readJsonBody };

export interface OfficeServerHandle {
  server: http.Server;
  port: number;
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
  allowedOrigins?: readonly string[];
  modelDiscovery?: ModelDiscoveryPort;
}): Promise<OfficeServerHandle> {
  const { orchestrator, secrets, fixturesDir, staticDir } = args;
  const modelDiscovery =
    args.modelDiscovery ??
    createModelDiscoveryAdapter(secrets, orchestrator.getConfig().providers);
  const resolvedStaticDir = staticDir ? path.resolve(staticDir) : null;
  const host = args.host ?? orchestrator.getConfig().office.host ?? "127.0.0.1";
  const requestedPort =
    args.port ?? orchestrator.getConfig().office.port ?? 4173;
  const isLoopback = isLoopbackHostname(host);
  const allowedOrigins =
    args.allowedOrigins ??
    parseAllowedOrigins(process.env["OFFICE_ALLOWED_ORIGIN"]);
  const cors: CorsContext = { host, isLoopback, allowedOrigins };

  if (!isLoopback && !args.accessToken) {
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

      if (args.accessToken) {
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

      const url = new URL(
        req.url ?? "/",
        `http://${req.headers.host ?? "localhost"}`
      );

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

  const wsHub = attachWebSocketHub({
    server,
    orchestrator,
    host,
    isLoopback,
    accessToken: args.accessToken,
    allowedOrigins,
  });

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
    close: async () => {
      await wsHub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
