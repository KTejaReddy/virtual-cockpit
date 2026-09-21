import { readFileSync } from 'node:fs';
const buf = readFileSync(new URL(process.argv[2], `file://${process.cwd()}/`));
const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
const jsonLen = view.getUint32(12, true);
const json = JSON.parse(new TextDecoder().decode(buf.slice(20, 20 + jsonLen)));

// build parent map + world transforms (glTF nodes: TRS)
const nodes = json.nodes;
const parent = new Map();
nodes.forEach((n, i) => (n.children || []).forEach((c) => parent.set(c, i)));

function localMatrix(i) {
  const n = nodes[i];
  if (n.matrix) return n.matrix; // column-major 16
  const t = n.translation || [0, 0, 0];
  const r = n.rotation || [0, 0, 0, 1];
  const s = n.scale || [1, 1, 1];
  // compose T*R*S manually (column-major)
  const [x, y, z, w] = r;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  const rm = [
    (1 - (yy + zz)) * s[0], (xy + wz) * s[0], (xz - wy) * s[0], 0,
    (xy - wz) * s[1], (1 - (xx + zz)) * s[1], (yz + wx) * s[1], 0,
    (xz + wy) * s[2], (yz - wx) * s[2], (1 - (xx + yy)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ];
  return rm;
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

const WANT = ['Joystick_Stick', 'Throttle_Handle', 'GearLever', 'EjectionHandle', 'FlapsSwitch_Lever', 'EngineSwitch_Lever', 'MasterArm_Lever', 'RadarKnob_Range', 'RadarKnob_Mode', 'MFD_L_Knob', 'MFD_R_Knob', 'Btn_Canopy', 'Btn_Launch', 'HUD_Assembly', 'MFD_L_Screen', 'MFD_C_Screen', 'MFD_R_Screen', 'Warn_MasterCaution', 'PilotSeat'];
console.log('name | blender pos (x,y,z) | THREE-world pos (-x, y+1.10, z... actually -x, z, y +COCKPIT_Y?');
for (let i = 0; i < nodes.length; i++) {
  if (!WANT.includes(nodes[i].name)) continue;
  const m = world(i);
  const bx = m[12], by = m[13], bz = m[14];
  // blender scene root carries +Y 90° rotation on export? glTF exporter with +Y up: blender (x,y,z) -> gltf (x, z, -y)
  console.log(`${nodes[i].name}: blender=(${bx.toFixed(3)}, ${by.toFixed(3)}, ${bz.toFixed(3)})  three-local=(${bx.toFixed(3)}, ${bz.toFixed(3)}, ${(-by).toFixed(3)})`);
}
