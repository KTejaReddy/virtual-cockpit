/**
 * Interactable definitions — every physical control the hands can operate.
 * Coordinates are COCKPIT-LOCAL three-space (meters), verified against the
 * exported GLB via the real GLTFLoader (tools/glb_three.mjs):
 *   x = pilot's right, y = up, z = aft (aircraft forward = −Z).
 * Blender-space (x_b, y_b, z_b) → local (−x_b, z_b, y_b)  [B2W below].
 * Levers/knobs are authored VERTICAL in Blender — the app poses rest angles.
 */
import * as THREE from 'three';

const B2W = (x: number, y: number, z: number) => new THREE.Vector3(-x, z, y);

export type Kind = 'stick' | 'throttle' | 'toggle' | 'button' | 'knob' | 'eject' | 'gear' | 'cover';

export interface Interactable {
  name: string;         // must match GLB node name
  kind: Kind;
  pivot: THREE.Vector3;
  grabPoint: THREE.Vector3;
  radius: number;       // proximity sphere for hover/grab detection
  axis: THREE.Vector3;  // rotation axis (cockpit-local)
  minAngle: number;     // radians
  maxAngle: number;
  restAngle: number;
  label: string;
  /** preferred hand: -1 left, 1 right, 0 any */
  hand: -1 | 0 | 1;
}

const AXX = new THREE.Vector3(1, 0, 0);   // pitch levers sweep in YZ plane
const AXY = new THREE.Vector3(0, 1, 0);   // console knobs spin about vertical
// MFD knobs sit on the panel tilted ~20.6°; shaft axis in local space:
const MFAX = new THREE.Vector3(0, -0.351, 0.936).normalize();

const D = Math.PI / 180;

/** grabPoint for a lever tip: pivot + R_x(angle)·(0, len, 0) */
const leverTip = (px: number, py: number, pz: number, angle: number, len: number) =>
  new THREE.Vector3(px, py + Math.cos(angle) * len, pz + Math.sin(angle) * len);

export const INTERACTABLES: Interactable[] = [
  {
    // Blender-rescaled stick: pivot -> grip top = 0.205 m, grip 0.125 m tall
    // x 0.045 m wide (hand 0.18 m). Pivot moved 40 mm aft for arm reach.
    name: 'Joystick_Stick', kind: 'stick',
    pivot: new THREE.Vector3(0, 0.700, -0.260),
    grabPoint: new THREE.Vector3(0.003, 0.844, -0.268),   // mid-grip (GLB-verified)
    radius: 0.09, axis: AXX, minAngle: 0, maxAngle: 0, restAngle: 0,
    label: 'CONTROL STICK', hand: 1,
  },
  {
    // authored vertical; +angle tilts aft (idle), −angle forward (AB)
    name: 'Throttle_Handle', kind: 'throttle',
    pivot: new THREE.Vector3(-0.360, 0.800, -0.240),
    grabPoint: leverTip(-0.360, 0.800, -0.240, 55 * D, 0.118),   // mid-grip (0.118 m lever)
    radius: 0.085, axis: AXX, minAngle: -35 * D, maxAngle: 55 * D, restAngle: 55 * D,
    label: 'THROTTLE', hand: -1,
  },
  {
    // T-handle: −angle = fwd (gear DOWN), +angle = aft (UP)
    name: 'GearLever', kind: 'gear',
    pivot: new THREE.Vector3(0.440, 0.750, -0.160),
    grabPoint: leverTip(0.440, 0.750, -0.160, -52 * D, 0.095),
    radius: 0.085, axis: AXX, minAngle: -56 * D, maxAngle: 4 * D, restAngle: -52 * D,
    label: 'LANDING GEAR', hand: 1,
  },
  {
    name: 'EjectionHandle', kind: 'eject',
    pivot: new THREE.Vector3(0, 0.720, -0.050),
    grabPoint: new THREE.Vector3(0, 0.665, -0.190),   // loop hangs low between knees
    radius: 0.095, axis: AXY, minAngle: 0, maxAngle: 0, restAngle: 0,
    label: 'EJECTION HANDLE', hand: 0,
  },
  {
    name: 'FlapsSwitch_Lever', kind: 'toggle',
    pivot: new THREE.Vector3(-0.260, 0.724, -0.020),
    grabPoint: leverTip(-0.260, 0.724, -0.020, -40 * D, 0.046),
    radius: 0.06, axis: AXX, minAngle: -40 * D, maxAngle: 40 * D, restAngle: -40 * D,
    label: 'FLAPS', hand: -1,
  },
  {
    name: 'EngineSwitch_Lever', kind: 'toggle',
    pivot: new THREE.Vector3(-0.420, 0.724, -0.120),
    grabPoint: leverTip(-0.420, 0.724, -0.120, -28 * D, 0.044),
    radius: 0.06, axis: AXX, minAngle: -28 * D, maxAngle: 28 * D, restAngle: -28 * D,
    label: 'ENGINE FUEL', hand: -1,
  },
  {
    name: 'MasterArm_Lever', kind: 'toggle',
    pivot: new THREE.Vector3(0.300, 0.724, -0.050),
    grabPoint: leverTip(0.300, 0.724, -0.050, -28 * D, 0.044),
    radius: 0.06, axis: AXX, minAngle: -28 * D, maxAngle: 28 * D, restAngle: -28 * D,
    label: 'MASTER ARM', hand: 1,
  },
  {
    name: 'RadarKnob_Range', kind: 'knob',
    pivot: new THREE.Vector3(0.260, 0.722, -0.130),
    grabPoint: new THREE.Vector3(0.260, 0.740, -0.130),
    radius: 0.055, axis: AXY, minAngle: -Math.PI, maxAngle: Math.PI, restAngle: 0,
    label: 'RADAR RANGE', hand: 1,
  },
  {
    name: 'RadarKnob_Mode', kind: 'knob',
    pivot: new THREE.Vector3(0.420, 0.722, -0.130),
    grabPoint: new THREE.Vector3(0.420, 0.738, -0.130),
    radius: 0.055, axis: AXY, minAngle: -Math.PI, maxAngle: Math.PI, restAngle: 0,
    label: 'RADAR MODE', hand: 1,
  },
  {
    name: 'MFD_L_Knob', kind: 'knob',
    pivot: new THREE.Vector3(-0.345, 0.842, -0.486),
    grabPoint: new THREE.Vector3(-0.345, 0.842, -0.486).addScaledVector(MFAX, 0.022),
    radius: 0.05, axis: MFAX, minAngle: -Math.PI, maxAngle: Math.PI, restAngle: 0,
    label: 'MFD L BRIGHT', hand: -1,
  },
  {
    name: 'MFD_R_Knob', kind: 'knob',
    pivot: new THREE.Vector3(0.345, 0.842, -0.486),
    grabPoint: new THREE.Vector3(0.345, 0.842, -0.486).addScaledVector(MFAX, 0.022),
    radius: 0.05, axis: MFAX, minAngle: -Math.PI, maxAngle: Math.PI, restAngle: 0,
    label: 'MFD R BRIGHT', hand: 1,
  },
  {
    name: 'Btn_Canopy', kind: 'button',
    pivot: new THREE.Vector3(0.480, 0.722, -0.200),
    grabPoint: new THREE.Vector3(0.480, 0.727, -0.200),
    radius: 0.045, axis: AXY, minAngle: 0, maxAngle: 0, restAngle: 0,
    label: 'CANOPY', hand: 0,
  },
  {
    name: 'Btn_Launch', kind: 'button',
    pivot: new THREE.Vector3(0.460, 0.722, -0.050),
    grabPoint: new THREE.Vector3(0.460, 0.728, -0.050),
    radius: 0.048, axis: AXY, minAngle: 0, maxAngle: 0, restAngle: 0,
    label: 'LAUNCH', hand: 0,
  },
];

/** Screen nodes (canvas-textured in the app). */
export const SCREEN_NODES = {
  MFD_L: 'MFD_L_Screen',
  MFD_C: 'MFD_C_Screen',
  MFD_R: 'MFD_R_Screen',
} as const;

/** Static nodes hidden at runtime (QA markers + grab-point helpers from Blender). */
export const HIDDEN_NODES = ['Markers_All', 'Joystick_GrabPoint', 'Throttle_GrabPoint', 'ThrottleMax_GrabPoint',
  'Ejection_GrabPoint', 'GearGrabPoint', 'RadarKnob_GrabPoint', 'ModeKnob_GrabPoint'];

/** Warning-light nodes whose emissive can be driven. */
export const WARNING_LIGHTS = {
  masterCaution: 'Warn_MasterCaution',
  engine: 'Warn_Engine',
  arm: 'Warn_Arm',
  gear: ['Warn_Gear_0', 'Warn_Gear_1', 'Warn_Gear_2'],
} as const;

/** HUD glass mesh — the projected HUD plane parents to this (cockpit-local). */
export const HUD_GLASS_NODE = 'HUD_Glass';
