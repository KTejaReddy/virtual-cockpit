import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { useApp, flight } from '../state/store';
import { COCKPIT_Y, EYE_WORLD_Y, controls } from './constants';
import { ambientLight, sunLight, cockpitFill, panelFill } from './lights';
import { makeSky, makeTerrain, makeClouds } from './world';
import { HandTracker, type HandFrame } from './handTracking';
import { HandRig } from './handRig';
import { InteractionSystem } from './interaction';
import { Instruments } from './instruments';
import { AudioSystem } from './audio';
import { stepFlight, resetFlight } from './flightModel';
import { WARNING_LIGHTS } from './interactables';
import type { HandFrame as HF } from './handTracking';

const D = Math.PI / 180;

export class Engine {
  private renderer!: THREE.WebGLRenderer;
  private scene!: THREE.Scene;
  private camera!: THREE.PerspectiveCamera;
  private worldRig!: THREE.Group;      // cockpit + world parent (moves with flight)
  private cockpit!: THREE.Group;
  private hands: [HandRig, HandRig] = [new HandRig(), new HandRig()];
  private tracker = new HandTracker();
  private interaction!: InteractionSystem;
  private instruments!: Instruments;
  private audio = new AudioSystem();
  private video: HTMLVideoElement | null = null;
  private clock = new THREE.Timer();   // THREE.Clock is deprecated → Timer
  private raf = 0;
  private disposed = false;
  private time = 0;
  private frames = 0; private fpsTimer = 0; private fps = 0;
  private lastHandUpdate = 0;
  private handFps = 0; private handFrames = 0; private handFpsTimer = 0;
  private shake = 0;

  /** debug taps */
  trackerRef = this.tracker;
  debugInfo = { fps: 0, handFps: 0, grabbed: '' as string | null, quality: 0 };

  /** per-hand live state for the debug panel */
  debugHandState() {
    const p = (f: HandFrame | null) => f ? {
      p: [f.palm.x, f.palm.y, f.palm.z] as [number, number, number],
      conf: f.score ?? 0,
    } : null;
    return {
      l: p(this.pendingL),
      r: p(this.pendingR),
      latency: (this.tracker as unknown as { lastLatencyMs?: number }).lastLatencyMs ?? 0,
    };
  }

  /**
   * SELF-TEST support: inject a synthetic hand through the REAL pipeline —
   * the exact path a tracked hand takes. Pose is derived by the same basis
   * code as tracked hands (this method delegates to updateHandVisuals via
   * the pending-frames queue).
   */
  injectHand(side: 'Left' | 'Right', frame: HandFrame | null) {
    if (side === 'Left') this.pendingL = frame; else this.pendingR = frame;
  }

  /** live control values (self-test assertions) */
  get ctrl() { return controls; }

  /** pause/resume the real webcam tracker (self-test isolation) */
  pauseTracking(p: boolean) { this.tracker.setPaused(p); }

  async init(video: HTMLVideoElement, canvas: HTMLCanvasElement) {
    this.video = video;

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
    this.renderer.setSize(innerWidth, innerHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    // ACES crushes low tones hard; the cockpit is authored in dark charcoal
    // (0.03-0.06 linear albedo) so it needs the extra stop to read at all.
    this.renderer.toneMappingExposure = 1.25;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;   // PCFSoft is deprecated

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(0xc3d9ef, 3000, 12000);

    this.camera = new THREE.PerspectiveCamera(68, innerWidth / innerHeight, 0.02, 20000);
    this.camera.rotation.order = 'YXZ';

    // world rig: moves/rotates with flight; CAMERA lives inside it so the
    // cockpit always surrounds the view
    this.worldRig = new THREE.Group();
    this.scene.add(this.worldRig);

    // cockpit
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync('assets/cockpit.glb');
    this.cockpit = gltf.scene;
    this.cockpit.position.y = COCKPIT_Y;
    this.worldRig.add(this.cockpit);

    // material polish: enable shadows + subtle env reflection on all cockpit meshes
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const envScene = new THREE.Scene();
    envScene.add(makeSky().clone());
    const envTex = pmrem.fromScene(envScene, 0.04).texture;
    this.scene.environment = envTex;
    this.scene.environmentIntensity = 0.22;
    pmrem.dispose();

    // shadows: only controls/seat cast (canopy/fuselage would black out the interior)
    const SHADOW_CASTERS = new Set([
      'Joystick_Stick', 'Throttle_Handle', 'GearLever', 'PilotSeat',
      'EjectionHandle', 'FlapsSwitch_Lever', 'EngineSwitch_Lever', 'MasterArm_Lever',
    ]);
    this.cockpit.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.castShadow = SHADOW_CASTERS.has(o.name);
        o.receiveShadow = !SHADOW_CASTERS.has(o.name);
        const m = o.material as THREE.MeshStandardMaterial;
        if (m.metalness > 0.9 && m.roughness > 0.2 && m.roughness < 0.5) {
          m.envMapIntensity = 0.9;
        }
      }
    });

    // hide QA markers + Blender grab-point helpers (authoring aids only)
    this.cockpit.traverse((o) => {
      if (o.name === 'Markers_All' || o.name.endsWith('GrabPoint')) o.visible = false;
    });

    // lights: interior needs dedicated illumination (sun is blocked by the airframe).
    // Lights added to the cockpit group use COCKPIT-LOCAL positions — no COCKPIT_Y offset.
    this.scene.add(ambientLight(), cockpitFill(), panelFill());
    const panelLight = new THREE.PointLight(0xd8e8ff, 1.5, 2.2, 1.7);
    panelLight.position.set(0, 1.30, -0.25);   // above the glareshield, lighting the panel
    this.cockpit.add(panelLight);
    // MFD screens are MeshBasicMaterial (self-lit) — no glow lights needed;
    // green point lights here flooded the whole cockpit at physical falloff.
    const consoleLightL = new THREE.PointLight(0xbfd4e8, 0.9, 1.4, 1.8);
    consoleLightL.position.set(0.38, 0.98, 0.05);
    const consoleLightR = new THREE.PointLight(0xbfd4e8, 0.9, 1.4, 1.8);
    consoleLightR.position.set(-0.38, 0.98, 0.05);
    this.cockpit.add(consoleLightL, consoleLightR);
    const sun = sunLight();
    this.scene.add(sun, sun.target);

    // world (attached to the rig so it translates with the aircraft)
    const sky = makeSky();
    this.worldRig.add(sky);
    this.worldRig.add(makeTerrain());
    const clouds = makeClouds();
    this.worldRig.add(clouds);

    // camera lives INSIDE the rig at the pilot eye point, pitched down enough
    // to keep stick + throttle in frame (F-16 seat recline means pilots look down)
    this.camera.position.set(0, EYE_WORLD_Y, 0);
    this.camera.rotation.x = -11 * Math.PI / 180;
    this.worldRig.add(this.camera);

    // hands — parented to the RIG so they fly with the aircraft
    await Promise.all([this.hands[0].load(), this.hands[1].load()]);
    this.worldRig.add(this.hands[0].group, this.hands[1].group);
    this.hands[0].setLabelVisible(useApp.getState().debug);
    this.hands[1].setLabelVisible(useApp.getState().debug);

    // systems
    this.interaction = new InteractionSystem(this.cockpit);
    this.interaction.onSound = (k) => this.audio.play(k);
    this.interaction.onEject = () => this.fireEject();
    this.instruments = new Instruments();
    this.instruments.attach(this.scene, this.cockpit);

    // audio (user gesture happened at title button)
    this.audio.start();
    this.audio.resume();

    // hand tracking
    this.tracker.onFrame = (l, r) => this.onHands(l, r);
    await this.tracker.start(video);

    // events
    addEventListener('resize', this.onResize);

    // debug hook for tooling/preview inspection
    (window as unknown as Record<string, unknown>).__vfc = () => {
      const wp = (n: string) => {
        const o = this.cockpit.getObjectByName(n);
        return o ? o.getWorldPosition(new THREE.Vector3()).toArray().map((v) => +v.toFixed(3)) : null;
      };
      return {
        scene: this.scene,
        cockpit: this.cockpit,
        renderer: this.renderer,
        controls,
        flight,
        ctrl: this.ctrl,
        pauseTracking: (p: boolean) => this.pauseTracking(p),
        injectHand: (side: 'Left' | 'Right', f: HandFrame | null) => this.injectHand(side, f),
        tick: (steps?: number, render?: boolean) => this.tick(steps, render),
        debugHandState: () => this.debugHandState(),
        cam: this.camera.position.toArray().map((v) => +v.toFixed(3)),
        rig: this.worldRig.position.toArray().map((v) => +v.toFixed(3)),
        cockpitY: this.cockpit.position.y,
        stick: wp('Joystick_Stick'),
        seat: wp('PilotSeat'),
        handL: this.hands[0].group.position.toArray().map((v) => +v.toFixed(3)),
        handR: this.hands[1].group.position.toArray().map((v) => +v.toFixed(3)),
        grabbed: this.interactionSys.grabbedName(),
        handsDebug: [
          this.interactionSys.debugSlot(0),
          this.interactionSys.debugSlot(1),
        ],
        fl: {
          p: +flight.pitch.toFixed(3), r: +flight.roll.toFixed(3),
          spd: Math.round(flight.speed), alt: Math.round(flight.altitude),
          vs: +flight.vspeed.toFixed(1), thr: +flight.throttle.toFixed(2),
          eng: controls.engineOn, ejecting: flight.ejecting,
        },
      };
    };

    this.loop();
  }

  private onResize = () => {
    this.camera.aspect = innerWidth / innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(innerWidth, innerHeight);
  };

  private onHands(left: HandFrame | null, right: HandFrame | null) {
    const now = performance.now();
    this.handFrames++;
    if (now - this.handFpsTimer > 500) {
      this.handFps = this.handFrames * 1000 / (now - this.handFpsTimer);
      this.handFrames = 0; this.handFpsTimer = now;
    }
    void left; void right; // applied in loop for consistent dt
    this.pendingL = left;
    this.pendingR = right;
  }
  private pendingL: HandFrame | null = null;
  private pendingR: HandFrame | null = null;

  private loop = () => {
    if (this.disposed) return;
    cancelAnimationFrame(this.raf);   // watchdog may call loop() directly — never double-step
    this.clock.update();
    const dt = Math.min(this.clock.getDelta(), 0.1);
    this.time += dt;

    // fps
    this.frames++;
    if (this.time - this.fpsTimer > 0.5) {
      this.fps = this.frames / (this.time - this.fpsTimer);
      this.frames = 0; this.fpsTimer = this.time;
      this.debugInfo.fps = Math.round(this.fps);
      this.debugInfo.handFps = Math.round(this.handFps);
      this.debugInfo.quality = useApp.getState().trackQuality;
    }

    // physics at fixed steps
    const steps = Math.min(4, Math.ceil(dt / (1 / 72)));
    for (let i = 0; i < steps; i++) stepFlight(dt / steps);

    // interaction update with latest hand frames + rigs
    this.interaction.update(this.pendingL, this.hands[0], this.pendingR, this.hands[1], dt);

    // hand rigs visualization
    this.updateHandVisuals(dt);

    // rig follows flight; camera stays fixed inside it (eye point + shake only)
    const q = flightQuaternionToThree();
    this.worldRig.quaternion.copy(q);
    this.worldRig.position.set(flight.pos.x, flight.pos.y, flight.pos.z);
    this.camera.position.set(0, EYE_WORLD_Y, 0);
    this.applyShake(dt);

    this.instruments.update(dt, this.time * 1000);
    this.instruments.applyWarnLights(this.scene);
    this.audio.update(dt);

    // ejected screen
    if (flight.ejecting && useApp.getState().screen === 'cockpit') {
      useApp.getState().setScreen('ejected');
    }

    if (!this.skipRender) this.renderer.render(this.scene, this.camera);
    this.lastFrameAt = performance.now();
    this.raf = requestAnimationFrame(this.onRaf);
  }

  /** rAF entry point — records rAF health separately from pumped frames, so
   *  the starvation pump can tell whether real rAF has resumed. */
  private onRaf = () => {
    this.lastRafFrameAt = performance.now();
    this.loop();
  };

  private lastRafFrameAt = performance.now();
  private lastFrameAt = performance.now();
  /** rAF-starvation watchdog.
   *  Occluded/backgrounded webviews throttle rAF to zero — and they also
   *  throttle setInterval to ~1 Hz. A timer-only watchdog therefore still
   *  freezes the sim (hands, physics, interaction all stop advancing), which
   *  silently breaks the core interaction when the window is covered.
   *
   *  Detector: a slow interval notices starvation.
   *  Pump: MessageChannel macrotasks are NOT throttled, so while starved we
   *  drive frames from the channel at max ~60 Hz. As soon as rAF resumes
   *  (lastRafFrameAt is fresh) the pump switches itself off, so a visible
   *  window pays nothing for this. */
  private watchdog = window.setInterval(() => {
    if (this.disposed) return;
    if (performance.now() - this.lastFrameAt > 250) this.startPump();
  }, 400);

  private pumping = false;
  private pumpHealthyStreak = 0;
  private watchdogChan: MessageChannel | null = null;
  private skipRender = false;

  /** Dev/test hook: advance the simulation deterministically. Frames are often
   *  throttled in headless or occluded webviews, which made interaction checks
   *  unreliable; render:false skips the GPU draw so a test can pump many sim
   *  steps quickly. Not used by the normal loop. */
  tick(steps = 1, render = true): void {
    this.skipRender = !render;
    try {
      for (let i = 0; i < steps; i++) this.loop();
    } finally {
      this.skipRender = false;   // never leave rendering switched off
    }
  }

  private startPump() {
    if (this.pumping || this.disposed) return;
    this.pumping = true;
    const ch = (this.watchdogChan ??= new MessageChannel());
    ch.port1.onmessage = () => {
      if (this.disposed) { this.pumping = false; return; }
      const now = performance.now();
      // Hand control back only after rAF is SUSTAINABLY healthy: an occluded
      // webview still fires the odd throttled rAF tick, and stopping on a
      // single fresh frame would make the pump stutter.
      if (now - this.lastRafFrameAt < 60) {
        if (++this.pumpHealthyStreak > 40) { this.pumping = false; this.pumpHealthyStreak = 0; return; }
      } else {
        this.pumpHealthyStreak = 0;
      }
      if (now - this.lastFrameAt > 15) this.loop();   // cap at ~60 fps
      ch.port2.postMessage(0);
    };
    ch.port2.postMessage(0);
  }

  private applyShake(dt: number) {
    // buffet at high AoA / afterburner rumble / gear flutter
    let target = 0;
    if (flight.stalled) target += 0.006;
    if (flight.afterburner) target += 0.0022;
    if (controls.gearDown && flight.speed > 320) target += 0.0018;
    if (flight.ejecting) target += 0.02;
    this.shake += (target - this.shake) * Math.min(1, dt * 3);
    if (this.shake > 0.0002) {
      const t = this.time * 37;
      this.camera.position.x += Math.sin(t * 1.7) * this.shake;
      this.camera.position.y += Math.sin(t * 2.3 + 1) * this.shake * 0.7;
      this.camera.rotation.z += Math.sin(t * 1.3 + 2) * this.shake * 0.05;
    }
  }

  private updateHandVisuals(dt: number) {
    void dt;
    const rigs: [HandRig, HandFrame | null][] = [
      [this.hands[0], this.pendingL],
      [this.hands[1], this.pendingR],
    ];
    for (let hi = 0; hi < 2; hi++) {
      const [rig, frame] = rigs[hi];
      if (!frame) { rig.hide(); continue; }
      //
      // COORDINATE CONVERSION (the single place tracker vectors become cockpit
      // vectors). Tracker landmarks are USER-perspective: x = user right
      // (mirrored ONCE in the tracker), y = image down, z = away from camera.
      // Cockpit: x = right, y = UP, z = aft. Map: (x, −y, z). Combined with
      // the tracker's x-mirror, the raw-camera→cockpit transform is
      // (−x, −y, z) — a PROPER 180°-about-Z rotation, so chirality is
      // preserved: a physical left hand renders as a left hand.
      //
      const conv = (v: { x: number; y: number; z: number }) =>
        new THREE.Vector3(v.x, -v.y, v.z);
      const lm = frame.landmarks.map(conv);
      const fd = conv(frame.fingerDir).normalize();
      // tracker normal: (indexMCP−wrist)×(pinkyMCP−wrist) → DORSAL (back of
      // hand) for a RIGHT hand, PALMAR for a LEFT hand (right-hand rule in
      // user-perspective coords). Normalize to dorsal for the basis.
      const dorsalSign = frame.handedness === 'Right' ? 1 : -1;
      let dorsal = conv(frame.normal).multiplyScalar(dorsalSign);
      if (dorsal.length() < 0.25) {
        // degenerate (fist/crossed landmarks): keep last good orientation
        dorsal = this.lastDorsal[hi] ? this.lastDorsal[hi]!.clone() : new THREE.Vector3(0, 0, -1);
      } else {
        dorsal.normalize();
        this.lastDorsal[hi] = dorsal.clone();
      }
      const x = new THREE.Vector3().crossVectors(fd, dorsal).normalize();  // +x = pinky side (right hand)
      const y = fd.clone();                                                // along fingers
      const z = dorsal.clone();                                            // out the back of hand
      const m = new THREE.Matrix4().makeBasis(x, y, z);
      const q = new THREE.Quaternion().setFromRotationMatrix(m);
      // palm.position from tracker is already workspace coords
      const palm = new THREE.Vector3(frame.palm.x, frame.palm.y, frame.palm.z);
      rig.update(frame, palm, q, lm);
    }
  }
  private lastDorsal: [THREE.Vector3 | null, THREE.Vector3 | null] = [null, null];

  private fireEject() {
    if (flight.ejecting) return;
    flight.ejecting = true;
    controls.engineOn = false;
    this.audio.play('eject-fire');
    // reset after the sequence
    setTimeout(() => {
      resetFlight();
      controls.throttle = 0.18;
      useApp.getState().setScreen('cockpit');
    }, 6000);
  }

  /** live interaction access for debug */
  get interactionSys(): InteractionSystem {
    return this.interaction;
  }

  /** the two hand rigs (debug label control) */
  get handRigs(): [HandRig, HandRig] {
    return this.hands;
  }

  /** calibration helper for React layer */
  getCalibrationSpan(hand: 'Left' | 'Right'): number {
    const st = (this.tracker as any).states?.[hand];
    return st?.span ?? 0;
  }

  dispose() {
    this.disposed = true;
    clearInterval(this.watchdog);
    cancelAnimationFrame(this.raf);
    removeEventListener('resize', this.onResize);
    this.tracker.dispose();
    this.audio.suspend();
    this.renderer.dispose();
  }
}

import { flightQuaternion } from './flightModel';
function flightQuaternionToThree(): THREE.Quaternion {
  const q = flightQuaternion();
  return new THREE.Quaternion(q.x, q.y, q.z, q.w);
}
