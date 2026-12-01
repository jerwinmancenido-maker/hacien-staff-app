/**
 * P2-G #46: the pure half of the list scroll memory — the storage key
 * and the value parser, split out so they are unit-testable without a
 * browser. The component (components/ListScrollRestore.tsx) does the
 * window work; the values ride the shared guarded storage pattern.
 */

export const SCROLL_KEY_PREFIX = "hsa:scroll:";

/** Scroll memory is keyed on the EXACT path + query: a changed filter is a different view and starts at the top. */
export function scrollStorageKey(path: string, search: string): string {
  return search ? `${SCROLL_KEY_PREFIX}${path}?${search}` : `${SCROLL_KEY_PREFIX}${path}`;
}

/** A stored scroll value is only ever a non-negative pixel count. */
export function parseScrollY(raw: string | null): number | null {
  if (raw === null) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

/**
 * Fix round S-B: settle-aware restore stepping. While a list's
 * skeleton is on screen the page is shorter than the saved offset, so
 * a single scrollTo lands clamped at the bottom of the skeleton and
 * stays wrong when the real content replaces it. The restore keeps
 * re-applying the saved position across frames while the page height
 * is still growing, and stops when the saved offset is reached, when
 * the height has been identical for SCROLL_RESTORE_STABLE_FRAMES
 * straight attempts (the content has settled — or the page is
 * genuinely shorter than the saved offset), or when the attempt
 * budget (~1s at 60fps) runs out.
 */
export const SCROLL_RESTORE_MAX_ATTEMPTS = 60;
export const SCROLL_RESTORE_STABLE_FRAMES = 3;

export type ScrollRestoreStep = {
  /** Attempts made so far. */
  attempt: number;
  /** Page height seen on the previous attempt (-1 before the first). */
  lastHeight: number;
  /** Consecutive attempts that saw the same height as the one before. */
  sameHeight: number;
};

export function initialScrollRestoreStep(): ScrollRestoreStep {
  return { attempt: 0, lastHeight: -1, sameHeight: 0 };
}

/**
 * Advance one restore attempt. `reached` says the scroll landed on the
 * saved offset; `height` is the page height now. Returns the next step
 * state and whether another attempt should follow.
 */
export function scrollRestoreContinues(
  step: ScrollRestoreStep,
  reached: boolean,
  height: number,
): { next: ScrollRestoreStep; keepGoing: boolean } {
  const sameHeight = height === step.lastHeight ? step.sameHeight + 1 : 0;
  const next: ScrollRestoreStep = { attempt: step.attempt + 1, lastHeight: height, sameHeight };
  const keepGoing =
    !reached && sameHeight < SCROLL_RESTORE_STABLE_FRAMES && next.attempt < SCROLL_RESTORE_MAX_ATTEMPTS;
  return { next, keepGoing };
}
