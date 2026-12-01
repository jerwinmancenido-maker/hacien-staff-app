"use client";

import { useEffect, useRef, useState } from "react";
import { showToast } from "@/lib/toast";

/**
 * Phase 1b B13/B20/B22: marking a reminder Done fades its row out with a
 * pale wash for one beat (the CSS keys off .reminder-fading, via tr:has()),
 * then runs the save. The Undo toast appears only AFTER the save has
 * completed, and Undo is blocked while a save is in flight (fix round:
 * the first version toasted at submit time, so an Undo click raced the
 * save it was undoing). The busy lock is taken at click time, before the
 * fade timer, so extra clicks in the fade window cannot schedule a
 * second save. After a successful Done the wash and the lock are held
 * briefly while revalidation moves the row to the Done list — clearing
 * them the instant the save resolves flashes the row back to full
 * opacity first — and a toast Undo inside that hold cancels it, runs,
 * and clears the wash itself. Undo on an already-done row runs at once.
 * Under reduced motion the save is immediate; the toast still shows.
 * Done and Undo are small secondary pills (30px, 40px tap area on
 * phone). The actions themselves are unchanged.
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
  const savingRef = useRef(false);
  const toastedRef = useRef(false);
  const holdTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (holdTimer.current) window.clearTimeout(holdTimer.current);
    },
    [],
  );

  async function runToastUndo() {
    if (!undoAction) return;
    // Blocked while a save is in flight; allowed during the post-save
    // hold, which it cancels.
    if (savingRef.current) return;
    if (holdTimer.current) {
      window.clearTimeout(holdTimer.current);
      holdTimer.current = null;
    }
    busyRef.current = true;
    try {
      await undoAction();
    } catch {
      showToast({ message: "Could not undo. The reminder is unchanged — try again.", kind: "error" });
    } finally {
      busyRef.current = false;
      setPending(false);
      setFading(false);
      toastedRef.current = false;
    }
  }

  async function runPrimary(lockHeld = false) {
    if (!lockHeld) {
      if (busyRef.current) return;
      busyRef.current = true;
      setPending(true);
    }
    savingRef.current = true;
    let saved = false;
    try {
      await action();
      saved = true;
      // Toast only now that the save has completed; its Undo is guarded
      // by savingRef, so it cannot race a save in flight.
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
    } catch {
      showToast({ message: "Could not save. The reminder is unchanged — try again.", kind: "error" });
    } finally {
      savingRef.current = false;
      if (saved && !isDone) {
        // Hold the wash and the lock while revalidation moves the row;
        // the toast Undo can cancel the hold (see runToastUndo).
        holdTimer.current = window.setTimeout(() => {
          holdTimer.current = null;
          busyRef.current = false;
          setPending(false);
          setFading(false);
        }, 700);
      } else {
        busyRef.current = false;
        setPending(false);
        setFading(false);
      }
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
