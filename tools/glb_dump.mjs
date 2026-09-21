import { readFileSync } from 'node:fs';
const buf = readFileSync(new URL(process.argv[2], `file://${process.cwd()}/`));
const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
const jsonLen = view.getUint32(12, true);
const json = JSON.parse(new TextDecoder().decode(buf.slice(20, 20 + jsonLen)));
const nodes = json.nodes;
const parent = new Map();
nodes.forEach((n, i) => (n.children || []).forEach((c) => parent.set(c, i)));

function localT(i) {
  const n = nodes[i];
  if (n.matrix) return [n.matrix[12], n.matrix[13], n.matrix[14]];
  return n.translation || [0, 0, 0];
}
const worldT = new Map();
function worldPos(i) {
  if (worldT.has(i)) return worldT.get(i);
  const p = parent.get(i);
  const lt = localT(i);
  if (p === undefined) { worldT.set(i, lt); return lt; }
  const pt = worldPos(p);
  const out = [pt[0] + lt[0], pt[1] + lt[1], pt[2] + lt[2]];
  worldT.set(i, out);
  return out;
}
// rotation about Y (quaternion (0,1,0,0)) flips x,z of children — apply for parents with r=(0,1,0,0)
function hasYFlip(i) {
  const n = nodes[i];
  const r = n.rotation || [0, 0, 0, 1];
  return Math.abs(r[1]) > 0.9 && Math.abs(r[3]) < 0.1;
}
for (let i = 0; i < nodes.length; i++) {
  if (nodes[i].mesh === undefined) continue;
  // accumulate flips along chain
  let flips = 0;
  let j = i;
  while (j !== undefined) { if (hasYFlip(j)) flips++; j = parent.get(j); }
  const t = worldPos(i);
  // glTF world pos = (x, y, z) with Y-up, forward = -Z
  const [x, y, z] = t;
  const fx = flips % 2 === 1 ? -x : x;
  const fz = flips % 2 === 1 ? -z : z;
  console.log(`${nodes[i].name}: gltf=(${t.map((v) => v.toFixed(3)).join(', ')}) -> three=(${fx.toFixed(3)}, ${y.toFixed(3)}, ${fz.toFixed(3)})`);
}
