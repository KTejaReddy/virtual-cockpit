import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const [, , file, namesArg] = process.argv;
const buf = readFileSync(file);
const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
const names = namesArg ? namesArg.split(',') : [];

new GLTFLoader().parse(ab, '', (gltf) => {
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  const want = new Set(names);
  // GLTFLoader may flatten multi-mesh nodes: walk direct scene children, then
  // group the subtree meshes (flattened children keep the node as their parent).
  for (const top of root.children) {
    if (want.size && !want.has(top.name)) continue;
    const box = new THREE.Box3();
    const raw = new THREE.Box3();
    let n = 0;
    const group = new THREE.Matrix4().copy(top.matrixWorld);
    top.traverse((o) => {
      if (!o.isMesh) return;
      n++;
      o.geometry.computeBoundingBox();
      raw.union(o.geometry.boundingBox);
      const t = new THREE.Box3().copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld);
      box.union(t);
    });
    if (!n) { console.log(`${top.name}: (no meshes)`); continue; }
    const f = (b) => `[${[b.min.x, b.min.y, b.min.z].map((v) => v.toFixed(3)).join(',')} .. ${[b.max.x, b.max.y, b.max.z].map((v) => v.toFixed(3)).join(',')}]`;
    void group;
    console.log(`${top.name} (${n} meshes)\n  raw-verts: ${f(raw)}\n  xform'd  : ${f(box)}`);
  }
}, (err) => { console.error('PARSE ERR', err); process.exit(1); });
