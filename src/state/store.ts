import { create } from 'zustand';

export type Screen = 'title' | 'permission' | 'calibrate' | 'cockpit' | 'ejected';

export interface Calibration {
  /** world meters per normalized hand-depth unit, per hand (auto-calibrated) */
  scaleL: number;
  scaleR: number;
}

interface AppState {
  screen: Screen;
  setScreen: (s: Screen) => void;
  debug: boolean;
  toggleDebug: () => void;
  calibration: Calibration;
  setCalibration: (c: Partial<Calibration>) => void;
  /** live tracking quality 0..1 for HUD badge */
  trackQuality: number;
  setTrackQuality: (q: number) => void;
}

export const useApp = create<AppState>((set) => ({
  screen: 'title',
  setScreen: (s) => set({ screen: s }),
  debug: false,
  toggleDebug: () => set((st) => ({ debug: !st.debug })),
  calibration: { scaleL: 1.6, scaleR: 1.6 },
  setCalibration: (c) => set((st) => ({ calibration: { ...st.calibration, ...c } })),
  trackQuality: 0,
  setTrackQuality: (q) => set({ trackQuality: q }),
}));

/** Flight model state lives outside React (updated 120-240 Hz) */
export const flight = {
  pitch: 0, roll: 0, yaw: 0,
  pitchRate: 0, rollRate: 0, yawRate: 0,
  pos: { x: 0, y: 800, z: 0 },
  vel: { x: 0, y: 0, z: 150 },
  heading: 0,
  throttle: 0.18,
  afterburner: false,
  gForce: 1.0,
  engineOn: false,
  gearDown: true,
  flaps: 0,
  masterArm: false,
  stalled: false,
  altitude: 800,
  speed: 150,
  vspeed: 0,
  ejecting: false,
  landed: false,
};
