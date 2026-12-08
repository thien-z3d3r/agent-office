import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import type { OfficeOrchestrator } from "../../../application/orchestrator.ts";
import { loadJsonlFixture } from "../../runtimes/scripted-runtime.ts";
import { sendJson, type CorsContext } from "../http-utils.ts";

export async function handleSystemRoutes(args: {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  url: URL;
  orchestrator: OfficeOrchestrator;
  fixturesDir: string;
  cors: CorsContext;
}): Promise<boolean> {
  const { req, res, url, orchestrator, fixturesDir, cors } = args;

  if (req.method === "GET" && url.pathname === "/api/health") {
    sendJson(
      req,
      res,
      200,
      {
        ok: true,
        office: orchestrator.getConfig().office.name,
      },
      cors
    );
    return true;
  }

  if (req.method === "GET" && url.pathname === "/api/state") {
    sendJson(
      req,
      res,
      200,
      {
        state: orchestrator.getSnapshot(),
        roles: orchestrator.getConfig().roles,
        limits: orchestrator.getConfig().limits,
      },
      cors
    );
    return true;
  }

  if (req.method === "POST" && url.pathname === "/api/standup") {
    const event = orchestrator.triggerStandup();
    sendJson(req, res, 200, { ok: true, event }, cors);
    return true;
  }

  if (req.method === "POST" && url.pathname.startsWith("/api/fixtures/")) {
    const name = url.pathname
      .slice("/api/fixtures/".length)
      .replace(/[^a-zA-Z0-9_-]/g, "");
    const filePath = path.join(fixturesDir, `${name}.jsonl`);
    if (!fs.existsSync(filePath)) {
      sendJson(req, res, 404, { error: `Fixture "${name}" not found` }, cors);
      return true;
    }
    const events = loadJsonlFixture(filePath);
    const touchedTickets = new Set<string>();
    const stamped = events.map((ev) => {
      if (ev.t === "ticket.upsert") touchedTickets.add(ev.ticket.id);
      return {
        ...ev,
        id: `${ev.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        ts: Date.now(),
      };
    });
    orchestrator.emitBatch(stamped);
    for (const ticketId of touchedTickets) {
      orchestrator.syncTaskTableForTicket(ticketId);
    }
    sendJson(req, res, 200, { ok: true, replayed: events.length }, cors);
    return true;
  }

  return false;
}
