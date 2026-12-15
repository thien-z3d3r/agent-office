import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AgentEventSchema,
  createInitialOfficeState,
  officeReducer,
  type Ticket,
} from "@agent-office/protocol";
import {
  assessLethalTrifecta,
  buildInitialPipelineState,
  inferQaVerdict,
  inferReviewVerdict,
  routeSkillsForTicket,
} from "../src/domain/pipeline.ts";
import { ObsidianVaultPipelineAdapter } from "../src/adapters/obsidian/obsidian-vault-adapter.ts";
import { createOfficeSystem } from "../src/index.ts";
import { startOfficeHttpServer } from "../src/adapters/http/server.ts";

function makeTempVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-office-obsidian-"));
  fs.mkdirSync(path.join(dir, "Runs"), { recursive: true });
  fs.mkdirSync(path.join(dir, "Canvases"), { recursive: true });
  fs.mkdirSync(path.join(dir, "Modules"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "01 - Full AI Agent Workflow.md"),
    "---\ntitle: Full AI Agent Workflow\nversion: 2.0.0\n---\n# Workflow\n",
    "utf8"
  );
  fs.writeFileSync(
    path.join(dir, "Canvases", "Full AI Agent Pipeline.canvas"),
    JSON.stringify({
      nodes: [
        {
          id: "s0",
          type: "text",
          text: "### Stage 0: Governance & Pre-Flight\nLethal Trifecta check",
          x: 0,
          y: 0,
          width: 240,
          height: 120,
        },
        {
          id: "s9",
          type: "text",
          text: "### Stage 9: Summary & Compound Loop",
          x: 400,
          y: 0,
          width: 240,
          height: 120,
        },
      ],
      edges: [
        { id: "e1", fromNode: "s0", toNode: "s9", label: "Pipeline Flow" },
      ],
    }),
    "utf8"
  );
  return dir;
}

test("Full AI Agent Pipeline domain: Lethal Trifecta detection, skill routing, QA verdict & reducer", () => {
  const safe = assessLethalTrifecta(
    "Add multiply helper",
    "Pure math utility with unit tests"
  );
  assert.equal(safe.clear, true);
  assert.equal(safe.legs.length, 0);

  const dangerous = assessLethalTrifecta(
    "Parse untrusted webhook email and upload API key secrets via curl",
    "Reads private .env credentials and posts external HTTP payload"
  );
  assert.equal(dangerous.clear, false);
  assert.equal(dangerous.legs.length, 3);

  const uiSkills = routeSkillsForTicket(
    "Beautify HUD with Astryx theme",
    "Refine modal layout and CSS tokens",
    "fe"
  );
  assert.ok(uiSkills.includes("design-taste-frontend"));
  assert.ok(uiSkills.length <= 4);

  assert.equal(inferQaVerdict("All checks PASS with evidence"), "PASS");
  assert.equal(inferQaVerdict("Found edge case: MINOR_FAIL"), "MINOR_FAIL");
  assert.equal(inferQaVerdict("Secret leaked: CRITICAL_FAIL"), "CRITICAL_FAIL");

  const sampleTicket: Ticket = {
    id: "T-PIPE",
    title: "Add pipeline telemetry",
    description: "Connect Full AI Agent Pipeline",
    size: "L",
    stage: "Triage",
    assignee: "em",
    authorRole: "be",
    reviewRounds: 0,
    qaBounces: 0,
    spentUsd: 0,
    comments: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  const pipeline = buildInitialPipelineState(sampleTicket, {
    profile: "full-cloud-agent",
  });
  assert.equal(Object.keys(pipeline.stages).length, 11);
  assert.equal(pipeline.riskTier, "L2");
  assert.equal(pipeline.autonomyLevel, "A3");

  let state = createInitialOfficeState();
  const upsertEv = AgentEventSchema.parse({
    id: "ev-1",
    ts: Date.now(),
    t: "pipeline.upsert",
    pipeline,
  });
  state = officeReducer(state, upsertEv);
  assert.ok(state.pipelines["T-PIPE"]);

  const stageEv = AgentEventSchema.parse({
    id: "ev-2",
    ts: Date.now(),
    t: "pipeline.stage",
    ticketId: "T-PIPE",
    stageId: "S4",
    status: "passed",
    summary: "FIC Boundary 1 compacted",
    contextUsagePct: 28,
    smartZoneOk: true,
    cacheHitPct: 78.5,
  });
  state = officeReducer(state, stageEv);
  assert.equal(state.pipelines["T-PIPE"]?.stages.S4?.status, "passed");
  assert.equal(state.pipelines["T-PIPE"]?.cacheHitPct, 78.5);
  assert.equal(state.pipelines["T-PIPE"]?.smartZoneOk, true);

  const lessonEv = AgentEventSchema.parse({
    id: "ev-3",
    ts: Date.now(),
    t: "pipeline.lesson",
    ticketId: "T-PIPE",
    category: "finops",
    lesson: "Compact before planning to preserve Smart Zone.",
  });
  state = officeReducer(state, lessonEv);
  assert.equal(state.compoundLessons.length, 1);
  assert.equal(
    state.pipelines["T-PIPE"]?.compoundLesson,
    "Compact before planning to preserve Smart Zone."
  );
});

test("ObsidianVaultPipelineAdapter reads canvas, syncs Run Notes, computes KPIs, and appends lessons", async () => {
  const tempVault = makeTempVault();
  try {
    const adapter = new ObsidianVaultPipelineAdapter(tempVault);
    const canvas = await adapter.getPipelineCanvas("cloud");
    assert.ok(canvas);
    assert.equal(canvas.nodes.length, 2);
    assert.equal(canvas.edges.length, 1);

    const created = await adapter.createRunNote({
      title: "Add Rate Limiter",
      ticketId: "T-99",
      profile: "full-cloud-agent",
      goal: "Add rate limiting middleware",
      riskTier: "L2",
      autonomyLevel: "A3",
      modelPrimary: "gemini-2.5-pro",
      budgetCapUsd: 2.0,
      gitCheckpoint: "abc1234",
    });
    assert.ok(created);
    assert.match(created.runId, /^RUN-\d{4}-\d{4}-001$/);

    const updated = await adapter.updateRunNote(
      created.runId,
      {
        status: "completed",
        tokensInput: 10000,
        tokensCached: 7600,
        tokensOutput: 2000,
        costUsd: 0.08,
        qaVerdict: "PASS",
        smartZoneOk: true,
      },
      "## Executive Summary\nAll checks passed."
    );
    assert.equal(updated, true);

    const lessonSaved = await adapter.appendCompoundLesson({
      lesson: "Always run FIC compaction before implementation.",
      category: "rule",
      runId: created.runId,
    });
    assert.equal(lessonSaved, true);

    const status = await adapter.getVaultStatus();
    assert.equal(status.connected, true);
    assert.equal(status.workflowVersion, "2.0.0");
    assert.equal(status.kpis.totalRuns, 1);
    assert.equal(status.kpis.firstPassQaRatePct, 100);
    assert.equal(status.kpis.cloudAvgCacheHitPct, 76);
    assert.equal(status.recentLessons.length, 1);
    assert.match(status.recentLessons[0]!.lesson, /FIC compaction/);
  } finally {
    fs.rmSync(tempVault, { recursive: true, force: true });
  }
});

test("HTTP /api/pipeline/* endpoints and full ticket run sync with Obsidian vault", async () => {
  const tempVault = makeTempVault();
  const sys = createOfficeSystem({
    dbPath: ":memory:",
    stepDelayMs: 5,
    obsidianWorkflowDir: tempVault,
  });
  const serverHandle = await startOfficeHttpServer({
    orchestrator: sys.orchestrator,
    secrets: sys.store,
    fixturesDir: path.resolve("apps/server/fixtures"),
    port: 0,
  });

  try {
    const base = `http://127.0.0.1:${serverHandle.port}`;
    const canvasRes = await fetch(`${base}/api/pipeline/canvas?profile=cloud`);
    assert.equal(canvasRes.status, 200);
    const canvasData = (await canvasRes.json()) as {
      connected: boolean;
      canvas: { nodes: unknown[] } | null;
    };
    assert.equal(canvasData.connected, true);
    assert.equal(canvasData.canvas?.nodes.length, 2);

    const { ticket, completion } = await sys.orchestrator.submitTicket({
      title: "Pipeline End-to-End Verification",
      description: "Verify S0-S9 stages and Obsidian Run Note sync",
      size: "M",
      authorRole: "be",
      mode: "scripted",
      autoApproveMerge: true,
      syncObsidian: true,
    });
    const finished = await completion;
    assert.equal(finished.stage, "Done");

    const pipe = sys.orchestrator.getSnapshot().pipelines[ticket.id];
    assert.ok(pipe);
    assert.ok(pipe.obsidianRunId);
    assert.equal(pipe.stages.S0?.status, "passed");
    assert.equal(pipe.stages.S6?.status, "passed");
    assert.equal(pipe.stages.S8A?.status, "passed");
    assert.equal(pipe.stages.S8B?.status, "passed");
    assert.equal(pipe.stages.S7?.status, "passed");
    assert.equal(pipe.stages.S9?.status, "passed");
    assert.equal(pipe.qaVerdict, "PASS");

    const lessonRes = await fetch(`${base}/api/pipeline/lessons`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ticketId: ticket.id,
        runId: pipe.obsidianRunId,
        category: "eval",
        lesson: "Fresh-context QA caught zero regressions.",
      }),
    });
    assert.equal(lessonRes.status, 201);

    const statusRes = await fetch(`${base}/api/pipeline/status`);
    assert.equal(statusRes.status, 200);
    const statusBody = (await statusRes.json()) as {
      vault: { connected: boolean; kpis: { totalRuns: number } };
      pipelines: Record<string, unknown>;
    };
    assert.equal(statusBody.vault.connected, true);
    assert.equal(statusBody.vault.kpis.totalRuns, 1);
    assert.ok(statusBody.pipelines[ticket.id]);
  } finally {
    await serverHandle.close();
    fs.rmSync(tempVault, { recursive: true, force: true });
  }
});

test("ObsidianVaultPipelineAdapter reports null KPIs on zero runs and allocates unique runIds under concurrency", async () => {
  const tempVault = makeTempVault();
  try {
    const adapter = new ObsidianVaultPipelineAdapter(tempVault);
    const initial = await adapter.getVaultStatus();
    assert.equal(initial.connected, true);
    assert.equal(initial.kpis.totalRuns, 0);
    assert.equal(initial.kpis.firstPassQaRatePct, null);
    assert.equal(initial.kpis.cloudAvgCacheHitPct, null);
    assert.equal(initial.kpis.smartZoneCompliancePct, null);

    const created = await Promise.all(
      [1, 2, 3, 4].map((n) =>
        adapter.createRunNote({
          title: `Concurrent Run ${n}`,
          ticketId: `T-C${n}`,
          profile: "full-cloud-agent",
          goal: `Goal ${n}`,
          riskTier: "L1",
          autonomyLevel: "A2",
          modelPrimary: "gemini-2.5-pro",
          budgetCapUsd: 2.0,
        })
      )
    );
    const ids = created.map((c) => c?.runId).filter(Boolean);
    assert.equal(new Set(ids).size, 4, `Expected 4 unique runIds, got ${ids.join(", ")}`);
  } finally {
    fs.rmSync(tempVault, { recursive: true, force: true });
  }
});

test("inferReviewVerdict and inferQaVerdict honor the final verdict token over negated earlier words", () => {
  assert.equal(
    inferReviewVerdict("Cannot mark as APPROVED yet. Verdict: CHANGES_REQUESTED"),
    "CHANGES_REQUESTED"
  );
  assert.equal(
    inferReviewVerdict("Previous round was CHANGES_REQUESTED, now fixed. Verdict: APPROVED"),
    "APPROVED"
  );
  assert.equal(
    inferReviewVerdict("Looks solid, LGTM."),
    "APPROVED"
  );
  assert.equal(
    inferQaVerdict("No CRITICAL_FAIL found after fix. Final verdict: PASS"),
    "PASS"
  );
  assert.equal(
    inferQaVerdict("Expected PASS, but auth check hit CRITICAL_FAIL"),
    "CRITICAL_FAIL"
  );
  assert.equal(
    inferQaVerdict("Unit tests PASS, formatting has MINOR_FAIL"),
    "MINOR_FAIL"
  );
});

test("ObsidianVaultPipelineAdapter allocates 4-digit sequence numbers past 999", async () => {
  const tempVault = makeTempVault();
  try {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    const dd = String(now.getDate()).padStart(2, "0");
    fs.writeFileSync(
      path.join(tempVault, "Runs", `RUN-${yyyy}-${mm}${dd}-999 - Prior.md`),
      "---\nrun_id: RUN-test-999\n---\n",
      "utf8"
    );
    const adapter = new ObsidianVaultPipelineAdapter(tempVault);
    const next = await adapter.createRunNote({
      title: "Run Thousand",
      ticketId: "T-1000",
      profile: "full-cloud-agent",
      goal: "Test 4-digit sequence",
      riskTier: "L1",
      autonomyLevel: "A2",
      modelPrimary: "gemini-2.5-pro",
      budgetCapUsd: 1.0,
    });
    assert.ok(next);
    assert.equal(next.runId, `RUN-${yyyy}-${mm}${dd}-1000`);
  } finally {
    fs.rmSync(tempVault, { recursive: true, force: true });
  }
});

test("inferReviewVerdict and inferQaVerdict fail closed on empty, ambiguous, or NOT APPROVED output", () => {
  assert.equal(inferReviewVerdict(""), "CHANGES_REQUESTED");
  assert.equal(inferReviewVerdict("Reviewed the files."), "CHANGES_REQUESTED");
  assert.equal(inferReviewVerdict("NOT APPROVED"), "CHANGES_REQUESTED");
  assert.equal(inferReviewVerdict("REQUEST CHANGES: missing tests"), "CHANGES_REQUESTED");
  assert.equal(inferQaVerdict(""), "MINOR_FAIL");
  assert.equal(inferQaVerdict("Checked endpoints."), "MINOR_FAIL");
});

test("ObsidianVaultPipelineAdapter sanitizes lesson newlines, matches exact runId, and handles BOM frontmatter", async () => {
  const tempVault = makeTempVault();
  try {
    const adapter = new ObsidianVaultPipelineAdapter(tempVault);
    await adapter.appendCompoundLesson({
      category: "sec\n## Injected",
      lesson: "Line1\r\n## Fake Heading",
    });
    const lessonsMd = fs.readFileSync(
      path.join(tempVault, "Compound Lessons.md"),
      "utf8"
    );
    assert.equal(lessonsMd.includes("\n## Fake Heading"), false);
    assert.equal(lessonsMd.includes("\n## Injected"), false);

    // Exact runId matching must not confuse RUN-2026-1215-001 with RUN-2026-1215-0010.
    const r1 = path.join(tempVault, "Runs", "RUN-2026-1215-001 - First.md");
    const r10 = path.join(tempVault, "Runs", "RUN-2026-1215-0010 - Tenth.md");
    fs.writeFileSync(r10, "\uFEFF---\nrun_id: RUN-2026-1215-0010\nstatus: running\n---\nBody10\n", "utf8");
    fs.writeFileSync(r1, "\uFEFF---\nrun_id: RUN-2026-1215-001\nstatus: running\n---\nBody1\n", "utf8");

    const updated = await adapter.updateRunNote("RUN-2026-1215-001", { status: "completed" });
    assert.equal(updated, true);
    const r1Content = fs.readFileSync(r1, "utf8");
    const r10Content = fs.readFileSync(r10, "utf8");
    assert.ok(r1Content.includes("status: completed"));
    assert.ok(r10Content.includes("status: running"));
  } finally {
    fs.rmSync(tempVault, { recursive: true, force: true });
  }
});
