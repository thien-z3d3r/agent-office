import type {
  AgentLiveState,
  AgentRoleId,
  AgentStatus,
  RoleConfig,
} from "@agent-office/protocol";
import {
  FLOOR,
  MEETING_OFFSETS,
  MEETING_ROOM,
  MEETING_TABLE,
  ROLE_DESK_PLACEMENTS,
} from "./world/constants.ts";

export interface Vec2 {
  x: number;
  z: number;
}

function deskSeatPos(roleId: AgentRoleId): Vec2 {
  const d = ROLE_DESK_PLACEMENTS[roleId];
  const signZ = d.rotY === 0 ? 1 : -1;
  return { x: d.x, z: Number((d.z + 0.9 * signZ).toFixed(2)) };
}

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
  director_desk: { x: 4.5, z: 9.5 },
  role_em: deskSeatPos("em"),
  role_pm: deskSeatPos("pm"),
  role_tl: deskSeatPos("tl"),
  role_fe: deskSeatPos("fe"),
  role_be: deskSeatPos("be"),
  role_qa: deskSeatPos("qa"),
  role_reviewer: deskSeatPos("reviewer"),
  role_devops: deskSeatPos("devops"),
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

  // Lounge sofa & coffee table + kitchen counter.
  blockRect(9.9, 11.1, -1.1, 1.1);
  blockRect(12.3, 13.7, -0.6, 0.6);
  blockRect(-17.0, -12.0, 11.1, 12.8);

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
        walkClip: "Walk",
        arrivalClip: "Type_Standing",
        timeScale: 1.2,
        carryFolder: false,
        loopOnce: false,
      };
    case "waiting_approval":
      return {
        status: "waiting_approval",
        targetPos: ZONE_COORDINATES["director_desk"]!,
        walkClip: "Walk_Carry",
        arrivalClip: "Raise_Hand",
        timeScale: 1.0,
        carryFolder: true,
        loopOnce: false,
      };
    case "handoff": {
      const targetZonePos =
        (live.targetZone ? ZONE_COORDINATES[live.targetZone] : undefined) ??
        deskPos;
      return {
        status: "handoff",
        targetPos: targetZonePos,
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
      tail.targetPos.z === intent.targetPos.z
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
