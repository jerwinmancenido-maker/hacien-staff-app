/**
 * Phase 2 P2-C (#34–#37): the sound kit. The three sounds Phase 1b built
 * and proved on the local-only listening page, now wired for real:
 *  A won chime — sine E5 → A5, ~320ms total, gain 0.25 (≈ −12 dB)
 *  B save pop — triangle 620 → 310 Hz, 90ms, gain 0.25
 *  C soft alert — sine E4 → C4, 220ms, gain 0.20
 * Synthesized with Web Audio — no files, no package.
 *
 * The switch is per user and OFF by default. The preference follows the
 * Phase 1b B2 motion-switch pattern: guarded localStorage (storage can be
 * hard-blocked — a blocked read means "off", a blocked write just doesn't
 * persist), keyed by user id so two people sharing a browser keep their
 * own choice. No sound ever plays while the switch is off, and a sound is
 * always an addition to the existing visual signal, never a replacement.
 */

export type SoundName = "won" | "save" | "alert";

export type ToneSpec = {
  type: OscillatorType;
  fromHz: number;
  toHz: number;
  /** Seconds after the play call when this tone starts. */
  startAtSec: number;
  durMs: number;
  gain: number;
};

/** The locked R3 sound specs, as data so tests can pin them exactly. */
export const SOUND_TONES: Record<SoundName, ToneSpec[]> = {
  // A: two sequential sine notes, E5 then A5, 160ms each (~320ms total).
  won: [
    { type: "sine", fromHz: 659.25, toHz: 659.25, startAtSec: 0, durMs: 160, gain: 0.25 },
    { type: "sine", fromHz: 880, toHz: 880, startAtSec: 0.16, durMs: 160, gain: 0.25 },
  ],
  save: [{ type: "triangle", fromHz: 620, toHz: 310, startAtSec: 0, durMs: 90, gain: 0.25 }],
  alert: [{ type: "sine", fromHz: 329.63, toHz: 261.63, startAtSec: 0, durMs: 220, gain: 0.2 }],
};

export const SOUND_CHANGE_EVENT = "hacien-sound-change";

export function soundStorageKey(userId: string): string {
  return `hacien-sound-${userId}`;
}

type StorageReader = Pick<Storage, "getItem">;
type StorageWriter = Pick<Storage, "setItem">;

/** Guarded read: anything but the stored "on" — or a blocked read — is OFF. */
export function readSoundEnabled(storage: StorageReader | null, userId: string): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(soundStorageKey(userId)) === "on";
  } catch {
    return false;
  }
}

/** Guarded write: a blocked write just doesn't persist; it never throws. */
export function writeSoundEnabled(storage: StorageWriter | null, userId: string, on: boolean): void {
  if (!storage) return;
  try {
    storage.setItem(soundStorageKey(userId), on ? "on" : "off");
  } catch {
    // Not persisted; the change event still applies it for this session.
  }
}

function browserStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * The signed-in user the switch belongs to. The top-bar SoundSwitch sets
 * this on mount (it renders on every app page, ahead of page content), so
 * the play calls below can read the right user's preference. Until it is
 * set, every play call is silent — off is the safe default.
 */
let currentUserId: string | null = null;

export function setSoundUserId(userId: string | null): void {
  currentUserId = userId;
}

export function soundEnabled(): boolean {
  if (!currentUserId || typeof window === "undefined") return false;
  return readSoundEnabled(browserStorage(), currentUserId);
}

// --- The engine (moved from the Phase 1b listening page, unchanged) ---

let sharedCtx: AudioContext | null = null;

function sharedContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return null;
  if (!sharedCtx) sharedCtx = new AC();
  // Any non-running state — "suspended" before the first interaction, or
  // iOS's "interrupted" after a call/notification — gets a resume attempt.
  if (sharedCtx.state !== "running") void sharedCtx.resume();
  return sharedCtx;
}

function scheduleTone(ac: AudioContext, spec: ToneSpec) {
  const osc = ac.createOscillator();
  const gain = ac.createGain();
  const t0 = ac.currentTime + spec.startAtSec;
  const t1 = t0 + spec.durMs / 1000;
  osc.type = spec.type;
  osc.frequency.setValueAtTime(spec.fromHz, t0);
  if (spec.toHz !== spec.fromHz) osc.frequency.exponentialRampToValueAtTime(spec.toHz, t1);
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(spec.gain, t0 + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, t1);
  osc.connect(gain).connect(ac.destination);
  osc.start(t0);
  osc.stop(t1 + 0.05);
}

export type PlaySoundDeps = {
  /** Defaults to the signed-in user's stored preference. */
  enabled?: boolean;
  /** Defaults to the shared browser context (null where Web Audio is unavailable). */
  context?: AudioContext | null;
};

/**
 * Play one of the three sounds. Returns false — and schedules nothing —
 * while the switch is off or no audio context is available.
 */
export function playSound(name: SoundName, deps: PlaySoundDeps = {}): boolean {
  const enabled = deps.enabled ?? soundEnabled();
  if (!enabled) return false;
  const ac = deps.context !== undefined ? deps.context : sharedContext();
  if (!ac) return false;
  for (const spec of SOUND_TONES[name]) scheduleTone(ac, spec);
  return true;
}

export function playWonChime(): boolean {
  return playSound("won");
}

export function playSavePop(): boolean {
  return playSound("save");
}

export function playSoftAlert(): boolean {
  return playSound("alert");
}
