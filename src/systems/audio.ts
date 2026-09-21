import { controls } from './constants';
import { flight } from '../state/store';

/**
 * Procedural cockpit audio via WebAudio. All sounds synthesized:
 * - engine: layered sawtooth + filtered noise, pitch/volume follow throttle & speed
 * - clicks/snaps: short filtered bursts
 * - alarm: beeping oscillator when stalled / engine out
 * - wind: bandpassed noise scaled with airspeed
 * - ejection: rail rumble + parachute whomp
 */
export class AudioSystem {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private engineGain!: GainNode;
  private engineOsc1!: OscillatorNode;
  private engineOsc2!: OscillatorNode;
  private engineNoise!: AudioBufferSourceNode;
  private engineNoiseGain!: GainNode;
  private engineFilter!: BiquadFilterNode;
  private windGain!: GainNode;
  private windNoise!: AudioBufferSourceNode;
  private windFilter!: BiquadFilterNode;
  private alarmOsc!: OscillatorNode;
  private alarmGain!: GainNode;
  private alarmLfo!: OscillatorNode;
  private started = false;
  enabled = true;

  start() {
    if (this.started) return;
    this.started = true;
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0.9;
    this.master.connect(ctx.destination);

    // ---- engine bed
    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0;
    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 420;
    this.engineFilter.Q.value = 0.8;
    this.engineGain.connect(this.engineFilter);
    this.engineFilter.connect(this.master);

    this.engineOsc1 = ctx.createOscillator();
    this.engineOsc1.type = 'sawtooth';
    this.engineOsc1.frequency.value = 48;
    const o1g = ctx.createGain(); o1g.gain.value = 0.55;
    this.engineOsc1.connect(o1g); o1g.connect(this.engineGain);
    this.engineOsc1.start();

    this.engineOsc2 = ctx.createOscillator();
    this.engineOsc2.type = 'triangle';
    this.engineOsc2.frequency.value = 97;
    const o2g = ctx.createGain(); o2g.gain.value = 0.28;
    this.engineOsc2.connect(o2g); o2g.connect(this.engineGain);
    this.engineOsc2.start();

    // turbine whine noise
    const nbuf = this.makeNoise(2);
    this.engineNoise = ctx.createBufferSource();
    this.engineNoise.buffer = nbuf;
    this.engineNoise.loop = true;
    this.engineNoiseGain = ctx.createGain();
    this.engineNoiseGain.gain.value = 0.12;
    const nf = ctx.createBiquadFilter();
    nf.type = 'bandpass'; nf.frequency.value = 2400; nf.Q.value = 1.4;
    this.engineNoise.connect(this.engineNoiseGain);
    this.engineNoiseGain.connect(nf);
    nf.connect(this.engineGain);
    this.engineNoise.start();

    // ---- wind
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 700;
    this.windFilter.Q.value = 0.5;
    const wbuf = this.makeNoise(3);
    this.windNoise = ctx.createBufferSource();
    this.windNoise.buffer = wbuf;
    this.windNoise.loop = true;
    this.windNoise.connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(this.master);
    this.windNoise.start();

    // ---- alarm
    this.alarmGain = ctx.createGain();
    this.alarmGain.gain.value = 0;
    this.alarmGain.connect(this.master);
    this.alarmOsc = ctx.createOscillator();
    this.alarmOsc.type = 'square';
    this.alarmOsc.frequency.value = 880;
    this.alarmLfo = ctx.createOscillator();
    this.alarmLfo.type = 'square';
    this.alarmLfo.frequency.value = 3.2;
    const lg = ctx.createGain(); lg.gain.value = 420;
    this.alarmLfo.connect(lg);
    lg.connect(this.alarmOsc.frequency);
    const ag = ctx.createGain(); ag.gain.value = 0.14;
    this.alarmOsc.connect(ag); ag.connect(this.alarmGain);
    this.alarmOsc.start(); this.alarmLfo.start();
  }

  private makeNoise(seconds: number): AudioBuffer {
    const ctx = this.ctx!;
    const buf = ctx.createBuffer(1, ctx.sampleRate * seconds, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }

  /** called every frame from the render loop */
  update(dt: number) {
    if (!this.ctx || !this.enabled) return;
    const t = this.ctx.currentTime;
    const smooth = (param: AudioParam, target: number, tau = 0.25) => {
      param.setTargetAtTime(target, t, tau);
    };

    // engine
    const on = controls.engineOn && !flight.ejecting;
    const thr = flight.throttle;
    const rpm = on ? 0.25 + 0.75 * thr : 0;
    smooth(this.engineGain.gain, rpm * 0.32, 0.4);
    smooth(this.engineOsc1.frequency, 42 + 110 * rpm, 0.5);
    smooth(this.engineOsc2.frequency, 84 + 220 * rpm, 0.5);
    smooth(this.engineFilter.frequency, 380 + 2600 * rpm, 0.5);
    smooth(this.engineNoiseGain.gain, 0.05 + 0.30 * rpm, 0.4);

    // wind from dynamic pressure
    const spd = Math.min(1, flight.speed / 600);
    smooth(this.windGain.gain, flight.ejecting ? 0.5 : spd * 0.4, 0.6);
    smooth(this.windFilter.frequency, 500 + 1800 * spd, 0.6);

    // stall/engine alarm
    const alarm = (flight.stalled || (!controls.engineOn && flight.altitude > 100)) && !flight.ejecting;
    smooth(this.alarmGain.gain, alarm ? 0.5 : 0, 0.1);
  }

  private blip(freq: number, dur: number, type: OscillatorType, vol: number, sweep = 0) {
    if (!this.ctx || !this.enabled) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (sweep) o.frequency.exponentialRampToValueAtTime(Math.max(40, freq + sweep), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + dur + 0.02);
  }

  private noiseBurst(dur: number, freq: number, q: number, vol: number) {
    if (!this.ctx || !this.enabled) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.makeNoise(dur + 0.05);
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f); f.connect(g); g.connect(this.master);
    src.start(t); src.stop(t + dur + 0.02);
  }

  play(kind: 'grab' | 'release' | 'click' | 'hover' | 'snap' | 'throttle' | 'eject-fire' | 'crash') {
    switch (kind) {
      case 'hover': this.blip(1650, 0.035, 'sine', 0.025); break;
      case 'grab': this.blip(320, 0.05, 'triangle', 0.10); this.noiseBurst(0.045, 1400, 1.2, 0.06); break;
      case 'release': this.blip(240, 0.045, 'triangle', 0.07); break;
      case 'click': this.blip(520, 0.03, 'square', 0.08); this.noiseBurst(0.02, 2600, 2, 0.05); break;
      case 'snap': this.blip(180, 0.06, 'square', 0.12); this.noiseBurst(0.05, 900, 1, 0.09); break;
      case 'throttle': this.blip(150 + Math.random() * 60, 0.03, 'triangle', 0.05); break;
      case 'eject-fire':
        // canopy jettison bang + rail rumble
        this.noiseBurst(0.5, 300, 0.6, 0.5);
        this.blip(70, 0.9, 'sawtooth', 0.3, -40);
        setTimeout(() => this.noiseBurst(1.2, 500, 0.4, 0.35), 260);
        setTimeout(() => this.blip(52, 1.6, 'sine', 0.22, -20), 700);
        break;
      case 'crash': this.noiseBurst(1.1, 220, 0.5, 0.5); this.blip(60, 1.1, 'sawtooth', 0.3, -30); break;
    }
  }

  setMaster(on: boolean) {
    if (this.ctx) this.master.gain.setTargetAtTime(on ? 0.9 : 0, this.ctx.currentTime, 0.05);
  }

  suspend() { this.ctx?.suspend(); }
  resume() { this.ctx?.resume(); }
}
