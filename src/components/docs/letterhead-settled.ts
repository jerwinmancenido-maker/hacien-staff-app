// PR-A settled-mark store for the print letterhead.
//
// The letterhead (CompanyLetterhead) and the Print button share no common
// client ancestor on every print surface (they are siblings under
// PrintShell, or separate elements of server pages — the packing-list
// attachment page and the five book/tax print pages), so the "the displayed
// letterhead image has finished loading (or failed open)" mark travels
// through this tiny module-level store: LetterheadLogo sets it, PrintButton
// reads it via useSyncExternalStore. Initial state is UNSETTLED — Print
// starts disabled on every print surface — and the leaf resets the store to
// unsettled on mount, before its own mount check, so the mark is scoped to
// the currently mounted letterhead and never carried across a route change
// (soft navigation between print pages must not inherit page A's settle).

type Listener = () => void;

let settled = false;
const listeners = new Set<Listener>();

function emit() {
  for (const listener of listeners) listener();
}

export function subscribeLetterheadSettled(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getLetterheadSettled(): boolean {
  return settled;
}

/** Server snapshot: no letterhead has loaded during SSR, so Print renders disabled. */
export function getLetterheadSettledServer(): boolean {
  return false;
}

export function setLetterheadSettled(): void {
  if (settled) return;
  settled = true;
  emit();
}

export function resetLetterheadSettled(): void {
  if (!settled) return;
  settled = false;
  emit();
}

/**
 * The mount-check discriminator (PR-A spec, exact): given the rendered
 * image's state at mount, conclude exactly one outcome.
 * - not complete → "wait" (unsettled; the load/error events will decide)
 * - complete and loaded (uploaded logo decoded: naturalWidth > 0) → "settle"
 * - complete but broken while showing the UPLOADED logo → "swap" (run the
 *   brand fallback; never settle directly — a fast 404 can complete before
 *   hydration attaches onError)
 * - complete while showing the BRAND logo → "settle" with NO naturalWidth
 *   condition: the brand asset is a viewBox-only SVG with no intrinsic size
 *   and can report naturalWidth === 0 while fully loaded.
 */
export type LetterheadMountAction = "wait" | "settle" | "swap";

export function letterheadMountAction(img: {
  complete: boolean;
  naturalWidth: number;
  showingBrand: boolean;
}): LetterheadMountAction {
  if (!img.complete) return "wait";
  if (img.showingBrand) return "settle";
  return img.naturalWidth > 0 ? "settle" : "swap";
}

/**
 * The error-path discriminator, shared by the mount check and the error
 * event: an error on the uploaded logo swaps to the brand logo; an error on
 * the brand logo itself settles (fail-open — Print re-enables rather than
 * staying disabled forever; there is no second swap).
 */
export type LetterheadErrorAction = "swap" | "settle";

export function letterheadErrorAction(showingBrand: boolean): LetterheadErrorAction {
  return showingBrand ? "settle" : "swap";
}
