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
  const seen = new Set();
  root.traverse((o) => {
    if (!o.name || seen.has(o.name)) return;
    seen.add(o.name);
    if (names.length && !names.includes(o.name)) return;
    const e = o.matrixWorld.elements.map((v) => v.toFixed(3));
    console.log(`${o.name}\n  matrixWorld=[${e.slice(0, 4).join(', ')} | ${e.slice(4, 8).join(', ')} | ${e.slice(8, 12).join(', ')} | ${e.slice(12, 16).join(', ')}]`);
  });
}, (err) => { console.error('PARSE ERR', err); process.exit(1); });
