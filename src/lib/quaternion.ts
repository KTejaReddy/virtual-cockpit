export interface Quat { w: number; x: number; y: number; z: number }

export const qIdentity = (): Quat => ({ w: 1, x: 0, y: 0, z: 0 });

export function qNormalize(q: Quat): Quat {
  const n = Math.hypot(q.w, q.x, q.y, q.z) || 1;
  return { w: q.w / n, x: q.x / n, y: q.y / n, z: q.z / n };
}

export function qMul(a: Quat, b: Quat): Quat {
  return {
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  };
}

/** Small rotation quaternion from body-frame angular velocity, via exponential map. */
export function qFromAngularVelocity(p: number, r: number, y: number, dt: number): Quat {
  const wx = p, wy = r, wz = y;              // body rates rad/s
  const len = Math.hypot(wx, wy, wz);
  if (len < 1e-9) return qIdentity();
  const half = len * dt / 2;
  const s = Math.sin(half) / len;
  return qNormalize({ w: Math.cos(half), x: wx * s, y: wy * s, z: wz * s });
}

/** Rotate a vector by a quaternion (v' = v + 2 qv × (qv × v + qw v)). */
export function qRotate(q: Quat, v: { x: number; y: number; z: number }) {
  const { w, x, y, z } = q;
  // t = 2 * qv × v
  const tx = 2 * (y * v.z - z * v.y);
  const ty = 2 * (z * v.x - x * v.z);
  const tz = 2 * (x * v.y - y * v.x);
  return {
    x: v.x + w * tx + (y * tz - z * ty),
    y: v.y + w * ty + (z * tx - x * tz),
    z: v.z + w * tz + (x * ty - y * tx),
  };
}

/** ZYX intrinsic Tait-Bryan: yaw about Y, pitch about X, roll about Z. */
export function qToEuler(q: Quat) {
  const sinp = 2 * (q.w * q.x - q.y * q.z);
  const pitch = Math.abs(sinp) >= 1 ? Math.sign(sinp) * Math.PI / 2 : Math.asin(Math.max(-1, Math.min(1, sinp)));
  const roll = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.x * q.x + q.y * q.y));
  const yaw = Math.atan2(2 * (q.w * q.z + q.x * q.y), 1 - 2 * (q.y * q.y + q.z * q.z));
  return { pitch, roll, yaw };
}
