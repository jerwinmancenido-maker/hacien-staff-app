"use client";

import { useEffect, useRef } from "react";
import { formatPeso } from "@/lib/format";

/**
 * Phase 1b B12: Home KPI totals count up once per browser session
 * (sessionStorage), in at most 600ms. Later visits, reduced motion and
 * screen readers all get the final value at once: the rendered text starts
 * at the final value and the effect only rewinds when a count is allowed.
 * The animation writes textContent directly — no React state, no re-renders.
 */
let claimWindowOpen = false;

export function CountUpPeso({ amount }: { amount: number }) {
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const reduced =
      document.documentElement.dataset.motion === "reduce" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let counted = false;
    try {
      counted = window.sessionStorage.getItem("hacien-counted") === "1";
    } catch {
      // Storage blocked: treat as counted — the final value is already
      // rendered, so simply skip the animation.
      counted = true;
    }
    if (reduced || counted) return;
    // Every KPI on the page must count together on the first visit: the
    // first counter to mount opens a short claim window instead of
    // setting the session flag at once (the first version set it in the
    // first effect, so only the first KPI ever counted). The flag is
    // written when the window closes; later mounts skip the count.
    if (!claimWindowOpen) {
      claimWindowOpen = true;
      window.setTimeout(() => {
        try {
          window.sessionStorage.setItem("hacien-counted", "1");
        } catch {
          // Storage blocked: the flag simply never persists.
        }
        claimWindowOpen = false;
      }, 100);
    }
    let raf = 0;
    const start = performance.now();
    const duration = 600;
    const tick = (t: number) => {
      const p = Math.min(1, Math.max(0, (t - start) / duration));
      const eased = 1 - Math.pow(1 - p, 3);
      // No rounding: the frames count centavos too, and the last frame
      // (p = 1) is exactly formatPeso(amount).
      el.textContent = formatPeso(amount * eased);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [amount]);

  return (
    <span aria-label={formatPeso(amount)}>
      <span aria-hidden="true" ref={ref}>
        {formatPeso(amount)}
      </span>
    </span>
  );
}
