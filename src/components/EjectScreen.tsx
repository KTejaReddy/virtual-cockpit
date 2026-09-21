import { useEffect, useState } from 'react';
import { flight } from '../state/store';

/** Full-screen ejection feedback; engine keeps animating the tumble underneath. */
export function EjectScreen() {
  const [phase, setPhase] = useState(0);

  useEffect(() => {
    const t1 = setTimeout(() => setPhase(1), 900);
    const t2 = setTimeout(() => setPhase(2), 2600);
    const t3 = setTimeout(() => setPhase(3), 4400);
    return () => { clearTimeout(t1); clearTimeout(t2); clearTimeout(t3); };
  }, []);

  const reset = () => {
    flight.ejecting = false;
    location.reload();
  };

  // auto-return: engine flips screen back to 'cockpit' after reset; also allow manual
  useEffect(() => {
    const t = setTimeout(reset, 6500);
    return () => clearTimeout(t);
  }, []);

  return (
    <div className={`overlay eject-overlay phase-${phase}`}>
      <div className="eject-text">
        {phase === 0 && 'EJECTION — CANOPY JETTISON'}
        {phase === 1 && 'SEAT CATAPULT — RAIL EXIT'}
        {phase === 2 && 'DROGUE DEPLOYED'}
        {phase >= 3 && 'PARACHUTE FULL — DESCENDING'}
      </div>
      <button className="btn-primary" onClick={reset}>FLY AGAIN</button>
    </div>
  );
}
