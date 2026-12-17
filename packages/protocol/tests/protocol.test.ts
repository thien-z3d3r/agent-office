import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import {
  AgentEventSchema,
  OfficeConfigSchema,
  PROVIDER_DEFAULT_MODELS,
  RoleModelOverridesSchema,
  RoleRuntimeOverridesSchema,
  TicketSchema,
  createInitialOfficeState,
  normalizeRoleModels,
  normalizeRoleRuntimes,
  officeReducer,
  resolveModelForRole,
  resolveRuntimeForRole,
  type AgentEvent,
} from "../src/index.ts";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

test("office.config.yaml validates against OfficeConfigSchema with single activeProvider and 8 roles", () => {
  const raw = fs.readFileSync(path.join(rootDir, "office.config.yaml"), "utf8");
  const parsedYaml = YAML.parse(raw);
  const result = OfficeConfigSchema.safeParse(parsedYaml);
  assert.equal(result.success, true, result.success ? "" : JSON.stringify(result.error.issues));
  if (result.success) {
    assert.equal(result.data.activeProvider, "antigravity");
    assert.equal(result.data.activeRuntime, "default-harness");
    assert.equal(result.data.roles.length, 8);
    assert.equal(result.data.providers.antigravity?.jcodeProvider, "antigravity");
    assert.equal(result.data.providers.kimi_code?.baseUrl, "https://api.kimi.com/coding/v1");
    for (const role of result.data.roles) {
      assert.equal("provider" in role, false);
      assert.equal("runtime" in role, false);
      assert.equal("fallback" in role, false);
    }
  }
});

test("OfficeConfigSchema accepts minimal single-provider config without per-role providers or perProvider limits", () => {
  const minimal = {
    version: 1,
    activeProvider: "kimi_code",
    office: { name: "Minimal", targetRepo: "./repo", worktreesDir: "./wt" },
    limits: { concurrency: { total: 4 } },
    roles: ["em", "pm", "tl", "fe", "be", "qa", "reviewer", "devops"].map((id) => ({
      id,
      title: id.toUpperCase(),
      zone: `zone_${id}`,
      tint: "#112233",
      accessory: "clipboard",
      tools: ["read"],
      allowCommands: [],
    })),
  };
  const result = OfficeConfigSchema.safeParse(minimal);
  assert.equal(result.success, true, result.success ? "" : JSON.stringify(result.error.issues));
  if (result.success) {
    assert.equal(result.data.activeProvider, "kimi_code");
    assert.deepEqual(result.data.providers, {});
    assert.equal(result.data.limits.concurrency.total, 4);
  }
});

test("OfficeConfigSchema rejects invalid role count or malformed tint color", () => {
  const bad = {
    version: 1,
    office: { name: "Bad", targetRepo: "./repo", worktreesDir: "./wt" },
    providers: {},
    limits: { concurrency: { total: 2 } },
    roles: [],
  };
  const res = OfficeConfigSchema.safeParse(bad);
  assert.equal(res.success, false);
});

test("Legacy authorProvider fields in persisted tickets and events are stripped cleanly during replay", () => {
  const legacyTicket = {
    id: "T-LEGACY",
    title: "Legacy ticket",
    description: "Has authorProvider from older schema",
    size: "S",
    stage: "Done",
    assignee: "devops",
    authorRole: "be",
    authorProvider: "claude",
    reviewRounds: 0,
    qaBounces: 0,
    spentUsd: 0.01,
    comments: [],
    createdAt: 1000,
    updatedAt: 2000,
  };
  const parsedTicket = TicketSchema.parse(legacyTicket);
  assert.equal(parsedTicket.id, "T-LEGACY");
  assert.equal("authorProvider" in parsedTicket, false);

  const parsedEvent = AgentEventSchema.parse({
    id: "ev-legacy",
    ts: 2000,
    t: "ticket.upsert",
    ticket: legacyTicket,
  });
  assert.equal(parsedEvent.t, "ticket.upsert");
  if (parsedEvent.t === "ticket.upsert") {
    assert.equal("authorProvider" in parsedEvent.ticket, false);
  }
});

test("AgentEventSchema rejects malformed events and officeReducer deterministically folds valid events", () => {
  const invalid = AgentEventSchema.safeParse({ t: "agent.status", agentId: "unknown_role" });
  assert.equal(invalid.success, false);

  const events: AgentEvent[] = [
    {
      id: "e1",
      ts: 1000,
      t: "ticket.upsert",
      ticket: {
        id: "T-1",
        title: "Add multiply helper",
        description: "Implement multiply(a,b) in math.ts",
        size: "S",
        stage: "InProgress",
        assignee: "fe",
        authorRole: "fe",
        reviewRounds: 0,
        qaBounces: 0,
        spentUsd: 0,
        comments: [],
        createdAt: 1000,
        updatedAt: 1000,
      },
    },
    {
      id: "e2",
      ts: 1010,
      t: "agent.status",
      agentId: "fe",
      runId: "run-1",
      ticketId: "T-1",
      status: "writing",
      detail: "Editing src/math.ts",
    },
    {
      id: "e3",
      ts: 1020,
      t: "handoff",
      from: "fe",
      to: "reviewer",
      ticketId: "T-1",
      stage: "Review",
      note: "Ready for diff review",
    },
    {
      id: "e4",
      ts: 1030,
      t: "usage",
      agentId: "fe",
      runId: "run-1",
      ticketId: "T-1",
      provider: "openai_oauth",
      inTok: 400,
      outTok: 120,
      costUsd: 0.012,
    },
  ];

  let state = createInitialOfficeState();
  for (const ev of events) {
    const checked = AgentEventSchema.parse(ev);
    state = officeReducer(state, checked);
  }

  assert.equal(state.eventCount, 4);
  assert.equal(state.tickets["T-1"]?.title, "Add multiply helper");
  assert.equal(state.agents.fe.status, "handoff");
  assert.equal(state.agents.reviewer.currentTicketId, "T-1");
  assert.equal(state.totalCostUsd, 0.012);
});

test("officeReducer preserves untouched map references while remaining strictly immutable", () => {
  const initial = createInitialOfficeState();
  assert.equal(initial.activeModel, null);

  const afterText = officeReducer(initial, {
    id: "e-text",
    ts: 2000,
    t: "agent.text",
    agentId: "fe",
    runId: "run-1",
    ticketId: "T-1",
    delta: "hello ",
  });

  assert.notEqual(afterText, initial);
  assert.notEqual(afterText.agents, initial.agents);
  assert.notEqual(afterText.agents.fe, initial.agents.fe);
  assert.equal(afterText.agents.be, initial.agents.be);
  assert.equal(afterText.tickets, initial.tickets);
  assert.equal(afterText.taskTable, initial.taskTable);
  assert.equal(afterText.approvals, initial.approvals);
  assert.equal(initial.agents.fe.streamBuffer, "");
  assert.equal(afterText.agents.fe.streamBuffer, "hello ");

  const afterProvider = officeReducer(afterText, {
    id: "e-prov",
    ts: 2010,
    t: "provider.changed",
    provider: "kimi_code",
    runtime: "ai-sdk",
  });
  assert.equal(afterProvider.agents, afterText.agents);
  assert.equal(afterProvider.tickets, afterText.tickets);
  assert.equal(afterProvider.taskTable, afterText.taskTable);
  assert.equal(afterProvider.approvals, afterText.approvals);
  assert.equal(afterProvider.activeProvider, "kimi_code");
  assert.equal(afterProvider.activeRuntime, "ai-sdk");
  assert.equal(afterProvider.activeModel, null);

  const afterModelSet = officeReducer(afterProvider, {
    id: "e-prov-model",
    ts: 2015,
    t: "provider.changed",
    provider: "claude",
    runtime: "ai-sdk",
    model: "claude-opus-4-1",
  });
  assert.equal(afterModelSet.activeProvider, "claude");
  assert.equal(afterModelSet.activeModel, "claude-opus-4-1");

  const afterProviderResetModel = officeReducer(afterModelSet, {
    id: "e-prov-reset",
    ts: 2018,
    t: "provider.changed",
    provider: "gemini",
    runtime: "ai-sdk",
  });
  assert.equal(afterProviderResetModel.activeProvider, "gemini");
  assert.equal(afterProviderResetModel.activeModel, null);

  const afterTicket = officeReducer(afterProvider, {
    id: "e-tkt",
    ts: 2020,
    t: "ticket.upsert",
    ticket: {
      id: "T-2",
      title: "Preserve refs",
      description: "Check untouched maps",
      size: "S",
      stage: "InProgress",
      assignee: "fe",
      authorRole: "fe",
      reviewRounds: 0,
      qaBounces: 0,
      spentUsd: 0,
      comments: [],
      createdAt: 2020,
      updatedAt: 2020,
    },
  });
  assert.notEqual(afterTicket.tickets, afterProvider.tickets);
  assert.equal(afterTicket.agents, afterProvider.agents);
  assert.equal(afterTicket.taskTable, afterProvider.taskTable);
  assert.equal(afterTicket.approvals, afterProvider.approvals);
  assert.equal(afterProvider.tickets["T-2"], undefined);

  const afterEmptyTasks = officeReducer(afterTicket, {
    id: "e-empty-tasks",
    ts: 2030,
    t: "task.table.set",
    ticketId: "T-2",
    rows: [],
  });
  assert.equal(afterEmptyTasks.taskTable, afterTicket.taskTable);
  assert.equal(afterEmptyTasks.agents, afterTicket.agents);

  const afterUnknownApproval = officeReducer(afterEmptyTasks, {
    id: "e-unknown-res",
    ts: 2040,
    t: "approval.res",
    reqId: "missing-req",
    approved: true,
    resolvedBy: "director",
  });
  assert.equal(afterUnknownApproval.approvals, afterEmptyTasks.approvals);
  assert.equal(afterUnknownApproval.agents, afterEmptyTasks.agents);
});

test("officeReducer task.table.set protects active-ticket agents and terminal-ticket state", () => {
  let state = createInitialOfficeState();
  state = officeReducer(state, {
    id: "t1-upsert",
    ts: 1000,
    t: "ticket.upsert",
    ticket: {
      id: "T-1",
      title: "Completed ticket",
      description: "Done",
      size: "S",
      stage: "Done",
      assignee: null,
      authorRole: "be",
      reviewRounds: 0,
      qaBounces: 0,
      spentUsd: 0.01,
      comments: [],
      createdAt: 1000,
      updatedAt: 1000,
    },
  });
  state = officeReducer(state, {
    id: "t2-upsert",
    ts: 1010,
    t: "ticket.upsert",
    ticket: {
      id: "T-2",
      title: "Active ticket",
      description: "Running",
      size: "S",
      stage: "InProgress",
      assignee: "be",
      authorRole: "be",
      reviewRounds: 0,
      qaBounces: 0,
      spentUsd: 0,
      comments: [],
      createdAt: 1010,
      updatedAt: 1010,
    },
  });
  state = officeReducer(state, {
    id: "t2-be-status",
    ts: 1020,
    t: "agent.status",
    agentId: "be",
    runId: "run-t2",
    ticketId: "T-2",
    status: "writing",
    detail: "Implementing T-2",
    targetZone: "dev_pod_be",
  });
  state = officeReducer(state, {
    id: "t2-table",
    ts: 1025,
    t: "task.table.set",
    ticketId: "T-2",
    rows: [
      {
        id: "T-2:be",
        ticketId: "T-2",
        order: 2,
        role: "be",
        provider: "claude",
        subAgentId: "sub-claude-be-2",
        title: "Implement T-2",
        artifactOrCmd: "src/t2.ts",
        status: "running",
        outputPreview: "",
        updatedAt: 1025,
      },
    ],
  });

  const beforeSync = state;
  const afterDoneSync = officeReducer(beforeSync, {
    id: "t1-sync",
    ts: 1030,
    t: "task.table.set",
    ticketId: "T-1",
    rows: [
      {
        id: "T-1:be",
        ticketId: "T-1",
        order: 2,
        role: "be",
        provider: "kimi_code",
        subAgentId: "sub-kimi_code-be-2",
        title: "Implement T-1",
        artifactOrCmd: "src/t1.ts",
        status: "done",
        outputPreview: "Done",
        updatedAt: 1030,
      },
    ],
  });

  assert.equal(afterDoneSync.taskTable["T-1:be"]?.provider, "kimi_code");
  assert.equal(afterDoneSync.agents, beforeSync.agents);
  assert.equal(afterDoneSync.agents.be.currentTicketId, "T-2");
  assert.equal(afterDoneSync.agents.be.status, "writing");
  assert.equal(afterDoneSync.agents.be.targetZone, "dev_pod_be");
  assert.equal(afterDoneSync.agents.be.subAgentId, "sub-claude-be-2");

  const afterQueuedT3 = officeReducer(afterDoneSync, {
    id: "t3-upsert",
    ts: 1040,
    t: "ticket.upsert",
    ticket: {
      id: "T-3",
      title: "Queued ticket",
      description: "Waiting",
      size: "S",
      stage: "Triage",
      assignee: "em",
      authorRole: "be",
      reviewRounds: 0,
      qaBounces: 0,
      spentUsd: 0,
      comments: [],
      createdAt: 1040,
      updatedAt: 1040,
    },
  });
  const afterT3Table = officeReducer(afterQueuedT3, {
    id: "t3-table",
    ts: 1045,
    t: "task.table.set",
    ticketId: "T-3",
    rows: [
      {
        id: "T-3:be",
        ticketId: "T-3",
        order: 2,
        role: "be",
        provider: "claude",
        subAgentId: "sub-claude-be-2",
        title: "Implement T-3",
        artifactOrCmd: "src/t3.ts",
        status: "queued",
        outputPreview: "",
        updatedAt: 1045,
      },
    ],
  });
  assert.equal(afterT3Table.taskTable["T-3:be"]?.status, "queued");
  assert.equal(afterT3Table.agents, afterQueuedT3.agents);
  assert.equal(afterT3Table.agents.be.currentTicketId, "T-2");
  assert.equal(afterT3Table.agents.be.targetZone, "dev_pod_be");
});

test("RoleModelOverridesSchema, normalizeRoleModels, and resolveModelForRole enforce precedence and strict keys", () => {
  const valid = RoleModelOverridesSchema.safeParse({
    tl: "claude-opus-4-5-20251101",
    fe: null,
  });
  assert.equal(valid.success, true);

  const invalidKey = RoleModelOverridesSchema.safeParse({
    unknown_role: "gpt-5",
  });
  assert.equal(invalidKey.success, false);

  const invalidNewline = RoleModelOverridesSchema.safeParse({
    tl: "gpt-5\nbad",
  });
  assert.equal(invalidNewline.success, false);

  assert.deepEqual(
    normalizeRoleModels({
      tl: "  claude-opus-4-5-20251101  ",
      fe: null,
      be: undefined,
    }),
    { tl: "claude-opus-4-5-20251101" }
  );

  assert.equal(
    resolveModelForRole({
      provider: "claude",
      roleId: "tl",
      activeModel: "claude-haiku-4-5-20251001",
      roleModels: { tl: "claude-opus-4-5-20251101" },
    }),
    "claude-opus-4-5-20251101"
  );
  assert.equal(
    resolveModelForRole({
      provider: "claude",
      roleId: "fe",
      activeModel: "claude-haiku-4-5-20251001",
      roleModels: { tl: "claude-opus-4-5-20251101" },
    }),
    "claude-haiku-4-5-20251001"
  );
  assert.equal(
    resolveModelForRole({
      provider: "openai_oauth",
      roleId: "be",
      activeModel: null,
      roleModels: {},
    }),
    PROVIDER_DEFAULT_MODELS.openai_oauth
  );
  assert.equal(PROVIDER_DEFAULT_MODELS.openai_oauth, "gpt-6.2-sol");
});

test("officeReducer resets roleModels on cross-provider switch, preserves on same-provider runtime switch, and propagates task row models", () => {
  let state = createInitialOfficeState();
  assert.deepEqual(state.roleModels, {});
  assert.equal(state.agents.tl.model, null);

  state = officeReducer(state, {
    id: "ev-models-1",
    ts: 1000,
    t: "provider.changed",
    provider: "claude",
    runtime: "ai-sdk",
    model: "claude-sonnet-4-5-20250929",
    roleModels: { tl: "claude-opus-4-5-20251101", fe: null },
  });
  assert.equal(state.activeProvider, "claude");
  assert.equal(state.activeModel, "claude-sonnet-4-5-20250929");
  assert.deepEqual(state.roleModels, { tl: "claude-opus-4-5-20251101" });

  state = officeReducer(state, {
    id: "ev-models-2",
    ts: 1010,
    t: "provider.changed",
    provider: "claude",
    runtime: "claude-agent-sdk",
    model: "claude-sonnet-4-5-20250929",
  });
  assert.equal(state.activeRuntime, "claude-agent-sdk");
  assert.deepEqual(state.roleModels, { tl: "claude-opus-4-5-20251101" });

  state = officeReducer(state, {
    id: "ev-models-3",
    ts: 1020,
    t: "provider.changed",
    provider: "gemini",
    runtime: "ai-sdk",
  });
  assert.equal(state.activeProvider, "gemini");
  assert.equal(state.activeModel, null);
  assert.deepEqual(state.roleModels, {});

  state = officeReducer(state, {
    id: "ev-task-model",
    ts: 1030,
    t: "task.table.set",
    ticketId: "T-M1",
    rows: [
      {
        id: "T-M1:tl",
        ticketId: "T-M1",
        order: 1,
        role: "tl",
        provider: "gemini",
        subAgentId: "sub-gemini-tl-1",
        model: "gemini-2.5-pro",
        title: "Design",
        artifactOrCmd: "docs/adr.md",
        status: "running",
        outputPreview: "",
        updatedAt: 1030,
      },
    ],
  });
  assert.equal(state.taskTable["T-M1:tl"]?.model, "gemini-2.5-pro");
  assert.equal(state.agents.tl.model, "gemini-2.5-pro");
});

test("officeReducer tracks real cachedTok, accumulates spentUsd across turns, enforces smartZoneOk <= 40, and deduplicates lessons", () => {
  let state = createInitialOfficeState();
  state = officeReducer(state, {
    id: "u-tkt",
    ts: 1000,
    t: "ticket.upsert",
    ticket: {
      id: "T-FIN",
      title: "FinOps telemetry test",
      description: "Verify honest usage accounting",
      size: "M",
      stage: "InProgress",
      assignee: "be",
      authorRole: "be",
      reviewRounds: 0,
      qaBounces: 0,
      spentUsd: 0,
      comments: [],
      createdAt: 1000,
      updatedAt: 1000,
    },
  });
  state = officeReducer(state, {
    id: "u-pipe",
    ts: 1001,
    t: "pipeline.upsert",
    pipeline: {
      ticketId: "T-FIN",
      profile: "full-cloud-agent",
      riskTier: "L2",
      autonomyLevel: "A3",
      lethalTrifectaClear: true,
      currentStage: "S6",
      contextUsagePct: 0,
      smartZoneOk: true,
      cacheHitPct: 0,
      tokensInput: 0,
      tokensCached: 0,
      tokensOutput: 0,
      spentUsd: 0,
      ticketBudgetUsd: 1.0,
      budgetBurnPct: 0,
      circuitBreakerTripped: false,
      retries: 0,
      qaVerdict: "PENDING",
      routedSkills: [],
      stages: {
        S0: { id: "S0", zone: "intake", label: "S0", shortLabel: "S0", role: "em", status: "passed" },
        S1: { id: "S1", zone: "intake", label: "S1", shortLabel: "S1", role: "pm", status: "skipped" },
        S2: { id: "S2", zone: "intake", label: "S2", shortLabel: "S2", role: "tl", status: "skipped" },
        S3: { id: "S3", zone: "finops", label: "S3", shortLabel: "S3", role: "tl", status: "passed" },
        S4: { id: "S4", zone: "finops", label: "S4", shortLabel: "S4", role: "em", status: "passed" },
        S5: { id: "S5", zone: "execution", label: "S5", shortLabel: "S5", role: "tl", status: "passed" },
        S6: { id: "S6", zone: "execution", label: "S6", shortLabel: "S6", role: "be", status: "active" },
        S7: { id: "S7", zone: "execution", label: "S7", shortLabel: "S7", role: "devops", status: "pending" },
        S8A: { id: "S8A", zone: "verification", label: "S8A", shortLabel: "S8A", role: "reviewer", status: "pending" },
        S8B: { id: "S8B", zone: "verification", label: "S8B", shortLabel: "S8B", role: "qa", status: "pending" },
        S9: { id: "S9", zone: "verification", label: "S9", shortLabel: "S9", role: "em", status: "pending" },
      },
      updatedAt: 1001,
    },
  });

  state = officeReducer(state, {
    id: "u-1",
    ts: 1010,
    t: "usage",
    agentId: "be",
    runId: "r1",
    ticketId: "T-FIN",
    provider: "claude",
    inTok: 30_000,
    outTok: 5_000,
    costUsd: 0.4,
  });
  assert.equal(state.pipelines["T-FIN"]?.tokensCached, 0);
  assert.equal(state.pipelines["T-FIN"]?.cacheHitPct, 0);
  assert.equal(state.pipelines["T-FIN"]?.budgetBurnPct, 40);
  assert.equal(state.pipelines["T-FIN"]?.smartZoneOk, true);
  assert.equal(state.tickets["T-FIN"]?.spentUsd, 0.4);

  state = officeReducer(state, {
    id: "u-2",
    ts: 1020,
    t: "usage",
    agentId: "be",
    runId: "r1",
    ticketId: "T-FIN",
    provider: "claude",
    inTok: 20_000,
    outTok: 5_000,
    cachedTok: 15_000,
    costUsd: 0.45,
  });
  assert.equal(state.pipelines["T-FIN"]?.tokensCached, 15_000);
  assert.equal(state.pipelines["T-FIN"]?.cacheHitPct, 30);
  assert.equal(state.pipelines["T-FIN"]?.spentUsd, 0.85);
  assert.equal(state.pipelines["T-FIN"]?.budgetBurnPct, 85);
  assert.equal(state.pipelines["T-FIN"]?.circuitBreakerTripped, true);
  assert.equal(state.pipelines["T-FIN"]?.smartZoneOk, false);
  assert.equal(state.tickets["T-FIN"]?.spentUsd, 0.85);

  state = officeReducer(state, {
    id: "l-1",
    ts: 1030,
    t: "pipeline.lesson",
    ticketId: "T-FIN",
    category: "finops",
    lesson: "Compact handoffs at 40%.",
  });
  state = officeReducer(state, {
    id: "l-2",
    ts: 1040,
    t: "pipeline.lesson",
    ticketId: "T-FIN",
    category: "finops",
    lesson: "Compact handoffs at 40%.",
  });
  assert.equal(state.compoundLessons.length, 1);
});



test("resolveModelForRole resolves auto:<tier> aliases against catalogModels and OfficeConfigSchema rejects duplicate role IDs", async () => {
  const { resolveModelForRole, OfficeConfigSchema } = await import("../src/index.ts");
  const resolved = resolveModelForRole({
    provider: "claude",
    roleId: "be",
    activeModel: "auto:coding",
    catalogModels: [
      {
        id: "claude-haiku-4-5",
        label: "Haiku",
        tier: "fast",
        capabilitySummary: "fast",
        source: "live",
        available: true,
      },
      {
        id: "claude-sonnet-4-6",
        label: "Sonnet",
        tier: "coding",
        capabilitySummary: "coding",
        source: "live",
        available: true,
      },
    ],
  });
  assert.equal(resolved, "claude-sonnet-4-6");

  const dupRoles = [
    "em",
    "em",
    "tl",
    "fe",
    "be",
    "qa",
    "reviewer",
    "devops",
  ].map((id) => ({
    id,
    title: id.toUpperCase(),
    zone: "z",
    tint: "#112233",
    accessory: "mug",
    tools: ["read"],
    allowCommands: [],
  }));
  const cfgCheck = OfficeConfigSchema.safeParse({
    version: 1,
    office: {
      name: "Test",
      targetRepo: "./sandbox-repo",
      worktreesDir: "./.worktrees",
    },
    limits: { concurrency: { total: 4 } },
    roles: dupRoles,
  });
  assert.equal(cfgCheck.success, false);
});

test("officeReducer protects concurrent activeTool, cleans terminal approvals/agents, and guards task.row.updated", () => {
  let state = createInitialOfficeState();
  state = officeReducer(state, {
    id: "tr-t1",
    ts: 1000,
    t: "ticket.upsert",
    ticket: {
      id: "T-OLD",
      title: "Old finished ticket",
      description: "Done",
      size: "S",
      stage: "Done",
      assignee: "be",
      authorRole: "be",
      reviewRounds: 0,
      qaBounces: 0,
      spentUsd: 0,
      comments: [],
      createdAt: 1000,
      updatedAt: 1000,
    },
  });
  state = officeReducer(state, {
    id: "tr-t2",
    ts: 1010,
    t: "ticket.upsert",
    ticket: {
      id: "T-ACT",
      title: "Active ticket",
      description: "Running",
      size: "S",
      stage: "InProgress",
      assignee: "be",
      authorRole: "be",
      reviewRounds: 0,
      qaBounces: 0,
      spentUsd: 0,
      comments: [],
      createdAt: 1010,
      updatedAt: 1010,
    },
  });
  state = officeReducer(state, {
    id: "tr-st1",
    ts: 1015,
    t: "agent.status",
    agentId: "be",
    runId: "r-act",
    ticketId: "T-ACT",
    status: "writing",
    detail: "Coding",
    targetZone: "dev_pod_be",
  });
  state = officeReducer(state, {
    id: "tr-ts1",
    ts: 1016,
    t: "tool.start",
    agentId: "be",
    runId: "r-act",
    ticketId: "T-ACT",
    callId: "call-2",
    tool: "read",
    summary: "src/b.ts",
  });
  // Unmatched tool.end from an earlier parallel call must not clear active call-2.
  state = officeReducer(state, {
    id: "tr-te1",
    ts: 1017,
    t: "tool.end",
    agentId: "be",
    runId: "r-act",
    ticketId: "T-ACT",
    callId: "call-1",
    ok: true,
    preview: "done a.ts",
  });
  assert.equal(state.agents.be.activeTool?.callId, "call-2");

  // task.row.updated for terminal T-OLD must not hijack busy agent on T-ACT.
  state = officeReducer(state, {
    id: "tr-row-old",
    ts: 1018,
    t: "task.row.updated",
    row: {
      id: "T-OLD:be",
      ticketId: "T-OLD",
      order: 1,
      role: "be",
      provider: "claude",
      subAgentId: "sub-old",
      title: "Old work",
      artifactOrCmd: "old.ts",
      status: "done",
      outputPreview: "done",
      updatedAt: 1018,
    },
  });
  assert.equal(state.agents.be.currentTicketId, "T-ACT");

  // Pending approval on T-ACT should be cleared if T-ACT escalates cleanly.
  state = officeReducer(state, {
    id: "tr-appr",
    ts: 1020,
    t: "approval.req",
    reqId: "req-1",
    agentId: "be",
    runId: "r-act",
    ticketId: "T-ACT",
    kind: "command",
    action: "npm test",
    risk: "low",
    reason: "check",
  });
  assert.ok(state.approvals["req-1"]);

  state = officeReducer(state, {
    id: "tr-esc",
    ts: 1025,
    t: "ticket.upsert",
    ticket: {
      id: "T-ACT",
      title: "Active ticket",
      description: "Esc",
      size: "S",
      stage: "Escalated",
      assignee: "be",
      authorRole: "be",
      reviewRounds: 0,
      qaBounces: 0,
      spentUsd: 0,
      comments: [],
      createdAt: 1010,
      updatedAt: 1025,
    },
  });
  assert.equal(state.approvals["req-1"], undefined);
  assert.equal(state.agents.be.status, "error");
  assert.equal(state.agents.be.activeTool, null);
  assert.equal(state.agents.be.targetZone, null);

  state = officeReducer(state, {
    id: "tr-idle",
    ts: 1030,
    t: "agent.status",
    agentId: "be",
    runId: "r-act",
    status: "idle",
    detail: "Ready",
  });
  assert.equal(state.agents.be.targetZone, null);
  assert.equal(state.agents.be.activeTool, null);
});

test("roleRuntimes normalizes, resolves per worker role, and resets on provider change", () => {
  assert.equal(RoleRuntimeOverridesSchema.safeParse({ be: "default-harness", qa: "ai-sdk" }).success, true);
  assert.equal(RoleRuntimeOverridesSchema.safeParse({ unknown: "default-harness" }).success, false);

  const normalized = normalizeRoleRuntimes({ be: "default-harness", qa: null });
  assert.deepEqual(normalized, { be: "default-harness" });

  assert.equal(
    resolveRuntimeForRole({
      roleId: "be",
      activeRuntime: "ai-sdk",
      roleRuntimes: normalized,
    }),
    "default-harness"
  );
  assert.equal(
    resolveRuntimeForRole({
      roleId: "fe",
      activeRuntime: "ai-sdk",
      roleRuntimes: normalized,
    }),
    "ai-sdk"
  );

  let s = createInitialOfficeState();
  s = officeReducer(s, {
    id: "rr-1",
    ts: 2000,
    t: "provider.changed",
    provider: "claude",
    runtime: "ai-sdk",
    roleRuntimes: { be: "default-harness" },
  });
  assert.deepEqual(s.roleRuntimes, { be: "default-harness" });

  s = officeReducer(s, {
    id: "rr-2",
    ts: 2010,
    t: "provider.changed",
    provider: "gemini",
    runtime: "default-harness",
  });
  assert.deepEqual(s.roleRuntimes, {});
});
