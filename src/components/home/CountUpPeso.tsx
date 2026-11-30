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
export function CountUpPeso({ amount }: { amount: number }) {
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const reduced =
      document.documentElement.dataset.motion === "reduce" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced || window.sessionStorage.getItem("hacien-counted") === "1") return;
    window.sessionStorage.setItem("hacien-counted", "1");
    let raf = 0;
    const start = performance.now();
    const duration = 600;
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      el.textContent = formatPeso(Math.round(amount * eased));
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
