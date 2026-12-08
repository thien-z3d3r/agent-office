import type http from "node:http";
import type { OfficeOrchestrator } from "../../../application/orchestrator.ts";
import { readJsonBody, sendJson, type CorsContext } from "../http-utils.ts";

export async function handleObsidianRoutes(args: {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  url: URL;
  orchestrator: OfficeOrchestrator;
  cors: CorsContext;
}): Promise<boolean> {
  const { req, res, url, orchestrator, cors } = args;

  if (req.method === "GET" && url.pathname === "/api/pipeline/status") {
    const obsidian = orchestrator.getObsidianPort();
    const vaultStatus = obsidian
      ? await obsidian.getVaultStatus()
      : {
          connected: false,
          workflowDir: "",
          workflowVersion: "2.0.0",
          canvasCount: 0,
          moduleCount: 0,
          kpis: {
            totalRuns: 0,
            cloudRuns: 0,
            localRuns: 0,
            firstPassQaRatePct: null,
            cloudAvgCacheHitPct: null,
            localOffloadRatioPct: 0,
            smartZoneCompliancePct: null,
            totalCostUsd: 0,
          },
          recentRuns: [],
          recentLessons: [],
        };
    const snap = orchestrator.getSnapshot();
    sendJson(
      req,
      res,
      200,
      {
        vault: vaultStatus,
        pipelines: snap.pipelines,
        compoundLessons: snap.compoundLessons,
      },
      cors
    );
    return true;
  }

  if (req.method === "GET" && url.pathname === "/api/pipeline/canvas") {
    const obsidian = orchestrator.getObsidianPort();
    const profileParam =
      url.searchParams.get("profile") === "local" ? "local" : "cloud";
    const canvas = obsidian
      ? await obsidian.getPipelineCanvas(profileParam)
      : null;
    sendJson(
      req,
      res,
      200,
      {
        connected: Boolean(canvas),
        profile: profileParam,
        canvas,
      },
      cors
    );
    return true;
  }

  if (req.method === "POST" && url.pathname === "/api/pipeline/lessons") {
    const body = await readJsonBody(req);
    const lesson = String(body["lesson"] ?? "").trim();
    if (!lesson) {
      sendJson(req, res, 400, { error: "Lesson text is required" }, cors);
      return true;
    }
    const category = String(body["category"] ?? "rule").trim() || "rule";
    const ticketId =
      typeof body["ticketId"] === "string" && body["ticketId"].trim()
        ? body["ticketId"].trim()
        : undefined;
    const runId =
      typeof body["runId"] === "string" && body["runId"].trim()
        ? body["runId"].trim()
        : undefined;
    const result = await orchestrator.recordCompoundLesson({
      ticketId,
      runId,
      category,
      lesson,
    });
    sendJson(req, res, 201, result, cors);
    return true;
  }

  return false;
}
