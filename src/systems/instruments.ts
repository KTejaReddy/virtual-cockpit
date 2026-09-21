import * as THREE from 'three';
import { flight, useApp } from '../state/store';
import { controls } from './constants';

/** Shared canvas-texture helper. */
class Screen {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  texture: THREE.CanvasTexture;
  constructor(public w: number, public h: number) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = w; this.canvas.height = h;
    this.ctx = this.canvas.getContext('2d')!;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
  }
  flush() { this.texture.needsUpdate = true; }
}

const GREEN = '#7dff9a';
const GREEN_DIM = '#3fae5f';
const AMBER = '#ffc14d';
const RED = '#ff5a4d';
const WHITE = '#e8fff0';

export class Instruments {
  private hud = new Screen(1024, 768);
  private mfdL = new Screen(512, 400);
  private mfdC = new Screen(512, 400);
  private mfdR = new Screen(512, 400);
  private mats: Record<string, THREE.MeshBasicMaterial | null> = { hudGlass: null, mfdL: null, mfdC: null, mfdR: null };
  private targets = { mfdL: 1, mfdC: 1, mfdR: 1 };

  /** radar state */
  private targetsRadar = Array.from({ length: 6 }, (_, i) => ({
    ang: Math.random() * Math.PI * 2,
    dist: 3 + Math.random() * 15,
    drift: (Math.random() - 0.5) * 0.02,
    closed: Math.random() < 0.4,
  }));
  private lockIdx = -1;
  private hudMat: THREE.MeshBasicMaterial | null = null;
  private hudPlane: THREE.Mesh | null = null;
  private mfdFlip: ((t: THREE.Texture | null) => void) | null = null;

  attach(scene: THREE.Scene, cockpit: THREE.Object3D) {
    const mfdMat = (name: string) => {
      const node = scene.getObjectByName(name);
      if (!(node instanceof THREE.Mesh)) return null;
      // Blender boxes export WITHOUT uv attributes → the canvas map would sample
      // texel (0,0) and render flat black. Swap in a UV-correct plane; the pilot
      // views its back face, which needs BOTH flipY=false (vertical) and a U-flip
      // (repeat.x=-1) to read correctly (each verified live, one at a time).
      node.geometry = new THREE.PlaneGeometry(0.168, 0.130);
      const m = new THREE.MeshBasicMaterial({ map: null, toneMapped: false, side: THREE.DoubleSide });
      this.mfdFlip = (t) => {
        if (!t) return;
        t.flipY = false;
        t.wrapS = THREE.RepeatWrapping;
        t.repeat.x = -1;
        t.offset.x = 1;
        t.needsUpdate = true;
      };
      node.material = m;
      return m;
    };
    this.mats.mfdL = mfdMat('MFD_L_Screen');
    this.mats.mfdC = mfdMat('MFD_C_Screen');
    this.mats.mfdR = mfdMat('MFD_R_Screen');

    // HUD: project a glowing plane along the eye→glass line, 12 cm in FRONT
    // of the combiner (toward the pilot) so it clears the HUD housing.
    // Combiner authored at (0, -0.398, 1.135)_blender → local (0, 1.135, -0.398).
    {
      const plane = new THREE.Mesh(
        new THREE.PlaneGeometry(0.19, 0.14),
        new THREE.MeshBasicMaterial({ map: this.hud.texture, transparent: true, opacity: 0.95, toneMapped: false, depthWrite: false, side: THREE.DoubleSide }),
      );
      const glassLocal = new THREE.Vector3(0, 1.135, -0.398);
      const eyeLocal = new THREE.Vector3(0, 1.26, 0);
      const dir = glassLocal.clone().sub(eyeLocal).normalize();  // eye → glass
      plane.position.copy(glassLocal).addScaledVector(dir, -0.045);  // 4.5 cm toward eye, inside the HUD box
      plane.quaternion.setFromUnitVectors(
        new THREE.Vector3(0, 0, 1),
        dir.clone().negate());   // face the pilot
      plane.renderOrder = 5;
      cockpit.add(plane);   // cockpit-local → moves with the airframe
      this.hudPlane = plane;
      this.hudMat = plane.material as THREE.MeshBasicMaterial;
      this.hudMat.map = this.hud.texture;
    }
    // map canvas textures onto MFD materials
    this.mats.mfdL!.map = this.mfdL.texture;
    this.mats.mfdC!.map = this.mfdC.texture;
    this.mats.mfdR!.map = this.mfdR.texture;
    this.mfdFlip?.(this.mfdL.texture);
    this.mfdFlip?.(this.mfdC.texture);
    this.mfdFlip?.(this.mfdR.texture);
  }

  update(dt: number, time: number) {
    this.drawHUD(time);
    this.drawMFD(this.mfdL, 'l', dt);
    this.drawMFD(this.mfdC, 'c', dt);
    this.drawMFD(this.mfdR, 'r', dt);
    this.hud.flush(); this.mfdL.flush(); this.mfdC.flush(); this.mfdR.flush();

    // MFD brightness knobs drive material color (0.55 floor keeps screens readable)
    void time;
    const bl = 0.55 + 0.45 * controls.mfdL;
    const br = 0.55 + 0.45 * controls.mfdR;
    this.mats.mfdL?.color.setScalar(bl);
    this.mats.mfdR?.color.setScalar(br);
    this.targets.mfdL = bl; this.targets.mfdR = br;
  }

  // ------------------------------------------------------------------ HUD
  private drawHUD(time: number) {
    const c = this.hud.ctx;
    const W = this.hud.w, H = this.hud.h;
    c.clearRect(0, 0, W, H);
    c.strokeStyle = GREEN;
    c.fillStyle = GREEN;
    c.lineWidth = 2;
    c.font = '600 26px ui-monospace, Consolas, monospace';
    c.textBaseline = 'middle';

    const cx = W / 2, cy = H / 2;

    // flight path marker
    const fpmY = cy + THREE.MathUtils.clamp(flight.vspeed / 60, -1, 1) * 140;
    c.save();
    c.strokeStyle = GREEN;
    c.beginPath();
    c.arc(cx, fpmY, 9, 0, Math.PI * 2);
    c.moveTo(cx - 22, fpmY); c.lineTo(cx - 9, fpmY);
    c.moveTo(cx + 9, fpmY); c.lineTo(cx + 22, fpmY);
    c.moveTo(cx, fpmY - 16); c.lineTo(cx, fpmY - 9);
    c.stroke();
    c.restore();

    // pitch ladder
    const pxPerDeg = 7.5;
    c.save();
    c.translate(cx, cy);
    const roll = flight.roll;
    c.rotate(roll);
    for (let deg = -90; deg <= 90; deg += 10) {
      const y = (flight.pitch * 180 / Math.PI - deg) * pxPerDeg;
      if (Math.abs(y) > H / 2 - 30) continue;
      const wHalf = deg === 0 ? 150 : 62;
      c.globalAlpha = deg === 0 ? 1 : 0.85;
      c.beginPath();
      if (deg >= 0) {
        c.moveTo(-wHalf, -y); c.lineTo(-18, -y);
        c.moveTo(18, -y); c.lineTo(wHalf, -y);
      } else {
        // dashed below horizon
        c.setLineDash([10, 7]);
        c.moveTo(-wHalf, -y); c.lineTo(-18, -y);
        c.moveTo(18, -y); c.lineTo(wHalf, -y);
        c.setLineDash([]);
      }
      c.stroke();
      c.globalAlpha = 1;
      if (deg !== 0) {
        c.textAlign = 'right';
        c.fillText(String(Math.abs(deg)), -wHalf - 6, -y);
        c.textAlign = 'left';
        c.fillText(String(Math.abs(deg)), wHalf + 6, -y);
      }
    }
    // boresight cross
    c.beginPath();
    c.moveTo(0, -14); c.lineTo(0, -6);
    c.moveTo(-7, 0); c.lineTo(7, 0);
    c.stroke();
    c.restore();

    // left: airspeed box
    c.fillStyle = 'rgba(2, 12, 6, 0.55)';
    c.fillRect(28, cy - 24, 132, 48);
    c.strokeRect(28, cy - 24, 132, 48);
    c.fillStyle = WHITE;
    c.font = '700 34px ui-monospace, Consolas, monospace';
    c.textAlign = 'center';
    c.fillText(String(Math.round(flight.speed)), 94, cy + 1);
    c.font = '600 17px ui-monospace, Consolas, monospace';
    c.fillText('KT', 94, cy + 38);

    // right: altitude box + VSI
    c.fillStyle = 'rgba(2, 12, 6, 0.55)';
    c.fillRect(W - 168, cy - 24, 140, 48);
    c.strokeRect(W - 168, cy - 24, 140, 48);
    c.fillStyle = WHITE;
    c.font = '700 30px ui-monospace, Consolas, monospace';
    c.fillText(String(Math.round(flight.altitude)), W - 98, cy + 1);
    c.font = '600 17px ui-monospace, Consolas, monospace';
    c.fillText('FT', W - 98, cy + 38);
    c.fillStyle = flight.vspeed >= 0 ? GREEN : RED;
    c.fillText(`${flight.vspeed >= 0 ? '+' : ''}${(flight.vspeed * 196.85).toFixed(0)}`, W - 98, cy + 62);

    // heading tape
    c.fillStyle = 'rgba(2, 12, 6, 0.55)';
    c.fillRect(cx - 150, 18, 300, 44);
    c.strokeRect(cx - 150, 18, 300, 44);
    c.fillStyle = WHITE;
    c.font = '700 28px ui-monospace, Consolas, monospace';
    c.fillText(String(Math.round(flight.heading)).padStart(3, '0'), cx, 40);
    for (let d = -60; d <= 60; d += 10) {
      let hh = Math.round((flight.heading + d) / 10) * 10;
      hh = ((hh % 360) + 360) % 360;
      const x = cx + (hh - flight.heading + 540) % 360 - 180 + 150;   // simplify: use d
      void x;
      const xd = cx + (d - ((flight.heading % 10))) * 5;
      if (xd < cx - 140 || xd > cx + 140) continue;
      c.fillStyle = GREEN_DIM;
      c.fillRect(xd, 54, 2, 8);
      if (hh % 30 === 0) {
        c.fillStyle = WHITE;
        c.font = '600 15px ui-monospace, Consolas, monospace';
        c.fillText(String(hh / 10).padStart(2, '0'), xd, 70);
      }
    }

    // G / throttle / mode
    c.font = '600 22px ui-monospace, Consolas, monospace';
    c.textAlign = 'left';
    c.fillStyle = GREEN;
    c.fillText(`G ${flight.gForce.toFixed(1)}`, 30, 30);
    c.fillText(`THR ${Math.round(flight.throttle * 100)}%`, 30, 58);
    if (flight.afterburner) {
      c.fillStyle = AMBER;
      c.fillText('AB', 30, 86);
    }
    c.textAlign = 'right';
    c.fillStyle = controls.masterArm ? RED : GREEN_DIM;
    c.fillText(controls.masterArm ? 'ARMED' : 'SAFE', W - 30, 30);
    c.fillStyle = controls.gearDown ? GREEN : GREEN_DIM;
    c.fillText(controls.gearDown ? 'GEAR DN' : 'GEAR UP', W - 30, 58);
    if (flight.stalled) {
      c.fillStyle = RED;
      c.font = '700 34px ui-monospace, Consolas, monospace';
      c.textAlign = 'center';
      c.globalAlpha = 0.6 + 0.4 * Math.sin(time * 0.02);
      c.fillText('STALL', cx, 110);
      c.globalAlpha = 1;
    }
    if (!controls.engineOn) {
      c.fillStyle = AMBER;
      c.font = '600 22px ui-monospace, Consolas, monospace';
      c.textAlign = 'center';
      c.fillText('ENGINE OFF — FLIP FUEL SWITCH', cx, H - 26);
    }
  }

  // ------------------------------------------------------------------ MFDs
  private drawMFD(s: Screen, which: 'l' | 'c' | 'r', dt: number) {
    const c = s.ctx;
    const W = s.w, H = s.h;
    // bright emissive background (screens read as glowing)
    c.fillStyle = '#0b2f1a';
    c.fillRect(0, 0, W, H);
    c.strokeStyle = '#8affb0';
    c.lineWidth = 3;
    c.strokeRect(5, 5, W - 10, H - 10);

    if (which === 'l') {
      this.drawEnginePage(c, W, H);
    } else if (which === 'c') {
      this.drawRadar(c, W, H, dt);
    } else {
      this.drawFlightPage(c, W, H);
    }
  }

  private drawEnginePage(c: CanvasRenderingContext2D, W: number, H: number) {
    c.fillStyle = GREEN;
    c.font = '700 26px ui-monospace, Consolas, monospace';
    c.textAlign = 'center';
    c.fillText('ENGINE', W / 2, 38);

    // thrust gauge
    const gx = 70, gw = W - 140, gy = 80, gh = 40;
    c.strokeStyle = GREEN_DIM;
    c.strokeRect(gx, gy, gw, gh);
    c.fillStyle = flight.afterburner ? AMBER : GREEN;
    c.fillRect(gx + 2, gy + 2, (gw - 4) * flight.throttle, gh - 4);
    c.fillStyle = WHITE;
    c.font = '600 20px ui-monospace, Consolas, monospace';
    c.textAlign = 'left';
    c.fillText(`THR ${Math.round(flight.throttle * 100)}%`, gx, gy + gh + 26);
    c.fillStyle = flight.afterburner ? AMBER : GREEN_DIM;
    if (flight.afterburner) c.fillText('AB', gx + 190, gy + gh + 26);

    // bars
    const rows: [string, number, string][] = [
      ['RPM', 0.62 + 0.36 * flight.throttle, ''],
      ['FTIT', 0.45 + 0.4 * flight.throttle, ''],
      ['FF', 0.3 + 0.55 * flight.throttle, ''],
      ['NOZ', flight.afterburner ? 1 : 0, ''],
    ];
    let y = 190;
    for (const [label, v] of rows) {
      c.fillStyle = GREEN;
      c.textAlign = 'left';
      c.font = '600 18px ui-monospace, Consolas, monospace';
      c.fillText(label, 60, y);
      c.strokeStyle = GREEN_DIM;
      c.strokeRect(130, y - 13, 250, 22);
      c.fillStyle = v > 0.9 ? AMBER : GREEN;
      c.fillRect(132, y - 11, 246 * Math.max(0.02, v), 18);
      c.fillStyle = WHITE;
      c.fillText(`${Math.round(v * 100)}`, 395, y);
      y += 42;
    }
    c.fillStyle = controls.engineOn ? GREEN : RED;
    c.font = '700 22px ui-monospace, Consolas, monospace';
    c.textAlign = 'center';
    c.fillText(controls.engineOn ? 'ENG ON' : 'ENG OFF', W / 2, H - 26);
  }

  private drawFlightPage(c: CanvasRenderingContext2D, W: number, H: number) {
    c.fillStyle = GREEN;
    c.font = '700 26px ui-monospace, Consolas, monospace';
    c.textAlign = 'center';
    c.fillText('FLIGHT DATA', W / 2, 36);

    const items: [string, string][] = [
      ['IAS', `${Math.round(flight.speed)} kt`],
      ['ALT', `${Math.round(flight.altitude)} ft`],
      ['HDG', `${String(Math.round(flight.heading)).padStart(3, '0')}°`],
      ['VS', `${(flight.vspeed * 196.85).toFixed(0)} fpm`],
      ['PITCH', `${(flight.pitch * 180 / Math.PI).toFixed(1)}°`],
      ['ROLL', `${(flight.roll * 180 / Math.PI).toFixed(1)}°`],
      ['G', flight.gForce.toFixed(2)],
      ['FLAPS', controls.flaps === 0 ? 'UP' : controls.flaps < 1 ? 'APP' : 'DN'],
      ['GEAR', controls.gearDown ? 'DOWN' : 'UP'],
      ['STALL', flight.stalled ? 'YES' : 'NO'],
    ];
    c.font = '600 22px ui-monospace, Consolas, monospace';
    let y = 86;
    for (const [k, v] of items) {
      c.textAlign = 'left';
      c.fillStyle = GREEN_DIM;
      c.fillText(k, 70, y);
      c.textAlign = 'right';
      c.fillStyle = WHITE;
      c.fillText(v, W - 70, y);
      y += 34;
    }
  }

  private drawRadar(c: CanvasRenderingContext2D, W: number, H: number, dt: number) {
    const cx = W / 2, cy = H / 2 + 12, R = Math.min(W, H) / 2 - 30;
    const rangeNm = controls.radarRange;

    c.fillStyle = GREEN;
    c.font = '700 24px ui-monospace, Consolas, monospace';
    c.textAlign = 'center';
    c.fillText(`RADAR — RWS ${rangeNm}NM`, cx, 34);

    // sweep + rings
    c.strokeStyle = GREEN_DIM;
    for (let i = 1; i <= 3; i++) {
      c.beginPath();
      c.arc(cx, cy, R * i / 3, 0, Math.PI * 2);
      c.stroke();
    }
    c.beginPath();
    c.moveTo(cx - R, cy); c.lineTo(cx + R, cy);
    c.moveTo(cx, cy - R); c.lineTo(cx, cy + R);
    c.stroke();

    // ownship
    c.fillStyle = WHITE;
    c.beginPath();
    c.moveTo(cx, cy - 9); c.lineTo(cx - 6, cy + 7); c.lineTo(cx + 6, cy + 7);
    c.closePath(); c.fill();

    // targets
    this.lockIdx = this.lockIdx < 0 ? -1 : this.lockIdx;
    let nearest = -1, nd = Infinity;
    this.targetsRadar.forEach((t, i) => {
      t.ang += t.drift * dt * 10;
      t.dist += (t.closed ? -0.5 : 0.4) * dt * (0.5 + Math.random() * 0.5);
      if (t.dist < 1.2 || t.dist > 18) { t.closed = t.dist < 1.2 ? false : true; }
      const x = cx + Math.sin(t.ang) * (t.dist / rangeNm) * R;
      const y = cy - Math.cos(t.ang) * (t.dist / rangeNm) * R;
      if (t.dist < nd) { nd = t.dist; nearest = i; }
      c.fillStyle = RED;
      c.fillRect(x - 5, y - 5, 10, 10);
      c.fillStyle = GREEN_DIM;
      c.font = '600 14px ui-monospace, Consolas, monospace';
      c.textAlign = 'left';
      c.fillText(`${(t.dist).toFixed(1)}k`, x + 8, y + 4);
    });

    // lock box around nearest when armed
    if (controls.masterArm && nearest >= 0) {
      const t = this.targetsRadar[nearest];
      const x = cx + Math.sin(t.ang) * (t.dist / rangeNm) * R;
      const y = cy - Math.cos(t.ang) * (t.dist / rangeNm) * R;
      c.strokeStyle = RED;
      c.lineWidth = 2.5;
      const s = 14;
      c.beginPath();
      // corner ticks
      c.moveTo(x - s, y - s + 6); c.lineTo(x - s, y - s); c.lineTo(x - s + 6, y - s);
      c.moveTo(x + s - 6, y - s); c.lineTo(x + s, y - s); c.lineTo(x + s, y - s + 6);
      c.moveTo(x + s, y + s - 6); c.lineTo(x + s, y + s); c.lineTo(x + s - 6, y + s);
      c.moveTo(x - s + 6, y + s); c.lineTo(x - s, y + s); c.lineTo(x - s, y + s - 6);
      c.stroke();
      this.lockIdx = nearest;
      c.fillStyle = RED;
      c.font = '700 18px ui-monospace, Consolas, monospace';
      c.textAlign = 'center';
      c.fillText('LOCK', cx, H - 30);
    }
    void this.lockIdx;
  }

  /** warning light driver */
  applyWarnLights(scene: THREE.Scene) {
    const set = (name: string, on: boolean, color: number, intensity: number) => {
      const n = scene.getObjectByName(name);
      if (!(n instanceof THREE.Mesh)) return;
      const m = n.material as THREE.MeshStandardMaterial;
      if (!m.emissive) return;
      if (on) { m.emissive.setHex(color); m.emissiveIntensity = intensity; }
      else { m.emissive.setHex(0x000000); m.emissiveIntensity = 0; }
    };
    set('Warn_MasterCaution', flight.stalled || !controls.engineOn, 0xff3018, 1.6);
    set('Warn_Engine', !controls.engineOn, 0xffa020, 1.2);
    set('Warn_Arm', controls.masterArm, 0xff3018, 1.0);
    const gearLights = ['Warn_Gear_0', 'Warn_Gear_1', 'Warn_Gear_2'];
    gearLights.forEach((g) => set(g, controls.gearDown && flight.speed < 260, 0x18ff50, 1.1));
  }
}
