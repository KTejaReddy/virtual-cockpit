import { useApp } from '../state/store';

export function TitleScreen() {
  const setScreen = useApp((s) => s.setScreen);

  const enableCamera = async () => {
    // probe permission early so the permission screen is honest
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: true });
      s.getTracks().forEach((t) => t.stop());
      setScreen('calibrate');
    } catch {
      setScreen('calibrate');   // calibrate screen shows retry guidance
    }
  };

  return (
    <div className="overlay title-overlay">
      <div className="title-card">
        <div className="title-roundel">F-16 VIRTUAL</div>
        <h1 className="title-main">VIRTUAL FIGHTER COCKPIT</h1>
        <div className="title-sub">Reach. Grab. Fly.</div>
        <div className="title-steps">
          <div className="step"><span>1</span> Sit ~50–70 cm from your webcam</div>
          <div className="step"><span>2</span> Keep both hands visible to the camera</div>
          <div className="step"><span>3</span> Reach into the cockpit and fly with your hands</div>
        </div>
        <button className="btn-primary" onClick={enableCamera}>
          ENABLE CAMERA
        </button>
        <div className="title-foot">no keyboard required · everything is operated by hand</div>
      </div>
    </div>
  );
}
