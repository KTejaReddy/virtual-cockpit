/** Shared 120 Hz control-state container updated by interaction + read by physics/audio/HUD. */
export interface ControlValues {
  stickX: number;   // -1..1 roll demand
  stickY: number;   // -1..1 pitch demand (+1 = pull)
  throttle: number; // 0..1
  gearDown: boolean;
  flaps: number;    // 0 | 0.5 | 1
  engineOn: boolean;
  masterArm: boolean;
  ejectArmed: boolean;
  canopyOpen: boolean;
  launch: boolean;
  mfdL: number;      // 0..1 brightness (L knob)
  mfdR: number;      // 0..1 brightness (R knob)
  radarRange: number; // nm, radar range knob
}

export const controls: ControlValues = {
  stickX: 0, stickY: 0, throttle: 0,
  gearDown: true, flaps: 0, engineOn: false, masterArm: false,
  ejectArmed: false, canopyOpen: false, launch: false,
  mfdL: 0.5, mfdR: 0.5, radarRange: 18,
};

/** Spring/damping gains for physical controls. */
export const SPRING = {
  stickReturn: 14, stickDamp: 7,
  throttleReturn: 0,          // throttle holds position
  gearSnap: 22, toggleSnap: 26, knobDamp: 10,
  ejectPull: 6,
};

export const LIMITS = {
  stickPitchMax: Math.PI / 7,  // ±25.7°
  stickRollMax: Math.PI / 6,   // ±30°
  throttleMaxAngle: Math.PI / 3, // 60° sweep
};

export const COCKPIT_Y = 1.10;
export const EYE_WORLD_Y = 1.26 + COCKPIT_Y;
