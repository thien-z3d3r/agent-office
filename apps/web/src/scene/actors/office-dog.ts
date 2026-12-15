import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { getPreloadedModel } from "../models.ts";
import {
  disposeSprite,
  gradientMap,
  paintTextCanvas,
  TEXT_SCALE,
  textSprite,
} from "../toon.ts";

export class OfficeDog {
  readonly root = new THREE.Group();
  private mixer: THREE.AnimationMixer | null = null;
  private readonly clips = new Map<
    string,
    { action: THREE.AnimationAction; w: number }
  >();
  private readonly skeletons: Array<{
    skeleton: THREE.Skeleton;
    origUpdate: () => void;
    dirty: boolean;
  }> = [];
  private mergedDog: THREE.SkinnedMesh | null = null;
  private mergedDogGeo: THREE.BufferGeometry | null = null;
  private mergedDogMat: THREE.MeshToonMaterial | null = null;
  private tag: THREE.Sprite | null = null;
  private bubble: THREE.Sprite | null = null;
  private bubbleCanvas: HTMLCanvasElement | null = null;
  private bubbleTex: THREE.CanvasTexture | null = null;
  private lastBubbleText = "";
  private bubbleTimer = 0;
  private t = 0;
  private targetPos = new THREE.Vector3(7.2, 0, 1.5);
  private currentAct = "lie";
  private freezeSkeleton = false;
  private frozenPoseKey = "";

  constructor() {
    this.root.position.set(7.2, 0, 1.5);
    const loaded = getPreloadedModel("dog-corgi");
    if (loaded) {
      const coatColors: Record<string, string> = {
        Fur: "#e09f5a",
        Light: "#fffaf3",
        Ear: "#c97a3a",
        Ink: "#1d1d1d",
        Shine: "#ffffff",
        Nose: "#1d1d1d",
        Tongue: "#ff7f9a",
        Collar: "#ef476f",
        Tag: "#ffd166",
      };

      const skinnedMeshes: THREE.SkinnedMesh[] = [];
      loaded.scene.traverse((o) => {
        if ((o as THREE.SkinnedMesh).isSkinnedMesh) {
          skinnedMeshes.push(o as THREE.SkinnedMesh);
        }
      });

      if (skinnedMeshes.length > 0) {
        const primary = skinnedMeshes[0]!;
        const parentGroup = primary.parent ?? loaded.scene;
        const parts: THREE.BufferGeometry[] = [];
        const tmpColor = new THREE.Color();

        for (const m of skinnedMeshes) {
          // Clone cached GLTF geometry so disposing OfficeDog never corrupts models.ts cache.
          const g = m.geometry.clone();
          for (const attrName of Object.keys(g.attributes)) {
            if (
              attrName !== "position" &&
              attrName !== "normal" &&
              attrName !== "skinIndex" &&
              attrName !== "skinWeight"
            ) {
              g.deleteAttribute(attrName);
            }
          }
          const matName = (m.material as THREE.Material)?.name ?? "Fur";
          tmpColor.set(coatColors[matName] ?? "#e09f5a");
          const count = g.attributes.position!.count;
          const colors = new Float32Array(count * 3);
          for (let i = 0; i < count; i++) {
            colors[i * 3] = tmpColor.r;
            colors[i * 3 + 1] = tmpColor.g;
            colors[i * 3 + 2] = tmpColor.b;
          }
          g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
          parts.push(g);
          parentGroup.remove(m);
        }

        const mergedGeo = mergeGeometries(parts, false);
        for (const g of parts) g.dispose();

        if (mergedGeo) {
          const dogMat = new THREE.MeshToonMaterial({
            color: "#ffffff",
            vertexColors: true,
            gradientMap: gradientMap(),
          });
          const mergedDog = new THREE.SkinnedMesh(mergedGeo, dogMat);
          mergedDog.castShadow = true;
          mergedDog.receiveShadow = true;
          mergedDog.frustumCulled = false;
          mergedDog.bind(primary.skeleton, primary.bindMatrix);
          parentGroup.add(mergedDog);

          this.mergedDog = mergedDog;
          this.mergedDogGeo = mergedGeo;
          this.mergedDogMat = dogMat;

          const skel = primary.skeleton;
          const origUpdate = skel.update.bind(skel);
          const entry = {
            skeleton: skel,
            origUpdate,
            dirty: true,
          };
          // Skip per-frame boneMatrix/boneTexture uploads when reducedMotion pose is baked.
          skel.update = () => {
            if (!this.freezeSkeleton || entry.dirty) {
              entry.dirty = false;
              entry.origUpdate();
            }
          };
          this.skeletons.push(entry);
        }
      }

      this.root.add(loaded.scene);
      this.mixer = new THREE.AnimationMixer(loaded.scene);
      for (const c of loaded.clips) {
        this.clips.set(c.name, {
          action: this.mixer.clipAction(c),
          w: 0,
        });
      }
    }

    this.tag = textSprite("Biscuit (Office Corgi)", {
      bg: "#fffaf3",
      size: 28,
    });
    this.tag.position.y = 0.98;
    this.root.add(this.tag);
  }

  pet() {
    this.currentAct = "wag";
    this.say("Woof! <3", 2.4);
    this.frozenPoseKey = "";
  }

  advanceIdleClock(sec: number) {
    this.t += sec;
  }

  unfreezeIfNeeded(reducedMotion: boolean) {
    if (!reducedMotion) {
      this.freezeSkeleton = false;
      this.frozenPoseKey = "";
    }
  }

  private say(text: string, duration: number) {
    if (!this.bubble || !this.bubbleCanvas || !this.bubbleTex) {
      this.bubbleCanvas = document.createElement("canvas");
      const { w, h } = paintTextCanvas(this.bubbleCanvas, text, {
        bg: "#ffd6e0",
        size: 32,
      });
      this.bubbleTex = new THREE.CanvasTexture(this.bubbleCanvas);
      this.bubbleTex.colorSpace = THREE.SRGBColorSpace;
      this.bubbleTex.anisotropy = 4;
      const mat = new THREE.SpriteMaterial({
        map: this.bubbleTex,
        depthWrite: false,
        transparent: true,
      });
      this.bubble = new THREE.Sprite(mat);
      this.bubble.scale.set(w * TEXT_SCALE, h * TEXT_SCALE, 1);
      this.bubble.position.y = 1.28;
      this.bubble.renderOrder = 10;
      this.root.add(this.bubble);
      this.lastBubbleText = text;
    } else if (text !== this.lastBubbleText) {
      const { w, h, resized } = paintTextCanvas(this.bubbleCanvas, text, {
        bg: "#ffd6e0",
        size: 32,
      });
      if (resized) {
        this.bubbleTex.dispose();
        this.bubbleTex = new THREE.CanvasTexture(this.bubbleCanvas);
        this.bubbleTex.colorSpace = THREE.SRGBColorSpace;
        this.bubbleTex.anisotropy = 4;
        this.bubble.material.map = this.bubbleTex;
        this.bubble.material.needsUpdate = true;
      } else {
        this.bubbleTex.needsUpdate = true;
      }
      this.bubble.scale.set(w * TEXT_SCALE, h * TEXT_SCALE, 1);
      this.lastBubbleText = text;
    }
    this.bubble.visible = true;
    this.bubbleTimer = duration;
  }

  update(
    rawDt: number,
    needyDeskPos: THREE.Vector3 | null,
    reducedMotion: boolean
  ): { active: boolean; shadowDirty: boolean } {
    const dt = Number.isFinite(rawDt) ? Math.max(0, Math.min(rawDt, 0.1)) : 0;
    this.t += dt;
    if (this.bubble && this.bubble.visible) {
      this.bubbleTimer -= dt;
      if (this.bubbleTimer <= 0) {
        this.bubble.visible = false;
      }
    }

    if (needyDeskPos) {
      this.targetPos.set(needyDeskPos.x + 1.1, 0, needyDeskPos.z + 1.1);
    } else {
      // Rest calmly in Biscuit's lounge corner when idle so the GPU can sleep at 0 FPS.
      this.targetPos.set(7.2, 0, 1.5);
    }

    const dx = this.targetPos.x - this.root.position.x;
    const dz = this.targetPos.z - this.root.position.z;
    const dist = Math.hypot(dx, dz);

    let wantClip = this.currentAct;
    let moved = false;
    if (dist > 0.25 && !reducedMotion) {
      const speed = needyDeskPos ? 2.8 : 1.3;
      const step = Math.min(dist, speed * dt);
      this.root.position.x += (dx / dist) * step;
      this.root.position.z += (dz / dist) * step;
      this.root.rotation.y = Math.atan2(dx, dz);
      wantClip = needyDeskPos ? "run" : "walk";
      moved = true;
    } else {
      if (reducedMotion && dist > 0.25) {
        this.root.position.copy(this.targetPos);
        moved = true;
      }
      if (needyDeskPos) {
        wantClip = "sit";
        if (
          (!this.bubble || !this.bubble.visible) &&
          Math.floor(this.t * 2) % 6 === 0
        ) {
          this.say("Woof! Approval needed!", 1.8);
        }
      } else {
        wantClip = this.bubble?.visible ? "wag" : "lie";
      }
    }

    let clipsBlending = false;
    let skeletonBaked = false;
    if (this.mixer) {
      const chosen = this.clips.has(wantClip) ? wantClip : "stand";
      if (reducedMotion) {
        const poseKey = `${chosen}|${Math.round(this.root.position.x * 100)}|${Math.round(
          this.root.position.z * 100
        )}`;
        if (poseKey !== this.frozenPoseKey || !this.freezeSkeleton) {
          for (const [name, c] of this.clips) {
            const w = name === chosen ? 1 : 0;
            if (w > 0 && c.w === 0) c.action.reset().play();
            else if (w === 0 && c.w > 0) c.action.stop();
            c.w = w;
            if (w > 0) c.action.setEffectiveWeight(1);
          }
          this.mixer.update(0);
          this.root.updateMatrixWorld(true);
          for (const entry of this.skeletons) {
            entry.dirty = true;
          }
          this.freezeSkeleton = true;
          this.frozenPoseKey = poseKey;
          skeletonBaked = true;
        }
      } else {
        this.freezeSkeleton = false;
        this.frozenPoseKey = "";
        let total = 0;
        for (const [name, c] of this.clips) {
          const w = THREE.MathUtils.clamp(
            name === chosen ? c.w + dt * 3 : c.w - dt * 3,
            0,
            1
          );
          if (w > 0 && c.w === 0) c.action.reset().play();
          else if (w === 0 && c.w > 0) c.action.stop();
          c.w = w;
          total += w;
          if ((name === chosen && w < 0.999) || (name !== chosen && w > 0.001)) {
            clipsBlending = true;
          }
        }
        if (total > 0) {
          for (const c of this.clips.values()) {
            if (c.w > 0) c.action.setEffectiveWeight(c.w / total);
          }
        }
        this.mixer.update(dt);
      }
    }

    const active =
      !reducedMotion &&
      (moved || Boolean(this.bubble?.visible) || clipsBlending || Boolean(needyDeskPos));
    const shadowDirty = moved || skeletonBaked || clipsBlending || active;
    return { active, shadowDirty };
  }

  dispose() {
    if (this.mixer) {
      this.mixer.stopAllAction();
      this.mixer.uncacheRoot(this.mixer.getRoot());
      this.mixer = null;
    }
    for (const entry of this.skeletons) {
      entry.skeleton.update = entry.origUpdate;
      entry.skeleton.dispose();
    }
    this.skeletons.length = 0;
    this.mergedDogGeo?.dispose();
    this.mergedDogMat?.dispose();
    this.mergedDog = null;
    this.mergedDogGeo = null;
    this.mergedDogMat = null;
    disposeSprite(this.tag);
    disposeSprite(this.bubble);
    this.tag = null;
    this.bubble = null;
    this.bubbleCanvas = null;
    this.bubbleTex = null;
  }
}
