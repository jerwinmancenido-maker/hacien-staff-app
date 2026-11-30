"use client";

import { useEffect, useRef } from "react";

/**
 * Phase 1b B18: after a failed submit, scroll to the first wrong field,
 * focus it and give it a soft highlight pulse. No shake. Mount inside the
 * form with watch={state} — it reacts when a new result arrives carrying
 * field errors. Reduced motion scrolls instantly.
 */
export function FirstErrorFocus({ watch }: { watch: unknown }) {
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const st = watch as { fieldErrors?: Record<string, string> } | null;
    if (!st?.fieldErrors || Object.keys(st.fieldErrors).length === 0) return;
    const root = ref.current?.closest("form") ?? document;
    const field = root.querySelector<HTMLElement>(
      ".field.has-error input, .field.has-error select, .field.has-error textarea, .has-error input, .has-error select, .has-error textarea",
    );
    if (!field) return;
    const reduced =
      document.documentElement.dataset.motion === "reduce" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    field.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
    field.focus({ preventScroll: true });
    const wrap = field.closest(".field");
    if (wrap) {
      wrap.classList.add("field-flash");
      window.setTimeout(() => wrap.classList.remove("field-flash"), 1300);
    }
  }, [watch]);

  return <span ref={ref} hidden />;
}
