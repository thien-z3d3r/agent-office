import type http from "node:http";
import { CreateTicketRequestSchema } from "@agent-office/protocol";
import type { OfficeOrchestrator } from "../../../application/orchestrator.ts";
import { readJsonBody, sendJson, type CorsContext } from "../http-utils.ts";

export async function handleTicketRoutes(args: {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  url: URL;
  orchestrator: OfficeOrchestrator;
  cors: CorsContext;
}): Promise<boolean> {
  const { req, res, url, orchestrator, cors } = args;

  if (req.method === "POST" && url.pathname === "/api/tickets") {
    const body = await readJsonBody(req);
    const parsed = CreateTicketRequestSchema.safeParse(body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const msg = issue
        ? `${issue.path.join(".") || "ticket"}: ${issue.message}`
        : "Invalid ticket payload";
      sendJson(req, res, 400, { error: msg }, cors);
      return true;
    }
    const { ticket } = await orchestrator.submitTicket(parsed.data);
    sendJson(req, res, 201, { ticket }, cors);
    return true;
  }

  if (req.method === "POST" && url.pathname.startsWith("/api/approvals/")) {
    const reqId = url.pathname.slice("/api/approvals/".length);
    const body = await readJsonBody(req);
    const approved = Boolean(body["approved"]);
    const note = body["note"] ? String(body["note"]) : undefined;
    const found = orchestrator.resolveApproval(reqId, approved, note);
    if (!found) {
      sendJson(
        req,
        res,
        404,
        { error: `Approval request "${reqId}" not found` },
        cors
      );
      return true;
    }
    sendJson(req, res, 200, { ok: true, reqId, approved }, cors);
    return true;
  }

  return false;
}
