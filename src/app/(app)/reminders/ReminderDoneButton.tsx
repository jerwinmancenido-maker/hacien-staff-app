"use client";

import { useRef, useState } from "react";
import { showToast } from "@/lib/toast";

/**
 * Phase 1b B13/B20/B22: marking a reminder Done fades its row out with a
 * pale wash for one beat before the form submits (the CSS keys off
 * .reminder-fading on the form, via tr:has()), then an 8-second Undo toast
 * offers the reverse action. Undo (on an already-done row) submits at
 * once. Under reduced motion the submit is immediate; the toast still
 * shows. Done and Undo are small secondary pills (30px, 40px tap area on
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
  const formRef = useRef<HTMLFormElement>(null);

  function fireUndoToast() {
    if (!undoAction) return;
    showToast({
      message: "Reminder done",
      actionLabel: "Undo",
      durationMs: 8000,
      onAction: () => {
        void undoAction();
      },
    });
  }

  function onClick(e: React.MouseEvent) {
    if (isDone || fading) return;
    const reduced =
      document.documentElement.dataset.motion === "reduce" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      fireUndoToast();
      return;
    }
    e.preventDefault();
    setFading(true);
    window.setTimeout(() => {
      formRef.current?.requestSubmit();
      fireUndoToast();
    }, 200);
  }

  return (
    <form ref={formRef} action={action} className={fading ? "reminder-fading" : undefined}>
      <button className="btn btn-secondary reminder-btn" type="submit" onClick={onClick}>
        {isDone ? "Undo" : "Done"}
      </button>
    </form>
  );
}
