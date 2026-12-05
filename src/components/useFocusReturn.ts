"use client";

import { useEffect, useLayoutEffect, useRef } from "react";

/**
 * Focus return on dialog/panel close (Step 5 finding 1648).
 *
 * Before this hook, every shared overlay — the docs Modal, ConfirmDialog,
 * the Finder palette and the notifications panel — closed without giving
 * focus back: Escape (or a backdrop click, or the close button) dropped
 * focus to <body>, and a keyboard user had to tab in from the top of the
 * page to get back to where they were.
 *
 * The shared close path now records the element that had focus when the
 * overlay opened (the trigger) and returns focus to it when the overlay
 * closes, on EVERY close path — the restore lives in the shared
 * components' lifecycle, not in any one close handler, so Escape,
 * backdrop click, explicit close buttons and programmatic closes all
 * behave the same. There are no per-path exceptions.
 *
 * Edges, handled honestly:
 * - The trigger is captured in a layout effect at open. Layout effects
 *   run before every passive effect, and every focus move INTO a dialog
 *   in this codebase happens in a passive effect or a timer (VoidDialog
 *   focuses its textarea from useEffect; the Add* dialogs focus after a
 *   40ms timeout; ConfirmDialog and the Finder focus from useEffect) —
 *   so at capture time document.activeElement is still the trigger, not
 *   the dialog's own first field.
 * - If nothing meaningful had focus at open time (the active element is
 *   <body> or null — e.g. the Finder opened by hotkey from a surface
 *   with no focus), there is nothing to return to: close leaves focus
 *   where the browser puts it. That is the graceful fallback.
 * - If the trigger has been removed from the DOM by close time (the row
 *   that opened the dialog was deleted or the list re-rendered without
 *   it), restoreFocusTo does nothing — no throw, no focus theft — and
 *   focus again falls back to the browser default.
 * - Nested overlays unwind in stack order: the inner overlay captures
 *   whatever had focus inside the outer one and restores to it; the
 *   outer overlay's own trigger is restored when the outer closes.
 */

type FocusableLike = {
  focus: (options?: { preventScroll?: boolean }) => void;
  isConnected?: boolean;
};

/**
 * The element to return focus to: the active element at open time,
 * unless it is the body itself (or nothing), in which case there is no
 * trigger. Structural parameters keep this testable without a DOM.
 */
export function pickFocusTrigger(
  activeElement: FocusableLike | null | undefined,
  body: FocusableLike | null | undefined,
): FocusableLike | null {
  if (!activeElement || activeElement === body) return null;
  return activeElement;
}

/**
 * Give focus back to a captured trigger. Returns true when focus was
 * restored; false (the graceful fallback) when there is no trigger or
 * the trigger is no longer in the document.
 */
export function restoreFocusTo(trigger: FocusableLike | null | undefined): boolean {
  if (!trigger) return false;
  if (trigger.isConnected === false) return false;
  try {
    trigger.focus({ preventScroll: true });
  } catch {
    return false;
  }
  return true;
}

function currentTrigger(): FocusableLike | null {
  if (typeof document === "undefined") return null;
  return pickFocusTrigger(
    document.activeElement as FocusableLike | null,
    document.body as FocusableLike | null,
  );
}

// Layout effects do not run on the server; the overlays still
// server-render (render tests, first paint), so fall back to a passive
// effect there — it never fires during static rendering anyway.
const useCaptureEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

/**
 * Record the trigger while `active` and restore focus to it when the
 * overlay closes — whether it closes by `active` turning false or by
 * unmounting (the docs Modal is rendered only while open, so unmount IS
 * its close). Call it once in the shared overlay component; every
 * consumer of that component inherits the behaviour.
 */
export function useFocusReturn(active: boolean): void {
  // undefined = nothing captured for the current open; null = captured,
  // and there was no trigger (fallback applies).
  const triggerRef = useRef<FocusableLike | null | undefined>(undefined);
  const wasActiveRef = useRef(false);

  // Capture at open, in a layout effect — see the header for why this
  // still beats every focus move into the dialog itself.
  useCaptureEffect(() => {
    if (active && !wasActiveRef.current) {
      triggerRef.current = currentTrigger();
    }
    wasActiveRef.current = active;
  }, [active]);

  // Close by state change (ConfirmDialog open=false, the bell and the
  // palette closing in place): restore as soon as `active` drops.
  useEffect(() => {
    if (active) return;
    if (triggerRef.current !== undefined) {
      restoreFocusTo(triggerRef.current);
      triggerRef.current = undefined;
    }
  }, [active]);

  // Close by unmount (the docs Modal and every dialog built on it):
  // the cleanup is the close path.
  useEffect(
    () => () => {
      if (triggerRef.current !== undefined) {
        restoreFocusTo(triggerRef.current);
        triggerRef.current = undefined;
      }
    },
    [],
  );
}
