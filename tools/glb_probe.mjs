import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const [, , file, namesArg] = process.argv;
const buf = readFileSync(file);
const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
const names = new Set(namesArg ? namesArg.split(',') : []);

new GLTFLoader().parse(ab, '', (gltf) => {
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  const f = (v) => v.toFixed(3);
  const fmtM = (m) => {
    const e = m.elements;
    return `pos=(${f(e[12])},${f(e[13])},${f(e[14])})`;
  };
  root.traverse((o) => {
    if (!o.name || !names.has(o.name)) return;
    const chain = [];
    let p = o;
    while (p) { chain.unshift(p.name || '(root)'); p = p.parent; }
    console.log(`\n${o.name}  chain: ${chain.join(' > ')}`);
    console.log(`  local: ${fmtM(o.matrix)}  quat=(${[o.quaternion.x, o.quaternion.y, o.quaternion.z, o.quaternion.w].map(f).join(',')})`);
    console.log(`  world: ${fmtM(o.matrixWorld)}  worldQuat=(${[o.getWorldQuaternion(new THREE.Quaternion()).x, o.getWorldQuaternion(new THREE.Quaternion()).y, o.getWorldQuaternion(new THREE.Quaternion()).z, o.getWorldQuaternion(new THREE.Quaternion()).w].map(f).join(',')})`);
    for (const c of o.children) {
      if (c.isMesh) {
        c.geometry.computeBoundingBox();
        const b = c.geometry.boundingBox;
        console.log(`  mesh ${c.name}: raw=[${[b.min.x, b.min.y, b.min.z].map(f).join(',')} .. ${[b.max.x, b.max.y, b.max.z].map(f).join(',')}]`);
      }
    }
    const box = new THREE.Box3().setFromObject(o);
    console.log(`  worldAABB=[${[box.min.x, box.min.y, box.min.z].map(f).join(',')} .. ${[box.max.x, box.max.y, box.max.z].map(f).join(',')}]`);
  });
}, (err) => { console.error('PARSE ERR', err); process.exit(1); });
