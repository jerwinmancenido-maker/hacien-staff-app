"use client";

/**
 * The three Phase 2 sounds, synthesized with Web Audio (no files, no
 * package), at the plan's locked R3 specs:
 *  A won chime — sine E5 → A5, ~320ms, gain 0.25
 *  B save pop — triangle 620 → 310 Hz, 90ms, gain 0.25
 *  C soft alert — sine E4 → C4, 220ms, gain 0.20
 */
let sharedCtx: AudioContext | null = null;

function ctx(): AudioContext | null {
  const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return null;
  if (!sharedCtx) sharedCtx = new AC();
  if (sharedCtx.state === "suspended") void sharedCtx.resume();
  return sharedCtx;
}

function tone(
  ac: AudioContext,
  type: OscillatorType,
  from: number,
  to: number,
  startAt: number,
  durMs: number,
  gainPeak: number,
) {
  const osc = ac.createOscillator();
  const gain = ac.createGain();
  const t0 = ac.currentTime + startAt;
  const t1 = t0 + durMs / 1000;
  osc.type = type;
  osc.frequency.setValueAtTime(from, t0);
  if (to !== from) osc.frequency.exponentialRampToValueAtTime(to, t1);
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(gainPeak, t0 + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, t1);
  osc.connect(gain).connect(ac.destination);
  osc.start(t0);
  osc.stop(t1 + 0.05);
}

export function SoundPreview() {
  const playA = () => {
    const ac = ctx();
    if (!ac) return;
    tone(ac, "sine", 659.25, 659.25, 0, 160, 0.25);
    tone(ac, "sine", 880, 880, 0.16, 160, 0.25);
  };
  const playB = () => {
    const ac = ctx();
    if (!ac) return;
    tone(ac, "triangle", 620, 310, 0, 90, 0.25);
  };
  const playC = () => {
    const ac = ctx();
    if (!ac) return;
    tone(ac, "sine", 329.63, 261.63, 0, 220, 0.2);
  };
  return (
    <div className="card" style={{ maxWidth: 520 }}>
      <h2>Sound preview (local only)</h2>
      <p className="faint">The three Phase 2 sounds, generated in the browser. Judge the feel — Phase 2 ships the switch.</p>
      <div className="buttons">
        <button type="button" className="btn btn-secondary" onClick={playA}>A — Won chime</button>
        <button type="button" className="btn btn-secondary" onClick={playB}>B — Save pop</button>
        <button type="button" className="btn btn-secondary" onClick={playC}>C — Soft alert</button>
      </div>
    </div>
  );
}
