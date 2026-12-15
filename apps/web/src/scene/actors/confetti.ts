import * as THREE from "three";
import { toonUnique } from "../toon.ts";

const MAX_CONFETTI = 288;
const CONFETTI_COLORS = ["#ff8a5b", "#06d6a0", "#ffd166", "#ef476f", "#5bc0eb"];

export class ConfettiSystem {
  readonly group = new THREE.Group();
  private readonly geo = new THREE.BoxGeometry(0.08, 0.02, 0.05);
  private readonly mat = toonUnique("#ffffff", { outline: false });
  private readonly instanced = new THREE.InstancedMesh(
    this.geo,
    this.mat,
    MAX_CONFETTI
  );
  private readonly pieces: Array<{
    x: number;
    y: number;
    z: number;
    rx: number;
    rz: number;
    vx: number;
    vy: number;
    vz: number;
    life: number;
  }> = [];
  private readonly dummy = new THREE.Object3D();
  private readonly tmpColor = new THREE.Color();

  constructor() {
    this.instanced.castShadow = false;
    this.instanced.receiveShadow = false;
    this.instanced.frustumCulled = false;
    this.instanced.count = 0;
    this.instanced.visible = false;
    this.instanced.setColorAt(0, this.tmpColor.set("#ffffff"));
    this.group.add(this.instanced);
  }

  get isActive(): boolean {
    return this.pieces.length > 0;
  }

  burst(x: number, y: number, z: number) {
    for (let i = 0; i < 36; i++) {
      if (this.pieces.length >= MAX_CONFETTI) break;
      const idx = this.pieces.length;
      this.pieces.push({
        x: x + (Math.random() - 0.5) * 0.4,
        y: y + 1.2 + Math.random() * 0.4,
        z: z + (Math.random() - 0.5) * 0.4,
        rx: 0,
        rz: 0,
        vx: (Math.random() - 0.5) * 2.5,
        vy: 1.5 + Math.random() * 2.2,
        vz: (Math.random() - 0.5) * 2.5,
        life: 2.2,
      });
      this.dummy.position.set(
        this.pieces[idx]!.x,
        this.pieces[idx]!.y,
        this.pieces[idx]!.z
      );
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.instanced.setMatrixAt(idx, this.dummy.matrix);
      this.instanced.setColorAt(
        idx,
        this.tmpColor.set(CONFETTI_COLORS[i % CONFETTI_COLORS.length]!)
      );
    }
    this.instanced.count = this.pieces.length;
    this.instanced.visible = this.pieces.length > 0;
    if (this.pieces.length > 0) {
      this.instanced.instanceMatrix.needsUpdate = true;
      if (this.instanced.instanceColor) {
        this.instanced.instanceColor.needsUpdate = true;
      }
    }
  }

  update(rawDt: number) {
    if (this.pieces.length === 0) return;
    const dt = Number.isFinite(rawDt) ? Math.max(0, Math.min(rawDt, 0.1)) : 0;

    let colorChanged = false;
    for (let i = this.pieces.length - 1; i >= 0; i--) {
      const p = this.pieces[i]!;
      p.life -= dt;
      if (p.life <= 0 || p.y <= 0.04) {
        const lastIdx = this.pieces.length - 1;
        if (i !== lastIdx) {
          this.pieces[i] = this.pieces[lastIdx]!;
          this.instanced.getColorAt(lastIdx, this.tmpColor);
          this.instanced.setColorAt(i, this.tmpColor);
          colorChanged = true;
        }
        this.pieces.pop();
        continue;
      }
      p.vy -= 4.8 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.rx += 5 * dt;
      p.rz += 4 * dt;

      this.dummy.position.set(p.x, p.y, p.z);
      this.dummy.rotation.set(p.rx, 0, p.rz);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.instanced.setMatrixAt(i, this.dummy.matrix);
    }

    this.instanced.count = this.pieces.length;
    this.instanced.visible = this.pieces.length > 0;
    if (this.pieces.length > 0) {
      this.instanced.instanceMatrix.needsUpdate = true;
      if (colorChanged && this.instanced.instanceColor) {
        this.instanced.instanceColor.needsUpdate = true;
      }
    }
  }

  dispose() {
    this.pieces.length = 0;
    this.instanced.count = 0;
    this.instanced.visible = false;
    this.instanced.dispose();
    this.geo.dispose();
    this.mat.dispose();
  }
}
