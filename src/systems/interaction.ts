import * as THREE from 'three';
import { INTERACTABLES, type Interactable } from './interactables';
import { controls, SPRING } from './constants';
import { flight } from '../state/store';
import type { HandFrame } from './handTracking';
import type { HandRig } from './handRig';

const TIPS = [4, 8, 12, 16, 20];

interface HandInteractState {
  frame: HandFrame | null;
  rig: HandRig | null;
  active: boolean;
  grabbing: Interactable | null;
  /** hand − grabPoint at grab time (cockpit-local, stored, NOT recomputed) */
  grabOffset: THREE.Vector3;
  /** hand − pivot at grab time (knob azimuth reference) */
  knobPhi0: number;
  ejectPull: number;
  hover: Interactable | null;
  /** was a fingertip over a button last frame (edge detection for press) */
  btnContact: boolean;
  /** lever azimuth + angle at grab time (relative driving, grab-point agnostic) */
  leverPhi0: number;
  leverAngle0: number;
}

interface Runtime {
  obj: THREE.Object3D;
  /** exported node rest quaternion (compose pose onto this, never overwrite) */
  baseQuat: THREE.Quaternion;
  angle: number;
  state: number;                   // snapped state for toggles/gear
  pressT: number;
  highlight: number;
  lastHL: number;
  meshes: THREE.Mesh[];
  baseEmissive: THREE.Color[];
}

const D = Math.PI / 180;

export class InteractionSystem {
  private rt = new Map<string, Runtime>();
  private hands: [HandInteractState, HandInteractState] = [
    { frame: null, rig: null, active: false, grabbing: null, grabOffset: new THREE.Vector3(), knobPhi0: 0, ejectPull: 0, hover: null, btnContact: false, leverPhi0: 0, leverAngle0: 0 },
    { frame: null, rig: null, active: false, grabbing: null, grabOffset: new THREE.Vector3(), knobPhi0: 0, ejectPull: 0, hover: null, btnContact: false, leverPhi0: 0, leverAngle0: 0 },
  ];
  private tips: THREE.Vector3[][] = [
    [0, 0, 0, 0, 0].map(() => new THREE.Vector3()),
    [0, 0, 0, 0, 0].map(() => new THREE.Vector3()),
  ];
  /** scratch: tips as cached by the rig (rig-parent space) */
  private tipsTmp: THREE.Vector3[] = [0, 0, 0, 0, 0].map(() => new THREE.Vector3());
  private tmp = new THREE.Vector3();

  /**
   * workspace (worldRig) space → cockpit-local space. Uses the cockpit's
   * LOCAL matrix — NOT matrixWorld, which would bake in the flight attitude;
   * hands live in worldRig space just like the cockpit does.
   */
  private cockpitInv = new THREE.Matrix4();
  private rigParentToLocalVectors(v: THREE.Vector3[], out: THREE.Vector3[]) {
    for (let i = 0; i < 5; i++) out[i].copy(v[i]).applyMatrix4(this.cockpitInv);
  }

  onEject: (() => void) | null = null;
  onSound: ((kind: 'grab' | 'release' | 'click' | 'hover' | 'snap' | 'throttle' | 'eject-fire', obj?: string) => void) | null = null;
  private hoverSoundCd = 0;

  constructor(private cockpit: THREE.Object3D) {
    cockpit.updateMatrix();
    this.cockpitInv.copy(cockpit.matrix).invert();
    for (const it of INTERACTABLES) {
      const obj = cockpit.getObjectByName(it.name);
      if (!obj) continue;
      const meshes: THREE.Mesh[] = [];
      const baseEmissive: THREE.Color[] = [];
      obj.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          meshes.push(o);
          const m = o.material as THREE.MeshStandardMaterial;
          baseEmissive.push(m.emissive ? m.emissive.clone() : new THREE.Color(0));
        }
      });
      this.rt.set(it.name, {
        obj, baseQuat: obj.quaternion.clone(), angle: 0, state: 0, pressT: 0,
        highlight: 0, lastHL: -1, meshes, baseEmissive,
      });
      this.applyPose(it, it.restAngle);
      // init snapped states from rest
      if (it.kind === 'toggle') {
        const snap = this.snapToggle(it, it.restAngle);
        this.rt.get(it.name)!.state = snap.state;
        this.fireToggle(it, snap.state);
      } else if (it.kind === 'gear') {
        controls.gearDown = it.restAngle > (it.minAngle + it.maxAngle) / 2;
        this.rt.get(it.name)!.state = controls.gearDown ? 1 : 0;
      }
    }
  }

  /** Feed per-frame tracking data. Order: left, right. */
  update(
    leftFrame: HandFrame | null, leftRig: HandRig | null,
    rightFrame: HandFrame | null, rightRig: HandRig | null,
    dt: number,
  ) {
    const L = this.hands[0], R = this.hands[1];
    L.frame = leftFrame; L.rig = leftRig; L.active = !!leftFrame;
    R.frame = rightFrame; R.rig = rightRig; R.active = !!rightFrame;

    this.hoverSoundCd = Math.max(0, this.hoverSoundCd - dt);

    for (const h of this.hands) {
      if (!h.active || !h.frame || !h.rig) {
        if (h.grabbing) this.release(h, true);
        h.hover = null;
        h.btnContact = false;
        continue;
      }
      // fingertip positions in the SAME space as every Interactable
      // (cockpit-local meters). HandRig caches its last rendered tip
      // positions; convert them out of rig-parent (workspace) space.
      h.rig.tips(h.frame.landmarks, this.tipsTmp);
      this.rigParentToLocalVectors(this.tipsTmp, this.tips[h === L ? 0 : 1]);
      this.updateHand(h, dt);
    }

    this.updateControls(dt);
    this.animateVisuals(dt);
  }

  // ------------------------------------------------------------------ per hand
  /** below this MediaPipe classification score we stop NEW grabs (safety) */
  private static readonly MIN_GRAB_CONFIDENCE = 0.45;

  private updateHand(h: HandInteractState, dt: number) {
    const frame = h.frame!;
    const tips = this.tips[h === this.hands[0] ? 0 : 1];

    // TRACKING-CONFIDENCE SAFETY: with low-confidence tracking, landmark
    // positions jump wildly. Keep whatever is already grabbed (release if
    // grip opens naturally) but forbid starting new grabs.
    const lowConf = (frame.score ?? 1) < InteractionSystem.MIN_GRAB_CONFIDENCE;

    if (h.grabbing) {
      this.driveGrabbed(h, dt, tips);
      if (frame.grip < 0.32) this.release(h, false);
      return;
    }

    // nearest interactable to any fingertip
    let best: Interactable | null = null;
    let bestDist = Infinity;
    let tipIdx = -1;
    for (const it of INTERACTABLES) {
      if (it.kind === 'eject' && flight.ejecting) continue;
      for (let i = 0; i < 5; i++) {
        const d = tips[i].distanceTo(it.grabPoint);
        if (d < bestDist) { bestDist = d; best = it; tipIdx = i; }
      }
    }

    // BUTTONS: fingertip CONTACT presses them — no grip closure needed. A
    // small (2.5 cm) contact radius keeps this physical. Edge-detected per
    // hand: contact must BEGIN this frame, so a resting finger can't re-fire
    // (the previous "cooldown" pattern auto-refired every 300 ms).
    const contactNow = !lowConf && best?.kind === 'button' && bestDist < 0.025;
    if (contactNow && !h.btnContact && best) {
      const rt = this.rt.get(best.name);
      if (rt && rt.pressT <= 0) {
        rt.pressT = 0.3;
        this.onSound?.('click', best.name);
        if (best.name === 'Btn_Launch') controls.launch = true;
        if (best.name === 'Btn_Canopy') controls.canopyOpen = !controls.canopyOpen;
        h.rig!.pulse(0.8);
      }
    }
    h.btnContact = contactNow;

    const newHover = best && bestDist < best.radius * 1.7 ? best : null;
    if (newHover !== h.hover) {
      h.hover = newHover;
      if (newHover && this.hoverSoundCd <= 0) {
        this.onSound?.('hover', newHover.name);
        this.hoverSoundCd = 0.18;
      }
    }
    if (newHover) h.rig!.pulse(0.6);

    // grab: grip closes while a fingertip is within radius (buttons excluded —
    // they press on contact above; grabbing a button adds nothing). Blocked
    // entirely when tracking confidence is low.
    if (!lowConf && best && best.kind !== 'button' && frame.grip > 0.52 && bestDist < best.radius) this.grab(h, best);
  }

  private grab(h: HandInteractState, it: Interactable) {
    const rt = this.rt.get(it.name);
    if (!rt) return;
    for (const other of this.hands) {
      if (other !== h && other.grabbing === it) return;
    }
    h.grabbing = it;
    const hand = h.rig!.group.position;   // workspace space
    const gp = it.grabPoint;              // cockpit-local
    // convert ONCE to cockpit-local for a consistent grab-time snapshot
    const handLocal = this.tmp.copy(hand).applyMatrix4(this.cockpitInv);
    h.grabOffset.set(handLocal.x - gp.x, handLocal.y - gp.y, handLocal.z - gp.z);
    h.knobPhi0 = Math.atan2(handLocal.z - it.pivot.z, handLocal.x - it.pivot.x);
    // lever reference: angle of pivot→hand at grab time + lever angle at grab
    // time — relative-azimuth driving works for ANY grab point on the lever
    h.leverPhi0 = Math.atan2(handLocal.z - it.pivot.z, handLocal.y - it.pivot.y);
    h.leverAngle0 = this.rt.get(it.name)?.angle ?? it.restAngle;
    this.onSound?.('grab', it.name);
    h.rig!.pulse(1);
    if (it.kind === 'eject') h.ejectPull = 0;
  }

  private release(h: HandInteractState, lost: boolean) {
    const it = h.grabbing;
    if (!it) return;
    h.grabbing = null;
    const rt = this.rt.get(it.name);
    if (rt) {
      if (it.kind === 'toggle') {
        const snap = this.snapToggle(it, rt.angle);
        rt.angle = snap.angle;
        rt.state = snap.state;
        this.applyPose(it, snap.angle);
        this.onSound?.('snap', it.name);
        this.fireToggle(it, snap.state);
      } else if (it.kind === 'gear') {
        // more-negative angle = forward = DOWN
        const down = Math.abs(rt.angle - it.minAngle) < Math.abs(rt.angle - it.maxAngle);
        rt.angle = down ? it.minAngle : it.maxAngle;
        rt.state = down ? 1 : 0;
        this.applyPose(it, rt.angle);
        controls.gearDown = down;
        this.onSound?.('snap', it.name);
      }
      // eject/throttle/stick/knob/button hold or spring in animateVisuals
    }
    if (!lost) this.onSound?.('release', it.name);
  }

  // ------------------------------------------------------------ drive grabbed
  private driveGrabbed(h: HandInteractState, dt: number, tips: THREE.Vector3[]) {
    const it = h.grabbing!;
    const rt = this.rt.get(it.name)!;
    // hand position converted ONCE to cockpit-local meters (workspace space
    // and cockpit-local differ by the cockpit's world offset; cockpit-local
    // is where every pivot/grabPoint below lives).
    const handLocal = this.tmp.copy(h.rig!.group.position)
      .applyMatrix4(this.cockpitInv);

    switch (it.kind) {
      case 'stick': {
        // Stick deflection maps from hand DISPLACEMENT relative to where the
        // grab began — measured in cockpit-local meters. Full deflection at
        // 5 cm. The stick itself is posed from these control values in
        // animateVisuals (spring return when released).
        const dx = THREE.MathUtils.clamp((handLocal.x - it.grabPoint.x - h.grabOffset.x) / 0.05, -1, 1);
        const dy = THREE.MathUtils.clamp((handLocal.y - it.grabPoint.y - h.grabOffset.y) / 0.05, -1, 1);
        controls.stickX = dx;
        controls.stickY = dy;
        h.rig!.pulse(0.4);
        break;
      }
      case 'throttle':
      case 'toggle':
      case 'gear': {
        // lever sweeps in the YZ plane about +X. Drive by RELATIVE azimuth:
        // target = lever angle at grab + (pivot→hand azimuth now − at grab).
        // Works for any grab point rigidly attached to the lever (tip, mid-
        // shaft, T-handle) — no offset-direction heuristics.
        const vy = handLocal.y - it.pivot.y;
        const vz = handLocal.z - it.pivot.z;
        if (Math.hypot(vy, vz) > 0.015) {
          const phi = Math.atan2(vz, vy);
          let target = h.leverAngle0 + (phi - h.leverPhi0);
          target = THREE.MathUtils.clamp(target, it.minAngle, it.maxAngle);
          rt.angle = it.kind === 'toggle' ? target : rt.angle + (target - rt.angle) * Math.min(1, dt * 25);
          this.applyPose(it, rt.angle);
        }
        if (it.kind === 'throttle') {
          // idle = maxAngle (aft/up), full AB = minAngle (forward/down)
          const t = (it.maxAngle - rt.angle) / (it.maxAngle - it.minAngle);
          controls.throttle = THREE.MathUtils.clamp(t, 0, 1);
        }
        break;
      }
      case 'knob': {
        // azimuth of hand about the knob axis, relative to grab time
        const now = Math.atan2(handLocal.z - it.pivot.z, handLocal.x - it.pivot.x);
        let delta = now - h.knobPhi0;
        if (delta > Math.PI) delta -= 2 * Math.PI;
        if (delta < -Math.PI) delta += 2 * Math.PI;
        rt.angle = THREE.MathUtils.clamp(delta, it.minAngle, it.maxAngle);
        this.applyPose(it, rt.angle);
        if (Math.abs(delta) > 0.012) {
          this.knobFx(it, rt.angle);
          this.onSound?.('throttle', it.name);
        }
        break;
      }
      case 'eject': {
        const pull = Math.max(0, (handLocal.y - it.grabPoint.y) - h.grabOffset.y);
        h.ejectPull = THREE.MathUtils.clamp(pull, 0, 0.14);
        rt.obj.position.set(
          it.pivot.x,
          it.pivot.y + h.ejectPull,
          it.pivot.z + Math.sin(h.ejectPull * 40) * 0.003,
        );
        if (h.ejectPull > 0.10 && !flight.ejecting) {
          this.onEject?.();
        }
        break;
      }
      case 'button': {
        void tips;   // buttons press on contact in updateHand
        break;
      }
    }
  }

  /** knob value mapping */
  private knobFx(it: Interactable, angle: number) {
    if (it.name === 'MFD_L_Knob') controls.mfdL = (angle + Math.PI) / (2 * Math.PI);
    if (it.name === 'MFD_R_Knob') controls.mfdR = (angle + Math.PI) / (2 * Math.PI);
    if (it.name === 'RadarKnob_Range') {
      const steps = [9, 18, 36, 72];
      const idx = THREE.MathUtils.clamp(
        Math.round(((angle + Math.PI) / (2 * Math.PI)) * (steps.length - 1)), 0, steps.length - 1);
      controls.radarRange = steps[idx];
    }
    // RadarKnob_Mode: detent feel only (visual)
  }

  private handPos(h: HandInteractState): THREE.Vector3 {
    return h.rig!.group.position;
  }

  private snapToggle(it: Interactable, angle: number): { angle: number; state: number } {
    const isThreePos = it.name.startsWith('FlapsSwitch');
    if (isThreePos) {
      // states: min=fwd(DOWN), 0=APP, max=aft(UP)
      const states = [it.minAngle, 0, it.maxAngle];
      let bestI = 0, bestD = Infinity;
      states.forEach((a, i) => {
        const d = Math.abs(a - angle);
        if (d < bestD) { bestD = d; bestI = i; }
      });
      return { angle: states[bestI], state: bestI };
    }
    // two-pos: min (fwd) = OFF/SAFE, max (aft) = ON/ARMED
    const mid = (it.minAngle + it.maxAngle) / 2;
    return angle < mid ? { angle: it.minAngle, state: 0 } : { angle: it.maxAngle, state: 1 };
  }

  private fireToggle(it: Interactable, state: number) {
    if (it.name === 'FlapsSwitch_Lever') controls.flaps = (2 - state) * 0.5; // 1(DN)→flaps 1
    if (it.name === 'EngineSwitch_Lever') controls.engineOn = state === 1;
    if (it.name === 'MasterArm_Lever') { controls.masterArm = state === 1; if (state === 0) controls.launch = false; }
  }

  // ------------------------------------------------------------- pose/visuals
  private applyPose(it: Interactable, angle: number) {
    const rt = this.rt.get(it.name);
    if (!rt) return;
    switch (it.kind) {
      case 'stick':
        break;   // driven from control values in animateVisuals
      case 'throttle':
      case 'toggle':
      case 'gear':
        rt.obj.quaternion.copy(rt.baseQuat)
          .multiply(new THREE.Quaternion().setFromAxisAngle(AXX, angle));
        break;
      case 'knob': {
        // rotate about the knob's (possibly tilted) axis
        const axis = it.axis.clone().normalize();
        rt.obj.quaternion.copy(rt.baseQuat)
          .multiply(new THREE.Quaternion().setFromAxisAngle(axis, angle));
        break;
      }
      case 'eject':
        rt.obj.position.copy(it.pivot);
        break;
      case 'button':
        break;
    }
  }

  private updateControls(dt: number) {
    const held = this.hands.some((h) => h.grabbing?.kind === 'stick');
    if (!held) {
      const k = Math.exp(-SPRING.stickReturn * dt);
      controls.stickX *= k;
      controls.stickY *= k;
    }
    controls.ejectArmed = !flight.ejecting;
  }

  private animateVisuals(dt: number) {
    // stick pose from control values (spring return handled in updateControls);
    // compose onto the exported base quaternion — never overwrite it
    const stickIt = INTERACTABLES.find((i) => i.kind === 'stick')!;
    const stickRt = this.rt.get(stickIt.name);
    if (stickRt) {
      const tp = -controls.stickY * (Math.PI / 7);
      const tr = controls.stickX * (Math.PI / 6);
      const cur = stickRt.obj.userData.poseX as number | undefined ?? 0;
      const curZ = stickRt.obj.userData.poseZ as number | undefined ?? 0;
      const px = cur + (tp - cur) * Math.min(1, dt * 14);
      const pz = curZ + (tr - curZ) * Math.min(1, dt * 14);
      stickRt.obj.userData.poseX = px;
      stickRt.obj.userData.poseZ = pz;
      stickRt.obj.quaternion.copy(stickRt.baseQuat);
      const qx = new THREE.Quaternion().setFromAxisAngle(AXX, px);
      const qz = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), pz);
      stickRt.obj.quaternion.multiply(qx).multiply(qz);
    }

    for (const [name, rt] of this.rt) {
      const it = INTERACTABLES.find((i) => i.name === name)!;

      if (it.kind === 'button') {
        if (rt.pressT > 0) {
          rt.pressT -= dt;
          const k = Math.sin(Math.min(1, (0.3 - rt.pressT) / 0.3) * Math.PI);
          rt.obj.position.set(it.pivot.x, it.pivot.y - k * 0.0035, it.pivot.z);
          if (rt.pressT <= 0) {
            rt.obj.position.copy(it.pivot);
            if (it.name === 'Btn_Launch') controls.launch = false;
          }
        }
      }

      if (it.kind === 'eject' && !flight.ejecting) {
        const grabbed = this.hands.some((h) => h.grabbing?.name === it.name);
        if (!grabbed) rt.obj.position.lerp(it.pivot, Math.min(1, dt * SPRING.ejectPull * 3));
      }

      const hoveredBy = this.hands.find((h) => h.hover?.name === name || h.grabbing?.name === name);
      const targetHL = hoveredBy ? (hoveredBy.grabbing?.name === name ? 1 : 0.45) : 0;
      rt.highlight += (targetHL - rt.highlight) * Math.min(1, dt * 10);
      if (Math.abs(rt.highlight - rt.lastHL) > 0.01) {
        rt.lastHL = rt.highlight;
        rt.meshes.forEach((m, i) => {
          const mat = m.material as THREE.MeshStandardMaterial;
          if (!mat.emissive) return;
          mat.emissive.copy(rt.baseEmissive[i]);
          mat.emissive.r += rt.highlight * 0.25;
          mat.emissive.g += rt.highlight * 0.20;
          mat.emissive.b += rt.highlight * 0.06;
        });
      }
    }
  }

  grabbedName(): string | null {
    return this.hands.find((h) => h.grabbing)?.grabbing?.name ?? null;
  }

  /** debug: hover info for hand slot 0 (left) / 1 (right) */
  debugHand(slot: 0 | 1): string | null {
    const h = this.hands[slot];
    return h?.hover?.name ?? null;
  }
  debugHandGrab(slot: 0 | 1): string | null {
    return this.hands[slot]?.grabbing?.name ?? null;
  }
  /** debug: full per-slot snapshot — grabbing/hover names + cockpit-local tips */
  debugSlot(slot: 0 | 1) {
    const h = this.hands[slot];
    if (!h || !h.active) return null;
    return {
      grabbing: h.grabbing?.name ?? null,
      hover: h.hover?.name ?? null,
      grip: +h.frame!.grip.toFixed(2),
      tips: this.tips[slot].map((t) => [+t.x.toFixed(3), +t.y.toFixed(3), +t.z.toFixed(3)]),
    };
  }
}

const AXX = new THREE.Vector3(1, 0, 0);
