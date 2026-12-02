import { soundEnabled } from "@/lib/sound";

/**
 * Phase 3 P3-G (#57): a tiny vibration on save and on error, Android
 * only (navigator.vibrate). The buzz follows the Phase 2 sound switch:
 * it reads the SAME per-user preference through the sound kit's own
 * read (guarded storage, session fallback, current user) — there is no
 * second switch and no second storage key. Switch off (the default) =
 * no buzz, exactly like no sound.
 *
 * A buzz is always an addition to the on-screen signal that already
 * exists (the save toast, the visible error) — never the only signal,
 * the same rule the sound kit follows. Where the platform has no
 * vibrate (iOS, desktop) this is a silent no-op, and a throwing or
 * refusing vibrate is swallowed: feedback garnish must never break a
 * save.
 */

export type BuzzName = "save" | "error";

/**
 * The patterns, as data so tests can pin them exactly. Tiny on purpose
 * — tens of milliseconds; this is a business app, not a game. Save is
 * one short pulse; error is two short pulses with a gap, distinct from
 * save by feel alone.
 */
export const VIBRATE_PATTERNS: Record<BuzzName, number | number[]> = {
  save: 30,
  error: [35, 60, 35],
};

export type BuzzDeps = {
  /** Defaults to the signed-in user's sound-switch preference. */
  enabled?: boolean;
  /** Defaults to the browser's navigator.vibrate (null where unsupported). */
  vibrate?: ((pattern: number | number[]) => boolean) | null;
};

function browserVibrate(): ((pattern: number | number[]) => boolean) | null {
  try {
    if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") return null;
    return (pattern) => navigator.vibrate(pattern);
  } catch {
    return null;
  }
}

/**
 * Buzz once. Returns false — and calls nothing — while the switch is
 * off, where the platform has no vibrate, or when the platform refuses
 * the pattern (e.g. the page is not in front).
 */
export function buzz(name: BuzzName, deps: BuzzDeps = {}): boolean {
  const enabled = deps.enabled ?? soundEnabled();
  if (!enabled) return false;
  const vibrate = deps.vibrate !== undefined ? deps.vibrate : browserVibrate();
  if (!vibrate) return false;
  try {
    return !!vibrate(VIBRATE_PATTERNS[name]);
  } catch {
    return false;
  }
}

export function buzzSave(): boolean {
  return buzz("save");
}

export function buzzError(): boolean {
  return buzz("error");
}
