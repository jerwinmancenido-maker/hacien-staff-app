"use client";

import { useRef, useState } from "react";
import { showToast } from "@/lib/toast";

/**
 * Phase 1b B13/B20/B22: marking a reminder Done fades its row out with a
 * pale wash for one beat (the CSS keys off .reminder-fading, via tr:has()),
 * then runs the save. The Undo toast appears only AFTER the save has
 * completed, and Undo is a no-op while any save is still in flight (fix
 * round: the first version toasted at submit time, so an Undo click raced
 * the save it was undoing). The busy lock is taken at click time, before
 * the fade timer, so extra clicks in the fade window cannot schedule a
 * second save; a successful Done keeps the wash until revalidation moves
 * the row, instead of flashing back to full opacity. Undo on an
 * already-done row runs at once. Under reduced motion the save is
 * immediate; the toast still shows. Done and Undo are small secondary
 * pills (30px, 40px tap area on phone). The actions themselves are
 * unchanged.
 */
export function ReminderDoneButton({
  action,
  undoAction,
  isDone,
}: {
  action: () => Promise<void>;
  undoAction?: () => Promise<void>;
  isDone: boolean;
}) {
  const [fading, setFading] = useState(false);
  const [pending, setPending] = useState(false);
  const busyRef = useRef(false);
  const toastedRef = useRef(false);

  async function runToastUndo() {
    if (busyRef.current || !undoAction) return;
    busyRef.current = true;
    try {
      await undoAction();
    } finally {
      busyRef.current = false;
    }
  }

  async function runPrimary(lockHeld = false) {
    if (!lockHeld) {
      if (busyRef.current) return;
      busyRef.current = true;
      setPending(true);
    }
    let saved = false;
    try {
      await action();
      saved = true;
      // Toast only now that the save has completed; its Undo is guarded
      // by the same busy flag, so it cannot race a save in flight.
      if (!isDone && undoAction && !toastedRef.current) {
        toastedRef.current = true;
        showToast({
          message: "Reminder done",
          actionLabel: "Undo",
          durationMs: 8000,
          onAction: () => {
            void runToastUndo();
          },
        });
      }
    } finally {
      busyRef.current = false;
      setPending(false);
      if (!saved || isDone) setFading(false);
    }
  }

  function onClick() {
    if (busyRef.current) return;
    if (isDone) {
      void runPrimary();
      return;
    }
    const reduced =
      document.documentElement.dataset.motion === "reduce" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      void runPrimary();
      return;
    }
    busyRef.current = true;
    setPending(true);
    setFading(true);
    window.setTimeout(() => {
      void runPrimary(true);
    }, 200);
  }

  return (
    <span className={fading ? "reminder-fading" : undefined}>
      <button
        className="btn btn-secondary reminder-btn"
        type="button"
        onClick={onClick}
        disabled={pending}
        aria-busy={pending || undefined}
      >
        {isDone ? "Undo" : "Done"}
      </button>
    </span>
  );
}
