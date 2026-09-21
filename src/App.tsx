import { useEffect, useRef, useState } from 'react';
import { useApp } from './state/store';
import { Engine } from './systems/engine';
import { TitleScreen } from './components/TitleScreen';
import { CalibrateScreen } from './components/CalibrateScreen';
import { EjectScreen } from './components/EjectScreen';
import { DebugPanel } from './components/DebugPanel';
import { CockpitHud } from './components/CockpitHud';
import { installSelfTest } from './systems/selfTest';

export default function App() {
  const screen = useApp((s) => s.screen);
  const debug = useApp((s) => s.debug);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const engineRef = useRef<Engine | null>(null);
  const [ready, setReady] = useState(false);
  const [calibrated, setCalibrated] = useState(false);

  // start engine once we enter cockpit
  useEffect(() => {
    if (screen !== 'cockpit' || !canvasRef.current || !videoRef.current || engineRef.current) return;
    const eng = new Engine();
    engineRef.current = eng;
    eng.init(videoRef.current, canvasRef.current).then(() => setReady(true));
    installSelfTest(engineRef);   // window.__vfcSelfTest() — automated interaction battery
    return () => { /* keep engine for screen flashes (ejected) */ };
  }, [screen]);

  // global debug toggle (keyboard is dev-only convenience)
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === '`' || e.key === 'F9') useApp.getState().toggleDebug();
    };
    addEventListener('keydown', h);
    return () => removeEventListener('keydown', h);
  }, []);

  // hand LEFT/RIGHT labels + landmark skeleton follow the debug toggle
  useEffect(() => {
    const eng = engineRef.current;
    if (eng?.handRigs) {
      eng.handRigs[0].setLabelVisible(debug);
      eng.handRigs[1].setLabelVisible(debug);
      eng.handRigs[0].setLandmarksVisible(debug);
      eng.handRigs[1].setLandmarksVisible(debug);
    }
  }, [debug, ready]);

  return (
    <div className="app-root">
      {/* always-mounted media elements: the webcam stream must survive screen changes */}
      <video ref={videoRef} playsInline muted className="cam-feed-hidden" />
      <canvas ref={canvasRef} className={screen === 'cockpit' || screen === 'ejected' ? 'scene-canvas' : 'scene-canvas hidden'} />

      {screen === 'title' && <TitleScreen />}
      {screen === 'calibrate' && (
        <CalibrateScreen
          videoRef={videoRef}
          engineReady={ready}
          onDone={() => { setCalibrated(true); useApp.getState().setScreen('cockpit'); }}
        />
      )}

      {screen === 'cockpit' && (
        <>
          {!ready && <LoadingOverlay />}
          <CockpitHud engineRef={engineRef} />
          {debug && <DebugPanel engineRef={engineRef} />}
        </>
      )}
      {screen === 'ejected' && <EjectScreen />}

      {/* corner exit from calibration */}
      {screen === 'calibrate' && calibrated && null}
      {void canvasRef}
    </div>
  );
}

function LoadingOverlay() {
  return (
    <div className="overlay">
      <div className="loading-box">
        <div className="loading-title">SPOOLING SYSTEMS</div>
        <div className="loading-bar"><div className="loading-fill" /></div>
        <div className="loading-sub">loading cockpit · starting hand tracking</div>
      </div>
    </div>
  );
}
