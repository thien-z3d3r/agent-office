import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ALL_ROLE_IDS,
  createInitialOfficeState,
  officeReducer,
  type AgentRoleId,
  type RoleConfig,
} from "@agent-office/protocol";
import {
  computeStairY,
  createOfficeNavGrid,
  DIRECTOR_DESK_CENTER,
  findGridPath,
  findOfficePath3D,
  IntentQueue,
  resolveCharacterIntent,
  worldToCell,
  ZONE_COORDINATES,
} from "../../web/src/scene/nav-and-intent.ts";
import {
  LOFT,
  ROLE_DESK_PLACEMENTS,
  STAIRS,
} from "../../web/src/scene/world/constants.ts";
import { checkAssetBudgets } from "../../../assets/scripts/check_budgets.ts";
import { createOfficeSystem } from "../src/index.ts";
import { startOfficeHttpServer } from "../src/adapters/http/server.ts";

const rootDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../.."
);

test("Grid A* finds obstacle-free path around office desks and returns null when goal cell is blocked", () => {
  const grid = createOfficeNavGrid();
  const pathPoints = findGridPath(
    grid,
    { x: 8.2, z: 0.0 },
    { x: -11.6, z: -5.45 }
  );
  assert.ok(pathPoints && pathPoints.length > 5);
  for (const pt of pathPoints) {
    const cell = worldToCell(grid, pt);
    assert.equal(
      grid.blocked.has(`${cell.c},${cell.r}`),
      false,
      `Path stepped onto blocked desk cell ${cell.c},${cell.r}`
    );
  }

  const blockedGoal = findGridPath(
    grid,
    { x: 8.2, z: 0.0 },
    { x: 13.7, z: 10.5 }
  );
  assert.equal(blockedGoal, null);
});

test("createOfficeNavGrid covers 36x26 layout around actual desks and findGridPath re-scores open nodes on shorter paths", () => {
  const grid = createOfficeNavGrid();
  assert.equal(grid.cols, 36);
  assert.equal(grid.rows, 26);
  assert.equal(grid.originX, -18);
  assert.equal(grid.originZ, -13);

  // Meeting table at (13.7, 10.5) must be blocked; role seat behind EM desk at (-11.6, -5.45) must be walkable.
  const seatCell = worldToCell(grid, { x: -11.6, z: -5.45 });
  assert.equal(grid.blocked.has(`${seatCell.c},${seatCell.r}`), false);
  const meetingTableGoal = findGridPath(
    grid,
    { x: -11.6, z: -5.45 },
    { x: 13.7, z: 10.5 }
  );
  assert.equal(meetingTableGoal, null);

  const toMeetingSeat = findGridPath(
    grid,
    { x: -11.6, z: -5.45 },
    { x: 12.1, z: 9.2 }
  );
  assert.ok(toMeetingSeat && toMeetingSeat.length > 5);

  // Verify A* open-list score updates when a shorter path reaches an already-queued cell.
  const customGrid = {
    cols: 5,
    rows: 3,
    cellSize: 1,
    originX: 0,
    originZ: 0,
    blocked: new Set(["1,1", "2,1", "3,1"]),
  };
  const customPath = findGridPath(customGrid, { x: 0.5, z: 0.5 }, { x: 4.5, z: 2.5 });
  assert.ok(customPath);
  assert.equal(customPath.length, 6);
});

test("IntentQueue enforces 600ms minimum dwell and collapses backlogs larger than 3", () => {
  const pmRole = {
    id: "pm" as const,
    title: "Product Manager",
    zone: "planning_pod_pm",
    tint: "#ec4899",
    accessory: "sticky_pad",
    tools: ["read"],
    allowCommands: [],
  };

  const makeIntent = (
    status: "idle" | "thinking" | "reading" | "writing" | "done" | "error"
  ) =>
    resolveCharacterIntent(pmRole, {
      id: "pm",
      status,
      detail: "",
      currentTicketId: null,
      targetZone: null,
      streamBuffer: "",
      activeTool: null,
      inTok: 0,
      outTok: 0,
      costUsd: 0,
    });

  const q = new IntentQueue(600, 3);
  const first = q.enqueue(makeIntent("idle"), 1000);
  assert.equal(first.status, "idle");

  q.enqueue(makeIntent("thinking"), 1100);
  q.enqueue(makeIntent("reading"), 1150);
  q.enqueue(makeIntent("writing"), 1200);
  q.enqueue(makeIntent("error"), 1250);
  const stillFirst = q.enqueue(makeIntent("done"), 1300);

  assert.equal(stillFirst.status, "idle");
  assert.equal(q.getQueueLength(), 1);

  const afterDwell = q.tick(1700);
  assert.equal(afterDwell.status, "done");
  assert.equal(afterDwell.arrivalClip, "Cheer");
});

test("Blender GLB asset budget checker passes on exported models and fails on empty directory", () => {
  const modelsDir = path.join(rootDir, "apps/web/public/models");
  const validErrors = checkAssetBudgets(modelsDir);
  assert.deepEqual(validErrors, []);

  const invalidErrors = checkAssetBudgets(os.tmpdir());
  assert.ok(invalidErrors.length >= 2);
});

test("Built 3D web application and GLB models are served over HTTP alongside fixture replay", async () => {
  const sys = createOfficeSystem({ dbPath: ":memory:" });
  const handle = await startOfficeHttpServer({
    orchestrator: sys.orchestrator,
    secrets: sys.store,
    fixturesDir: path.join(rootDir, "apps/server/fixtures"),
    staticDir: path.join(rootDir, "apps/web/dist"),
    host: "127.0.0.1",
    port: 0,
  });

  try {
    const baseUrl = `http://127.0.0.1:${handle.port}`;
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const htmlText = await htmlRes.text();
    assert.ok(htmlText.includes("Agent Office"));

    const modelNames = [
      "character_base.glb",
      "office_kit.glb",
      "desk_props.glb",
      "kitchen.glb",
      "lounge.glb",
      "plants.glb",
      "dog-corgi.glb",
    ];
    for (const modelName of modelNames) {
      const glbRes = await fetch(`${baseUrl}/models/${modelName}`);
      assert.equal(glbRes.status, 200, `Failed to serve ${modelName}`);
      assert.equal(glbRes.headers.get("content-type"), "model/gltf-binary");
      const glbBuf = Buffer.from(await glbRes.arrayBuffer());
      assert.equal(glbBuf.readUInt32LE(0), 0x46546c67);
    }

    const providerRes = await fetch(`${baseUrl}/api/provider`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "kimi_code" }),
    });
    assert.equal(providerRes.status, 200);
    assert.equal(sys.orchestrator.getSnapshot().activeProvider, "kimi_code");

    const fixtureRes = await fetch(`${baseUrl}/api/fixtures/l-ticket-handoff`, {
      method: "POST",
    });
    assert.equal(fixtureRes.status, 200);
    const snapAfterFixture = sys.orchestrator.getSnapshot();
    assert.equal(snapAfterFixture.tickets["T-202"]?.stage, "Done");
    const taskRows = Object.values(snapAfterFixture.taskTable);
    assert.ok(taskRows.length >= 6);
    for (const row of taskRows) {
      assert.equal(row.provider, "kimi_code");
      assert.ok(row.subAgentId.startsWith("sub-kimi_code-"));
    }

    const standupRes = await fetch(`${baseUrl}/api/standup`, {
      method: "POST",
    });
    assert.equal(standupRes.status, 200);
    const standupJson = (await standupRes.json()) as {
      ok: boolean;
      event: { summary: string };
    };
    assert.equal(standupJson.ok, true);
    assert.ok(standupJson.event.summary.includes("Daily Standup"));
  } finally {
    await handle.close();
  }
});

const TEST_ZONE_BY_ROLE: Record<AgentRoleId, string> = {
  em: "em_glass_office",
  pm: "planning_pod_pm",
  tl: "planning_pod_tl",
  fe: "dev_pod_fe",
  be: "dev_pod_be",
  qa: "qa_lab",
  reviewer: "review_desk",
  devops: "server_rack_corner",
};

function makeTestRole(id: AgentRoleId): RoleConfig {
  return {
    id,
    title: id.toUpperCase(),
    zone: TEST_ZONE_BY_ROLE[id],
    tint: "#6366f1",
    accessory: "none",
    tools: ["read"],
    allowCommands: [],
  };
}

test("Handoff targets stand clear of recipient chairs in walkable aisles and distinct senders do not overlap", () => {
  const grid = createOfficeNavGrid();
  const emRole = makeTestRole("em");
  const pmRole = makeTestRole("pm");
  const beSeat = ZONE_COORDINATES["dev_pod_be"]!;

  const emHandoff = resolveCharacterIntent(emRole, {
    id: "em",
    status: "handoff",
    detail: "",
    currentTicketId: "T-1",
    targetZone: "role_be",
    streamBuffer: "",
    activeTool: null,
    inTok: 0,
    outTok: 0,
    costUsd: 0,
  });
  const pmHandoff = resolveCharacterIntent(pmRole, {
    id: "pm",
    status: "handoff",
    detail: "",
    currentTicketId: "T-1",
    targetZone: "role_be",
    streamBuffer: "",
    activeTool: null,
    inTok: 0,
    outTok: 0,
    costUsd: 0,
  });

  assert.equal(emHandoff.targetY, 0);
  const emDist = Math.hypot(
    emHandoff.targetPos.x - beSeat.x,
    emHandoff.targetPos.z - beSeat.z
  );
  const pmDist = Math.hypot(
    pmHandoff.targetPos.x - beSeat.x,
    pmHandoff.targetPos.z - beSeat.z
  );
  assert.ok(emDist >= 1.0, `EM handoff overlapped BE seat: dist=${emDist}`);
  assert.ok(pmDist >= 1.0, `PM handoff overlapped BE seat: dist=${pmDist}`);

  const senderDist = Math.hypot(
    emHandoff.targetPos.x - pmHandoff.targetPos.x,
    emHandoff.targetPos.z - pmHandoff.targetPos.z
  );
  assert.ok(senderDist >= 0.4, "Distinct senders overlapped at handoff");

  assert.deepEqual(emHandoff.facingPos, {
    x: ROLE_DESK_PLACEMENTS.be.x,
    z: ROLE_DESK_PLACEMENTS.be.z,
  });

  const emCell = worldToCell(grid, emHandoff.targetPos);
  assert.equal(grid.blocked.has(`${emCell.c},${emCell.r}`), false);
});

test("waiting_approval routes workers up the stairs onto distinct non-overlapping Director Loft spots and back down cleanly", () => {
  const grid = createOfficeNavGrid();
  const loftIntents = ALL_ROLE_IDS.map((roleId) => {
    const role = makeTestRole(roleId);
    return resolveCharacterIntent(role, {
      id: roleId,
      status: "waiting_approval",
      detail: "",
      currentTicketId: "T-1",
      targetZone: "director_desk",
      streamBuffer: "",
      activeTool: null,
      inTok: 0,
      outTok: 0,
      costUsd: 0,
    });
  });

  for (const intent of loftIntents) {
    assert.equal(intent.targetY, LOFT.y);
    assert.ok(intent.targetPos.x >= LOFT.minX + 1.5 && intent.targetPos.x <= LOFT.maxX - 1.5);
    assert.ok(intent.targetPos.z >= LOFT.minZ + 0.8 && intent.targetPos.z <= LOFT.maxZ - 1.0);
    assert.deepEqual(intent.facingPos, DIRECTOR_DESK_CENTER);
  }

  for (let i = 0; i < loftIntents.length; i++) {
    for (let j = i + 1; j < loftIntents.length; j++) {
      const d = Math.hypot(
        loftIntents[i]!.targetPos.x - loftIntents[j]!.targetPos.x,
        loftIntents[i]!.targetPos.z - loftIntents[j]!.targetPos.z
      );
      assert.ok(d >= 0.75, `Loft waiting positions ${i} and ${j} too close: ${d}`);
    }
  }

  const beSeat = ZONE_COORDINATES["dev_pod_be"]!;
  const beLoft = loftIntents[ALL_ROLE_IDS.indexOf("be")]!;
  const upPath = findOfficePath3D(
    grid,
    { x: beSeat.x, y: 0, z: beSeat.z },
    { x: beLoft.targetPos.x, y: beLoft.targetY, z: beLoft.targetPos.z }
  );
  assert.ok(upPath.some((pt) => pt.y === 0 && pt.x < STAIRS.fromX));
  assert.ok(upPath.some((pt) => pt.y === LOFT.y && pt.x > STAIRS.toX));
  assert.equal(upPath[upPath.length - 1]!.y, LOFT.y);
  assert.equal(computeStairY(STAIRS.fromX), 0);
  assert.equal(computeStairY((STAIRS.fromX + STAIRS.toX) / 2), LOFT.y / 2);
  assert.equal(computeStairY(STAIRS.toX), LOFT.y);

  const downPath = findOfficePath3D(
    grid,
    { x: beLoft.targetPos.x, y: LOFT.y, z: beLoft.targetPos.z },
    { x: beSeat.x, y: 0, z: beSeat.z }
  );
  const footIdx = downPath.findIndex((pt) => pt.y === 0 && pt.x < STAIRS.fromX);
  assert.ok(footIdx > 0);
  for (let k = footIdx; k < downPath.length; k++) {
    const cell = worldToCell(grid, downPath[k]!);
    assert.equal(grid.blocked.has(`${cell.c},${cell.r}`), false);
  }
  assert.equal(downPath[downPath.length - 1]!.y, 0);
});

test("officeReducer releases handoff senders when recipients request approval, receive decisions, complete, or chain handoffs", () => {
  const base = createInitialOfficeState();
  const afterHandoff = officeReducer(base, {
    id: "ev-1",
    t: "handoff",
    ts: 10,
    ticketId: "T-7",
    from: "em",
    to: "be",
    stage: "InProgress",
    note: "EM assigned T-7 to BE",
  });
  assert.equal(afterHandoff.agents.em.status, "handoff");
  assert.equal(afterHandoff.agents.em.targetZone, "role_be");

  const afterApprovalReq = officeReducer(afterHandoff, {
    id: "ev-2",
    t: "approval.req",
    ts: 20,
    reqId: "req-1",
    agentId: "be",
    runId: "run-1",
    ticketId: "T-7",
    kind: "command",
    action: "npm run dev",
    risk: "low",
    reason: "Run dev server",
  });
  assert.equal(afterApprovalReq.agents.be.status, "waiting_approval");
  assert.equal(afterApprovalReq.agents.em.status, "done");
  assert.equal(afterApprovalReq.agents.em.targetZone, null);

  const afterApprovalRes = officeReducer(afterHandoff, {
    id: "ev-2b",
    t: "approval.res",
    ts: 22,
    reqId: "req-1",
    approved: true,
    resolvedBy: "director",
  });
  assert.equal(afterApprovalRes.agents.em.status, "handoff");

  const reqOnClean = officeReducer(afterHandoff, {
    id: "ev-2c",
    t: "approval.req",
    ts: 21,
    reqId: "req-2",
    agentId: "be",
    runId: "run-1",
    ticketId: "T-7",
    kind: "command",
    action: "npm test",
    risk: "low",
    reason: "Run tests",
  });
  const afterDecisionRelease = officeReducer(
    {
      ...reqOnClean,
      agents: {
        ...reqOnClean.agents,
        em: { ...reqOnClean.agents.em, status: "handoff", targetZone: "role_be" },
      },
    },
    {
      id: "ev-2d",
      t: "approval.res",
      ts: 23,
      reqId: "req-2",
      approved: true,
      resolvedBy: "director",
    }
  );
  assert.equal(afterDecisionRelease.agents.be.status, "thinking");
  assert.equal(afterDecisionRelease.agents.em.status, "done");
  assert.equal(afterDecisionRelease.agents.em.targetZone, null);

  const afterSecondHandoff = officeReducer(afterHandoff, {
    id: "ev-3",
    t: "handoff",
    ts: 25,
    ticketId: "T-7",
    from: "be",
    to: "reviewer",
    stage: "Review",
    note: "Ready for review",
  });
  assert.equal(afterSecondHandoff.agents.em.status, "done");
  assert.equal(afterSecondHandoff.agents.em.targetZone, null);
  assert.equal(afterSecondHandoff.agents.be.status, "handoff");
  assert.equal(afterSecondHandoff.agents.be.targetZone, "role_reviewer");

  const afterReviewerDone = officeReducer(afterSecondHandoff, {
    id: "ev-4",
    t: "agent.status",
    ts: 30,
    agentId: "reviewer",
    runId: "run-2",
    status: "done",
    ticketId: "T-7",
    detail: "Review complete",
  });
  assert.equal(afterReviewerDone.agents.be.status, "done");
  assert.equal(afterReviewerDone.agents.be.targetZone, null);
});
