// glb_nodes.mjs — parse the glTF JSON chunk of a GLB and list nodes with
// translations + per-node triangle counts. Dependency-free (pure JSON chunk).
// Usage: node tools/glb_nodes.mjs <file.glb> [nameFilter]
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

const file = process.argv[2] ?? 'public/assets/cockpit.glb';
const filter = process.argv[3] ?? '';
const buf = readFileSync(file);
const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('not a GLB');
const jsonLen = dv.getUint32(12, true);
const jsonTxt = Buffer.from(buf.subarray(20, 20 + jsonLen)).toString('utf8');
const g = JSON.parse(jsonTxt);

const triOf = (meshIdx) => {
  if (meshIdx == null) return 0;
  const m = g.meshes[meshIdx];
  let tri = 0;
  for (const p of m.primitives) {
    const acc = g.accessors[p.indices];
    tri += acc.count / 3;
  }
  return tri;
};

const scene = g.scenes[g.scene ?? 0];
let total = 0;
const walk = (nodes, depth) => {
  for (const ni of nodes) {
    const n = g.nodes[ni];
    const name = n.name ?? `node_${ni}`;
    if (!filter || name.toLowerCase().includes(filter.toLowerCase())) {
      const t = (n.translation ?? [0, 0, 0]).map((v) => v.toFixed(3)).join(', ');
      const tri = triOf(n.mesh);
      total += tri;
      console.log(`${name.padEnd(28)} pos=(${t})  tris=${tri}`);
    }
    if (n.children) walk(n.children, depth + 1);
  }
};
walk(scene.nodes ?? [], 0);

const totalAll = (g.meshes ?? []).reduce((s, m) => s + m.primitives.reduce((s2, p) => s2 + g.accessors[p.indices].count / 3, 0), 0);
console.log(`\nfiltered tris: ${Math.round(total)}   scene total: ${Math.round(totalAll)}   images: ${(g.images ?? []).length}   materials: ${(g.materials ?? []).length}`);
