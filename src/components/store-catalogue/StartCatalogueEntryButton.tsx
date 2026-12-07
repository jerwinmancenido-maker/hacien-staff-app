"use client";

// The Start button for a catalogue entry (review round 1): a pending /
// disabled state while the Start action runs, so a double click cannot
// fire two Starts (the service also lands a racing duplicate on the
// existing record — defence in depth).

import { useFormStatus } from "react-dom";

export function StartCatalogueEntryButton({ className = "btn" }: { className?: string }) {
  const { pending } = useFormStatus();
  return (
    <button className={className} type="submit" disabled={pending}>
      {pending ? "Starting…" : "Start catalogue entry"}
    </button>
  );
}
