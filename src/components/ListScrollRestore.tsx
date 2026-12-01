"use client";

import { useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { guardedGet, guardedSet, sessionStorageOrNull } from "@/lib/guarded-storage";
import {
  initialScrollRestoreStep,
  parseScrollY,
  scrollRestoreContinues,
  scrollStorageKey,
} from "@/lib/scroll-memory";

/**
 * P2-G #46: list scroll memory. While a list page is shown, its scroll
 * position is kept in sessionStorage under the EXACT path + query; when
 * the same URL is mounted again in the same tab session, the position
 * is restored. A different query (a changed filter) is a different
 * key, so filtered views always start at the top. Storage rides the
 * shared guarded pattern — blocked storage just means no memory.
 * Mounted on the main list pages only (see docs/p2g-list-search-census.md).
 * Fix round S-B: the restore is settle-aware — it re-applies the saved
 * position across frames while the page height is still growing
 * (skeleton → content) instead of a single scrollTo that lands clamped
 * against the skeleton's shorter height; and the pending scroll-save
 * frame is cancelled on unmount/navigation, so a late frame can never
 * write the NEW page's scroll position under the OLD page's key.
 */

export function ListScrollRestore() {
  const path = usePathname();
  const searchParams = useSearchParams();

  useEffect(() => {
    if (!path) return;
    const key = scrollStorageKey(path, searchParams.toString());
    const storage = sessionStorageOrNull();

    const saved = parseScrollY(guardedGet(storage, key));
    let restoreRaf = 0;
    if (saved !== null && saved > 0) {
      let step = initialScrollRestoreStep();
      const attemptRestore = () => {
        window.scrollTo(0, saved);
        const { next, keepGoing } = scrollRestoreContinues(
          step,
          window.scrollY >= saved,
          document.documentElement.scrollHeight,
        );
        step = next;
        if (keepGoing) restoreRaf = requestAnimationFrame(attemptRestore);
      };
      restoreRaf = requestAnimationFrame(attemptRestore);
    }

    let ticking = false;
    let saveRaf = 0;
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      saveRaf = requestAnimationFrame(() => {
        ticking = false;
        guardedSet(storage, key, String(Math.floor(window.scrollY)));
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (restoreRaf) cancelAnimationFrame(restoreRaf);
      if (saveRaf) cancelAnimationFrame(saveRaf);
    };
  }, [path, searchParams]);

  return null;
}
