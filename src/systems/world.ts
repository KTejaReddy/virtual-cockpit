import * as THREE from 'three';

export const SKY = {
  top: new THREE.Color(0x2a63b8),
  horizon: new THREE.Color(0xcfe0ef),
  ground: new THREE.Color(0x51624f),
  haze: new THREE.Color(0xc3d9ef),
};

/** Gradient sky dome with sun-forward brightening (physically-plausible-ish). */
export function makeSky(): THREE.Mesh {
  const geo = new THREE.SphereGeometry(9000, 48, 24);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      topColor: { value: SKY.top },
      horizonColor: { value: SKY.horizon },
      groundColor: { value: SKY.ground },
      sunDir: { value: new THREE.Vector3(0.42, 0.55, -0.72).normalize() },
      sunTint: { value: new THREE.Color(0xfff0d8) },
      offset: { value: 300 },
      exponent: { value: 0.62 },
    },
    vertexShader: `
      varying vec3 vWorldPosition;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPosition = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: `
      uniform vec3 topColor;
      uniform vec3 horizonColor;
      uniform vec3 groundColor;
      uniform vec3 sunDir;
      uniform vec3 sunTint;
      uniform float offset;
      uniform float exponent;
      varying vec3 vWorldPosition;
      void main() {
        vec3 n = normalize(vWorldPosition + vec3(0, offset, 0));
        float h = n.y;
        vec3 col = h > 0.0
          ? mix(horizonColor, topColor, pow(max(h, 0.0), exponent))
          : mix(horizonColor, groundColor, pow(max(-h, 0.0), exponent * 0.6));
        // warm glow around the sun
        float s = max(dot(n, sunDir), 0.0);
        col += sunTint * pow(s, 14.0) * 0.35;
        col += sunTint * pow(s, 3.0) * 0.06;
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const m = new THREE.Mesh(geo, mat);
  m.name = 'SkyDome';
  m.frustumCulled = false;
  return m;
}

/** FBM-ish terrain: mountains ring, valley detail, snow caps via slope+height. */
export function makeTerrain(): THREE.Mesh {
  const SIZE = 30000;
  const SEG = 128;
  const geo = new THREE.PlaneGeometry(SIZE, SIZE, SEG, SEG);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;

  // deterministic hash noise so the world doesn't change per reload
  const hash = (x: number, z: number) => {
    const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const vnoise = (x: number, z: number) => {
    const xi = Math.floor(x), zi = Math.floor(z);
    const xf = x - xi, zf = z - zi;
    const u = xf * xf * (3 - 2 * xf), v = zf * zf * (3 - 2 * zf);
    const a = hash(xi, zi), b = hash(xi + 1, zi), c = hash(xi, zi + 1), d = hash(xi + 1, zi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
  const fbm = (x: number, z: number, oct = 4) => {
    let sum = 0, amp = 0.5, f = 1;
    for (let i = 0; i < oct; i++) {
      sum += amp * vnoise(x * f, z * f);
      amp *= 0.5; f *= 2.03;
    }
    return sum;
  };

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    const d = Math.hypot(x, z);
    const falloff = Math.min(1, d / (SIZE * 0.40));
    const base = (fbm(x * 0.0011 + 7.3, z * 0.0011 - 2.1, 5) - 0.5) * 700;
    const ridgeMask = Math.pow(Math.abs(fbm(x * 0.00042 + 3.1, z * 0.00042 + 9.4, 3) - 0.5) * 2, 1.4);
    const ridge = ridgeMask * 1500 * falloff;
    const detail = (fbm(x * 0.004, z * 0.004, 3) - 0.5) * 60 * falloff;
    pos.setY(i, base * (0.25 + falloff) + ridge + detail);
  }
  geo.computeVertexNormals();

  // slope + height tinted vertex colors: green valleys → rock → snow
  const colors = new Float32Array(pos.count * 3);
  const cGrass = new THREE.Color(0x55663f);
  const cRock = new THREE.Color(0x6d6a60);
  const cSnow = new THREE.Color(0xdfe5e8);
  const tmp = new THREE.Color();
  const nrm = geo.attributes.normal;
  for (let i = 0; i < pos.count; i++) {
    const h = pos.getY(i);
    const up = nrm.getY(i);
    const tRock = THREE.MathUtils.clamp((h - 350) / 700, 0, 1);
    const tSnow = THREE.MathUtils.clamp((h - 1150) / 500, 0, 1) * THREE.MathUtils.smoothstep(up, 0.72, 0.9);
    tmp.copy(cGrass).lerp(cRock, tRock).lerp(cSnow, tSnow);
    colors[i * 3] = tmp.r; colors[i * 3 + 1] = tmp.g; colors[i * 3 + 2] = tmp.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.96,
    metalness: 0,
  });
  const m = new THREE.Mesh(geo, mat);
  m.position.y = -600;
  m.name = 'Terrain';
  return m;
}

/** Instanced billboards pseudo-clouds (three layers). */
export function makeClouds(): THREE.Group {
  const group = new THREE.Group();
  group.name = 'Clouds';
  const tex = makeCloudTexture();
  const mk = (count: number, radius: number, y: number, scale: number, opacity: number) => {
    const mat = new THREE.SpriteMaterial({
      map: tex, color: 0xffffff, transparent: true, opacity,
      depthWrite: false,
    });
    for (let i = 0; i < count; i++) {
      const s = new THREE.Sprite(mat);
      const a = Math.random() * Math.PI * 2;
      const r = radius * (0.25 + Math.random() * 0.75);
      s.position.set(Math.cos(a) * r, y + (Math.random() - 0.5) * scale * 0.35, Math.sin(a) * r);
      const sc = scale * (0.6 + Math.random() * 0.8);
      s.scale.set(sc * 1.6, sc, 1);
      group.add(s);
    }
  };
  mk(70, 7000, 1900, 950, 0.5);
  mk(45, 9500, 3000, 1500, 0.35);
  mk(25, 11000, 4300, 2200, 0.22);
  return group;
}

function makeCloudTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(64, 64, 4, 64, 64, 62);
  grad.addColorStop(0, 'rgba(255,255,255,0.95)');
  grad.addColorStop(0.55, 'rgba(255,255,255,0.42)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  return t;
}
