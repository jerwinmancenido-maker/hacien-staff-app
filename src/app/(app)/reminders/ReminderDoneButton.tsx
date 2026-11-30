"use client";

import { useRef, useState } from "react";

/**
 * Phase 1b B13: marking a reminder Done fades its row out with a pale wash
 * for one beat before the form submits (the CSS keys off .reminder-fading
 * on the form, via tr:has()). Undo submits at once. Under reduced motion
 * the submit is immediate — no fade. The action itself is unchanged.
 */
export function ReminderDoneButton({
  action,
  isDone,
}: {
  action: () => Promise<void>;
  isDone: boolean;
}) {
  const [fading, setFading] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  function onClick(e: React.MouseEvent) {
    if (isDone || fading) return;
    const reduced =
      document.documentElement.dataset.motion === "reduce" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;
    e.preventDefault();
    setFading(true);
    window.setTimeout(() => formRef.current?.requestSubmit(), 200);
  }

  return (
    <form ref={formRef} action={action} className={fading ? "reminder-fading" : undefined}>
      <button className="btn-link small" type="submit" onClick={onClick}>
        {isDone ? "Undo" : "Done"}
      </button>
    </form>
  );
}
