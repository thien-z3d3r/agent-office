import type {
  AgentLiveState,
  AgentRoleId,
  AgentStatus,
  RoleConfig,
} from "@agent-office/protocol";
import {
  FLOOR,
  LOFT,
  MEETING_OFFSETS,
  MEETING_ROOM,
  MEETING_TABLE,
  ROLE_DESK_PLACEMENTS,
  STAIRS,
} from "./world/constants.ts";

export interface Vec2 {
  x: number;
  z: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

function deskSeatPos(roleId: AgentRoleId): Vec2 {
  const d = ROLE_DESK_PLACEMENTS[roleId];
  const signZ = d.rotY === 0 ? 1 : -1;
  return { x: d.x, z: Number((d.z + 0.9 * signZ).toFixed(2)) };
}

function deskVisitorPos(roleId: AgentRoleId): Vec2 {
  const d = ROLE_DESK_PLACEMENTS[roleId];
  const signZ = d.rotY === 0 ? 1 : -1;
  return { x: d.x, z: Number((d.z + 2.05 * signZ).toFixed(2)) };
}

export const DIRECTOR_DESK_CENTER: Vec2 = { x: 13.9, z: 10.3 };

const ROLE_DIRECTOR_VISITOR_OFFSETS: Record<AgentRoleId, Vec2> = {
  be: { x: 13.9, z: 9.0 },
  fe: { x: 13.1, z: 9.0 },
  devops: { x: 14.7, z: 9.0 },
  qa: { x: 12.3, z: 9.15 },
  reviewer: { x: 15.5, z: 9.15 },
  tl: { x: 11.8, z: 9.85 },
  pm: { x: 16.0, z: 9.85 },
  em: { x: 11.8, z: 10.65 },
};

const ROLE_HANDOFF_LANE: Record<AgentRoleId, number> = {
  em: -0.45,
  pm: 0,
  tl: 0.45,
  fe: -0.45,
  be: 0,
  qa: 0.45,
  reviewer: -0.45,
  devops: 0.45,
};

export const ZONE_COORDINATES: Record<string, Vec2> = {
  em_glass_office: deskSeatPos("em"),
  planning_pod_pm: deskSeatPos("pm"),
  planning_pod_tl: deskSeatPos("tl"),
  dev_pod_fe: deskSeatPos("fe"),
  dev_pod_be: deskSeatPos("be"),
  qa_lab: deskSeatPos("qa"),
  review_desk: deskSeatPos("reviewer"),
  server_rack_corner: deskSeatPos("devops"),
  whiteboard: { x: -6.0, z: -10.5 },
  kanban_wall: { x: 0.0, z: -10.5 },
  device_wall: { x: 6.0, z: -10.5 },
  server_rack: { x: 14.0, z: -10.0 },
  meeting_room: { x: MEETING_TABLE.x, z: 9.2 },
  lounge: { x: 8.2, z: 0.0 },
  director_desk: { x: 13.9, z: 9.0 },
  role_em: deskVisitorPos("em"),
  role_pm: deskVisitorPos("pm"),
  role_tl: deskVisitorPos("tl"),
  role_fe: deskVisitorPos("fe"),
  role_be: deskVisitorPos("be"),
  role_qa: deskVisitorPos("qa"),
  role_reviewer: deskVisitorPos("reviewer"),
  role_devops: deskVisitorPos("devops"),
};

const ROLE_LOUNGE_OFFSETS: Record<AgentRoleId, Vec2> = {
  em: { x: 7.2, z: -1.5 },
  pm: { x: 8.4, z: -1.5 },
  tl: { x: 7.2, z: -0.5 },
  fe: { x: 8.4, z: -0.5 },
  be: { x: 7.2, z: 0.5 },
  qa: { x: 8.4, z: 0.5 },
  reviewer: { x: 7.2, z: 1.5 },
  devops: { x: 8.4, z: 1.5 },
};

const ROLE_MEETING_OFFSETS: Record<AgentRoleId, Vec2> = {
  em: { x: MEETING_OFFSETS.em[0], z: MEETING_OFFSETS.em[1] },
  pm: { x: MEETING_OFFSETS.pm[0], z: MEETING_OFFSETS.pm[1] },
  tl: { x: MEETING_OFFSETS.tl[0], z: MEETING_OFFSETS.tl[1] },
  fe: { x: MEETING_OFFSETS.fe[0], z: MEETING_OFFSETS.fe[1] },
  be: { x: MEETING_OFFSETS.be[0], z: MEETING_OFFSETS.be[1] },
  qa: { x: MEETING_OFFSETS.qa[0], z: MEETING_OFFSETS.qa[1] },
  reviewer: { x: MEETING_OFFSETS.reviewer[0], z: MEETING_OFFSETS.reviewer[1] },
  devops: { x: MEETING_OFFSETS.devops[0], z: MEETING_OFFSETS.devops[1] },
};

export interface NavGrid {
  cols: number;
  rows: number;
  cellSize: number;
  originX: number;
  originZ: number;
  blocked: Set<string>;
}

export function createOfficeNavGrid(): NavGrid {
  const cellSize = 1.0;
  const cols = FLOOR.maxX - FLOOR.minX;
  const rows = FLOOR.maxZ - FLOOR.minZ;
  const originX = FLOOR.minX;
  const originZ = FLOOR.minZ;
  const blocked = new Set<string>();

  const blockRect = (
    minX: number,
    maxX: number,
    minZ: number,
    maxZ: number
  ) => {
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const wx = originX + c + 0.5;
        const wz = originZ + r + 0.5;
        if (wx >= minX && wx <= maxX && wz >= minZ && wz <= maxZ) {
          blocked.add(`${c},${r}`);
        }
      }
    }
  };

  // Block role desk clusters cleanly while keeping north/south seat rows walkable.
  blockRect(-12.7, -8.3, -4.9, -3.1);
  blockRect(-3.7, 0.7, -4.9, -3.1);

  // Sub-agent workstation clusters.
  blockRect(-12.7, -8.3, 3.1, 4.9);
  blockRect(-3.7, 0.7, 3.1, 4.9);

  // Meeting room conference table (between north chairs z=9.2 and south chairs z=11.8).
  blockRect(
    MEETING_TABLE.x - MEETING_TABLE.width / 2,
    MEETING_TABLE.x + MEETING_TABLE.width / 2,
    MEETING_TABLE.z - MEETING_TABLE.depth / 2,
    MEETING_TABLE.z + MEETING_TABLE.depth / 2
  );

  // Meeting room partition wall along z=8.15 except sliding doorway opening.
  blockRect(MEETING_ROOM.minX, MEETING_ROOM.door.x0 - 0.1, 8.0, 8.9);
  blockRect(MEETING_ROOM.door.x1 + 0.1, MEETING_ROOM.maxX, 8.0, 8.9);

  // Lounge sofa & coffee table + kitchen counter + solid staircase base.
  blockRect(9.9, 11.1, -1.1, 1.1);
  blockRect(12.3, 13.7, -0.6, 0.6);
  blockRect(-17.0, -12.0, 11.1, 12.8);
  blockRect(STAIRS.fromX + 0.1, STAIRS.toX - 0.1, STAIRS.minZ, STAIRS.maxZ);

  return { cols, rows, cellSize, originX, originZ, blocked };
}

export function worldToCell(
  grid: NavGrid,
  pos: Vec2
): { c: number; r: number } {
  const c = Math.max(
    0,
    Math.min(grid.cols - 1, Math.floor((pos.x - grid.originX) / grid.cellSize))
  );
  const r = Math.max(
    0,
    Math.min(grid.rows - 1, Math.floor((pos.z - grid.originZ) / grid.cellSize))
  );
  return { c, r };
}

export function cellToWorld(grid: NavGrid, c: number, r: number): Vec2 {
  return {
    x: grid.originX + (c + 0.5) * grid.cellSize,
    z: grid.originZ + (r + 0.5) * grid.cellSize,
  };
}

export function findGridPath(
  grid: NavGrid,
  startWorld: Vec2,
  goalWorld: Vec2
): Vec2[] | null {
  const start = worldToCell(grid, startWorld);
  const goal = worldToCell(grid, goalWorld);
  const startKey = `${start.c},${start.r}`;
  const goalKey = `${goal.c},${goal.r}`;

  if (grid.blocked.has(goalKey)) {
    return null;
  }
  if (startKey === goalKey) {
    return [goalWorld];
  }

  const open: Array<{ c: number; r: number; g: number; f: number }> = [
    {
      c: start.c,
      r: start.r,
      g: 0,
      f: Math.abs(goal.c - start.c) + Math.abs(goal.r - start.r),
    },
  ];
  const cameFrom = new Map<string, string>();
  const gScore = new Map<string, number>([[startKey, 0]]);
  const closed = new Set<string>();

  const dirs: Array<[number, number]> = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];

  while (open.length > 0) {
    open.sort((a, b) => a.f - b.f);
    const current = open.shift()!;
    const currentKey = `${current.c},${current.r}`;

    if (currentKey === goalKey) {
      const pathCells: Vec2[] = [];
      let curr: string | undefined = goalKey;
      while (curr && curr !== startKey) {
        const [cc, rr] = curr.split(",").map(Number);
        pathCells.push(cellToWorld(grid, cc!, rr!));
        curr = cameFrom.get(curr);
      }
      pathCells.reverse();
      pathCells[pathCells.length - 1] = goalWorld;
      return pathCells;
    }

    closed.add(currentKey);

    for (const [dc, dr] of dirs) {
      const nc = current.c + dc;
      const nr = current.r + dr;
      if (nc < 0 || nc >= grid.cols || nr < 0 || nr >= grid.rows) continue;
      const nKey = `${nc},${nr}`;
      if (closed.has(nKey)) continue;
      if (grid.blocked.has(nKey) && nKey !== goalKey) continue;

      const tentativeG = current.g + 1;
      if (tentativeG < (gScore.get(nKey) ?? Infinity)) {
        cameFrom.set(nKey, currentKey);
        gScore.set(nKey, tentativeG);
        const h = Math.abs(goal.c - nc) + Math.abs(goal.r - nr);
        const existing = open.find((n) => n.c === nc && n.r === nr);
        if (!existing) {
          open.push({ c: nc, r: nr, g: tentativeG, f: tentativeG + h });
        } else {
          existing.g = tentativeG;
          existing.f = tentativeG + h;
        }
      }
    }
  }

  return null;
}

const STAIR_CENTER_Z = Number(((STAIRS.minZ + STAIRS.maxZ) / 2).toFixed(2));
const STAIR_FOOT: Vec3 = {
  x: Number((STAIRS.fromX - 0.55).toFixed(2)),
  y: 0,
  z: STAIR_CENTER_Z,
};
const STAIR_TOP: Vec3 = {
  x: Number((STAIRS.toX + 0.55).toFixed(2)),
  y: LOFT.y,
  z: STAIR_CENTER_Z,
};
const LOFT_LANDING: Vec3 = { x: 11.4, y: LOFT.y, z: 10.3 };
const LOFT_FRONT_CORNER: Vec3 = { x: 11.6, y: LOFT.y, z: 9.0 };
const LOFT_EAST_CORNER: Vec3 = { x: 16.0, y: LOFT.y, z: 9.0 };

export function computeStairY(x: number): number {
  const ratio = Math.max(
    0,
    Math.min(1, (x - STAIRS.fromX) / (STAIRS.toX - STAIRS.fromX))
  );
  return ratio * LOFT.y;
}

export function isOnStairBand(x: number, z: number): boolean {
  return (
    x >= STAIRS.fromX - 0.6 &&
    x <= STAIRS.toX + 0.6 &&
    z >= STAIRS.minZ - 0.35 &&
    z <= STAIRS.maxZ + 0.35
  );
}

function appendGroundSegment(
  grid: NavGrid,
  from: Vec2,
  to: Vec2,
  toY: number,
  out: Vec3[]
): void {
  const path2D = findGridPath(grid, from, to);
  if (!path2D || path2D.length === 0) {
    out.push({ x: to.x, y: toY, z: to.z });
    return;
  }
  for (let i = 0; i < path2D.length; i++) {
    const pt = path2D[i]!;
    out.push({ x: pt.x, y: i === path2D.length - 1 ? toY : 0, z: pt.z });
  }
}

export function findOfficePath3D(
  grid: NavGrid,
  start: Vec3,
  goal: Vec3
): Vec3[] {
  const startOnLoft = start.y >= LOFT.y * 0.5;
  const startOnStairs = start.y > 0.05 && start.y < LOFT.y - 0.05;
  const goalOnLoft = goal.y >= LOFT.y * 0.5;

  if (!startOnLoft && !startOnStairs && !goalOnLoft) {
    const out: Vec3[] = [];
    appendGroundSegment(grid, start, goal, goal.y, out);
    return out;
  }

  const out: Vec3[] = [];

  if (goalOnLoft && !startOnLoft) {
    if (!startOnStairs) {
      appendGroundSegment(grid, start, STAIR_FOOT, 0, out);
    } else {
      out.push({ ...STAIR_TOP });
    }
    if (out.length === 0 || out[out.length - 1]!.y < LOFT.y * 0.5) {
      out.push({ ...STAIR_TOP });
    }
    out.push({ ...LOFT_LANDING });
    if (goal.x > 15.2 && goal.z > 9.4) {
      out.push({ ...LOFT_FRONT_CORNER }, { ...LOFT_EAST_CORNER }, goal);
    } else if (goal.z < 9.6 && goal.x > 12.0) {
      out.push({ ...LOFT_FRONT_CORNER }, goal);
    } else {
      out.push(goal);
    }
    return out;
  }

  if (startOnLoft && goalOnLoft) {
    const crossingWestToEast = start.x < 12.4 && goal.x > 15.2 && goal.z > 9.4;
    const crossingEastToWest = start.x > 15.2 && start.z > 9.4 && goal.x < 12.4;
    if (crossingWestToEast) {
      return [{ ...LOFT_FRONT_CORNER }, { ...LOFT_EAST_CORNER }, goal];
    }
    if (crossingEastToWest) {
      return [{ ...LOFT_EAST_CORNER }, { ...LOFT_FRONT_CORNER }, goal];
    }
    return [goal];
  }

  if (startOnLoft) {
    if (start.x > 15.2 && start.z > 9.4) {
      out.push({ ...LOFT_EAST_CORNER }, { ...LOFT_FRONT_CORNER });
    } else if (start.z < 9.6 && start.x > 12.0) {
      out.push({ ...LOFT_FRONT_CORNER });
    }
    out.push({ ...LOFT_LANDING }, { ...STAIR_TOP });
  }
  out.push({ ...STAIR_FOOT });
  appendGroundSegment(grid, STAIR_FOOT, goal, goal.y, out);
  return out;
}

export type AnimationClipName =
  | "Idle"
  | "Walk"
  | "Walk_Carry"
  | "Sit_Idle"
  | "Sit_Type"
  | "Read"
  | "Type_Standing"
  | "Raise_Hand"
  | "Cheer"
  | "Defeated"
  | "Drink";

export interface CharacterIntent {
  status: AgentStatus;
  targetPos: Vec2;
  targetY: number;
  facingPos?: Vec2;
  walkClip: "Walk" | "Walk_Carry";
  arrivalClip: AnimationClipName;
  timeScale: number;
  carryFolder: boolean;
  loopOnce: boolean;
}

export function resolveCharacterIntent(
  role: RoleConfig,
  live: AgentLiveState
): CharacterIntent {
  const deskPos = ZONE_COORDINATES[role.zone] ?? deskSeatPos(role.id);

  switch (live.status) {
    case "idle":
      return {
        status: "idle",
        targetPos: ROLE_LOUNGE_OFFSETS[role.id],
        targetY: 0,
        walkClip: "Walk",
        arrivalClip: role.id === "be" || role.id === "em" ? "Drink" : "Idle",
        timeScale: 1.0,
        carryFolder: false,
        loopOnce: false,
      };
    case "thinking":
      return {
        status: "thinking",
        targetPos: deskPos,
        targetY: 0,
        walkClip: "Walk",
        arrivalClip: "Sit_Idle",
        timeScale: 1.0,
        carryFolder: false,
        loopOnce: false,
      };
    case "reading":
      return {
        status: "reading",
        targetPos: deskPos,
        targetY: 0,
        walkClip: "Walk",
        arrivalClip: "Read",
        timeScale: 1.0,
        carryFolder: false,
        loopOnce: false,
      };
    case "writing":
      return {
        status: "writing",
        targetPos:
          role.id === "pm"
            ? ZONE_COORDINATES["whiteboard"]!
            : deskPos,
        targetY: 0,
        walkClip: "Walk",
        arrivalClip: role.id === "pm" ? "Type_Standing" : "Sit_Type",
        timeScale: 1.5,
        carryFolder: false,
        loopOnce: false,
      };
    case "executing":
    case "browsing":
      return {
        status: live.status,
        targetPos:
          role.id === "devops"
            ? ZONE_COORDINATES["server_rack"]!
            : role.id === "qa"
              ? ZONE_COORDINATES["device_wall"]!
              : deskPos,
        targetY: 0,
        walkClip: "Walk",
        arrivalClip: "Type_Standing",
        timeScale: 1.2,
        carryFolder: false,
        loopOnce: false,
      };
    case "waiting_approval":
      return {
        status: "waiting_approval",
        targetPos: ROLE_DIRECTOR_VISITOR_OFFSETS[role.id],
        targetY: LOFT.y,
        facingPos: DIRECTOR_DESK_CENTER,
        walkClip: "Walk_Carry",
        arrivalClip: "Raise_Hand",
        timeScale: 1.0,
        carryFolder: true,
        loopOnce: false,
      };
    case "handoff": {
      const targetRoleId = live.targetZone?.startsWith("role_")
        ? (live.targetZone.slice(5) as AgentRoleId)
        : null;
      const recipientPlacement =
        targetRoleId && targetRoleId in ROLE_DESK_PLACEMENTS
          ? ROLE_DESK_PLACEMENTS[targetRoleId]
          : null;
      let targetZonePos: Vec2;
      let facingPos: Vec2 | undefined;
      if (recipientPlacement && targetRoleId) {
        const visitorBase = deskVisitorPos(targetRoleId);
        targetZonePos = {
          x: Number((visitorBase.x + ROLE_HANDOFF_LANE[role.id]).toFixed(2)),
          z: visitorBase.z,
        };
        facingPos = { x: recipientPlacement.x, z: recipientPlacement.z };
      } else {
        targetZonePos =
          (live.targetZone ? ZONE_COORDINATES[live.targetZone] : undefined) ??
          deskPos;
      }
      return {
        status: "handoff",
        targetPos: targetZonePos,
        targetY: 0,
        facingPos,
        walkClip: "Walk_Carry",
        arrivalClip: "Idle",
        timeScale: 1.15,
        carryFolder: true,
        loopOnce: false,
      };
    }
    case "standup":
      return {
        status: "standup",
        targetPos: ROLE_MEETING_OFFSETS[role.id],
        targetY: 0,
        walkClip: "Walk",
        arrivalClip: "Idle",
        timeScale: 1.0,
        carryFolder: false,
        loopOnce: false,
      };
    case "error":
      return {
        status: "error",
        targetPos: deskPos,
        targetY: 0,
        walkClip: "Walk",
        arrivalClip: "Defeated",
        timeScale: 1.0,
        carryFolder: false,
        loopOnce: false,
      };
    case "done":
      return {
        status: "done",
        targetPos: deskPos,
        targetY: 0,
        walkClip: "Walk",
        arrivalClip: "Cheer",
        timeScale: 1.0,
        carryFolder: false,
        loopOnce: true,
      };
  }
}

export class IntentQueue {
  private readonly minDwellMs: number;
  private readonly maxBacklog: number;
  private current: CharacterIntent | null = null;
  private currentStartedAt: number = 0;
  private collapsedInCurrentWindow: boolean = false;
  private queue: CharacterIntent[] = [];

  constructor(minDwellMs: number = 600, maxBacklog: number = 3) {
    this.minDwellMs = minDwellMs;
    this.maxBacklog = maxBacklog;
  }

  enqueue(intent: CharacterIntent, now: number = Date.now()): CharacterIntent {
    if (!this.current) {
      this.current = intent;
      this.currentStartedAt = now;
      return this.current;
    }

    const tail =
      this.queue.length > 0 ? this.queue[this.queue.length - 1]! : this.current;
    if (
      tail.status === intent.status &&
      tail.targetPos.x === intent.targetPos.x &&
      tail.targetPos.z === intent.targetPos.z &&
      tail.targetY === intent.targetY
    ) {
      return this.tick(now);
    }

    this.queue.push(intent);

    if (this.collapsedInCurrentWindow || this.queue.length > this.maxBacklog) {
      this.collapsedInCurrentWindow = true;
      this.queue = [intent];
    }

    return this.tick(now);
  }

  tick(now: number = Date.now()): CharacterIntent {
    if (!this.current) {
      throw new Error("IntentQueue is empty");
    }
    if (
      this.queue.length > 0 &&
      now - this.currentStartedAt >= this.minDwellMs
    ) {
      this.current = this.queue.shift()!;
      this.currentStartedAt = now;
      this.collapsedInCurrentWindow = false;
    }
    return this.current;
  }

  getQueueLength(): number {
    return this.queue.length;
  }
}
