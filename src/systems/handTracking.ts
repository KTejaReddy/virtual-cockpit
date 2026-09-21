/*!
 * COORDINATE PIPELINE — the single source of truth for hand→cockpit mapping.
 *
 *  1. MediaPipe consumes the UNMIRRORED video frame. All landmark x/y are in
 *     [0..1] IMAGE coordinates (x right in the image, y down), z is a relative
 *     depth proxy (negative = closer to camera).
 *  2. HANDEDNESS: MediaPipe labels results for a MIRRORED (selfie) view by
 *     the USER's anatomical hand. We take that label verbatim — never from
 *     screen position. A geometric arbitration exists only as a fallback
 *     when two hands are visible and labels contradict left/right geometry.
 *  3. MIRRORING happens exactly ONCE, here: `xUser = -(cx-0.5)*...` converts
 *     image-x into USER-perspective meters (user's right = +x). Every
 *     downstream consumer (rig basis, interaction, workspace) works in this
 *     user-perspective frame. The video ELEMENT may be CSS-mirrored for
 *     display only — display mirroring never feeds back into tracking.
 *
 *     ALL per-hand data from step 4 on is USER-PERSPECTIVE, NOT camera-frame:
 *     landmarks/palm use mirrored x. Downstream code treats +x as the user's
 *     right and renders a NON-mirrored hand. (MediaPipe's own z sign means
 *     "negative = closer to camera"; the basis conversion in engine.ts maps
 *     this consistently.)
 *  4. DEPTH: metric z comes from the pinhole relation z = f·S/span, where
 *     span is the wrist→middle-MCP pixel size and S ≈ 95 mm (adult hand).
 *     Calibrated per user in the calibration screen (metersPerNorm).
 *  5. mapToWorkspace() is the ONLY place image/pose meters become cockpit
 *     coordinates: gains + centers + clamps tuned to put the natural hand
 *     rest pose inside the cockpit near the stick/throttle.
 */
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import { useApp } from '../state/store';

// wasm files must bypass the vite pipeline: copy them to /mediapipe-wasm in
// dev (public/) and build (postbuild copy). Path resolved at runtime below.
const mediapipeWasmBase = 'mediapipe-wasm/';

export interface Vec3 { x: number; y: number; z: number }

export interface HandFrame {
  /** USER's anatomical hand (camera-view handedness is swapped for selfie cams) */
  handedness: 'Left' | 'Right';
  /**
   * 21 landmarks in USER-perspective meters, palm-centered — x was mirrored
   * ONCE here (x + = user's right, y down+, z = scaled MediaPipe depth,
   * negative = closer to camera). Hand identity ('Left'/'Right') matches
   * these coordinates; never re-derive identity from landmark x sign.
   */
  landmarks: Vec3[];
  /** palm center, USER-perspective meters (mirrored, pre-workspace) */
  palmCam: Vec3;
  /** palm center mapped into COCKPIT space (meters, x right, y up, z fwd-/back+) */
  palm: Vec3;
  /** palm normal + finger direction in camera frame (unit) */
  normal: Vec3;
  fingerDir: Vec3;
  /** 0..1, 1 = fist */
  grip: number;
  /** wrist→middle-knuckle length in meters (per-frame scale estimate) */
  spanM: number;
  score: number;
}

const POS_SMOOTH = 0.5;
const LM_SMOOTH = 0.55;
/** meters of MediaPipe-depth per unit of raw z (empirical: ~1 m at arm's length) */
const M_PER_Z = 1.1;
const REAL_SPAN_M = 0.095;      // wrist→middle-MCP for avg adult hand
const VFOV_TAN = 0.577;         // assume ~60° vertical FOV
const ASPECT = 16 / 9;
const HFOV_TAN = VFOV_TAN * ASPECT;

/** camera→workspace mapping, tuned during calibration */
export const WORKSPACE = {
  xGain: 0.75,
  yGain: 0.85,
  zGain: 0.9,
  zRef: 0.55,      // neutral camera distance (m)
  xCenter: 0,
  yCenter: -0.30,  // hands sit below eye level
  zBase: -0.15,
  xMin: -0.62, xMax: 0.62,
  yMin: 1.35, yMax: 2.55,   // absolute world Y clamps (eye 2.36)
  zMin: -0.75, zMax: 0.35,
};

const HAND_CONNECTIONS: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20], [0, 17],
];
export const connectionList = HAND_CONNECTIONS;

interface HandSmooth {
  palm: Vec3 | null;   // camera-frame meters (user-perspective x)
  lm: Vec3[] | null;   // palm-relative meters
  span: number;        // EMA span in normalized units
}

export class HandTracker {
  private landmarker: HandLandmarker | null = null;
  private video: HTMLVideoElement | null = null;
  private raf = 0;
  private lastVideoTime = -1;
  private states: Record<'Left' | 'Right', HandSmooth> = {
    Left: { palm: null, lm: null, span: 0 },
    Right: { palm: null, lm: null, span: 0 },
  };

  onFrame: ((left: HandFrame | null, right: HandFrame | null) => void) | null = null;
  ready = false;
  running = false;
  /** inference time of the last processed video frame (ms) */
  lastLatencyMs = 0;
  private disposedFlag = false;

  async start(video: HTMLVideoElement): Promise<void> {
    this.disposedFlag = false;
    this.video = video;
    // Use the wasm bundled with the INSTALLED @mediapipe/tasks-vision package.
    // Loading 0.10.x CDN wasm under the 1.x JS wrapper produced the
    // "NORM_RECT without IMAGE_DIMENSIONS" projection warnings (wrapper/graph
    // mismatch). Vite serves these via ?url imports (see vite-env.d.ts).
    const vision = await FilesetResolver.forVisionTasks(mediapipeWasmBase);
    this.landmarker = await HandLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
        delegate: 'GPU',
      },
      runningMode: 'VIDEO',
      numHands: 2,
      minHandDetectionConfidence: 0.4,
      minHandPresenceConfidence: 0.35,
      minTrackingConfidence: 0.35,
    });
    await this.startCamera();
    this.ready = true;
    this.loop();
  }

  private async startCamera(): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } },
      audio: false,
    });
    if (this.disposedFlag) {
      stream.getTracks().forEach((t) => t.stop());   // stale start (double-mount race)
      return;
    }
    const v = this.video!;
    v.srcObject = stream;
    try {
      await v.play();
    } catch {
      // play() can reject if another load raced; retry once
      await v.play().catch(() => {});
    }
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    const v = this.video;
    if (v?.srcObject) {
      (v.srcObject as MediaStream).getTracks().forEach((t) => t.stop());
      v.srcObject = null;
    }
  }

  markDisposed() {
    this.disposedFlag = true;
  }

  /**
   * Pause emission of tracked frames (self-test / CI). While paused the
   * tracker keeps the camera warm but stops calling onFrame, so frames
   * injected via Engine.injectHand flow through the pipeline untouched.
   */
  setPaused(p: boolean) { this.pausedFlag = p; }
  private pausedFlag = false;

  /** Map camera-frame palm (meters) into cockpit workspace. */
  private mapToWorkspace(p: Vec3): Vec3 {
    return workspaceFromCam(p);
  }

  /** span EMA for a hand (used by calibration UI) */
  getSpan(hand: 'Left' | 'Right'): number {
    return this.states[hand].span;
  }

  /** store calibrated meters-per-normalized-unit for a hand */
  setCalibrationFor(hand: 'Left' | 'Right', metersPerNorm: number) {
    useApp.getState().setCalibration(hand === 'Left' ? { scaleL: metersPerNorm } : { scaleR: metersPerNorm });
  }

  private loop = () => {
    this.running = true;
    const tick = () => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(tick);
      this.process();
    };
    tick();
  };

  private process() {
    const v = this.video;
    if (!v || !this.landmarker || v.readyState < 2) return;
    if (this.pausedFlag) return;   // self-test: injected frames take over
    if (v.currentTime === this.lastVideoTime) return;
    this.lastVideoTime = v.currentTime;
    const t0 = performance.now();

    const res = this.landmarker.detectForVideo(v, performance.now());
    this.lastLatencyMs = performance.now() - t0;

    // HANDEDNESS PIPELINE (one source of truth):
    // MediaPipe reports handedness as seen in the UNMIRRORED camera image.
    // A webcam is physically mounted OPPOSITE the user, so the image is
    // mirrored relative to the user's body: the user's LEFT hand appears on
    // the camera's right. MediaPipe compensates for this and already labels
    // results by the USER's anatomical hand ('Left'/'Right'). No swap needed.
    interface Raw { frame: HandFrame; label: 'Left' | 'Right'; x: number }
    const raws: Raw[] = [];
    for (let i = 0; i < res.landmarks.length; i++) {
      const cat = res.handedness[i]?.[0];
      if (!cat) continue;
      const label = (cat.categoryName === 'Left' ? 'Left' : 'Right') as 'Left' | 'Right';
      const frame = this.buildFrame(res.landmarks[i], performance.now(), label);
      if (!frame) continue;
      frame.handedness = label;
      frame.score = cat.score ?? 1;   // MediaPipe's classification confidence
      raws.push({ frame, label, x: frame.palmCam.x });
    }

    // geometric arbitration for the rare label-swap: the user's left hand is
    // (almost always) left of the right hand in USER-space x (x right+, user
    // perspective). Only used when both hands are visible AND the labels
    // look implausible (left hand not to the left of the right hand).
    let left: HandFrame | null = null;
    let right: HandFrame | null = null;
    if (raws.length >= 2) {
      const byLabel = (l: 'Left' | 'Right') => raws.find((r) => r.label === l);
      const L0 = byLabel('Left');
      const R0 = byLabel('Right');
      if (L0 && R0 && L0.x > R0.x + 0.02) {
        // labels contradict geometry — trust geometry (stable when hands cross)
        left = R0.frame; right = L0.frame;
      } else {
        left = L0?.frame ?? null;
        right = R0?.frame ?? null;
      }
      // duplicate labels (model glitch): resolve by geometry alone
      if (!left || !right) {
        const sorted = [...raws].sort((a, b) => a.x - b.x);
        left = sorted[0].frame;
        right = sorted[sorted.length - 1].frame;
        if (left) left.handedness = 'Left';
        if (right) right.handedness = 'Right';
      }
    } else if (raws.length === 1) {
      if (raws[0].label === 'Left') left = raws[0].frame; else right = raws[0].frame;
    }

    const app = useApp.getState();
    const seen = (left ? 1 : 0) + (right ? 1 : 0);
    const q = seen === 0
      ? Math.max(0, app.trackQuality - 0.06)
      : Math.min(1, app.trackQuality + 0.25);
    app.setTrackQuality(q);

    this.onFrame?.(left, right);
  }

  private buildFrame(
    rawLm: { x: number; y: number; z: number }[],
    _t: number,
    key: 'Left' | 'Right',   // stable identity key for the smoothing cache
  ): HandFrame | null {
    // hand span in normalized units → per-frame metric scale
    const wrist = rawLm[0], mcp = rawLm[9];
    const spanNorm = Math.hypot(mcp.x - wrist.x, mcp.y - wrist.y);
    if (spanNorm < 0.02) return null;
    const mPerNorm = REAL_SPAN_M / spanNorm;

    // palm center (normalized image coords, y down)
    const cx = (rawLm[0].x + rawLm[5].x + rawLm[17].x) / 3;
    const cy = (rawLm[0].y + rawLm[5].y + rawLm[17].y) / 3;
    const cz = (rawLm[0].z + rawLm[5].z + rawLm[17].z) / 3;

    // metric depth from apparent hand size (pinhole): z = span*f/spanNorm
    const zCam = (REAL_SPAN_M * (1 / (2 * VFOV_TAN))) / spanNorm;   // meters from camera
    const xUser = -(cx - 0.5) * 2 * zCam * HFOV_TAN;                 // mirrored selfie
    const yUp = (0.5 - cy) * 2 * zCam * VFOV_TAN;
    const palmMetric: Vec3 = { x: xUser, y: yUp, z: zCam };

    // EMA smoothing — keyed by the HANDEDNESS LABEL the caller assigned to
    // this frame (buildFrame's return value is provisional only). Keying the
    // cache by screen-x sign (xUser) made a hand crossing the midline swap
    // caches with the OTHER hand — the core left/right inversion.
    const st = key === 'Left' ? this.states.Left : this.states.Right;
    const palmS = st.palm
      ? {
          x: st.palm.x + (palmMetric.x - st.palm.x) * POS_SMOOTH,
          y: st.palm.y + (palmMetric.y - st.palm.y) * POS_SMOOTH,
          z: st.palm.z + (palmMetric.z - st.palm.z) * POS_SMOOTH,
        }
      : palmMetric;
    st.palm = palmS;
    st.span = st.span ? st.span * 0.9 + spanNorm * 0.1 : spanNorm;

    // palm-relative landmarks in USER-perspective meters: x mirrored ONCE
    // here (+x = user's right), y image-down, z scaled to approximate meters.
    // (The old code scaled z by apparent size — z jittered wildly with span.)
    const lm: Vec3[] = [];
    for (let i = 0; i < rawLm.length; i++) {
      const target = {
        x: -(rawLm[i].x - cx) * mPerNorm,
        y: (rawLm[i].y - cy) * mPerNorm,
        z: (rawLm[i].z - cz) * M_PER_Z,
      };
      const prev = st.lm?.[i];
      lm.push(prev
        ? {
            x: prev.x + (target.x - prev.x) * LM_SMOOTH,
            y: prev.y + (target.y - prev.y) * LM_SMOOTH,
            z: prev.z + (target.z - prev.z) * LM_SMOOTH,
          }
        : target);
    }
    st.lm = lm;

    // grip from fingertip distances (normalized by span)
    const tips = [8, 12, 16, 20];
    let sum = 0;
    for (const t of tips) sum += Math.hypot(lm[t].x, lm[t].y, lm[t].z * 0.5);
    const spread = sum / tips.length / REAL_SPAN_M;
    const grip = clamp((1.35 - spread) / 0.85, 0, 1);

    // palm normal: (index_mcp − wrist) × (pinky_mcp − wrist) — right-hand
    // rule in USER-perspective coords. For a palm-toward-camera hand this
    // points +z (toward camera); validate against a mesh test if in doubt.
    const v1 = { x: lm[5].x - lm[0].x, y: lm[5].y - lm[0].y, z: lm[5].z - lm[0].z };
    const v2 = { x: lm[17].x - lm[0].x, y: lm[17].y - lm[0].y, z: lm[17].z - lm[0].z };
    let nx = v1.y * v2.z - v1.z * v2.y;
    let ny = v1.z * v2.x - v1.x * v2.z;
    let nz = v1.x * v2.y - v1.y * v2.x;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;

    // finger dir wrist → middle_mcp
    const fl = Math.hypot(lm[9].x, lm[9].y, lm[9].z) || 1;

    return {
      handedness: xUser >= 0 ? 'Right' : 'Left',   // provisional; process() overrides from MediaPipe label
      landmarks: lm,
      palmCam: palmS,
      palm: this.mapToWorkspace(palmS),
      normal: { x: nx, y: ny, z: nz },
      fingerDir: { x: lm[9].x / fl, y: lm[9].y / fl, z: lm[9].z / fl },
      grip,
      spanM: REAL_SPAN_M,
      score: 1,
    };
  }

  dispose() {
    this.markDisposed();
    this.stop();
    this.landmarker?.close();
    this.landmarker = null;
  }
}

function clamp(v: number, a: number, b: number) {
  return v < a ? a : v > b ? b : v;
}

/**
 * THE single camera→cockpit conversion. Camera-frame meters in (user
 * perspective: +x right, +y up, +z away) → workspace coordinates (worldRig
 * local: eye at y 2.36). Also used by the self-test to synthesize frames.
 */
export function workspaceFromCam(p: Vec3): Vec3 {
  const w = WORKSPACE;
  const x = clamp(p.x * w.xGain + w.xCenter, w.xMin, w.xMax);
  const y = clamp(p.y * w.yGain + w.yCenter + 2.36, w.yMin, w.yMax);
  const z = clamp((p.z - w.zRef) * w.zGain + w.zBase, w.zMin, w.zMax);
  return { x, y, z };
}
