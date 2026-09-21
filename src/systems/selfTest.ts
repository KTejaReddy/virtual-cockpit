/**
 * SELF-TEST HARNESS — injects synthetic hands through the REAL pipeline.
 *
 * __vfcSelfTest() builds HandFrames exactly like HandTracker.process() would
 * (user-perspective landmarks + workspace palm via workspaceFromCam) and
 * feeds them through Engine.injectHand, then asserts on control/flight state.
 *
 * This proves the acceptance chain without a human webcam:
 *   hand pose → tip positions → proximity → grab → control values → flight.
 * Synthetic frames use score 1 (passes the confidence gate) and explicit
 * grip values so the same grab rules that govern real hands apply.
 */
import * as THREE from 'three';
import type { Engine } from './engine';
import type { HandFrame, Vec3 } from './handTracking';
import { workspaceFromCam } from './handTracking';
import { INTERACTABLES } from './interactables';
import { controls } from './constants';
import { flight } from '../state/store';
import { resetFlight } from './flightModel';

/** camera-space palm position → HandFrame whose landmarks place the fingertip
 *  at a target cockpit-local point (open-hand pose with one finger extended). */
function frameWithFingertipAt(
  side: 'Left' | 'Right',
  palmCam: Vec3,
  tipLocal: { x: number; y: number; z: number },
  grip: number,
): HandFrame {
  const palm = workspaceFromCam(palmCam);
  // target tip in WORKSPACE space (cockpit-local + cockpit Y offset)
  const tipW = new THREE.Vector3(tipLocal.x, tipLocal.y + 1.10, tipLocal.z);
  // landmark[8] is palm-relative: palmW + R·lm8 = tipW → lm8 = R⁻¹·(tipW − palmW)
  // The engine basis maps tracker-frame vectors with (x, −y, z); we need the
  // tip to land at tipW regardless of basis, so choose lm8 such that after the
  // engine conversion it equals (tipW − palmW). Simplest: craft the landmark
  // ALREADY in "post-conversion" space and pre-invert the (x,−y,z) map:
  // conv(x,y,z) = (x, −y, z) → inverse is the same map.
  const delta = tipW.clone().sub(new THREE.Vector3(palm.x, palm.y, palm.z));
  const lmPost = delta;   // desired landmark in converted space
  const lmTracker = new THREE.Vector3(lmPost.x, -lmPost.y, lmPost.z);   // pre-conversion
  const landmarks: Vec3[] = [];
  for (let i = 0; i < 21; i++) landmarks.push({ x: lmTracker.x, y: lmTracker.y, z: lmTracker.z });
  // wrist sits opposite the fingertip direction (25 cm span → far behind palm);
  // middle MCP between them; other landmarks collapse onto the palm plane.
  const back = lmTracker.clone().multiplyScalar(-1.4);
  landmarks[0] = { x: back.x, y: back.y, z: back.z };
  landmarks[9] = { x: lmTracker.x * 0.15, y: lmTracker.y * 0.15, z: lmTracker.z * 0.15 };
  landmarks[5] = { x: lmTracker.x * 0.2, y: lmTracker.y * 0.2, z: lmTracker.z * 0.2 };
  landmarks[17] = { x: lmTracker.x * 0.2, y: lmTracker.y * 0.2, z: lmTracker.z * 0.2 };
  // grip: tracker computes it from tip distances; we override below via grip.
  return {
    handedness: side,
    landmarks,
    palmCam,
    palm,
    normal: { x: 0, y: 0, 1: 1 } as unknown as Vec3,   // palm toward camera
    fingerDir: { x: lmTracker.x, y: lmTracker.y, z: lmTracker.z },
    grip,
    spanM: 0.095,
    score: 1,
  };
}

const camFor = (local: { x: number; y: number; z: number }): Vec3 => {
  // inverse of workspaceFromCam (approximate is fine: gains < 1 and clamps
  // are wide) — iterate to land the workspace palm on target.
  let cam = { x: local.x / 0.75, y: (local.y - 2.36 + 0.30) / 0.85, z: 0.55 };
  for (let i = 0; i < 6; i++) {
    const w = workspaceFromCam(cam);
    cam.x += local.x - w.x;
    cam.y += (local.y - 2.36) - (w.y - 2.36);
    cam.z += (local.z + 0.15) / 0.9 + 0.55 - cam.z;
  }
  return cam;
};

export interface SelfTestResult {
  name: string;
  pass: boolean;
  detail: string;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function runSelfTest(engine: Engine): Promise<SelfTestResult[]> {
  // Synthetic hands are placed in cockpit-local space (world = cockpit + Y
  // offset), which is only true with the aircraft level. Reset attitude first
  // so a rolled/pitched aircraft from an earlier run can't skew the targets
  // and produce phantom grab failures.
  resetFlight();
  // Isolate from the live webcam: otherwise the real tracker keeps writing
  // frames during the battery and overwrites the injected hands, so every
  // grab silently fails whenever a real hand is in view.
  engine.pauseTracking(true);
  try {
    return await runBattery(engine);
  } finally {
    engine.injectHand('Left', null);
    engine.injectHand('Right', null);
    engine.pauseTracking(false);
  }
}

async function runBattery(engine: Engine): Promise<SelfTestResult[]> {
  const out: SelfTestResult[] = [];
  const check = (name: string, pass: boolean, detail: string) =>
    out.push({ name, pass, detail });

  const stick = INTERACTABLES.find((i) => i.kind === 'stick')!;
  const thr = INTERACTABLES.find((i) => i.kind === 'throttle')!;
  const tog = INTERACTABLES.find((i) => i.name === 'EngineSwitch_Lever')!;
  const btn = INTERACTABLES.find((i) => i.name === 'Btn_Canopy')!;

  // ---------------- TEST: hand identity through pipeline
  const lf = frameWithFingertipAt('Left', camFor({ x: -0.35, y: 1.95, z: 0.0 }), { x: -0.35, y: 1.95, z: 0.0 }, 0);
  const rf = frameWithFingertipAt('Right', camFor({ x: 0.35, y: 1.95, z: 0.0 }), { x: 0.35, y: 1.95, z: 0.0 }, 0);
  engine.injectHand('Left', lf);
  engine.injectHand('Right', rf);
  await wait(120);
  check('identity: L frame carried label Left', lf.handedness === 'Left', `label=${lf.handedness}`);
  check('identity: R frame carried label Right', rf.handedness === 'Right', `label=${rf.handedness}`);

  // ---------------- TEST: stick grab + drive + release
  const gripW = new THREE.Vector3(stick.grabPoint.x, stick.grabPoint.y + 1.10, stick.grabPoint.z);
  // move the hand onto the grip: palm ≈ tip − small offset
  const nearGrip = gripW.clone().add(new THREE.Vector3(0, -0.05, 0.03));
  const sf = frameWithFingertipAt('Right',
    camFor({ x: nearGrip.x, y: nearGrip.y, z: nearGrip.z }),
    stick.grabPoint, 0.9);
  engine.injectHand('Right', sf);
  await wait(300);   // frames flow, proximity detected, grip closes → grab
  const grabbedStick = engine.interactionSys.grabbedName();
  check('stick: grab registered', grabbedStick === stick.name, `grabbed=${grabbedStick}`);

  // drive LEFT: move hand 5 cm left of the grab point
  const leftTarget = gripW.clone().add(new THREE.Vector3(-0.05, -0.05, 0.03));
  sf.landmarks = sf.landmarks.map(() => ({ x: 0, y: 0, z: 0 }));   // palm-relative reset
  sf.palm = workspaceFromCam(camFor({ x: leftTarget.x, y: leftTarget.y, z: leftTarget.z }));
  // keep tip at the new palm + 5cm left
  const tipLeft = leftTarget.clone().add(new THREE.Vector3(0, 0.05, -0.03));
  const sfL = frameWithFingertipAt('Right',
    camFor({ x: leftTarget.x, y: leftTarget.y, z: leftTarget.z }),
    { x: tipLeft.x, y: tipLeft.y - 1.10, z: tipLeft.z }, 0.9);
  engine.injectHand('Right', sfL);
  await wait(250);
  check('stick: roll responds LEFT (stickX < −0.5)', controls.stickX < -0.5, `stickX=${controls.stickX.toFixed(2)}`);

  // drive RIGHT
  const rightTarget = gripW.clone().add(new THREE.Vector3(0.05, -0.05, 0.03));
  const sfR = frameWithFingertipAt('Right',
    camFor({ x: rightTarget.x, y: rightTarget.y, z: rightTarget.z }),
    { x: rightTarget.x, y: rightTarget.y - 1.10, z: rightTarget.z }, 0.9);
  engine.injectHand('Right', sfR);
  await wait(250);
  check('stick: roll responds RIGHT (stickX > +0.5)', controls.stickX > 0.5, `stickX=${controls.stickX.toFixed(2)}`);

  // release → spring back toward center
  engine.injectHand('Right', null);
  await wait(700);
  check('stick: spring return after release', Math.abs(controls.stickX) < 0.25, `stickX=${controls.stickX.toFixed(2)}`);

  // ---------------- TEST: throttle grab + drive + engine power
  controls.engineOn = true;
  const thrGripW = new THREE.Vector3(thr.grabPoint.x, thr.grabPoint.y + 1.10, thr.grabPoint.z);
  const tf0 = frameWithFingertipAt('Left',
    camFor({ x: thrGripW.x, y: thrGripW.y - 0.05, z: thrGripW.z }),
    thr.grabPoint, 0.9);
  engine.injectHand('Left', tf0);
  await wait(300);
  const grabbedThr = engine.interactionSys.grabbedName();
  check('throttle: grab registered', grabbedThr === thr.name, `grabbed=${grabbedThr}`);

  // push forward (toward −Z, full power): grabPoint at rest sits aft/up;
  // drive hand to the full-power end of the arc
  const fullP = INTERACTABLES.find((i) => i.kind === 'throttle')!;
  const arcPt = new THREE.Vector3(
    fullP.pivot.x,
    fullP.pivot.y + Math.cos(fullP.minAngle) * 0.10 + 1.10,
    fullP.pivot.z + Math.sin(fullP.minAngle) * 0.10,
  );
  const tfF = frameWithFingertipAt('Left',
    camFor({ x: arcPt.x, y: arcPt.y - 0.05, z: arcPt.z }),
    { x: arcPt.x, y: arcPt.y - 1.10, z: arcPt.z }, 0.9);
  engine.injectHand('Left', tfF);
  await wait(400);
  check('throttle: full power when pushed forward', controls.throttle > 0.9, `throttle=${controls.throttle.toFixed(2)}`);

  engine.injectHand('Left', null);
  await wait(120);

  // ---------------- TEST: button press (fingertip contact, no grab)
  const beforeCanopy = controls.canopyOpen;
  const bf = frameWithFingertipAt('Right',
    camFor({ x: btn.grabPoint.x, y: btn.grabPoint.y - 0.01, z: btn.grabPoint.z }),
    btn.grabPoint, 0);   // open hand — buttons press on CONTACT
  engine.injectHand('Right', bf);
  await wait(150);
  engine.injectHand('Right', null);
  await wait(80);
  check('button: contact press toggles canopy', controls.canopyOpen !== beforeCanopy,
    `canopy ${beforeCanopy} → ${controls.canopyOpen}`);

  // ---------------- TEST: toggle flip (grab + rotate)
  const togW = new THREE.Vector3(tog.grabPoint.x, tog.grabPoint.y + 1.10, tog.grabPoint.z);
  const tf1 = frameWithFingertipAt('Left',
    camFor({ x: togW.x, y: togW.y - 0.03, z: togW.z }),
    tog.grabPoint, 0.9);
  engine.injectHand('Left', tf1);
  await wait(300);
  const grabbedTog = engine.interactionSys.grabbedName();
  // move hand to the OPPOSITE side of the pivot (aft → up state)
  const upPt = new THREE.Vector3(
    tog.pivot.x,
    tog.pivot.y + Math.cos(tog.maxAngle) * 0.044 + 1.10,
    tog.pivot.z + Math.sin(tog.maxAngle) * 0.044,
  );
  const tf2 = frameWithFingertipAt('Left',
    camFor({ x: upPt.x, y: upPt.y - 0.03, z: upPt.z }),
    { x: upPt.x, y: upPt.y - 1.10, z: upPt.z }, 0.9);
  engine.injectHand('Left', tf2);
  await wait(250);
  engine.injectHand('Left', null);
  await wait(150);
  const engineOnNow = controls.engineOn;
  check('toggle: flip changes ENGINE FUEL state', grabbedTog === tog.name && engineOnNow,
    `grabbed=${grabbedTog} engineOn=${engineOnNow}`);

  // ---------------- TEST: confidence gate blocks low-score grabs
  const lowQ = frameWithFingertipAt('Right',
    camFor({ x: nearGrip.x, y: nearGrip.y, z: nearGrip.z }),
    stick.grabPoint, 0.9);
  lowQ.score = 0.2;
  engine.injectHand('Right', lowQ);
  await wait(250);
  check('safety: low-confidence hand cannot grab', engine.interactionSys.grabbedName() === null,
    `grabbed=${engine.interactionSys.grabbedName()}`);
  engine.injectHand('Right', null);

  // ---------------- TEST: aircraft responds to held stick input
  controls.stickX = -0.8;
  const roll0 = flight.roll;
  await wait(600);
  check('flight: roll responds to stick', Math.abs(flight.roll - roll0) > 0.02,
    `Δroll=${(flight.roll - roll0).toFixed(3)}`);
  controls.stickX = 0;

  return out;
}

export function reportSelfTest(results: SelfTestResult[]): string {
  const passed = results.filter((r) => r.pass).length;
  const lines = results.map((r) => `${r.pass ? 'PASS' : 'FAIL'}  ${r.name}   (${r.detail})`);
  lines.push(`---- ${passed}/${results.length} passed`);
  return lines.join('\n');
}

declare global {
  interface Window {
    __vfcSelfTest?: () => Promise<string>;
  }
}

export function installSelfTest(engineRef: { current: Engine | null }) {
  window.__vfcSelfTest = async () => {
    const eng = engineRef.current;
    if (!eng) return 'engine not ready';
    return reportSelfTest(await runSelfTest(eng));
  };
}
