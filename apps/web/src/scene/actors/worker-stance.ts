import * as THREE from "three";
import type { AgentStatus } from "@agent-office/protocol";
import { mergeColoredParts } from "../toon.ts";

export type WorkerAct =
  | "rest"
  | "up"
  | "waiting"
  | "type"
  | "edit"
  | "read"
  | "test"
  | "web"
  | "failing";

export interface Stance {
  armLx: number;
  armRx: number;
  armLz: number;
  armRz: number;
  reach: number;
  drop: number;
  lean: number;
  turn: number;
  roll: number;
  lift: number;
  tap: number;
  kick: number;
  lid: number;
  look: number;
}

const STANCE_KEYS = [
  "armLx",
  "armRx",
  "armLz",
  "armRz",
  "reach",
  "drop",
  "lean",
  "turn",
  "roll",
  "lift",
  "tap",
  "kick",
  "lid",
  "look",
] as const;

export function createZeroStance(): Stance {
  return {
    armLx: 0,
    armRx: 0,
    armLz: 0,
    armRz: 0,
    reach: 0,
    drop: 0,
    lean: 0,
    turn: 0,
    roll: 0,
    lift: 0,
    tap: 0,
    kick: 0,
    lid: 1,
    look: 0,
  };
}

export function mapStatusToAct(status: AgentStatus): WorkerAct {
  switch (status) {
    case "idle":
    case "standup":
      return "rest";
    case "thinking":
    case "handoff":
      return "type";
    case "writing":
      return "edit";
    case "reading":
      return "read";
    case "executing":
      return "test";
    case "browsing":
      return "web";
    case "waiting_approval":
      return "waiting";
    case "error":
      return "failing";
    case "done":
      return "up";
  }
}

export function stanceOf(act: WorkerAct, t: number, s: Stance): Stance {
  s.armLx = s.armRx = -0.3;
  s.armLz =
    s.armRz =
    s.reach =
    s.drop =
    s.lean =
    s.turn =
    s.roll =
    s.tap =
    s.kick =
    s.look =
      0;
  s.lift = Math.sin(t * 2) * 0.015;
  s.lid = 1;
  switch (act) {
    case "up":
      s.armLx = s.armRx = -2.6;
      s.lift = Math.abs(Math.sin(t * 8)) * 0.14;
      break;
    case "type":
      s.armLx = -1.2 + Math.sin(t * 22) * 0.25;
      s.armRx = -1.2 + Math.sin(t * 22 + 1.7) * 0.25;
      s.lift = Math.abs(Math.sin(t * 11)) * 0.02;
      break;
    case "edit":
      s.armLx = -1.25 + Math.sin(t * 34) * 0.34;
      s.armRx = -1.25 + Math.sin(t * 34 + 1.9) * 0.34;
      s.lean = 0.16;
      s.lift = Math.abs(Math.sin(t * 17)) * 0.035;
      s.look = -0.02;
      break;
    case "read":
      s.armLx = s.armRx = -2.05;
      s.armLz = 0.3;
      s.armRz = -0.3;
      s.lean = -0.06;
      s.look = -0.01 - ((t * 0.9) % 1) * 0.03;
      break;
    case "test":
      s.armLx = s.armRx = -3.3;
      s.armLz = 0.55;
      s.armRz = -0.55;
      s.lean = -0.32;
      s.roll = Math.sin(t * 1.3) * 0.04;
      s.kick = 0.08;
      s.look = 0.025;
      s.lift = 0;
      break;
    case "web":
      s.armLx = -1.2 + Math.sin(t * 9) * 0.15;
      s.armRx = -0.8;
      s.lean = -0.1;
      s.look = 0.03;
      break;
    case "failing":
      s.armLx = s.armRx = -2;
      s.armLz = 0.45;
      s.armRz = -0.45;
      s.reach = 1;
      s.lean = 0.38;
      s.turn = Math.sin(t * 2.4) * 0.16;
      s.lid = 0.55;
      s.look = -0.035;
      s.lift = 0;
      break;
    case "waiting": {
      const tap = Math.max(0, Math.sin(t * 16));
      s.armLx = -1.05;
      s.armRx = -1.2;
      s.armLz = 1;
      s.armRz = -1;
      s.reach = 1;
      s.drop = 0.11;
      s.roll = 0.07;
      s.tap = tap;
      s.lift = tap * 0.018;
      s.lid = 0.65;
      break;
    }
  }
  return s;
}

export function blendStance(
  acts: Map<WorkerAct, number>,
  act: WorkerAct,
  dt: number,
  t: number,
  scratch: Stance,
  out: Stance
): Stance {
  const k = Math.min(1, dt * 8);
  if (!acts.has(act)) acts.set(act, 0);
  for (const key of STANCE_KEYS) out[key] = 0;
  let total = 0;
  for (const [a, w0] of acts) {
    const w = w0 + ((a === act ? 1 : 0) - w0) * k;
    if (a !== act && w < 0.01) {
      acts.delete(a);
      continue;
    }
    acts.set(a, w);
    const s = stanceOf(a, t, scratch);
    for (const key of STANCE_KEYS) out[key] += s[key] * w;
    total += w;
  }
  if (total > 0) {
    for (const key of STANCE_KEYS) out[key] /= total;
  }
  return out;
}

export function buildPapersGeometries(): {
  stackGeo: THREE.BufferGeometry;
  pageGeo: THREE.BufferGeometry;
} {
  const W = 0.34;
  const H = 0.44;
  const dummy = new THREE.Object3D();
  const stackParts: Array<{
    geo: THREE.BufferGeometry;
    color: string;
    matrix: THREE.Matrix4;
  }> = [];
  const tempGeos: THREE.BufferGeometry[] = [];

  (["#f1ece2", "#f7f3ea", "#fffaf3"] as const).forEach((c, i) => {
    const geo = new THREE.BoxGeometry(W, H, 0.008);
    tempGeos.push(geo);
    dummy.position.set((i - 1) * 0.012, -H / 2 - i * 0.006, 0.02 - i * 0.012);
    dummy.rotation.set(0, 0, (i - 1) * 0.04);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    stackParts.push({ geo, color: c, matrix: dummy.matrix.clone() });
  });

  const addLineParts = (target: typeof stackParts, z: number) => {
    for (let i = 0; i < 6; i++) {
      const short = i % 3 === 2;
      const geo = new THREE.BoxGeometry(
        W * (short ? 0.45 : 0.72),
        0.018,
        0.004
      );
      tempGeos.push(geo);
      dummy.position.set(short ? -W * 0.135 : 0, -0.07 - i * 0.055, z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      target.push({ geo, color: "#8d99ae", matrix: dummy.matrix.clone() });
    }
  };
  addLineParts(stackParts, -0.01);

  const spineGeo = new THREE.BoxGeometry(W * 0.5, 0.05, 0.05);
  tempGeos.push(spineGeo);
  dummy.position.set(0, 0, 0);
  dummy.rotation.set(0, 0, 0);
  dummy.scale.set(1, 1, 1);
  dummy.updateMatrix();
  stackParts.push({
    geo: spineGeo,
    color: "#adb5bd",
    matrix: dummy.matrix.clone(),
  });

  const pageParts: typeof stackParts = [];
  const pageSheetGeo = new THREE.BoxGeometry(W, H, 0.008);
  tempGeos.push(pageSheetGeo);
  dummy.position.set(0, -H / 2, -0.016);
  dummy.rotation.set(0, 0, 0);
  dummy.scale.set(1, 1, 1);
  dummy.updateMatrix();
  pageParts.push({
    geo: pageSheetGeo,
    color: "#fffaf3",
    matrix: dummy.matrix.clone(),
  });
  addLineParts(pageParts, -0.022);

  const stackGeo = mergeColoredParts(stackParts);
  const pageGeo = mergeColoredParts(pageParts);
  for (const g of tempGeos) g.dispose();
  return { stackGeo, pageGeo };
}

export function buildGlobeGeometries(): {
  ballGeo: THREE.BufferGeometry;
  ringGeo: THREE.BufferGeometry;
} {
  const r = 0.26;
  const dummy = new THREE.Object3D();
  const tempGeos: THREE.BufferGeometry[] = [];
  const parts: Array<{
    geo: THREE.BufferGeometry;
    color: string;
    matrix?: THREE.Matrix4;
  }> = [];

  const oceanGeo = new THREE.SphereGeometry(r, 20, 14);
  tempGeos.push(oceanGeo);
  parts.push({ geo: oceanGeo, color: "#4cc9f0" });

  for (const [lat, lon, size] of [
    [0.5, 0.2, 0.5],
    [0.1, 0.9, 0.4],
    [-0.4, 0.5, 0.45],
    [0.3, 2.4, 0.6],
    [-0.2, 3.3, 0.4],
    [0.6, 4.4, 0.45],
    [-0.5, 5.2, 0.35],
  ] as const) {
    const blobGeo = new THREE.SphereGeometry(size * r, 10, 8);
    tempGeos.push(blobGeo);
    dummy.position.set(
      Math.cos(lat) * Math.sin(lon) * r * 0.86,
      Math.sin(lat) * r * 0.86,
      Math.cos(lat) * Math.cos(lon) * r * 0.86
    );
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1.2, 0.8, 1.2);
    dummy.updateMatrix();
    parts.push({ geo: blobGeo, color: "#6fcf6a", matrix: dummy.matrix.clone() });
  }

  const ballGeo = mergeColoredParts(parts);
  for (const g of tempGeos) g.dispose();
  const ringGeo = new THREE.TorusGeometry(r * 1.35, 0.016, 6, 32);
  return { ballGeo, ringGeo };
}
