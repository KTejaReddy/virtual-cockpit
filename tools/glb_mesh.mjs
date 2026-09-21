import { readFileSync } from 'node:fs';
const buf = readFileSync(new URL(process.argv[2], `file://${process.cwd()}/`));
const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
const jsonLen = view.getUint32(12, true);
const json = JSON.parse(new TextDecoder().decode(buf.slice(20, 20 + jsonLen)));
const binStart = 20 + jsonLen + 8;
const nodes = json.nodes;
for (let i = 0; i < nodes.length; i++) {
  const n = nodes[i];
  if (!['MFD_L_Knob', 'MFD_R_Knob', 'Joystick_Stick', 'Throttle_Handle'].includes(n.name)) continue;
  const prim = json.meshes[n.mesh].primitives[0];
  const posAcc = json.accessors[prim.attributes.POSITION];
  console.log(`${n.name}: verts=${posAcc.count} nodeT=(${(n.translation || [0,0,0]).map(v=>+v.toFixed(3)).join(',')}) accMin=(${(posAcc.min||[]).map(v=>+v.toFixed(3))}) accMax=(${(posAcc.max||[]).map(v=>+v.toFixed(3))})`);
}
