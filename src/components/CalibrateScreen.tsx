import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { useApp } from '../state/store';
import { HandTracker, type HandFrame } from '../systems/handTracking';

/**
 * Calibration: shows the live camera feed with hand overlay, waits until both
 * hands are detected, samples hand span for scale, then releases to the cockpit.
 * The video element is the SAME one the engine will use — stream persists.
 */
export function CalibrateScreen({ videoRef, engineReady, onDone }: {
  videoRef: RefObject<HTMLVideoElement | null>;
  engineReady: boolean;
  onDone: () => void;
}) {
  const [status, setStatus] = useState<'starting' | 'show-hands' | 'both-seen' | 'error'>('starting');
  const [progress, setProgress] = useState(0);
  const [errMsg, setErrMsg] = useState('');
  const [canSkip, setCanSkip] = useState(false);
  const trackerRef = useRef<HandTracker | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const seenBothFor = useRef(0);
  const lastSample = useRef(0);

  // SKIP unlocks after a moment so a stuck calibration never blocks entry
  useEffect(() => {
    const t = setTimeout(() => setCanSkip(true), 2500);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    let raf = 0;
    let disposed = false;
    const tracker = new HandTracker();
    trackerRef.current = tracker;

    const draw = (l: HandFrame | null, r: HandFrame | null) => {
      const v = videoRef.current;
      const c = canvasRef.current;
      if (!v || !c || v.readyState < 2) return;
      const ctx = c.getContext('2d')!;
      if (c.width !== v.videoWidth) { c.width = v.videoWidth; c.height = v.videoHeight; }
      // mirrored preview (selfie view)
      ctx.save();
      ctx.scale(-1, 1);
      ctx.drawImage(v, -c.width, 0);
      ctx.restore();

      const drawHand = (f: HandFrame | null, color: string) => {
        if (!f) return;
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = 3;
        // landmarks are palm-relative — re-project approximately using palm position
        // for the overlay we only draw the palm marker + grip bar (exact joints in cockpit)
        const px = (0.5 - f.palmCam.x / 1.4) * c.width;   // mirrored
        const py = (0.5 - f.palmCam.y / 1.4) * c.height;
        const r = Math.max(10, c.width * 0.028 * (0.55 / Math.max(0.2, f.palmCam.z)));
        ctx.beginPath(); ctx.arc(px, py, r, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.arc(px, py, 5, 0, Math.PI * 2); ctx.fill();
        // grip meter
        ctx.fillStyle = color;
        ctx.fillRect(px - 30, py + r + 12, 60 * f.grip, 6);
        ctx.strokeStyle = '#ffffff55';
        ctx.strokeRect(px - 30, py + r + 12, 60, 6);
      };
      drawHand(l, '#7dff9a');
      drawHand(r, '#5ec8ff');
    };

    tracker.onFrame = (l, r) => {
      if (disposed) return;
      draw(l, r);
      const both = !!l && !!r;
      setStatus((s) => (s === 'error' ? s : both ? 'both-seen' : 'show-hands'));
      if (both) {
        seenBothFor.current += 1;
        setProgress(Math.min(1, seenBothFor.current / 60));
        // sample hand scale every ~0.5 s while both hands steady
        const now = performance.now();
        if (now - lastSample.current > 500 && seenBothFor.current > 20) {
          lastSample.current = now;
          const spanL = tracker.getSpan('Left');
          const spanR = tracker.getSpan('Right');
          const REAL = 0.095;
          if (spanL > 0.02) tracker.setCalibrationFor('Left', REAL / spanL);
          if (spanR > 0.02) tracker.setCalibrationFor('Right', REAL / spanR);
        }
        if (seenBothFor.current >= 60) {
          disposed = true;
          onDone();
        }
      } else {
        seenBothFor.current = Math.max(0, seenBothFor.current - 2);
        setProgress(Math.min(1, seenBothFor.current / 60));
      }
    };

    tracker.start(videoRef.current!).catch((e) => {
      console.error(e);
      setErrMsg(String(e?.message ?? e));
      setStatus('error');
    });

    const loop = () => { if (!disposed) requestAnimationFrame(loop); };
    loop();

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      // DO NOT stop the camera: engine reuses the video element's stream? (tracker owns it)
      tracker.stop();
      tracker.dispose();
      trackerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const retry = () => {
    window.location.reload();
  };

  return (
    <div className="overlay calib-overlay">
      <div className="calib-card">
        <div className="calib-title">HAND CALIBRATION</div>
        <div className="calib-sub">Hold both hands up, palms toward the camera, ~50 cm away</div>
        <div className="calib-video-wrap">
          {/* live preview is drawn from the shared (App-level) video into the canvas */}
          <canvas ref={canvasRef} className="calib-canvas standalone" />
          <div className={`calib-badge ${status === 'both-seen' ? 'ok' : ''}`}>
            {status === 'both-seen' ? 'BOTH HANDS LOCKED' : status === 'show-hands' ? 'SHOW BOTH HANDS' : status === 'error' ? 'CAMERA ERROR' : 'STARTING CAMERA…'}
          </div>
          <div className="calib-progress"><div style={{ width: `${progress * 100}%` }} /></div>
        </div>
        {status === 'error' && (
          <>
            <div className="calib-err">{errMsg || 'Camera unavailable. Allow camera access and try again.'}</div>
            <button className="btn-primary" onClick={retry}>RETRY</button>
          </>
        )}
        <button className="btn-ghost" disabled={!canSkip && !engineReady} onClick={onDone}>
          SKIP → ENTER COCKPIT
        </button>
        <div className="calib-note">scale is measured from your hand size automatically</div>
      </div>
    </div>
  );
}
