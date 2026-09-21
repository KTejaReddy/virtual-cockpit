import { readFileSync } from 'node:fs';
// GLTFLoader touches window/self for image decoding; provide a node shim.
globalThis.self = globalThis;
if (typeof createImageBitmap === 'undefined') {
  globalThis.createImageBitmap = async (blob) => blob;   // never decoded in this dump
}
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const [, , file, namesArg] = process.argv;
const buf = readFileSync(file);
const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
const names = namesArg ? namesArg.split(',') : null;

new GLTFLoader().parse(ab, '', (gltf) => {
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  const out = [];
  root.traverse((o) => {
    if (o.isMesh || o.isObject3D) out.push(o);
  });
  const seen = new Set();
  for (const o of out) {
    if (seen.has(o.name) || !o.name) continue;
    seen.add(o.name);
    if (names && !names.includes(o.name)) continue;
    const wp = o.getWorldPosition(new THREE.Vector3());
    const wq = o.getWorldQuaternion(new THREE.Quaternion());
    const box = new THREE.Box3().setFromObject(o);
    const f = (v) => v.toFixed(3);
    const aabb = names
      ? `aabb=[${[box.min.x, box.min.y, box.min.z].map(f).join(',')} .. ${[box.max.x, box.max.y, box.max.z].map(f).join(',')}]`
      : '';
    console.log(
      `${o.name} pos=(${[wp.x, wp.y, wp.z].map(f).join(', ')}) quat=(${[wq.x, wq.y, wq.z, wq.w].map((v) => v.toFixed(2)).join(', ')}) ${aabb}`
    );
  }
}, (err) => { console.error('PARSE ERR', err); process.exit(1); });
