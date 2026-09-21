// glb_measure.mjs — exact world-space bounding boxes from a GLB, no deps.
//
// glTF accessors carry POSITION min/max, and the cockpit exporter bakes
// geometry with node translation = object origin, so composing node
// translation/rotation/scale gives true world AABBs.
//
// Usage: node tools/glb_measure.mjs <file.glb> [name1 name2 ...]
import { readFileSync } from 'node:fs';

const file = process.argv[2] ?? 'public/assets/cockpit.glb';
const want = process.argv.slice(3);
const buf = readFileSync(file);
const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('not a GLB');
const jsonLen = dv.getUint32(12, true);
const g = JSON.parse(Buffer.from(buf.subarray(20, 20 + jsonLen)).toString('utf8'));

// ---- minimal 4x4 math (column-major, glTF convention) ----
const ident = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function mul(a, b) {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++)
      for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}
function fromTRS(t = [0, 0, 0], r = [0, 0, 0, 1], s = [1, 1, 1]) {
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
const xf = (m, p) => [
  m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
  m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
  m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
];

function nodeMatrix(n) {
  if (n.matrix) return n.matrix.slice();
  return fromTRS(n.translation, n.rotation, n.scale);
}

/** AABB corners of one node's own mesh primitives (local space). */
function localCorners(n) {
  if (n.mesh == null) return null;
  const mn = [Infinity, Infinity, Infinity];
  const mx = [-Infinity, -Infinity, -Infinity];
  for (const p of g.meshes[n.mesh].primitives) {
    const acc = g.accessors[p.attributes.POSITION];
    if (!acc?.min || !acc?.max) continue;
    for (let i = 0; i < 3; i++) {
      mn[i] = Math.min(mn[i], acc.min[i]);
      mx[i] = Math.max(mx[i], acc.max[i]);
    }
  }
  if (!isFinite(mn[0])) return null;
  const out = [];
  for (const x of [mn[0], mx[0]]) for (const y of [mn[1], mx[1]]) for (const z of [mn[2], mx[2]]) out.push([x, y, z]);
  return out;
}

const scene = g.scenes[g.scene ?? 0];
const results = [];
function walk(nodes, parent, depth) {
  for (const ni of nodes) {
    const n = g.nodes[ni];
    const name = n.name ?? `node_${ni}`;
    const world = mul(parent, nodeMatrix(n));
    const corners = localCorners(n);
    let box = null;
    if (corners) {
      const w = corners.map((c) => xf(world, c));
      box = {
        mn: [0, 1, 2].map((i) => Math.min(...w.map((p) => p[i]))),
        mx: [0, 1, 2].map((i) => Math.max(...w.map((p) => p[i]))),
      };
    }
    results.push({ name, depth, box, hasMesh: n.mesh != null });
    if (n.children) walk(n.children, world, depth + 1);
  }
}
walk(scene.nodes ?? [], ident(), 0);

const hit = (name) => (want.length === 0 ? true : want.some((w) => name.toLowerCase().includes(w.toLowerCase())));

// Union bounds of a subtree (a node plus all descendants with meshes).
function subtreeBox(idx) {
  const collected = [];
  const rec = (i) => {
    const r = results[i];
    if (r.box) collected.push(r.box);
    const n = g.nodes[i];
    if (n.children) for (const c of n.children) rec(c);
  };
  rec(idx);
  if (!collected.length) return null;
  return {
    mn: [0, 1, 2].map((k) => Math.min(...collected.map((b) => b.mn[k]))),
    mx: [0, 1, 2].map((k) => Math.max(...collected.map((b) => b.mx[k]))),
  };
}

const fmt = (b) => (b ? `size=(${(b.mx[0] - b.mn[0]).toFixed(4)}, ${(b.mx[1] - b.mn[1]).toFixed(4)}, ${(b.mx[2] - b.mn[2]).toFixed(4)})  y=[${b.mn[1].toFixed(3)}..${b.mx[1].toFixed(3)}]` : 'no mesh');

console.log(`--- ${file} ---`);
for (const w of want) {
  let found = false;
  scene.nodes.forEach((ni) => {
    const n = g.nodes[ni];
    const rec = (i, names) => {
      const nm = g.nodes[i].name ?? '';
      if (nm === w || nm.toLowerCase() === w.toLowerCase()) {
        found = true;
        const b = subtreeBox(i);
        console.log(`${nm.padEnd(26)} ${fmt(b)}`);
        showParts(i, '  ');
      }
      (g.nodes[i].children ?? []).forEach((c) => rec(c, [...names, nm]));
    };
    rec(ni, []);
  });
  if (!found) console.log(`${w.padEnd(26)} (not found)`);
}

function showParts(i, indent) {
  for (const c of g.nodes[i].children ?? []) {
    const r = results.find((x) => x.name === (g.nodes[c].name ?? ''));
    const local = localCorners(g.nodes[c]);
    let s = '';
    if (local) {
      const mn = [0, 1, 2].map((k) => Math.min(...local.map((p) => p[k])));
      const mx = [0, 1, 2].map((k) => Math.max(...local.map((p) => p[k])));
      s = `  part-size=(${(mx[0] - mn[0]).toFixed(4)}, ${(mx[1] - mn[1]).toFixed(4)}, ${(mx[2] - mn[2]).toFixed(4)})`;
    }
    console.log(`${indent}- ${(g.nodes[c].name ?? '?').padEnd(24)}${s}`);
  }
}

if (want.length === 0) {
  for (const r of results) {
    if (!r.box || !hit(r.name)) continue;
    console.log(`${'  '.repeat(r.depth)}${r.name.padEnd(24)} ${fmt(r.box)}`);
  }
}
