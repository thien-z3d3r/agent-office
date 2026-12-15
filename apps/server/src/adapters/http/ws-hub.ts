import type http from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, WebSocket } from "ws";
import type { OfficeOrchestrator } from "../../application/orchestrator.ts";
import { isHostHeaderValid, isOriginAllowed, tokensEqual } from "./http-utils.ts";

const WS_MAX_PAYLOAD_BYTES = 64 * 1024;
const WS_MAX_BUFFERED_BYTES = 1_048_576;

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

function rejectUpgrade(socket: Duplex, status: 400 | 401 | 403 | 404, message: string): void {
  const statusText =
    status === 400
      ? "Bad Request"
      : status === 401
        ? "Unauthorized"
        : status === 403
          ? "Forbidden"
          : "Not Found";
  socket.write(
    `HTTP/1.1 ${status} ${statusText}\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${message}`
  );
  socket.destroy();
}

export interface WebSocketHubHandle {
  broadcast: (message: Record<string, unknown>) => void;
  getClientCount: () => number;
  close: () => Promise<void>;
}

export function attachWebSocketHub(args: {
  server: http.Server;
  orchestrator: OfficeOrchestrator;
  host: string;
  isLoopback: boolean;
  accessToken?: string;
  allowedOrigins?: readonly string[];
}): WebSocketHubHandle {
  const { server, orchestrator, host, isLoopback, accessToken, allowedOrigins } =
    args;
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: WS_MAX_PAYLOAD_BYTES,
  });

  const sendPayloadToAll = (payload: string) => {
    if (wss.clients.size === 0) return;
    for (const client of wss.clients) {
      if (
        client.readyState === WebSocket.OPEN &&
        client.bufferedAmount < WS_MAX_BUFFERED_BYTES
      ) {
        try {
          client.send(payload);
        } catch {
          // Ignore write errors on closing sockets.
        }
      }
    }
  };

  const unsubscribeBroadcast = orchestrator.subscribe((event) => {
    if (wss.clients.size === 0) return;
    sendPayloadToAll(JSON.stringify({ type: "event", event }));
  });

  const onUpgrade = (
    req: http.IncomingMessage,
    socket: Duplex,
    head: Buffer
  ) => {
    if (!isHostHeaderValid(req.headers.host, host, isLoopback)) {
      rejectUpgrade(socket, 400, "Invalid Host header");
      return;
    }

    let pathname = "/";
    try {
      const url = new URL(
        req.url ?? "/",
        `http://${req.headers.host ?? "localhost"}`
      );
      pathname = url.pathname;
    } catch {
      rejectUpgrade(socket, 400, "Invalid request URL");
      return;
    }

    if (pathname !== "/ws") {
      rejectUpgrade(socket, 404, "Not found");
      return;
    }

    if (!isWebSocketAuthorized(req, accessToken)) {
      rejectUpgrade(socket, 401, "Unauthorized");
      return;
    }

    if (!isOriginAllowed(req.headers.origin, host, isLoopback, allowedOrigins)) {
      rejectUpgrade(socket, 403, "Origin not allowed");
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  };

  server.on("upgrade", onUpgrade);

  wss.on("connection", (ws: WebSocket) => {
    try {
      ws.send(
        JSON.stringify({
          type: "snapshot",
          state: orchestrator.getSnapshot(),
          roles: orchestrator.getConfig().roles,
          limits: orchestrator.getConfig().limits,
        })
      );
    } catch {
      // Ignore send failure on immediate disconnect.
    }
  });

  return {
    broadcast: (message: Record<string, unknown>) => {
      sendPayloadToAll(JSON.stringify(message));
    },
    getClientCount: () => wss.clients.size,
    close: () =>
      new Promise<void>((resolve) => {
        server.off("upgrade", onUpgrade);
        unsubscribeBroadcast();
        for (const client of wss.clients) {
          client.terminate();
        }
        wss.close(() => resolve());
      }),
  };
}
