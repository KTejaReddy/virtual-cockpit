import { readFileSync } from 'node:fs';
const buf = readFileSync(new URL(process.argv[2], `file://${process.cwd()}/`));
const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
const jsonLen = view.getUint32(12, true);
const json = JSON.parse(new TextDecoder().decode(buf.slice(20, 20 + jsonLen)));
const nodes = json.nodes;
const parent = new Map();
nodes.forEach((n, i) => (n.children || []).forEach((c) => parent.set(c, i)));

const WANT = process.argv[3] ? process.argv[3].split(',') : ['PilotSeat', 'HUD_Assembly', 'MFD_L_Knob', 'Joystick_Stick'];
for (let i = 0; i < nodes.length; i++) {
  if (!WANT.includes(nodes[i].name)) continue;
  // print chain from root
  const chain = [];
  let j = i;
  while (j !== undefined) { chain.unshift(j); j = parent.get(j); }
  console.log(`\n${nodes[i].name} (node ${i}):`);
  for (const k of chain) {
    const n = nodes[k];
    const t = n.translation?.map((v) => +v.toFixed(3)).join(',') ?? '-';
    const r = n.rotation?.map((v) => +v.toFixed(3)).join(',') ?? '-';
    const s = n.scale?.map((v) => +v.toFixed(2)).join(',') ?? '-';
    const mesh = n.mesh !== undefined ? ` mesh=${n.mesh}` : '';
    console.log(`  ${'  '.repeat(chain.indexOf(k))}[${k}] ${n.name ?? '(unnamed)'} t=(${t}) r=(${r}) s=(${s})${mesh}`);
  }
}
