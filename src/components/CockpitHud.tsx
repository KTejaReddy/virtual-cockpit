import { useEffect, useState } from 'react';
import type { RefObject } from 'react';
import { useApp, flight } from '../state/store';
import type { Engine } from '../systems/engine';

/** Small immersive overlays — deliberately minimal to preserve immersion. */
export function CockpitHud({ engineRef }: { engineRef: RefObject<Engine | null> }) {
  const quality = useApp((s) => s.trackQuality);
  const [hint, setHint] = useState<string | null>(null);

  useEffect(() => {
    // contextual hints during first seconds
    const timers = [
      setTimeout(() => setHint('RIGHT HAND → JOYSTICK · LEFT HAND → THROTTLE'), 1200),
      setTimeout(() => setHint('FLIP FUEL SWITCH (LEFT CONSOLE) TO START ENGINE'), 7000),
      setTimeout(() => setHint(null), 14000),
    ];
    return () => timers.forEach(clearTimeout);
  }, []);

  const dots = 5;
  const lit = Math.round(quality * dots);

  return (
    <div className="cockpit-overlay">
      <div className={`track-dots ${quality < 0.4 ? 'warn' : ''}`} title="hand tracking quality">
        {Array.from({ length: dots }, (_, i) => (
          <span key={i} className={i < lit ? 'on' : ''} />
        ))}
      </div>
      {hint && <div className="immersive-hint">{hint}</div>}
      <button
        className="btn-ghost eject-reset"
        onClick={() => {
          const e = engineRef.current;
          if (!e) return;
          flight.ejecting = false;
          location.reload();
        }}
      >
        RESET FLIGHT
      </button>
    </div>
  );
}
