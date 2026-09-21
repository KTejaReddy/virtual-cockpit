import * as THREE from 'three';
import { COCKPIT_Y } from './constants';

/** Ambient driving light so cockpit reads even in hard shadow. */
export function ambientLight(): THREE.HemisphereLight {
  // The tub is enclosed, so the directional sun barely reaches the consoles.
  // Skylight does the heavy lifting; ground bounce colour keeps the dark
  // charcoal panels from crushing to pure black.
  return new THREE.HemisphereLight(0xd8e6f8, 0x4a5460, 0.55);
}

/** Weak sun for cockpit interior directional shading. */
export function sunLight(): THREE.DirectionalLight {
  const d = new THREE.DirectionalLight(0xfff2dd, 1.0);
  d.position.set(30, 60, -25);
  d.castShadow = true;
  d.shadow.mapSize.set(1024, 1024);
  d.shadow.camera.near = 1;
  d.shadow.camera.far = 200;
  const s = 4;
  d.shadow.camera.left = -s; d.shadow.camera.right = s;
  d.shadow.camera.top = s; d.shadow.camera.bottom = -s;
  d.shadow.bias = -0.0004;
  d.target.position.set(0, COCKPIT_Y, 0);
  return d;
}

/** Small cockpit-area light attached near canopy interior. */
export function cockpitFill(): THREE.PointLight {
  const p = new THREE.PointLight(0xd6e4ff, 5.5, 5.5, 1.6);
  p.position.set(0, COCKPIT_Y + 1.42, -0.15);
  return p;
}

/** Forward interior fill: lifts the main panel and centre pedestal so the
 *  instruments read from the pilot's seat instead of sitting in shadow. */
export function panelFill(): THREE.PointLight {
  const p = new THREE.PointLight(0xffe9cc, 2.6, 3.2, 1.6);
  p.position.set(0, COCKPIT_Y + 1.05, -0.72);
  return p;
}
