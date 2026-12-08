import type http from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import type { OfficeOrchestrator } from "../../application/orchestrator.ts";
import { isOriginAllowed, tokensEqual } from "./http-utils.ts";

function isWebSocketAuthorized(
  req: http.IncomingMessage,
  accessToken: string | undefined
): boolean {
  if (!accessToken) return true;
  if (tokensEqual(req.headers["authorization"], `Bearer ${accessToken}`)) {
    return true;
  }
  try {
    const url = new URL(
      req.url ?? "/ws",
      `http://${req.headers.host ?? "localhost"}`
    );
    if (tokensEqual(url.searchParams.get("token") ?? undefined, accessToken)) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export function attachWebSocketHub(args: {
  server: http.Server;
  orchestrator: OfficeOrchestrator;
  host: string;
  isLoopback: boolean;
  accessToken?: string;
  allowedOrigins?: readonly string[];
}): { close: () => Promise<void> } {
  const { server, orchestrator, host, isLoopback, accessToken, allowedOrigins } =
    args;
  const wss = new WebSocketServer({ server, path: "/ws" });

  const unsubscribeBroadcast = orchestrator.subscribe((event) => {
    if (wss.clients.size === 0) return;
    const payload = JSON.stringify({ type: "event", event });
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  });

  wss.on("connection", (ws: WebSocket, req) => {
    if (!isWebSocketAuthorized(req, accessToken)) {
      ws.close(1008, "Unauthorized");
      return;
    }

    if (!isOriginAllowed(req.headers.origin, host, isLoopback, allowedOrigins)) {
      ws.close(1008, "Origin not allowed");
      return;
    }

    ws.send(
      JSON.stringify({
        type: "snapshot",
        state: orchestrator.getSnapshot(),
        roles: orchestrator.getConfig().roles,
        limits: orchestrator.getConfig().limits,
      })
    );
  });

  return {
    close: () =>
      new Promise<void>((resolve) => {
        unsubscribeBroadcast();
        for (const client of wss.clients) {
          client.terminate();
        }
        wss.close(() => resolve());
      }),
  };
}
