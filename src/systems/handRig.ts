import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { HandFrame } from './handTracking';

/**
 * VirtualHand — assembles the Blender hand mesh parts and poses every joint
 * directly at the tracked landmark positions (fully data-driven).
 *
 * Rig convention: group origin at palm center (workspace space). update()
 * receives landmarks ALREADY CONVERTED to cockpit space by the engine (the
 * single conversion point). Landmarks are palm-relative cockpit vectors:
 * a rendered joint sits at group.position + group.quaternion · lm[i].
 */
const FINGERS: number[][] = [
  [1, 2, 3, 4],       // thumb
  [5, 6, 7, 8],       // index
  [9, 10, 11, 12],    // middle
  [13, 14, 15, 16],   // ring
  [17, 18, 19, 20],   // pinky
];
import { connectionList as HAND_CONNECTIONS } from './handTracking';

const FINGERTIP = [4, 8, 12, 16, 20];
/** All segment meshes (seg + tip) are authored with rest length 0.036 along +Y. */
const BASE_LEN = 0.036;

// ---- skin palette (procedural materials — no textures at this poly budget)
const SKIN = {
  back:   { color: 0xd9a886, roughness: 0.62, metalness: 0.0 },   // back of hand
  palm:   { color: 0xe4b598, roughness: 0.72, metalness: 0.0 },   // palm side, slightly paler
  joint:  { color: 0xcf9a7c, roughness: 0.58, metalness: 0.0 },   // knuckles
  nail:   { color: 0xe8c2ac, roughness: 0.45, metalness: 0.0 },   // fingertip pads
};

const UP = new THREE.Vector3(0, 1, 0);

export class HandRig {
  group = new THREE.Group();
  loaded = false;
  private geos: Record<string, THREE.BufferGeometry> = {};
  private mats: Record<string, THREE.Material> = {};
  private jointGroups: THREE.Group[][] = [];   // [finger][bone]
  private palmMesh!: THREE.Mesh;
  private wristMesh!: THREE.Mesh;
  private thumbBase!: THREE.Mesh;
  private label: THREE.Sprite | null = null;
  private labelCanvas: HTMLCanvasElement | null = null;
  private labelTex: THREE.CanvasTexture | null = null;
  private labelText = '';
  private tipCache: THREE.Vector3[] = [0, 0, 0, 0, 0].map(() => new THREE.Vector3());
  private lmGroup: THREE.Group | null = null;
  private lmDots: THREE.Mesh[] = [];
  private lmLines: THREE.Line[] = [];
  private glow = 0;
  private matBack!: THREE.MeshStandardMaterial;
  private matPalm!: THREE.MeshStandardMaterial;
  private qInv = new THREE.Quaternion();
  private v1 = new THREE.Vector3();
  private v2 = new THREE.Vector3();
  private v3 = new THREE.Vector3();

  constructor() {
    this.group.name = 'VirtualHand';
    this.group.visible = false;
  }

  async load(): Promise<void> {
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync('assets/hand.glb');
    gltf.scene.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        const clean = o.name.replace(/\.\d+$/, '');
        this.geos[clean] = o.geometry.clone();
      }
    });
    const mk = (p: { color: number; roughness: number; metalness: number }) =>
      new THREE.MeshStandardMaterial({ ...p });
    this.matBack = mk(SKIN.back);
    this.matPalm = mk(SKIN.palm);
    this.mats = { back: this.matBack, palm: this.matPalm, joint: mk(SKIN.joint), nail: mk(SKIN.nail) };
    this.build();
    this.loaded = true;
  }

  private build() {
    this.palmMesh = new THREE.Mesh(this.geos['PalmMesh'], this.matBack);
    this.wristMesh = new THREE.Mesh(this.geos['WristMesh'], this.matBack);
    this.palmMesh.renderOrder = 1;
    this.group.add(this.palmMesh, this.wristMesh);

    // thumb-base bridge: filler between the thumb root and the palm so the
    // thumb never reads as detached (positioned at pose time toward lm 2)
    this.thumbBase = new THREE.Mesh(this.geos['KnuckleMesh'], this.matBack);
    this.group.add(this.thumbBase);

    for (let f = 0; f < 5; f++) {
      const chain: THREE.Group[] = [];
      const isThumb = f === 0;
      for (let b = 0; b < 3; b++) {
        const g = new THREE.Group();
        const tip = b === 2;
        const geo = isThumb
          ? (tip ? this.geos['ThumbTipMesh'] : this.geos['ThumbSegMesh'])
          : (tip ? this.geos['FingerTipMesh'] : this.geos['FingerSegMesh']);
        const mesh = new THREE.Mesh(geo, tip ? this.mats.nail : (isThumb ? this.matBack : this.matPalm));
        mesh.castShadow = true;
        g.add(mesh);
        const k = new THREE.Mesh(this.geos['KnuckleMesh'], this.mats.joint);
        k.scale.setScalar(isThumb ? 0.9 : 0.92);
        k.castShadow = true;
        g.add(k);
        chain.push(g);
        this.group.add(g);
      }
      this.jointGroups.push(chain);
    }
  }

  /**
   * Pose the rig.
   * @param frame         tracking frame (landmarks used only for scale data)
   * @param palmWorkspace palm center in workspace space
   * @param worldQuat     target palm-basis orientation (workspace space)
   * @param lm            21 landmarks, palm-relative COCKPIT-SPACE vectors
   *                      (engine converted them once; linear map, so
   *                      workspace joint = palm + lm[i])
   */
  update(frame: HandFrame, palmWorkspace: { x: number; y: number; z: number },
         worldQuat: THREE.Quaternion, lm: THREE.Vector3[]) {
    if (!this.loaded) return;
    this.group.visible = true;
    this.group.position.set(palmWorkspace.x, palmWorkspace.y, palmWorkspace.z);
    this.group.quaternion.slerp(worldQuat, 0.55);
    this.qInv.copy(this.group.quaternion).invert();

    for (let f = 0; f < 5; f++) {
      const ids = FINGERS[f];
      for (let b = 0; b < 3; b++) {
        const g = this.jointGroups[f][b];
        const a = lm[ids[b]];
        const c = lm[ids[b + 1]];

        // joint sits exactly at its landmark (already cockpit space)
        g.position.copy(a);

        // orient bone along (c − a), same space — no re-conversion
        this.v1.copy(c).sub(a);
        const len = this.v1.length() || 0.001;
        this.v1.divideScalar(len);
        g.quaternion.setFromUnitVectors(UP, this.v1);

        // stretch segment mesh to bone length (meshes authored at BASE_LEN)
        const seg = g.children[0] as THREE.Mesh;
        seg.scale.set(1, len / BASE_LEN, 1);
      }
    }

    // palm slab: +Y along wrist→middle-MCP (orthogonalized against the dorsal
    // direction so the slab lies IN the palm plane). Dorsal in workspace space
    // is the +Z column of the engine's basis quaternion.
    this.v2.copy(lm[9]).sub(lm[0]);
    if (this.v2.lengthSq() > 1e-8) {
      this.v2.normalize();
      const dorsalW = this.v3.set(0, 0, 1).applyQuaternion(worldQuat);
      this.v2.addScaledVector(dorsalW, -dorsalW.dot(this.v2));
      if (this.v2.lengthSq() > 1e-8) {
        this.v2.normalize().applyQuaternion(this.qInv);
        const qPalm = new THREE.Quaternion().setFromUnitVectors(UP, this.v2);
        this.palmMesh.quaternion.copy(qPalm);
        this.wristMesh.quaternion.copy(qPalm);
      }
    }
    this.wristMesh.position.copy(lm[0]);
    this.palmMesh.position.set(0, 0.004, 0);

    // thumb bridge toward the thumb MCP (lm 2) — correct side by construction
    this.thumbBase.position.copy(lm[2]).multiplyScalar(0.55);

    // debug landmark overlay
    this.updateLandmarks(lm);

    // cache fingertip WORLD positions: since the landmark map is linear and
    // palm-relative, the exact rendered tip = palm + lm[tip]. (Matches what
    // the user sees by construction — no accumulated rotation error.)
    for (let i = 0; i < 5; i++) {
      const t = lm[FINGERTIP[i]];
      this.tipCache[i].set(
        palmWorkspace.x + t.x,
        palmWorkspace.y + t.y,
        palmWorkspace.z + t.z,
      );
    }

    // handedness debug label (developer aid)
    if (this.label) {
      this.label.position.copy(lm[9]).applyQuaternion(this.qInv);
      this.label.position.y += 0.075;
      const want = frame.handedness === 'Left' ? 'LEFT HAND' : 'RIGHT HAND';
      if (want !== this.labelText) {
        this.labelText = want;
        this.drawLabel(want);
      }
    }

    // glow pulse decay
    if (this.glow > 0.001) {
      this.glow = Math.max(0, this.glow - 0.05);
      this.matBack.emissive.setRGB(this.glow * 0.5, this.glow * 0.55, this.glow * 0.2);
      this.matPalm.emissive.copy(this.matBack.emissive);
    }
  }

  hide() {
    this.group.visible = false;
  }

  /** show a floating LEFT/RIGHT label above the hand (debug mode) */
  setLabelVisible(v: boolean) {
    if (v && !this.label) {
      this.labelCanvas = document.createElement('canvas');
      this.labelCanvas.width = 256; this.labelCanvas.height = 64;
      this.labelTex = new THREE.CanvasTexture(this.labelCanvas);
      const mat = new THREE.SpriteMaterial({ map: this.labelTex, transparent: true, depthTest: false });
      this.label = new THREE.Sprite(mat);
      this.label.scale.set(0.16, 0.04, 1);
      this.label.renderOrder = 20;
      this.group.add(this.label);
    }
    if (this.label) this.label.visible = v;
  }

  /** landmark skeleton overlay (debug "SHOW LANDMARKS" mode) */
  setLandmarksVisible(v: boolean) {
    if (v && !this.lmGroup) {
      this.lmGroup = new THREE.Group();
      this.lmGroup.renderOrder = 15;
      const dotGeo = new THREE.SphereGeometry(0.004, 8, 6);
      const dotMat = new THREE.MeshBasicMaterial({ color: 0x7dff9a, depthTest: false });
      for (let i = 0; i < 21; i++) {
        const d = new THREE.Mesh(dotGeo, dotMat);
        d.renderOrder = 15;
        this.lmDots.push(d);
        this.lmGroup.add(d);
      }
      const lineMat = new THREE.LineBasicMaterial({ color: 0xbfffd4, transparent: true, opacity: 0.6, depthTest: false });
      const lineGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
      for (const [a, b] of HAND_CONNECTIONS) {
        const l = new THREE.Line(lineGeo, lineMat);
        l.renderOrder = 15;
        l.userData.a = a; l.userData.b = b;
        this.lmLines.push(l);
        this.lmGroup.add(l);
      }
      this.group.add(this.lmGroup);
    }
    if (this.lmGroup) this.lmGroup.visible = v;
  }

  private updateLandmarks(lm: THREE.Vector3[]) {
    if (!this.lmGroup || !this.lmGroup.visible) return;
    for (let i = 0; i < 21; i++) {
      this.lmDots[i].position.copy(lm[i]).applyQuaternion(this.qInv);
    }
    for (const l of this.lmLines) {
      const a = lm[l.userData.a as number];
      const b = lm[l.userData.b as number];
      const pos = l.geometry.attributes.position as THREE.BufferAttribute;
      pos.setXYZ(0, a.x, a.y, a.z);
      pos.setXYZ(1, b.x, b.y, b.z);
      pos.needsUpdate = true;
    }
  }

  private drawLabel(text: string) {
    if (!this.labelCanvas || !this.labelTex) return;
    const c = this.labelCanvas.getContext('2d')!;
    c.clearRect(0, 0, 256, 64);
    c.fillStyle = 'rgba(8,20,10,0.72)';
    c.fillRect(0, 0, 256, 64);
    c.strokeStyle = '#7dff9a'; c.lineWidth = 3;
    c.strokeRect(2, 2, 252, 60);
    c.fillStyle = '#7dff9a';
    c.font = '700 30px ui-monospace, Consolas, monospace';
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(text, 128, 34);
    this.labelTex.needsUpdate = true;
  }

  /** fingertip positions in the rig's PARENT space (cached from last update). */
  tips(_landmarks: unknown, out: THREE.Vector3[]): void {
    for (let i = 0; i < 5; i++) out[i].copy(this.tipCache[i]);
  }

  /** proximity/interaction pulse */
  pulse(strength = 1) {
    this.glow = Math.max(this.glow, strength);
  }
}
