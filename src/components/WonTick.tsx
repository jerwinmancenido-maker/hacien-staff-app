"use client";

import { useEffect, useRef } from "react";
import { playWonChime } from "@/lib/sound";

/**
 * Phase 1b B14: the won moment. ConvertDialog sets a one-shot
 * sessionStorage flag when the convert action redirects to the new sales
 * order; this component (mounted on the SO page) draws the tick once and
 * clears the flag. Display-only — it reads no order data. Under reduced
 * motion the tick shows statically for the same beat.
 * Phase 2 P2-C #35: the won chime (sound A) plays with the tick when the
 * user's sound switch is on — an addition to the visual tick, never a
 * replacement for it.
 */
export function WonTick() {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let won = false;
    try {
      won = window.sessionStorage.getItem("hacien-won-tick") === "1";
      if (won) window.sessionStorage.removeItem("hacien-won-tick");
    } catch {
      // Storage blocked: the tick is a nicety — never take the page down.
      return;
    }
    if (!won) return;
    const el = ref.current;
    if (!el) return;
    playWonChime();
    el.classList.add("won-tick-show");
    const t = window.setTimeout(() => el.classList.remove("won-tick-show"), 1100);
    return () => window.clearTimeout(t);
  }, []);

  return (
    <div ref={ref} className="won-tick" aria-hidden="true">
      <div className="won-tick-card">
        <svg width="44" height="44" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path className="won-tick-path" d="M4 12.5 L9.5 18 L20 6.5" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span>Sales order created</span>
      </div>
    </div>
  );
}
