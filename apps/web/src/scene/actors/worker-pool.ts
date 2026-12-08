import * as THREE from "three";
import type {
  AgentLiveState,
  AgentRoleId,
  AgentStatus,
  RoleConfig,
} from "@agent-office/protocol";
import {
  CARD_RES,
  disposeSprite,
  gradientMap,
  mergeColoredParts,
  paintCardCanvas,
  TEXT_SCALE,
  textSprite,
  toon,
  toonUnique,
} from "../toon.ts";
import type { DeskAnchorSet } from "../world/constants.ts";
import {
  blendStance,
  buildGlobeGeometries,
  buildPapersGeometries,
  createZeroStance,
  mapStatusToAct,
  type Stance,
  type WorkerAct,
} from "./worker-stance.ts";

const STATUS_BULB_COLOR: Record<AgentStatus, string> = {
  idle: "#8ecae6",
  thinking: "#ffd166",
  reading: "#5bc0eb",
  writing: "#ffd166",
  executing: "#ffd166",
  browsing: "#5bc0eb",
  waiting_approval: "#ef476f",
  handoff: "#ff8a5b",
  standup: "#06d6a0",
  error: "#ef476f",
  done: "#06d6a0",
};

const CHIP_FOR_STATUS: Record<AgentStatus, [string, string, string]> = {
  idle: ["READY", "#8ecae6", "#2b2d42"],
  thinking: ["THINKING", "#ffd166", "#2b2d42"],
  reading: ["READING", "#5bc0eb", "#2b2d42"],
  writing: ["WRITING", "#ffd166", "#2b2d42"],
  executing: ["TESTING / SHELL", "#ffd166", "#2b2d42"],
  browsing: ["WEB SEARCH", "#5bc0eb", "#2b2d42"],
  waiting_approval: ["NEEDS YOU", "#c9184a", "#ffffff"],
  handoff: ["HANDOFF", "#ff8a5b", "#2b2d42"],
  standup: ["STANDUP", "#06d6a0", "#2b2d42"],
  error: ["ESCALATED", "#c9184a", "#ffffff"],
  done: ["DONE", "#06d6a0", "#2b2d42"],
};

interface CardSpriteHandle {
  sprite: THREE.Sprite;
  canvas: HTMLCanvasElement;
  tex: THREE.CanvasTexture;
  structuralKey: string;
  detailKey: string;
  lastPaintMs: number;
}

interface WorkerSlot {
  index: number;
  role: RoleConfig;
  pos: THREE.Vector3;
  rotY: number;
  spriteAnchor: THREE.Group;
  nameTag: THREE.Sprite;
  bubbleHandle: CardSpriteHandle | null;
  lastBulbStatus: AgentStatus | null;
  prevStatus: AgentStatus | null;
  doneElapsed: number;
  acts: Map<WorkerAct, number>;
  stance: Stance;
  scratch: Stance;
  t: number;
  blinkAt: number;
  flipT: number;
  globeBallRotY: number;
  globeRingRotZ: number;
  showPapers: boolean;
  showGlobe: boolean;
  bodyMatrix: THREE.Matrix4;
  rootMatrix: THREE.Matrix4;
}

export class ToonWorkerPool {
  readonly root = new THREE.Group();
  private readonly slots = new Map<AgentRoleId, WorkerSlot>();
  private readonly orderedSlots: WorkerSlot[] = [];

  private readonly beanGeo: THREE.BufferGeometry;
  private readonly headsetGeo: THREE.BufferGeometry;
  private readonly bulbGeo: THREE.BufferGeometry;
  private readonly armGeo: THREE.BufferGeometry;
  private readonly footGeo: THREE.BufferGeometry;
  private readonly eyeGeo: THREE.BufferGeometry;
  private readonly pupilGeo: THREE.BufferGeometry;
  private readonly papersStackGeo: THREE.BufferGeometry;
  private readonly papersPageGeo: THREE.BufferGeometry;
  private readonly globeBallGeo: THREE.BufferGeometry;
  private readonly globeRingGeo: THREE.BufferGeometry;

  private readonly skinMat: THREE.MeshToonMaterial;
  private readonly bulbMat: THREE.MeshToonMaterial;
  private readonly vertexColorMat: THREE.MeshToonMaterial;

  private readonly beanMesh: THREE.InstancedMesh;
  private readonly headsetMesh: THREE.InstancedMesh;
  private readonly bulbMesh: THREE.InstancedMesh;
  private readonly armsMesh: THREE.InstancedMesh;
  private readonly feetMesh: THREE.InstancedMesh;
  private readonly eyesMesh: THREE.InstancedMesh;
  private readonly pupilsMesh: THREE.InstancedMesh;
  private readonly papersStackMesh: THREE.InstancedMesh;
  private readonly papersPageMesh: THREE.InstancedMesh;
  private readonly globeBallMesh: THREE.InstancedMesh;
  private readonly globeRingMesh: THREE.InstancedMesh;

  private readonly dummy = new THREE.Object3D();
  private readonly partMat4 = new THREE.Matrix4();
  private readonly subMat4 = new THREE.Matrix4();
  private readonly tmpColor = new THREE.Color();
  private readonly raySprites: THREE.Sprite[] = [];
  private matricesDirty = true;

  constructor(
    roles: RoleConfig[],
    desks: Map<AgentRoleId, DeskAnchorSet>
  ) {
    const n = Math.max(1, roles.length);

    this.beanGeo = new THREE.CapsuleGeometry(0.28, 0.3, 8, 16);
    this.beanGeo.translate(0, 0.55, 0);

    const bandGeo = new THREE.TorusGeometry(0.29, 0.025, 6, 20, Math.PI);
    const earGeo = new THREE.SphereGeometry(0.07, 10, 8);
    const antGeo = new THREE.CylinderGeometry(0.015, 0.015, 0.22, 6);
    const tr = new THREE.Matrix4();
    this.headsetGeo = mergeColoredParts([
      { geo: bandGeo, matrix: tr.clone().makeTranslation(0, 0.72, 0) },
      { geo: earGeo, matrix: tr.clone().makeTranslation(-0.29, 0.72, 0) },
      { geo: earGeo, matrix: tr.clone().makeTranslation(0.29, 0.72, 0) },
      { geo: antGeo, matrix: tr.clone().makeTranslation(0, 1.07, 0) },
    ]);
    bandGeo.dispose();
    earGeo.dispose();
    antGeo.dispose();

    this.bulbGeo = new THREE.SphereGeometry(0.075, 12, 10);
    this.bulbGeo.translate(0, 1.2, 0);

    this.armGeo = new THREE.CapsuleGeometry(0.055, 0.16, 4, 8);
    this.armGeo.translate(0, -0.12, 0);

    this.footGeo = new THREE.CapsuleGeometry(0.06, 0.1, 4, 8);

    this.eyeGeo = new THREE.SphereGeometry(0.09, 12, 10);
    this.eyeGeo.scale(1, 1, 0.6);

    this.pupilGeo = new THREE.SphereGeometry(0.045, 10, 8);

    const papers = buildPapersGeometries();
    this.papersStackGeo = papers.stackGeo;
    this.papersPageGeo = papers.pageGeo;

    const globe = buildGlobeGeometries();
    this.globeBallGeo = globe.ballGeo;
    this.globeRingGeo = globe.ringGeo;

    this.skinMat = toonUnique("#ffffff");
    this.bulbMat = toonUnique("#ffffff", { outline: false });
    this.bulbMat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <emissivemap_fragment>",
        "#include <emissivemap_fragment>\n#ifdef USE_COLOR\n\ttotalEmissiveRadiance += vColor * 0.6;\n#endif"
      );
    };
    this.bulbMat.customProgramCacheKey = () => "worker-bulb-emissive";

    this.vertexColorMat = new THREE.MeshToonMaterial({
      color: "#ffffff",
      vertexColors: true,
      gradientMap: gradientMap(),
    });

    const headsetMat = toon("#2b2d42");
    const eyeMat = toon("#ffffff", { outline: false });
    const pupilMat = toon("#1d1d1d", { outline: false });
    const ringMat = toon("#ffd166", { emissive: "#7a5b00" });

    this.beanMesh = new THREE.InstancedMesh(this.beanGeo, this.skinMat, n);
    this.beanMesh.castShadow = true;
    this.beanMesh.receiveShadow = true;
    this.beanMesh.frustumCulled = false;

    this.headsetMesh = new THREE.InstancedMesh(this.headsetGeo, headsetMat, n);
    this.headsetMesh.castShadow = false;
    this.headsetMesh.receiveShadow = true;
    this.headsetMesh.frustumCulled = false;

    this.bulbMesh = new THREE.InstancedMesh(this.bulbGeo, this.bulbMat, n);
    this.bulbMesh.castShadow = false;
    this.bulbMesh.receiveShadow = false;
    this.bulbMesh.frustumCulled = false;

    this.armsMesh = new THREE.InstancedMesh(this.armGeo, this.skinMat, n * 2);
    this.armsMesh.castShadow = true;
    this.armsMesh.receiveShadow = true;
    this.armsMesh.frustumCulled = false;

    this.feetMesh = new THREE.InstancedMesh(this.footGeo, this.skinMat, n * 2);
    this.feetMesh.castShadow = true;
    this.feetMesh.receiveShadow = true;
    this.feetMesh.frustumCulled = false;

    this.eyesMesh = new THREE.InstancedMesh(this.eyeGeo, eyeMat, n * 2);
    this.eyesMesh.castShadow = false;
    this.eyesMesh.receiveShadow = false;
    this.eyesMesh.frustumCulled = false;

    this.pupilsMesh = new THREE.InstancedMesh(this.pupilGeo, pupilMat, n * 2);
    this.pupilsMesh.castShadow = false;
    this.pupilsMesh.receiveShadow = false;
    this.pupilsMesh.frustumCulled = false;

    this.papersStackMesh = new THREE.InstancedMesh(
      this.papersStackGeo,
      this.vertexColorMat,
      n
    );
    this.papersStackMesh.castShadow = false;
    this.papersStackMesh.receiveShadow = true;
    this.papersStackMesh.frustumCulled = false;
    this.papersStackMesh.count = 0;
    this.papersStackMesh.visible = false;

    this.papersPageMesh = new THREE.InstancedMesh(
      this.papersPageGeo,
      this.vertexColorMat,
      n
    );
    this.papersPageMesh.castShadow = false;
    this.papersPageMesh.receiveShadow = true;
    this.papersPageMesh.frustumCulled = false;
    this.papersPageMesh.count = 0;
    this.papersPageMesh.visible = false;

    this.globeBallMesh = new THREE.InstancedMesh(
      this.globeBallGeo,
      this.vertexColorMat,
      n
    );
    this.globeBallMesh.castShadow = false;
    this.globeBallMesh.receiveShadow = false;
    this.globeBallMesh.frustumCulled = false;
    this.globeBallMesh.count = 0;
    this.globeBallMesh.visible = false;

    this.globeRingMesh = new THREE.InstancedMesh(
      this.globeRingGeo,
      ringMat,
      n
    );
    this.globeRingMesh.castShadow = false;
    this.globeRingMesh.receiveShadow = false;
    this.globeRingMesh.frustumCulled = false;
    this.globeRingMesh.count = 0;
    this.globeRingMesh.visible = false;

    const seatWorld = new THREE.Vector3();
    for (let i = 0; i < roles.length; i++) {
      const role = roles[i]!;
      const desk = desks.get(role.id);
      if (desk) {
        seatWorld.copy(desk.seatWorldPos);
      } else {
        seatWorld.set(0, 0, 0);
      }
      const rotY = desk ? desk.def.rotY + Math.PI : 0;

      this.tmpColor.set(role.tint);
      this.beanMesh.setColorAt(i, this.tmpColor);
      this.armsMesh.setColorAt(i * 2, this.tmpColor);
      this.armsMesh.setColorAt(i * 2 + 1, this.tmpColor);
      this.feetMesh.setColorAt(i * 2, this.tmpColor);
      this.feetMesh.setColorAt(i * 2 + 1, this.tmpColor);
      this.bulbMesh.setColorAt(i, this.tmpColor.set(STATUS_BULB_COLOR.idle));

      const spriteAnchor = new THREE.Group();
      spriteAnchor.position.copy(seatWorld);
      spriteAnchor.rotation.y = rotY;
      spriteAnchor.scale.setScalar(0.86);

      const nameTag = textSprite(
        `${role.id.toUpperCase()} · ${role.title.split("/")[0]!.trim()}`,
        {
          bg: "#2b2d42",
          color: "#fffaf3",
          size: 30,
          border: "#fffaf3",
        }
      );
      nameTag.material.depthTest = false;
      nameTag.position.y = 1.78;
      nameTag.renderOrder = 20;
      nameTag.layers.set(1);
      nameTag.userData.roleId = role.id;
      spriteAnchor.add(nameTag);
      this.root.add(spriteAnchor);

      const slot: WorkerSlot = {
        index: this.orderedSlots.length,
        role,
        pos: seatWorld.clone(),
        rotY,
        spriteAnchor,
        nameTag,
        bubbleHandle: null,
        lastBulbStatus: "idle",
        prevStatus: null,
        doneElapsed: 0,
        acts: new Map(),
        stance: createZeroStance(),
        scratch: createZeroStance(),
        t: Math.random() * 5,
        blinkAt: 2 + Math.random() * 3,
        flipT: 0,
        globeBallRotY: 0,
        globeRingRotZ: 0,
        showPapers: false,
        showGlobe: false,
        bodyMatrix: new THREE.Matrix4(),
        rootMatrix: new THREE.Matrix4(),
      };
      this.slots.set(role.id, slot);
      this.orderedSlots.push(slot);
    }

    const activeCount = this.orderedSlots.length;
    this.beanMesh.count = activeCount;
    this.headsetMesh.count = activeCount;
    this.bulbMesh.count = activeCount;
    this.armsMesh.count = activeCount * 2;
    this.feetMesh.count = activeCount * 2;
    this.eyesMesh.count = activeCount * 2;
    this.pupilsMesh.count = activeCount * 2;

    if (this.beanMesh.instanceColor) this.beanMesh.instanceColor.needsUpdate = true;
    if (this.armsMesh.instanceColor) this.armsMesh.instanceColor.needsUpdate = true;
    if (this.feetMesh.instanceColor) this.feetMesh.instanceColor.needsUpdate = true;
    if (this.bulbMesh.instanceColor) this.bulbMesh.instanceColor.needsUpdate = true;

    this.root.add(
      this.beanMesh,
      this.headsetMesh,
      this.bulbMesh,
      this.armsMesh,
      this.feetMesh,
      this.eyesMesh,
      this.pupilsMesh,
      this.papersStackMesh,
      this.papersPageMesh,
      this.globeBallMesh,
      this.globeRingMesh
    );
  }

  getPosition(roleId: AgentRoleId): THREE.Vector3 | null {
    return this.slots.get(roleId)?.pos ?? null;
  }

  setTransform(
    roleId: AgentRoleId,
    x: number,
    y: number,
    z: number,
    rotY: number
  ): void {
    const slot = this.slots.get(roleId);
    if (!slot) return;
    if (
      slot.pos.x !== x ||
      slot.pos.y !== y ||
      slot.pos.z !== z ||
      slot.rotY !== rotY
    ) {
      this.matricesDirty = true;
    }
    slot.pos.set(x, y, z);
    slot.rotY = rotY;
    slot.spriteAnchor.position.set(x, y, z);
    slot.spriteAnchor.rotation.y = rotY;
  }

  private updateBubble(
    slot: WorkerSlot,
    live: AgentLiveState,
    activeProvider: string,
    animating: boolean,
    nowMs: number
  ): boolean {
    if (live.status === "idle" && !live.currentTicketId) {
      if (slot.bubbleHandle) {
        slot.bubbleHandle.sprite.visible = false;
      }
      return false;
    }

    const subTag = live.subAgentId ?? `sub-${activeProvider}-${slot.role.id}`;
    const structuralKey = `${live.status}|${activeProvider}|${subTag}|${
      live.currentTicketId ?? ""
    }`;
    const detailKey = live.detail.slice(0, 72);

    const handle = slot.bubbleHandle;
    const structChanged = !handle || handle.structuralKey !== structuralKey;
    const detailChanged = !handle || handle.detailKey !== detailKey;

    if (!structChanged && !detailChanged) {
      if (handle && !handle.sprite.visible) {
        handle.sprite.visible = true;
      }
      return false;
    }

    if (
      !structChanged &&
      detailChanged &&
      animating &&
      nowMs - handle.lastPaintMs < 150
    ) {
      return true;
    }

    const [chipText, chipBg, chipFg] = CHIP_FOR_STATUS[live.status];
    const bg =
      live.status === "waiting_approval" || live.status === "error"
        ? "#ffc2d1"
        : live.status === "done"
          ? "#caffbf"
          : live.status === "idle"
            ? "#fffaf3"
            : "#ffec99";
    const border =
      live.status === "waiting_approval" || live.status === "error"
        ? "#c9184a"
        : "#2b2d42";

    const cardOpts = {
      chip: { text: chipText, bg: chipBg, color: chipFg },
      title: live.currentTicketId
        ? `${live.currentTicketId} · ${subTag}`
        : `${slot.role.title} (${activeProvider})`,
      body: live.detail,
      bg,
      border,
    };

    if (!slot.bubbleHandle) {
      const canvas = document.createElement("canvas");
      const { w, h } = paintCardCanvas(canvas, cardOpts);
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 2;
      const mat = new THREE.SpriteMaterial({
        map: tex,
        depthTest: false,
        depthWrite: false,
        transparent: true,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.scale.set((w / CARD_RES) * TEXT_SCALE, (h / CARD_RES) * TEXT_SCALE, 1);
      sprite.center.set(0.5, 0);
      sprite.position.y = 2.08;
      sprite.renderOrder = 25;
      sprite.layers.set(1);
      sprite.userData.roleId = slot.role.id;
      slot.spriteAnchor.add(sprite);
      slot.bubbleHandle = {
        sprite,
        canvas,
        tex,
        structuralKey,
        detailKey,
        lastPaintMs: nowMs,
      };
    } else {
      const bh = slot.bubbleHandle;
      const { w, h, resized } = paintCardCanvas(bh.canvas, cardOpts);
      if (resized) {
        bh.tex.dispose();
        const nextTex = new THREE.CanvasTexture(bh.canvas);
        nextTex.colorSpace = THREE.SRGBColorSpace;
        nextTex.anisotropy = 2;
        bh.tex = nextTex;
        bh.sprite.material.map = nextTex;
        bh.sprite.material.needsUpdate = true;
      } else {
        bh.tex.needsUpdate = true;
      }
      bh.sprite.scale.set(
        (w / CARD_RES) * TEXT_SCALE,
        (h / CARD_RES) * TEXT_SCALE,
        1
      );
      bh.sprite.visible = true;
      bh.structuralKey = structuralKey;
      bh.detailKey = detailKey;
      bh.lastPaintMs = nowMs;
    }

    return false;
  }

  updateWorker(
    roleId: AgentRoleId,
    dt: number,
    live: AgentLiveState,
    reducedMotion: boolean,
    activeProvider: string,
    nowMs: number
  ): { animating: boolean; shadowDirty: boolean } {
    const slot = this.slots.get(roleId);
    if (!slot) return { animating: false, shadowDirty: false };

    slot.t += dt;
    const statusChanged = live.status !== slot.prevStatus;
    if (
      live.status === "done" ||
      live.status === "standup" ||
      live.status === "error"
    ) {
      slot.doneElapsed = slot.prevStatus === live.status ? slot.doneElapsed + dt : 0;
    } else {
      slot.doneElapsed = 0;
    }
    slot.prevStatus = live.status;

    if (live.status !== slot.lastBulbStatus) {
      slot.lastBulbStatus = live.status;
      this.bulbMesh.setColorAt(
        slot.index,
        this.tmpColor.set(STATUS_BULB_COLOR[live.status])
      );
      if (this.bulbMesh.instanceColor) {
        this.bulbMesh.instanceColor.needsUpdate = true;
      }
    }

    const act = mapStatusToAct(live.status);
    const s = blendStance(
      slot.acts,
      act,
      reducedMotion ? 1 : dt,
      reducedMotion ? 0 : slot.t,
      slot.scratch,
      slot.stance
    );

    const statusSettled =
      (live.status === "done" && (reducedMotion || slot.doneElapsed >= 3.0)) ||
      (live.status === "standup" && (reducedMotion || slot.doneElapsed >= 2.0)) ||
      (live.status === "error" && (reducedMotion || slot.doneElapsed >= 4.0));

    this.dummy.position.copy(slot.pos);
    this.dummy.rotation.set(0, slot.rotY, 0);
    this.dummy.scale.setScalar(0.86);
    this.dummy.updateMatrix();
    slot.rootMatrix.copy(this.dummy.matrix);

    this.dummy.position.set(0, reducedMotion || statusSettled ? 0 : s.lift, 0);
    this.dummy.rotation.set(s.lean, s.turn, s.roll);
    this.dummy.scale.set(1, 1, 1);
    this.dummy.updateMatrix();
    slot.bodyMatrix.multiplyMatrices(slot.rootMatrix, this.dummy.matrix);

    this.beanMesh.setMatrixAt(slot.index, slot.bodyMatrix);
    this.headsetMesh.setMatrixAt(slot.index, slot.bodyMatrix);
    this.bulbMesh.setMatrixAt(slot.index, slot.bodyMatrix);

    this.dummy.position.set(
      -0.3 + s.reach * 0.08,
      0.55 - s.drop,
      0.05 + s.reach * 0.14
    );
    this.dummy.rotation.set(s.armLx, 0, s.armLz);
    this.dummy.scale.set(1, 1, 1);
    this.dummy.updateMatrix();
    this.partMat4.multiplyMatrices(slot.bodyMatrix, this.dummy.matrix);
    this.armsMesh.setMatrixAt(slot.index * 2, this.partMat4);

    this.dummy.position.set(
      0.3 - s.reach * 0.08,
      0.55 - s.drop,
      0.05 + s.reach * 0.14
    );
    this.dummy.rotation.set(s.armRx, 0, s.armRz);
    this.dummy.updateMatrix();
    this.partMat4.multiplyMatrices(slot.bodyMatrix, this.dummy.matrix);
    this.armsMesh.setMatrixAt(slot.index * 2 + 1, this.partMat4);

    this.dummy.rotation.set(0, 0, 0);
    this.dummy.position.set(-0.12, 0.2, 0.05 + s.kick);
    this.dummy.updateMatrix();
    this.partMat4.multiplyMatrices(slot.bodyMatrix, this.dummy.matrix);
    this.feetMesh.setMatrixAt(slot.index * 2, this.partMat4);

    this.dummy.position.set(0.12, 0.2 + s.tap * 0.05, 0.05 + s.kick);
    this.dummy.updateMatrix();
    this.partMat4.multiplyMatrices(slot.bodyMatrix, this.dummy.matrix);
    this.feetMesh.setMatrixAt(slot.index * 2 + 1, this.partMat4);

    let blink = s.lid;
    if (!reducedMotion) {
      slot.blinkAt -= dt;
      if (slot.blinkAt <= 0) {
        if (dt >= 0.095) {
          slot.blinkAt = 2.4 + Math.random() * 3.5;
        } else {
          blink = 0.1;
          if (slot.blinkAt < -0.11) {
            slot.blinkAt = 2.4 + Math.random() * 3.5;
          }
        }
      }
    }
    this.dummy.rotation.set(0, 0, 0);
    this.dummy.scale.set(1, blink, 1);
    for (let eyeIdx = 0; eyeIdx < 2; eyeIdx++) {
      const sx = eyeIdx === 0 ? -1 : 1;
      this.dummy.position.set(sx * 0.11, 0.7, 0.23);
      this.dummy.updateMatrix();
      this.partMat4.multiplyMatrices(slot.bodyMatrix, this.dummy.matrix);
      this.eyesMesh.setMatrixAt(slot.index * 2 + eyeIdx, this.partMat4);

      this.dummy.position.set(sx * 0.11, 0.7 + s.look, 0.29);
      this.dummy.updateMatrix();
      this.partMat4.multiplyMatrices(slot.bodyMatrix, this.dummy.matrix);
      this.pupilsMesh.setMatrixAt(slot.index * 2 + eyeIdx, this.partMat4);
    }

    slot.showPapers = act === "read";
    if (slot.showPapers && !reducedMotion) {
      slot.flipT = (slot.flipT + dt * 0.45) % 1;
    }
    slot.showGlobe = act === "web";
    if (slot.showGlobe && !reducedMotion) {
      slot.globeBallRotY += dt * 1.8;
      slot.globeRingRotZ += dt * 0.9;
    }

    const settlingActs =
      slot.acts.size > 1 || Math.abs((slot.acts.get(act) ?? 0) - 1) > 0.01;
    const activeStatus = live.status !== "idle" && !statusSettled;
    const animating = !reducedMotion && (settlingActs || activeStatus);
    const bubblePending = this.updateBubble(
      slot,
      live,
      activeProvider,
      animating,
      nowMs
    );
    const shadowDirty = animating || statusChanged;
    if (animating || statusChanged || slot.showPapers || slot.showGlobe) {
      this.matricesDirty = true;
    }
    return { animating: animating || bubblePending, shadowDirty };
  }

  commit(): void {
    if (!this.matricesDirty) return;
    this.matricesDirty = false;
    this.beanMesh.instanceMatrix.needsUpdate = true;
    this.headsetMesh.instanceMatrix.needsUpdate = true;
    this.bulbMesh.instanceMatrix.needsUpdate = true;
    this.armsMesh.instanceMatrix.needsUpdate = true;
    this.feetMesh.instanceMatrix.needsUpdate = true;
    this.eyesMesh.instanceMatrix.needsUpdate = true;
    this.pupilsMesh.instanceMatrix.needsUpdate = true;

    let paperIdx = 0;
    let globeIdx = 0;
    for (let i = 0; i < this.orderedSlots.length; i++) {
      const slot = this.orderedSlots[i]!;
      if (slot.showPapers) {
        this.dummy.position.set(0, 0.86, 0.4);
        this.dummy.rotation.set(0.35, 0, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        this.partMat4.multiplyMatrices(slot.bodyMatrix, this.dummy.matrix);
        this.papersStackMesh.setMatrixAt(paperIdx, this.partMat4);

        const flip = slot.flipT > 0.78 ? (slot.flipT - 0.78) / 0.22 : 0;
        this.dummy.position.set(0, 0, 0);
        this.dummy.rotation.set(-flip * Math.PI, 0, 0);
        this.dummy.updateMatrix();
        this.subMat4.multiplyMatrices(this.partMat4, this.dummy.matrix);
        this.papersPageMesh.setMatrixAt(paperIdx, this.subMat4);
        paperIdx++;
      }

      if (slot.showGlobe) {
        this.dummy.position.set(-0.7, 0.95, 0.85);
        this.dummy.rotation.set(0, slot.globeBallRotY, 0.41);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        this.partMat4.multiplyMatrices(slot.rootMatrix, this.dummy.matrix);
        this.globeBallMesh.setMatrixAt(globeIdx, this.partMat4);

        this.dummy.position.set(-0.7, 0.95, 0.85);
        this.dummy.rotation.set(Math.PI / 2 - 0.2, 0, slot.globeRingRotZ);
        this.dummy.updateMatrix();
        this.partMat4.multiplyMatrices(slot.rootMatrix, this.dummy.matrix);
        this.globeRingMesh.setMatrixAt(globeIdx, this.partMat4);
        globeIdx++;
      }
    }

    this.papersStackMesh.count = paperIdx;
    this.papersPageMesh.count = paperIdx;
    this.papersStackMesh.visible = paperIdx > 0;
    this.papersPageMesh.visible = paperIdx > 0;
    if (paperIdx > 0) {
      this.papersStackMesh.instanceMatrix.needsUpdate = true;
      this.papersPageMesh.instanceMatrix.needsUpdate = true;
    }

    this.globeBallMesh.count = globeIdx;
    this.globeRingMesh.count = globeIdx;
    this.globeBallMesh.visible = globeIdx > 0;
    this.globeRingMesh.visible = globeIdx > 0;
    if (globeIdx > 0) {
      this.globeBallMesh.instanceMatrix.needsUpdate = true;
      this.globeRingMesh.instanceMatrix.needsUpdate = true;
    }
  }

  pickRole(raycaster: THREE.Raycaster): AgentRoleId | null {
    this.beanMesh.computeBoundingSphere();
    this.headsetMesh.computeBoundingSphere();
    this.armsMesh.computeBoundingSphere();
    this.feetMesh.computeBoundingSphere();

    this.raySprites.length = 0;
    for (let i = 0; i < this.orderedSlots.length; i++) {
      const slot = this.orderedSlots[i]!;
      this.raySprites.push(slot.nameTag);
      if (slot.bubbleHandle && slot.bubbleHandle.sprite.visible) {
        this.raySprites.push(slot.bubbleHandle.sprite);
      }
    }

    const targets: THREE.Object3D[] = [
      this.beanMesh,
      this.headsetMesh,
      this.armsMesh,
      this.feetMesh,
      ...this.raySprites,
    ];
    const hits = raycaster.intersectObjects(targets, false);
    if (hits.length === 0) return null;
    const hit = hits[0]!;
    if (hit.object === this.beanMesh || hit.object === this.headsetMesh) {
      return hit.instanceId !== undefined
        ? (this.orderedSlots[hit.instanceId]?.role.id ?? null)
        : null;
    }
    if (hit.object === this.armsMesh || hit.object === this.feetMesh) {
      return hit.instanceId !== undefined
        ? (this.orderedSlots[Math.floor(hit.instanceId / 2)]?.role.id ?? null)
        : null;
    }
    return (hit.object.userData.roleId as AgentRoleId | undefined) ?? null;
  }

  dispose(): void {
    this.beanMesh.dispose();
    this.headsetMesh.dispose();
    this.bulbMesh.dispose();
    this.armsMesh.dispose();
    this.feetMesh.dispose();
    this.eyesMesh.dispose();
    this.pupilsMesh.dispose();
    this.papersStackMesh.dispose();
    this.papersPageMesh.dispose();
    this.globeBallMesh.dispose();
    this.globeRingMesh.dispose();

    this.beanGeo.dispose();
    this.headsetGeo.dispose();
    this.bulbGeo.dispose();
    this.armGeo.dispose();
    this.footGeo.dispose();
    this.eyeGeo.dispose();
    this.pupilGeo.dispose();
    this.papersStackGeo.dispose();
    this.papersPageGeo.dispose();
    this.globeBallGeo.dispose();
    this.globeRingGeo.dispose();

    this.skinMat.dispose();
    this.bulbMat.dispose();
    this.vertexColorMat.dispose();

    for (const slot of this.orderedSlots) {
      disposeSprite(slot.nameTag);
      if (slot.bubbleHandle) {
        disposeSprite(slot.bubbleHandle.sprite);
        slot.bubbleHandle = null;
      }
    }
  }
}
