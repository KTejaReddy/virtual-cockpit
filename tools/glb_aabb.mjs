import { readFileSync } from 'node:fs';
const buf = readFileSync(new URL(process.argv[2], `file://${process.cwd()}/`));
const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
const jsonLen = view.getUint32(12, true);
const json = JSON.parse(new TextDecoder().decode(buf.slice(20, 20 + jsonLen)));
const nodes = json.nodes;
const parent = new Map();
nodes.forEach((n, i) => (n.children || []).forEach((c) => parent.set(c, i)));

function localMatrix(i) {
  const n = nodes[i];
  if (n.matrix) return n.matrix.slice();
  const t = n.translation || [0, 0, 0];
  const r = n.rotation || [0, 0, 0, 1];
  const s = n.scale || [1, 1, 1];
  const [x, y, z, w] = r;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  return [
    (1 - (yy + zz)) * s[0], (xy + wz) * s[0], (xz - wy) * s[0], 0,
    (xy - wz) * s[1], (1 - (xx + zz)) * s[1], (yz + wx) * s[1], 0,
    (xz + wy) * s[2], (yz - wx) * s[2], (1 - (xx + yy)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ];
}
function mul(a, b) {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++)
    for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}
const worldCache = new Map();
function world(i) {
  if (worldCache.has(i)) return worldCache.get(i);
  const p = parent.get(i);
  const m = p === undefined ? localMatrix(i) : mul(world(p), localMatrix(i));
  worldCache.set(i, m);
  return m;
}
// transform accessor AABB corners by world matrix
const WANT = (process.argv[3] || '').split(',').filter(Boolean);
for (let i = 0; i < nodes.length; i++) {
  const n = nodes[i];
  if (n.mesh === undefined) continue;
  if (WANT.length && !WANT.includes(n.name)) continue;
  if (!WANT.length && /Lbl|Screw|Bolt|Rib_|_K\d|Marker/.test(n.name)) continue;
  const acc = json.accessors[json.meshes[n.mesh].primitives[0].attributes.POSITION];
  const [mnx, mny, mnz] = acc.min, [mxx, mxy, mxz] = acc.max;
  const m = world(i);
  let wmin = [1e9, 1e9, 1e9], wmax = [-1e9, -1e9, -1e9];
  for (const cx of [mnx, mxx]) for (const cy of [mny, mxy]) for (const cz of [mnz, mxz]) {
    const px = m[0] * cx + m[4] * cy + m[8] * cz + m[12];
    const py = m[1] * cx + m[5] * cy + m[9] * cz + m[13];
    const pz = m[2] * cx + m[6] * cy + m[10] * cz + m[14];
    for (let k = 0; k < 3; k++) {
      const v = [px, py, pz][k];
      if (v < wmin[k]) wmin[k] = v;
      if (v > wmax[k]) wmax[k] = v;
    }
  }
  const f = (v) => v.map((x) => x.toFixed(3)).join(', ');
  console.log(`${n.name}\n  node pos: (${f([m[12], m[13], m[14]])})  world AABB min: (${f(wmin)})  max: (${f(wmax)})`);
}
