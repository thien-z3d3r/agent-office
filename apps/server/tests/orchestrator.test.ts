import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import type {
  AgentEvent,
  ProviderId,
  RuntimeKind,
  Ticket,
} from "@agent-office/protocol";
import { SQLiteOfficeStore } from "../src/adapters/sqlite/sqlite-store.ts";
import { JcodeRuntimeAdapter } from "../src/adapters/runtimes/jcode/index.ts";
import { createOfficeSystem, loadOfficeConfig } from "../src/index.ts";
import { OfficeOrchestrator } from "../src/application/orchestrator.ts";
import {
  runRoleStage,
  type StageRunnerContext,
} from "../src/application/stage-runner/index.ts";
import {
  buildSyncedTaskTableRows,
  buildUpdatedTaskRow,
} from "../src/application/task-table.ts";
import { DEFAULT_WORKFLOW_LIMITS } from "../src/domain/ticket-machine.ts";
import type { AgentRuntimePort, WorkspacePort } from "../src/ports/index.ts";

const rootDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../.."
);

const sampleTicket: Ticket = {
  id: "T-77",
  title: "Create hello.txt with 42",
  description: "Write 42 into hello.txt",
  size: "S",
  stage: "InProgress",
  assignee: "be",
  authorRole: "be",
  reviewRounds: 0,
  qaBounces: 0,
  spentUsd: 0,
  comments: [],
  createdAt: 1000,
  updatedAt: 1000,
};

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

test("stage-runner preserves startedAt < endedAt and coalesces agent.text deltas while preserving causal order", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ao-stage-runner-"));
  const dbPath = path.join(tmpDir, "stage.sqlite3");
  const store = new SQLiteOfficeStore(dbPath, "stage-test-key");
  const config = loadOfficeConfig(path.join(rootDir, "office.config.yaml"));
  const emitted: AgentEvent[] = [];

  const ctx: StageRunnerContext = {
    config,
    store,
    workspace: {
      ensureWorktree: async () => ({
        worktreePath: tmpDir,
        branch: "agent/T-STAGE",
      }),
      getDiff: async () => "",
      mergeBranchToMain: async () => "",
      runShellCommand: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
    },
    runtimes: new Map([
      [
        "scripted",
        {
          kind: "scripted",
          async *run(req) {
            await new Promise((r) => setTimeout(r, 15));
            for (let i = 0; i < 10; i++) {
              yield {
                id: `txt-${i}`,
                ts: Date.now(),
                t: "agent.text",
                agentId: req.role.id,
                runId: req.runId,
                ticketId: req.ticket.id,
                delta: `chunk-${i} `,
              };
            }
            yield {
              id: "tool-1",
              ts: Date.now(),
              t: "tool.start",
              agentId: req.role.id,
              runId: req.runId,
              ticketId: req.ticket.id,
              callId: "call-1",
              tool: "read",
              summary: "file.ts",
            };
            yield {
              id: "txt-after",
              ts: Date.now(),
              t: "agent.text",
              agentId: req.role.id,
              runId: req.runId,
              ticketId: req.ticket.id,
              delta: "final summary",
            };
          },
        },
      ],
    ]),
    getSnapshot: () => ({
      activeProvider: "kimi_code",
      activeRuntime: "scripted",
      activeModel: null,
      roleModels: {},
      roleRuntimes: {},
      agents: {} as StageRunnerContext["getSnapshot"] extends () => infer S
        ? S extends { agents: infer A }
          ? A
          : never
        : never,
      tickets: {},
      taskTable: {},
      pipelines: {},
      compoundLessons: [],
      approvals: {},
      lastStandup: null,
      totalCostUsd: 0,
      eventCount: 0,
    }),
    emit: (ev) => emitted.push(ev),
    getRole: (id) => config.roles.find((r) => r.id === id)!,
    getWorkflowLimits: () => DEFAULT_WORKFLOW_LIMITS,
    updateTaskRow: () => {},
    requestApproval: async () => true,
  };

  try {
    await runRoleStage(ctx, {
      ticket: { ...sampleTicket, id: "T-STAGE" },
      roleId: "be",
      prompt: "Coalesce test",
      mode: "scripted",
    });

    const textEvents = emitted.filter((e) => e.t === "agent.text");
    assert.equal(textEvents.length, 2);
    assert.ok(
      textEvents[0]!.t === "agent.text" &&
        textEvents[0]!.delta.includes("chunk-0 chunk-1")
    );
    assert.ok(
      textEvents[1]!.t === "agent.text" &&
        textEvents[1]!.delta === "final summary"
    );

    const toolStartIdx = emitted.findIndex((e) => e.t === "tool.start");
    const firstTextIdx = emitted.findIndex((e) => e.t === "agent.text");
    assert.ok(firstTextIdx >= 0 && firstTextIdx < toolStartIdx);
    store.close();

    const rawDb = new DatabaseSync(dbPath);
    try {
      const row = rawDb
        .prepare(
          "SELECT started_at, ended_at, status FROM stage_runs WHERE ticket_id = ?"
        )
        .get("T-STAGE") as {
        started_at: number;
        ended_at: number;
        status: string;
      };
      assert.equal(row.status, "completed");
      assert.ok(
        row.started_at < row.ended_at,
        `Expected started_at (${row.started_at}) < ended_at (${row.ended_at})`
      );
    } finally {
      rawDb.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Single-provider L-ticket executes all spawned role sub-agents on one provider with zero second-provider calls", async () => {
  const store = new SQLiteOfficeStore(":memory:");
  store.setSecret("KIMI_API_KEY", "sk-kimi-only");
  const config = {
    ...loadOfficeConfig(path.join(rootDir, "office.config.yaml")),
    activeProvider: "kimi_code" as const,
    activeRuntime: "ai-sdk" as const,
    activeModel: "kimi-custom-model",
  };

  const seenInvocations: Array<{
    role: string;
    provider: ProviderId;
    model?: string;
  }> = [];

  const mockAiSdk: AgentRuntimePort = {
    kind: "ai-sdk",
    async *run(req) {
      seenInvocations.push({
        role: req.role.id,
        provider: req.provider,
        model: req.model,
      });
      if (req.role.id === "reviewer" || req.role.id === "qa") {
        yield {
          id: crypto.randomUUID(),
          ts: Date.now(),
          t: "agent.text",
          agentId: req.role.id,
          runId: req.runId,
          ticketId: req.ticket.id,
          delta: req.role.id === "reviewer" ? "Verdict: APPROVED\n" : "Verdict: PASS\n",
        };
      }
      yield {
        id: crypto.randomUUID(),
        ts: Date.now(),
        t: "agent.status",
        agentId: req.role.id,
        runId: req.runId,
        ticketId: req.ticket.id,
        status: "done",
        detail: "Completed",
        targetZone: req.role.zone,
      };
    },
  };

  const orch = new OfficeOrchestrator({
    config,
    store,
    workspace: createMemoryWorkspace("/tmp/wt-single"),
    runtimes: new Map([["ai-sdk", mockAiSdk]]),
  });

  const { ticket, completion } = await orch.submitTicket({
    title: "Build single-provider L feature",
    description: "End-to-end single-provider L ticket",
    size: "L",
    authorRole: "be",
    mode: "live",
    autoApproveMerge: true,
  });

  const finalTicket = await completion;
  assert.equal(finalTicket.stage, "Done");
  assert.deepEqual(
    seenInvocations.map((i) => i.role),
    ["em", "pm", "tl", "be", "reviewer", "qa", "devops"]
  );
  for (const call of seenInvocations) {
    assert.equal(call.provider, "kimi_code");
    assert.equal(call.model, "kimi-custom-model");
  }

  const rows = Object.values(orch.getSnapshot().taskTable).filter(
    (r) => r.ticketId === ticket.id
  );
  assert.equal(rows.length, 7);
  for (const row of rows) {
    assert.equal(row.provider, "kimi_code");
    assert.equal(row.subAgentId, `sub-kimi_code-${row.role}-${row.order}`);
    assert.equal(row.status, "done");
  }
  store.close();
});

test("Live mode fails cleanly with zero cross-provider fallback and zero silent scripted fallback", async () => {
  const store = new SQLiteOfficeStore(":memory:");
  const config = {
    ...loadOfficeConfig(path.join(rootDir, "office.config.yaml")),
    activeProvider: "claude" as const,
    activeRuntime: "ai-sdk" as const,
  };

  let aiSdkAttempts = 0;
  let jcodeAttempts = 0;

  const failingAiSdk: AgentRuntimePort = {
    kind: "ai-sdk",
    async *run() {
      aiSdkAttempts++;
      throw new Error("401 unauthorized");
    },
  };
  const spyJcode: AgentRuntimePort = {
    kind: "jcode",
    async *run() {
      jcodeAttempts++;
    },
  };

  const orch = new OfficeOrchestrator({
    config,
    store,
    workspace: createMemoryWorkspace("/tmp/wt-no-fallback"),
    runtimes: new Map<RuntimeKind, AgentRuntimePort>([
      ["ai-sdk", failingAiSdk],
      ["jcode", spyJcode],
    ]),
  });

  const { ticket, completion } = await orch.submitTicket({
    title: "Fail cleanly without fallback",
    description: "Verify no fallback to jcode or another provider",
    size: "S",
    authorRole: "fe",
    mode: "live",
  });

  const escalated = await completion;
  assert.equal(aiSdkAttempts, 1);
  assert.equal(jcodeAttempts, 0);
  assert.equal(escalated.stage, "Escalated");
  assert.ok(escalated.escalationReason?.includes("claude"));
  assert.ok(escalated.escalationReason?.includes("ai-sdk"));
  const emRow = Object.values(orch.getSnapshot().taskTable).find(
    (r) => r.ticketId === ticket.id && r.role === "em"
  );
  assert.equal(emRow?.status, "failed");

  let scriptedRan = false;
  const spyScripted: AgentRuntimePort = {
    kind: "scripted",
    async *run() {
      scriptedRan = true;
    },
  };
  const orchUnregistered = new OfficeOrchestrator({
    config: {
      ...config,
      activeProvider: "antigravity",
      activeRuntime: "jcode",
    },
    store: new SQLiteOfficeStore(":memory:"),
    workspace: createMemoryWorkspace("/tmp/wt-no-scripted"),
    runtimes: new Map([["scripted", spyScripted]]),
  });

  const res2 = await orchUnregistered.submitTicket({
    title: "Missing live runtime",
    description: "Should not fall back to scripted",
    size: "S",
    authorRole: "be",
    mode: "live",
  });
  const escalated2 = await res2.completion;
  assert.equal(scriptedRan, false);
  assert.equal(escalated2.stage, "Escalated");
  assert.ok(escalated2.escalationReason?.includes("not registered"));
  store.close();
});

test("buildSyncedTaskTableRows preserves existing row statuses on mid-ticket provider switch and buildUpdatedTaskRow refreshes subAgentId", () => {
  const inProgressTicket: Ticket = {
    ...sampleTicket,
    id: "T-SYNC",
    size: "M",
    stage: "InProgress",
    assignee: "be",
    authorRole: "be",
  };

  const initialRows = buildSyncedTaskTableRows(inProgressTicket, "claude");
  assert.deepEqual(
    initialRows.map((r) => [r.role, r.status]),
    [
      ["em", "done"],
      ["be", "running"],
      ["reviewer", "queued"],
      ["qa", "queued"],
      ["devops", "queued"],
    ]
  );

  const tableMap = Object.fromEntries(initialRows.map((r) => [r.id, r]));
  const syncedAfterSwitch = buildSyncedTaskTableRows(
    inProgressTicket,
    "kimi_code",
    tableMap
  );
  assert.deepEqual(
    syncedAfterSwitch.map((r) => [r.role, r.status, r.provider, r.subAgentId]),
    [
      ["em", "done", "kimi_code", "sub-kimi_code-em-1"],
      ["be", "running", "kimi_code", "sub-kimi_code-be-2"],
      ["reviewer", "queued", "kimi_code", "sub-kimi_code-reviewer-3"],
      ["qa", "queued", "kimi_code", "sub-kimi_code-qa-4"],
      ["devops", "queued", "kimi_code", "sub-kimi_code-devops-5"],
    ]
  );

  const updated = buildUpdatedTaskRow(
    tableMap,
    "T-SYNC",
    "be",
    "gemini",
    "done",
    "Completed"
  );
  assert.equal(updated?.provider, "gemini");
  assert.equal(updated?.subAgentId, "sub-gemini-be-2");
  assert.equal(updated?.status, "done");
});

test("OfficeOrchestrator.setActiveProvider preserves Done ticket rows and active agent targetZone", async () => {
  const store = new SQLiteOfficeStore(":memory:");
  store.setSecret("ANTHROPIC_API_KEY", "sk-ant-test");
  store.setSecret("KIMI_API_KEY", "sk-kimi-test");

  const config = {
    ...loadOfficeConfig(path.join(rootDir, "office.config.yaml")),
    activeProvider: "claude" as const,
    activeRuntime: "ai-sdk" as const,
  };

  let releaseBe!: () => void;
  const bePaused = new Promise<void>((resolve) => {
    releaseBe = resolve;
  });
  let markBeRunning!: () => void;
  const beStarted = new Promise<void>((resolve) => {
    markBeRunning = resolve;
  });

  const gatedAiSdk: AgentRuntimePort = {
    kind: "ai-sdk",
    async *run(req) {
      if (req.ticket.id === "T-2" && req.role.id === "be") {
        yield {
          id: crypto.randomUUID(),
          ts: Date.now(),
          t: "agent.status",
          agentId: "be",
          runId: req.runId,
          ticketId: req.ticket.id,
          status: "writing",
          detail: "Editing backend file",
          targetZone: "dev_pod_be",
        };
        markBeRunning();
        await bePaused;
      }
      if (req.role.id === "reviewer" || req.role.id === "qa") {
        yield {
          id: crypto.randomUUID(),
          ts: Date.now(),
          t: "agent.text",
          agentId: req.role.id,
          runId: req.runId,
          ticketId: req.ticket.id,
          delta: req.role.id === "reviewer" ? "Verdict: APPROVED\n" : "Verdict: PASS\n",
        };
      }
      yield {
        id: crypto.randomUUID(),
        ts: Date.now(),
        t: "agent.status",
        agentId: req.role.id,
        runId: req.runId,
        ticketId: req.ticket.id,
        status: "done",
        detail: "Completed",
        targetZone: req.role.zone,
      };
    },
  };

  const orch = new OfficeOrchestrator({
    config,
    store,
    workspace: createMemoryWorkspace("/tmp/wt-multi-sync"),
    runtimes: new Map([["ai-sdk", gatedAiSdk]]),
  });

  const t1Res = await orch.submitTicket({
    title: "Completed ticket",
    description: "Finish under claude",
    size: "S",
    authorRole: "be",
    mode: "live",
    autoApproveMerge: true,
  });
  const t1Done = await t1Res.completion;
  assert.equal(t1Done.stage, "Done");

  const t2Res = await orch.submitTicket({
    title: "Active ticket",
    description: "Pause mid-be",
    size: "S",
    authorRole: "be",
    mode: "live",
    autoApproveMerge: true,
  });
  await beStarted;

  orch.setActiveProvider("kimi_code", "ai-sdk", "kimi-k2");

  const snapAfterSwitch = orch.getSnapshot();
  const t1Rows = Object.values(snapAfterSwitch.taskTable).filter(
    (r) => r.ticketId === t1Done.id
  );
  assert.ok(t1Rows.length > 0);
  for (const row of t1Rows) {
    assert.equal(row.provider, "claude");
    assert.equal(row.subAgentId, `sub-claude-${row.role}-${row.order}`);
  }

  const t2BeRow = Object.values(snapAfterSwitch.taskTable).find(
    (r) => r.ticketId === t2Res.ticket.id && r.role === "be"
  );
  assert.equal(t2BeRow?.provider, "kimi_code");
  assert.equal(t2BeRow?.status, "running");

  assert.equal(snapAfterSwitch.agents.be.currentTicketId, t2Res.ticket.id);
  assert.equal(snapAfterSwitch.agents.be.status, "writing");
  assert.equal(snapAfterSwitch.agents.be.targetZone, "dev_pod_be");

  releaseBe();
  const t2Done = await t2Res.completion;
  assert.equal(t2Done.stage, "Done");
  store.close();
});

test("StageRunner and JcodeRuntimeAdapter pass resolved per-role -m <model> across all 8 roles on a single active provider", async () => {
  const store = new SQLiteOfficeStore(":memory:");
  store.setSecret("ANTHROPIC_API_KEY", "sk-ant-per-role");

  const config = {
    ...loadOfficeConfig(path.join(rootDir, "office.config.yaml")),
    activeProvider: "claude" as const,
    activeRuntime: "jcode" as const,
    activeModel: "claude-haiku-4-5-20251001",
    roleModels: {
      em: "claude-sonnet-4-5-20250929",
      pm: "claude-opus-4-1-20250805",
      tl: "claude-opus-4-5-20251101",
      fe: "claude-sonnet-4-5-20250929",
      be: "claude-opus-4-5-20251101",
      qa: "claude-sonnet-4-5-20250929",
      reviewer: "claude-opus-4-1-20250805",
    },
  };

  const spawnedCalls: Array<{
    roleId: string;
    cliArgs: string[];
    modelFlag: string | undefined;
  }> = [];

  const jcodeAdapter = new JcodeRuntimeAdapter(
    store,
    "jcode",
    async function* ({ cliArgs }) {
      const mIndex = cliArgs.indexOf("-m");
      const modelFlag = mIndex >= 0 ? cliArgs[mIndex + 1] : undefined;
      const roleMatch = cliArgs.join(" ").match(/--tools\s+\S+/);
      spawnedCalls.push({
        roleId: roleMatch ? roleMatch[0] : "",
        cliArgs,
        modelFlag,
      });
      const promptArg = cliArgs.at(-1) ?? "";
      const stageDelta = promptArg.includes("Review")
        ? "Stage completed Verdict: APPROVED"
        : promptArg.includes("QA")
          ? "Stage completed Verdict: PASS"
          : "Stage completed";
      yield JSON.stringify({ type: "assistant", text: stageDelta });
      yield JSON.stringify({
        type: "result",
        usage: { input_tokens: 100, output_tokens: 50 },
        cost_usd: 0.001,
      });
    }
  );

  const orch = new OfficeOrchestrator({
    config,
    store,
    workspace: createMemoryWorkspace("/tmp/wt-per-role-models"),
    runtimes: new Map([["jcode", jcodeAdapter]]),
  });

  const largeRes = await orch.submitTicket({
    title: "Per-role model test L",
    description: "Verify per-role -m flags",
    size: "L",
    authorRole: "fe",
    mode: "live",
    autoApproveMerge: true,
  });
  const largeDone = await largeRes.completion;
  assert.equal(largeDone.stage, "Done");

  const smallRes = await orch.submitTicket({
    title: "Per-role model test S",
    description: "Verify BE role override",
    size: "S",
    authorRole: "be",
    mode: "live",
    autoApproveMerge: true,
  });
  const smallDone = await smallRes.completion;
  assert.equal(smallDone.stage, "Done");

  const expectedByOrder = [
    "claude-sonnet-4-5-20250929",
    "claude-opus-4-1-20250805",
    "claude-opus-4-5-20251101",
    "claude-sonnet-4-5-20250929",
    "claude-opus-4-1-20250805",
    "claude-sonnet-4-5-20250929",
    "claude-haiku-4-5-20251001",
    "claude-sonnet-4-5-20250929",
    "claude-opus-4-5-20251101",
    "claude-opus-4-1-20250805",
    "claude-haiku-4-5-20251001",
  ];
  assert.deepEqual(
    spawnedCalls.map((c) => c.modelFlag),
    expectedByOrder
  );

  const snap = orch.getSnapshot();
  assert.equal(
    snap.taskTable[`${largeRes.ticket.id}-TASK-3`]?.model,
    "claude-opus-4-5-20251101"
  );
  assert.equal(
    snap.taskTable[`${largeRes.ticket.id}-TASK-7`]?.model,
    "claude-haiku-4-5-20251001"
  );
  assert.equal(
    snap.taskTable[`${smallRes.ticket.id}-TASK-2`]?.model,
    "claude-opus-4-5-20251101"
  );

  store.close();
});

test("OfficeOrchestrator.resolveApproval clears replayed and fixture approvals even without an in-memory promise", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ao-approval-replay-"));
  const dbPath = path.join(tmpDir, "office.sqlite3");
  const sys = createOfficeSystem({ dbPath, stepDelayMs: 5 });

  sys.orchestrator.emit({
    id: "ev-req-1",
    ts: Date.now(),
    t: "approval.req",
    reqId: "req-fixture-1",
    agentId: "tl",
    runId: "run-fixture-1",
    ticketId: "T-99",
    kind: "merge",
    action: "Merge agent/T-99 -> main",
    risk: "medium",
    reason: "Fixture approval gate",
  });

  assert.ok(sys.orchestrator.getSnapshot().approvals["req-fixture-1"]);
  assert.equal(
    sys.orchestrator.resolveApproval("req-fixture-1", false, "Denied in test"),
    true
  );
  assert.equal(
    sys.orchestrator.getSnapshot().approvals["req-fixture-1"],
    undefined
  );
  assert.equal(sys.orchestrator.getSnapshot().agents.tl.status, "error");
  assert.equal(sys.orchestrator.resolveApproval("req-unknown", true), false);

  sys.store.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("OfficeOrchestrator computes max numeric ticketCounter, enforces concurrency limits, and honors reviewer/QA rejection loops", async () => {
  const store = new SQLiteOfficeStore(":memory:");
  store.append({
    id: "ev-high-id",
    ts: 1000,
    t: "ticket.upsert",
    ticket: {
      ...sampleTicket,
      id: "T-42",
      stage: "Done",
      assignee: null,
    },
  });

  const baseConfig = loadOfficeConfig(path.join(rootDir, "office.config.yaml"));
  const config = {
    ...baseConfig,
    activeProvider: "claude" as const,
    activeRuntime: "ai-sdk" as const,
    limits: {
      ...baseConfig.limits,
      concurrency: { total: 1 },
    },
  };

  let inFlight = 0;
  let maxObservedConcurrency = 0;
  let reviewCalls = 0;

  const mockRuntime: AgentRuntimePort = {
    kind: "ai-sdk",
    async *run(req) {
      inFlight++;
      maxObservedConcurrency = Math.max(maxObservedConcurrency, inFlight);
      try {
        await new Promise((r) => setTimeout(r, 15));
        if (req.role.id === "reviewer") {
          reviewCalls++;
          yield {
            id: crypto.randomUUID(),
            ts: Date.now(),
            t: "agent.text",
            agentId: "reviewer",
            runId: req.runId,
            ticketId: req.ticket.id,
            delta:
              reviewCalls === 1
                ? "CHANGES_REQUESTED: add input check"
                : "APPROVED",
          };
        }
        yield {
          id: crypto.randomUUID(),
          ts: Date.now(),
          t: "agent.status",
          agentId: req.role.id,
          runId: req.runId,
          ticketId: req.ticket.id,
          status: "done",
          detail: "Completed",
          targetZone: req.role.zone,
        };
      } finally {
        inFlight--;
      }
    },
  };

  const orch = new OfficeOrchestrator({
    config,
    store,
    workspace: createMemoryWorkspace("/tmp/wt-conc"),
    runtimes: new Map([["ai-sdk", mockRuntime]]),
  });

  const r1 = await orch.submitTicket({
    title: "Ticket after T-42",
    description: "Should get T-43 and bounce once in review",
    size: "S",
    authorRole: "be",
    mode: "live",
    autoApproveMerge: true,
  });
  const r2 = await orch.submitTicket({
    title: "Second queued ticket",
    description: "Must wait for concurrency=1",
    size: "S",
    authorRole: "fe",
    mode: "live",
    autoApproveMerge: true,
  });

  assert.equal(r1.ticket.id, "T-43");
  assert.equal(r2.ticket.id, "T-44");

  const [done1, done2] = await Promise.all([r1.completion, r2.completion]);
  assert.equal(done1.stage, "Done");
  assert.equal(done1.reviewRounds, 1);
  assert.equal(done2.stage, "Done");
  assert.equal(maxObservedConcurrency, 1);

  store.close();
});

test("Orchestrator semaphore prevents oversubscription on simultaneous release/submit and cancels queued or approval-blocked tickets cleanly", async () => {
  const store = new SQLiteOfficeStore(":memory:");
  const baseConfig = loadOfficeConfig(path.join(rootDir, "office.config.yaml"));
  const config = {
    ...baseConfig,
    activeProvider: "kimi_code" as const,
    activeRuntime: "ai-sdk" as const,
    limits: {
      ...baseConfig.limits,
      concurrency: { total: 1, perRole: 1 },
    },
  };

  let activeSlots = 0;
  let peakSlots = 0;
  let releaseFirstTicket!: () => void;
  const firstTicketGate = new Promise<void>((resolve) => {
    releaseFirstTicket = resolve;
  });

  const mockRuntime: AgentRuntimePort = {
    kind: "ai-sdk",
    async *run(req) {
      activeSlots++;
      peakSlots = Math.max(peakSlots, activeSlots);
      try {
        if (req.ticket.title === "Hold slot" && req.role.id === "em") {
          await firstTicketGate;
        } else {
          await new Promise((r) => setTimeout(r, 10));
        }
        if (req.role.id === "reviewer" || req.role.id === "qa") {
          yield {
            id: crypto.randomUUID(),
            ts: Date.now(),
            t: "agent.text",
            agentId: req.role.id,
            runId: req.runId,
            ticketId: req.ticket.id,
            delta: req.role.id === "reviewer" ? "Verdict: APPROVED\n" : "Verdict: PASS\n",
          };
        }
        yield {
          id: crypto.randomUUID(),
          ts: Date.now(),
          t: "agent.status",
          agentId: req.role.id,
          runId: req.runId,
          ticketId: req.ticket.id,
          status: "done",
          detail: "Completed",
          targetZone: req.role.zone,
        };
      } finally {
        activeSlots--;
      }
    },
  };

  const orch = new OfficeOrchestrator({
    config,
    store,
    workspace: createMemoryWorkspace("/tmp/wt-sem"),
    runtimes: new Map([["ai-sdk", mockRuntime]]),
  });

  const t1 = await orch.submitTicket({
    title: "Hold slot",
    description: "Holds the single concurrency slot until released",
    size: "S",
    authorRole: "be",
    mode: "live",
    autoApproveMerge: false,
  });
  const t2 = await orch.submitTicket({
    title: "Cancel while queued",
    description: "Should abort while waiting in the semaphore queue",
    size: "S",
    authorRole: "fe",
    mode: "live",
    autoApproveMerge: true,
  });
  const t3 = await orch.submitTicket({
    title: "Wait for slot handoff",
    description: "Should run after T-1 without exceeding concurrency=1",
    size: "S",
    authorRole: "be",
    mode: "live",
    autoApproveMerge: true,
  });

  assert.equal(orch.cancelTicket(t2.ticket.id), true);
  const t2Final = await t2.completion;
  assert.equal(t2Final.stage, "Escalated");
  assert.match(t2Final.escalationReason ?? "", /cancelled/i);

  releaseFirstTicket();
  let sawMergeApproval = false;
  for (let i = 0; i < 60; i++) {
    const pending = Object.values(orch.getSnapshot().approvals).find(
      (a) => a.ticketId === t1.ticket.id && a.kind === "merge"
    );
    if (pending) {
      sawMergeApproval = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.equal(sawMergeApproval, true);

  assert.equal(orch.cancelTicket(t1.ticket.id), true);
  const t4 = await orch.submitTicket({
    title: "Race submit on release",
    description: "Must not oversubscribe concurrency=1",
    size: "S",
    authorRole: "be",
    mode: "live",
    autoApproveMerge: true,
  });

  const [t1Final, t3Final, t4Final] = await Promise.all([
    t1.completion,
    t3.completion,
    t4.completion,
  ]);
  assert.equal(t1Final.stage, "Escalated");
  assert.equal(t3Final.stage, "Done");
  assert.equal(t4Final.stage, "Done");
  assert.equal(peakSlots, 1);

  store.close();
});


test("Orchestrator executes mergeBranchToMain in live mode, enforces pre-flight budget, recovers interrupted runs on startup, advances ticketCounter on replay, and awaits shutdown", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ao-orch-hard-"));
  const dbPath = path.join(tmpDir, "office.sqlite3");
  const baseConfig = loadOfficeConfig(path.join(rootDir, "office.config.yaml"));
  const mergeCalls: Array<{ branch: string; commitMessage: string }> = [];

  const spyWorkspace: WorkspacePort = {
    ...createMemoryWorkspace(tmpDir),
    ensureWorktree: async (ticketId) => ({
      worktreePath: tmpDir,
      branch: `agent/${ticketId}`,
    }),
    mergeBranchToMain: async (branch, commitMessage) => {
      mergeCalls.push({ branch, commitMessage });
      return "merged-sha";
    },
  };

  const passRuntime: AgentRuntimePort = {
    kind: "ai-sdk",
    async *run(req) {
      yield {
        id: crypto.randomUUID(),
        ts: Date.now(),
        t: "agent.text",
        agentId: req.role.id,
        runId: req.runId,
        ticketId: req.ticket.id,
        delta:
          req.role.id === "reviewer"
            ? "Verdict: APPROVED"
            : req.role.id === "qa"
              ? "Verdict: PASS"
              : "Done",
      };
      yield {
        id: crypto.randomUUID(),
        ts: Date.now(),
        t: "agent.status",
        agentId: req.role.id,
        runId: req.runId,
        ticketId: req.ticket.id,
        status: "done",
        detail: "Completed",
        targetZone: req.role.zone,
      };
    },
  };

  let store1: SQLiteOfficeStore | null = null;
  let store2: SQLiteOfficeStore | null = null;
  try {
    store1 = new SQLiteOfficeStore(dbPath, "orch-hard-key");
    const orch1 = new OfficeOrchestrator({
      config: {
        ...baseConfig,
        activeProvider: "kimi_code",
        activeRuntime: "ai-sdk",
        limits: { ...baseConfig.limits, dailyUsd: 0.05 },
      },
      store: store1,
      workspace: spyWorkspace,
      runtimes: new Map([["ai-sdk", passRuntime]]),
    });

    const { ticket: liveTicket, completion } = await orch1.submitTicket({
      title: "Real merge test",
      description: "Verify mergeBranchToMain executes",
      size: "S",
      authorRole: "be",
      mode: "live",
      autoApproveMerge: true,
    });
    const shipped = await completion;
    assert.equal(shipped.stage, "Done");
    assert.equal(mergeCalls.length, 1);
    assert.equal(mergeCalls[0]?.branch, `agent/${liveTicket.id}`);

    // Fixture replay with T-50 must advance ticketCounter beyond T-50.
    orch1.emit({
      id: crypto.randomUUID(),
      ts: Date.now(),
      t: "ticket.upsert",
      ticket: {
        ...sampleTicket,
        id: "T-50",
        stage: "Done",
      },
    });
    const afterFixture = await orch1.submitTicket({
      title: "After fixture",
      description: "Should be T-51",
      size: "S",
      authorRole: "be",
      mode: "live",
      autoApproveMerge: true,
    });
    assert.equal(afterFixture.ticket.id, "T-51");
    await afterFixture.completion;

    // Pre-flight daily budget cap prevents spawning runtime when spent >= dailyUsd.
    orch1.emit({
      id: crypto.randomUUID(),
      ts: Date.now(),
      t: "usage",
      agentId: "be",
      runId: "r-burn",
      provider: "kimi_code",
      inTok: 1000,
      outTok: 500,
      costUsd: 0.1,
    });
    let spawnedOverBudget = false;
    const guardOrch = new OfficeOrchestrator({
      config: {
        ...baseConfig,
        activeProvider: "kimi_code",
        activeRuntime: "ai-sdk",
        limits: { ...baseConfig.limits, dailyUsd: 0.05 },
      },
      store: store1,
      workspace: spyWorkspace,
      runtimes: new Map([
        [
          "ai-sdk",
          {
            kind: "ai-sdk",
            async *run() {
              spawnedOverBudget = true;
              yield* [];
            },
          },
        ],
      ]),
    });
    const overRes = await guardOrch.submitTicket({
      title: "Over daily budget",
      description: "Must escalate pre-flight",
      size: "S",
      authorRole: "be",
      mode: "live",
    });
    const overFinal = await overRes.completion;
    assert.equal(overFinal.stage, "Escalated");
    assert.equal(spawnedOverBudget, false);
    assert.match(overFinal.escalationReason ?? "", /budget/i);

    // Seed an interrupted in-flight ticket + running stage run, then verify startup recovery escalates it.
    store1.append({
      id: crypto.randomUUID(),
      ts: Date.now(),
      t: "ticket.upsert",
      ticket: {
        ...sampleTicket,
        id: "T-CRASH",
        stage: "InProgress",
        assignee: "be",
      },
    });
    store1.saveStageRun({
      runId: "run-crash-1",
      ticketId: "T-CRASH",
      roleId: "be",
      stage: "InProgress",
      status: "running",
      startedAt: Date.now(),
    });
    await orch1.shutdown();
    await guardOrch.shutdown();
    store1.checkpointAndClose();

    store2 = new SQLiteOfficeStore(dbPath, "orch-hard-key");
    const orch2 = new OfficeOrchestrator({
      config: { ...baseConfig, activeProvider: "kimi_code", activeRuntime: "ai-sdk" },
      store: store2,
      workspace: spyWorkspace,
      runtimes: new Map([["ai-sdk", passRuntime]]),
    });
    assert.equal(orch2.getSnapshot().tickets["T-CRASH"]?.stage, "Escalated");
    assert.match(
      orch2.getSnapshot().tickets["T-CRASH"]?.escalationReason ?? "",
      /restart/i
    );
    await orch2.shutdown();
    store2.checkpointAndClose();
  } finally {
    store1?.checkpointAndClose();
    store2?.checkpointAndClose();
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("StageRunner routes individual worker roles to overridden roleRuntimes (default-harness vs ai-sdk)", async () => {
  const store = new SQLiteOfficeStore(":memory:");
  const invokedByRole: Record<string, string[]> = { "ai-sdk": [], "default-harness": [] };
  const makeStub = (kind: "ai-sdk" | "default-harness"): AgentRuntimePort => ({
    kind,
    async *run(req) {
      invokedByRole[kind]!.push(req.role.id);
      yield {
        id: crypto.randomUUID(),
        ts: Date.now(),
        t: "agent.text",
        agentId: req.role.id,
        runId: req.runId,
        ticketId: req.ticket.id,
        delta: "APPROVED",
      };
      yield {
        id: crypto.randomUUID(),
        ts: Date.now(),
        t: "agent.status",
        agentId: req.role.id,
        runId: req.runId,
        ticketId: req.ticket.id,
        status: "done",
        detail: kind === "default-harness" ? "APPROVED via harness" : "APPROVED",
      };
    },
  });

  const orch = new OfficeOrchestrator({
    config: {
      ...loadOfficeConfig(path.join(rootDir, "office.config.yaml")),
      activeProvider: "claude",
      activeRuntime: "ai-sdk",
    },
    store,
    workspace: createMemoryWorkspace(process.cwd()),
    runtimes: new Map([
      ["ai-sdk", makeStub("ai-sdk")],
      ["default-harness", makeStub("default-harness")],
    ]),
  });

  orch.setModelConfig({ roleRuntimes: { be: "default-harness" } });
  assert.deepEqual(orch.getSnapshot().roleRuntimes, { be: "default-harness" });

  const { completion } = await orch.submitTicket({
    title: "Test per-role harness",
    description: "Route BE to default-harness",
    size: "S",
    authorRole: "be",
    mode: "live",
    autoApproveMerge: true,
    syncObsidian: false,
  });
  const finalTicket = await completion;
  assert.equal(finalTicket.stage, "Done");
  assert.ok(invokedByRole["default-harness"]!.includes("be"));
  assert.equal(invokedByRole["ai-sdk"]!.includes("be"), false);
  assert.ok(invokedByRole["ai-sdk"]!.includes("em"));

  await orch.shutdown();
  store.close();
});
