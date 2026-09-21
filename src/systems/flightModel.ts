import { controls } from './constants';
import { flight } from '../state/store';
import { qIdentity, qMul, qNormalize, qFromAngularVelocity, qRotate, qToEuler, type Quat } from '../lib/quaternion';

const RHO0 = 1.225;
const S_WING = 27.9;
const MASS = 9500;
const MAX_THRUST = 76_000;
const AB_THRUST = 116_000;
const GRAV = 9.81;

const orientation = { q: qIdentity() as Quat };
// initial state: flying level at 250 kt toward body-forward = -Z (world)
const vel = { x: 0, y: 0, z: -129 };

let smoothG = 1;
let throttleSpool = 0;

/**
 * Attitude integration with rate damping (semi-implicit). AoA uses the true
 * projection of freestream onto body axes so level flight is trimmed.
 */
export function stepFlight(dt: number) {
  dt = Math.min(dt, 1 / 30);
  const f = flight;

  // engine spool (thrust lags throttle)
  const targetSpool = controls.engineOn ? controls.throttle : 0;
  throttleSpool += (targetSpool - throttleSpool) * (1 - Math.exp(-dt * 1.6));

  if (f.ejecting) {
    integrateAngular(0.5, 1.7, 0.35, dt);
    vel.y -= GRAV * dt;
    vel.x *= (1 - 0.4 * dt); vel.z *= (1 - 0.4 * dt);
    f.pos.x += vel.x * dt; f.pos.y += vel.y * dt; f.pos.z += vel.z * dt;
    syncDerived();
    return;
  }

  const alt = Math.max(0, f.pos.y);
  const rho = RHO0 * Math.exp(-alt / 8500);

  const ab = throttleSpool > 0.985;
  f.afterburner = ab && controls.engineOn;
  const thrust = (ab ? AB_THRUST : MAX_THRUST) * throttleSpool;

  const speed = Math.hypot(vel.x, vel.y, vel.z);

  const qDyn = 0.5 * rho * speed * speed;
  const authority = Math.min(1.4, qDyn / 12000);

  const pitchRateCmd = controls.stickY * 1.6 * authority;
  const rollRateCmd = -controls.stickX * 3.0 * authority;
  const yawRateCmd = 0;

  const k = 1 - Math.exp(-dt * 6);
  f.pitchRate += (pitchRateCmd - f.pitchRate) * k;
  f.rollRate += (rollRateCmd - f.rollRate) * k;
  f.yawRate += (yawRateCmd - f.yawRate) * k;

  integrateAngular(f.pitchRate, f.rollRate, f.yawRate, dt);

  const fwd = qRotate(orientation.q, { x: 0, y: 0, z: -1 });

  // --- bounded arcade translation --------------------------------------
  // speed integrates from thrust-minus-drag along the flight path (bounded
  // by construction); velocity chases the nose; gravity redirects downward.
  const CD = 0.030 + (controls.gearDown ? 0.021 : 0) + controls.flaps * 0.030;
  const drag = qDyn * S_WING * CD;
  const climbSin = vel.y / (speed || 1);
  const accel = (thrust - drag) / MASS - GRAV * THREE_clamp(climbSin, -1, 1);
  const speed2 = THREE_clamp(speed + accel * dt, 22, 700);

  // velocity alignment: stronger at higher airspeed (aerodynamic weathervane)
  const chase = 1 - Math.exp(-dt * (1.1 + speed2 * 0.004));
  vel.x += (fwd.x * speed2 - vel.x) * chase;
  vel.y += (fwd.y * speed2 - vel.y) * chase;
  vel.z += (fwd.z * speed2 - vel.z) * chase;
  vel.y -= GRAV * dt;   // gravity sag; the nose-chase fights it (stall = nose drop)

  f.stalled = speed < 62;
  const gLoad = 1 + (f.pitchRate * speed) / GRAV;
  smoothG += (THREE_clamp(gLoad, -2, 9) - smoothG) * (1 - Math.exp(-dt * 4));
  f.gForce = smoothG;

  // hard safety clamps (never leave the flight envelope)
  if (!Number.isFinite(vel.x + vel.y + vel.z) || f.pos.y > 30000 || f.pos.y < -50) {
    resetFlight();
    return;
  }

  // ground interaction
  if (f.pos.y + vel.y * dt < 4) {
    const gentle = Math.abs(vel.y) < 8 && Math.abs(qToEuler(orientation.q).roll) < 0.35 && Math.abs(f.pitchRate) < 0.25;
    if (controls.gearDown && gentle) {
      vel.y = Math.max(0, vel.y);
      f.landed = true;
      vel.x *= 1 - 0.8 * dt;
      vel.z *= 1 - 0.5 * dt;
    } else {
      resetFlight();
      return;
    }
  }

  f.pos.x += vel.x * dt;
  f.pos.y += vel.y * dt;
  f.pos.z += vel.z * dt;

  syncDerived();
}

function THREE_clamp(v: number, a: number, b: number) {
  return v < a ? a : v > b ? b : v;
}

function integrateAngular(p: number, r: number, y: number, dt: number) {
  const dq = qFromAngularVelocity(p, r, y, dt);
  orientation.q = qNormalize(qMul(orientation.q, dq));
}

function syncDerived() {
  const f = flight;
  const e = qToEuler(orientation.q);
  f.pitch = e.pitch; f.roll = e.roll; f.yaw = e.yaw;
  f.heading = ((-e.yaw * 180 / Math.PI) % 360 + 360) % 360;
  f.speed = Math.hypot(vel.x, vel.y, vel.z) * 3.6 / 1.852;  // knots
  f.altitude = Math.max(0, f.pos.y);
  f.vspeed = vel.y;
  f.throttle = controls.throttle;
}

export function resetFlight() {
  orientation.q = qIdentity();
  vel.x = 0; vel.y = 0; vel.z = -129;
  const f = flight;
  f.pos = { x: 0, y: 800, z: 0 };
  f.ejecting = false;
  f.landed = false;
  f.stalled = false;
  f.gForce = 1;
  f.pitchRate = f.rollRate = f.yawRate = 0;
  syncDerived();
}

export function flightQuaternion(): Quat {
  return orientation.q;
}
