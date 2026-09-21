import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { useApp, flight } from '../state/store';
import { controls } from '../systems/constants';
import type { Engine } from '../systems/engine';

/** Development debug panel (toggle with ` or F9). Shows camera feed + live state. */
export function DebugPanel({ engineRef }: { engineRef: RefObject<Engine | null> }) {
  const [tick, setTick] = useState(0);
  const videoRef = useRef<HTMLVideoElement>(null);
  const engine = engineRef.current;
  const screen = useApp((s) => s.screen);

  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 150);
    return () => clearInterval(t);
  }, []);

  // mirror the hidden webcam <video> into a visible one (srcObject copy)
  useEffect(() => {
    const hidden = document.querySelector('video.cam-feed-hidden') as HTMLVideoElement | null;
    if (hidden && videoRef.current && hidden.srcObject) {
      videoRef.current.srcObject = hidden.srcObject;
      videoRef.current.play().catch(() => {});
    }
  }, [tick === 0, screen]);

  const eng = engine;
  const info = eng?.debugInfo;
  const grabbed = eng?.interactionSys?.grabbedName?.() ?? null;
  // live hand state (read off the engine's pending frames)
  const st = eng?.debugHandState() ?? null;

  return (
    <div className="debug-panel">
      <div className="debug-title">DEBUG <span className="debug-key">`</span></div>
      <video ref={videoRef} muted playsInline className="debug-cam" />
      <table className="debug-table">
        <tbody>
          <tr><td colSpan={2} className="debug-sec">HANDS</td></tr>
          <tr><td>LEFT detected</td><td className={st?.l ? 'ok' : 'off'}>{st?.l ? 'YES' : 'no'}</td></tr>
          <tr><td>LEFT conf</td><td>{st?.l ? `${Math.round(st.l.conf * 100)}%` : '—'}</td></tr>
          <tr><td>LEFT x/y/z</td><td>{st?.l ? `${st.l.p[0].toFixed(2)}, ${st.l.p[1].toFixed(2)}, ${st.l.p[2].toFixed(2)}` : '—'}</td></tr>
          <tr><td>RIGHT detected</td><td className={st?.r ? 'ok' : 'off'}>{st?.r ? 'YES' : 'no'}</td></tr>
          <tr><td>RIGHT conf</td><td>{st?.r ? `${Math.round(st.r.conf * 100)}%` : '—'}</td></tr>
          <tr><td>RIGHT x/y/z</td><td>{st?.r ? `${st.r.p[0].toFixed(2)}, ${st.r.p[1].toFixed(2)}, ${st.r.p[2].toFixed(2)}` : '—'}</td></tr>
          <tr><td>track quality</td><td>{((info?.quality ?? 0) * 100).toFixed(0)}%</td></tr>
          <tr><td>tracking latency</td><td>{st ? `${st.latency.toFixed(0)} ms` : '—'}</td></tr>
          <tr><td colSpan={2} className="debug-sec">INTERACTION</td></tr>
          <tr><td>grabbed</td><td>{grabbed ?? '—'}</td></tr>
          <tr><td colSpan={2} className="debug-sec">CONTROLS</td></tr>
          <tr><td>stick x / y</td><td>{controls.stickX.toFixed(2)} / {controls.stickY.toFixed(2)}</td></tr>
          <tr><td>throttle</td><td>{Math.round(controls.throttle * 100)}%</td></tr>
          <tr><td>engine</td><td>{controls.engineOn ? 'ON' : 'off'}</td></tr>
          <tr><td colSpan={2} className="debug-sec">PERFORMANCE</td></tr>
          <tr><td>render fps</td><td>{info?.fps ?? '—'}</td></tr>
          <tr><td>hand fps</td><td>{info?.handFps ?? '—'}</td></tr>
          <tr><td>ias</td><td>{Math.round(flight.speed)} kt</td></tr>
          <tr><td>alt</td><td>{Math.round(flight.altitude)} ft</td></tr>
          <tr><td>vs</td><td>{flight.vspeed.toFixed(1)} m/s</td></tr>
          <tr><td>g</td><td>{flight.gForce.toFixed(2)}</td></tr>
          <tr><td>stall</td><td>{flight.stalled ? 'YES' : 'no'}</td></tr>
        </tbody>
      </table>
    </div>
  );
}
