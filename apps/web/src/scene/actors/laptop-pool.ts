import * as THREE from "three";
import type {
  AgentLiveState,
  AgentRoleId,
  RoleConfig,
} from "@agent-office/protocol";
import {
  gradientMap,
  mergeColoredParts,
  roundedBox,
  toon,
  toonUnique,
} from "../toon.ts";
import type { DeskAnchorSet } from "../world/constants.ts";

interface LaptopSlot {
  index: number;
  roleId: AgentRoleId;
  anchorObj: THREE.Object3D;
  openT: number;
  lastStructKey: string;
  lastStreamKey: string;
  lastPaintMs: number;
}

export interface LaptopUpdateResult {
  animating: boolean;
  deferredPaintMs: number;
}

const STREAM_PAINT_THROTTLE_MS = 300;

export class ToonLaptopPool {
  readonly root = new THREE.Group();
  private readonly slots = new Map<AgentRoleId, LaptopSlot>();
  private readonly orderedSlots: LaptopSlot[] = [];
  private readonly cols = 4;
  private readonly rows: number;
  private readonly cellW = 384;
  private readonly cellH = 256;
  private readonly atlasCanvas = document.createElement("canvas");
  private readonly atlasCtx: CanvasRenderingContext2D;
  private readonly atlasTex: THREE.CanvasTexture;
  private atlasDirty = false;

  private readonly baseGeo: THREE.BufferGeometry;
  private readonly lidShellGeo: THREE.BufferGeometry;
  private readonly stickerGeo: THREE.BufferGeometry;
  private readonly screenGeo: THREE.BufferGeometry;
  private readonly baseMat: THREE.MeshToonMaterial;
  private readonly lidMat: THREE.MeshToonMaterial;
  private readonly stickerMat: THREE.MeshToonMaterial;
  private readonly screenMat: THREE.MeshBasicMaterial;
  private readonly baseMesh: THREE.InstancedMesh;
  private readonly lidShellMesh: THREE.InstancedMesh;
  private readonly stickerMesh: THREE.InstancedMesh;
  private readonly screenMesh: THREE.InstancedMesh;

  private readonly dummy = new THREE.Object3D();
  private readonly lidMat4 = new THREE.Matrix4();

  constructor(
    roles: RoleConfig[],
    desks: Map<AgentRoleId, DeskAnchorSet>
  ) {
    const n = Math.max(1, roles.length);
    this.rows = Math.max(2, Math.ceil(n / this.cols));
    this.atlasCanvas.width = this.cols * this.cellW;
    this.atlasCanvas.height = this.rows * this.cellH;
    this.atlasCtx = this.atlasCanvas.getContext("2d")!;
    this.atlasTex = new THREE.CanvasTexture(this.atlasCanvas);
    this.atlasTex.colorSpace = THREE.SRGBColorSpace;
    this.atlasTex.anisotropy = 2;

    const baseShellGeo = roundedBox(0.78, 0.035, 0.52, 0.04);
    const kbGeo = new THREE.BoxGeometry(0.66, 0.006, 0.24);
    const tpGeo = new THREE.BoxGeometry(0.2, 0.004, 0.11);
    const m = new THREE.Matrix4();
    this.baseGeo = mergeColoredParts([
      { geo: baseShellGeo, color: "#c9ced6", matrix: m.clone().makeTranslation(0, 0.018, 0.02) },
      { geo: kbGeo, color: "#2b2d42", matrix: m.clone().makeTranslation(0, 0.037, 0) },
      { geo: tpGeo, color: "#aab1bb", matrix: m.clone().makeTranslation(0, 0.037, 0.19) },
    ]);
    kbGeo.dispose();
    tpGeo.dispose();

    const rawLid = roundedBox(0.78, 0.025, 0.5, 0.04);
    this.lidShellGeo = rawLid.index ? rawLid.toNonIndexed() : rawLid.clone();
    this.lidShellGeo.rotateX(Math.PI / 2);
    this.lidShellGeo.translate(0, 0.25, 0);

    this.stickerGeo = new THREE.CircleGeometry(0.07, 20);
    this.stickerGeo.rotateY(Math.PI);
    this.stickerGeo.translate(0, 0.27, -0.014);

    this.screenGeo = new THREE.PlaneGeometry(0.72, 0.46);
    this.screenGeo.translate(0, 0.25, 0.014);

    const rectAttr = new Float32Array(n * 4);
    const padU = 0.5 / this.atlasCanvas.width;
    const padV = 0.5 / this.atlasCanvas.height;
    for (let i = 0; i < n; i++) {
      const col = i % this.cols;
      const row = Math.floor(i / this.cols);
      rectAttr[i * 4] = col / this.cols + padU;
      rectAttr[i * 4 + 1] = (this.rows - 1 - row) / this.rows + padV;
      rectAttr[i * 4 + 2] = 1 / this.cols - 2 * padU;
      rectAttr[i * 4 + 3] = 1 / this.rows - 2 * padV;
    }
    this.screenGeo.setAttribute(
      "aAtlasRect",
      new THREE.InstancedBufferAttribute(rectAttr, 4)
    );

    this.baseMat = new THREE.MeshToonMaterial({
      color: "#ffffff",
      vertexColors: true,
      gradientMap: gradientMap(),
    });
    this.lidMat = toon("#c9ced6");
    this.stickerMat = toonUnique("#ffffff", { outline: false });
    this.screenMat = new THREE.MeshBasicMaterial({
      map: this.atlasTex,
      toneMapped: false,
    });
    this.screenMat.userData.outlineParameters = { visible: false };
    this.screenMat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <uv_pars_vertex>",
          "#include <uv_pars_vertex>\nattribute vec4 aAtlasRect;"
        )
        .replace(
          "#include <uv_vertex>",
          "#include <uv_vertex>\n#ifdef USE_MAP\n\tvMapUv = aAtlasRect.xy + vMapUv * aAtlasRect.zw;\n#endif"
        );
    };
    this.screenMat.customProgramCacheKey = () => "laptop-screen-atlas";

    this.baseMesh = new THREE.InstancedMesh(this.baseGeo, this.baseMat, n);
    this.baseMesh.castShadow = true;
    this.baseMesh.receiveShadow = true;
    this.baseMesh.frustumCulled = false;

    this.lidShellMesh = new THREE.InstancedMesh(this.lidShellGeo, this.lidMat, n);
    this.lidShellMesh.castShadow = true;
    this.lidShellMesh.receiveShadow = true;
    this.lidShellMesh.frustumCulled = false;

    this.stickerMesh = new THREE.InstancedMesh(this.stickerGeo, this.stickerMat, n);
    this.stickerMesh.castShadow = false;
    this.stickerMesh.receiveShadow = false;
    this.stickerMesh.frustumCulled = false;

    this.screenMesh = new THREE.InstancedMesh(this.screenGeo, this.screenMat, n);
    this.screenMesh.castShadow = false;
    this.screenMesh.receiveShadow = false;
    this.screenMesh.frustumCulled = false;

    const tmpColor = new THREE.Color();
    for (let i = 0; i < roles.length; i++) {
      const role = roles[i]!;
      const desk = desks.get(role.id);
      if (!desk) continue;
      desk.laptopAnchor.updateWorldMatrix(true, false);

      const slotIndex = this.orderedSlots.length;
      this.baseMesh.setMatrixAt(slotIndex, desk.laptopAnchor.matrixWorld);
      this.stickerMesh.setColorAt(slotIndex, tmpColor.set(role.tint));

      const slot: LaptopSlot = {
        index: slotIndex,
        roleId: role.id,
        anchorObj: desk.laptopAnchor,
        openT: 0,
        lastStructKey: "",
        lastStreamKey: "",
        lastPaintMs: 0,
      };
      this.slots.set(role.id, slot);
      this.orderedSlots.push(slot);
      this.applyLidTransform(slotIndex, slot);
      this.paintCell(slotIndex, slot, "IDLE", "Ready at desk", "", 0);
    }

    this.baseMesh.count = this.orderedSlots.length;
    this.lidShellMesh.count = this.orderedSlots.length;
    this.stickerMesh.count = this.orderedSlots.length;
    this.screenMesh.count = this.orderedSlots.length;
    this.baseMesh.instanceMatrix.needsUpdate = true;
    this.lidShellMesh.instanceMatrix.needsUpdate = true;
    this.stickerMesh.instanceMatrix.needsUpdate = true;
    this.screenMesh.instanceMatrix.needsUpdate = true;
    if (this.stickerMesh.instanceColor) {
      this.stickerMesh.instanceColor.needsUpdate = true;
    }

    this.root.add(
      this.baseMesh,
      this.lidShellMesh,
      this.stickerMesh,
      this.screenMesh
    );
  }

  private applyLidTransform(idx: number, slot: LaptopSlot): void {
    const e = 1 - Math.pow(1 - slot.openT, 3);
    this.dummy.position.set(0, 0.035, -0.24);
    this.dummy.rotation.set(Math.PI / 2 - e * (Math.PI / 2 + 0.22), 0, 0);
    this.dummy.scale.set(1, 1, 1);
    this.dummy.updateMatrix();
    this.lidMat4.multiplyMatrices(slot.anchorObj.matrixWorld, this.dummy.matrix);
    this.lidShellMesh.setMatrixAt(idx, this.lidMat4);
    this.stickerMesh.setMatrixAt(idx, this.lidMat4);
    this.screenMesh.setMatrixAt(idx, this.lidMat4);
  }

  private paintCell(
    idx: number,
    slot: LaptopSlot,
    status: string,
    detail: string,
    streamTail: string,
    nowMs: number
  ): void {
    const col = idx % this.cols;
    const row = Math.floor(idx / this.cols);
    const ox = col * this.cellW;
    const oy = row * this.cellH;
    const ctx = this.atlasCtx;

    ctx.save();
    ctx.translate(ox, oy);
    ctx.beginPath();
    ctx.rect(0, 0, this.cellW, this.cellH);
    ctx.clip();

    ctx.fillStyle = "#1b1d2e";
    ctx.fillRect(0, 0, this.cellW, this.cellH);
    ctx.fillStyle = "#06d6a0";
    ctx.font = "700 15px ui-monospace, Menlo, Consolas, monospace";
    ctx.fillText(`$ agent-office [${status.toUpperCase()}]`, 14, 28);
    ctx.fillStyle = "#ffd166";
    ctx.font = "600 12px ui-monospace, Menlo, Consolas, monospace";
    ctx.fillText(detail.slice(0, 44), 14, 52);

    ctx.fillStyle = "#cbd5e1";
    ctx.font = "400 11px ui-monospace, Menlo, Consolas, monospace";
    const lines = (streamTail || "// Waiting for task dispatch...")
      .split("\n")
      .slice(-10);
    lines.forEach((l, lineIdx) => {
      ctx.fillText(l.slice(0, 48), 14, 78 + lineIdx * 16);
    });
    ctx.restore();

    slot.lastStructKey = `${status}|${detail}`;
    slot.lastStreamKey = streamTail.slice(-160);
    slot.lastPaintMs = nowMs;
    this.atlasDirty = true;
  }

  updateLaptop(
    roleId: AgentRoleId,
    dt: number,
    live: AgentLiveState,
    reducedMotion: boolean,
    nowMs: number
  ): LaptopUpdateResult {
    const slot = this.slots.get(roleId);
    if (!slot) return { animating: false, deferredPaintMs: 0 };
    const idx = slot.index;

    let lidMoved = false;
    if (slot.openT < 1) {
      slot.openT = reducedMotion ? 1 : Math.min(1, slot.openT + dt * 1.8);
      this.applyLidTransform(idx, slot);
      this.lidShellMesh.instanceMatrix.needsUpdate = true;
      this.stickerMesh.instanceMatrix.needsUpdate = true;
      this.screenMesh.instanceMatrix.needsUpdate = true;
      lidMoved = true;
    }

    const structKey = `${live.status}|${live.detail}`;
    const streamKey = live.streamBuffer.slice(-160);
    const structChanged = structKey !== slot.lastStructKey;
    const streamChanged = streamKey !== slot.lastStreamKey;

    if (
      structChanged ||
      (streamChanged &&
        (nowMs - slot.lastPaintMs >= STREAM_PAINT_THROTTLE_MS ||
          live.status === "done"))
    ) {
      this.paintCell(idx, slot, live.status, live.detail, live.streamBuffer, nowMs);
      return { animating: lidMoved, deferredPaintMs: 0 };
    }

    const deferredPaintMs = streamChanged
      ? Math.max(16, STREAM_PAINT_THROTTLE_MS - (nowMs - slot.lastPaintMs))
      : 0;
    return { animating: lidMoved, deferredPaintMs };
  }

  commit(): void {
    if (this.atlasDirty) {
      this.atlasTex.needsUpdate = true;
      this.atlasDirty = false;
    }
  }

  dispose(): void {
    this.baseMesh.dispose();
    this.lidShellMesh.dispose();
    this.stickerMesh.dispose();
    this.screenMesh.dispose();
    this.baseGeo.dispose();
    this.lidShellGeo.dispose();
    this.stickerGeo.dispose();
    this.screenGeo.dispose();
    this.baseMat.dispose();
    this.stickerMat.dispose();
    this.screenMat.dispose();
    this.atlasTex.dispose();
  }
}
