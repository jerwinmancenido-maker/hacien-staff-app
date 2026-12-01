"use client";

import { useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { guardedGet, guardedSet, sessionStorageOrNull } from "@/lib/guarded-storage";
import { parseScrollY, scrollStorageKey } from "@/lib/scroll-memory";

/**
 * P2-G #46: list scroll memory. While a list page is shown, its scroll
 * position is kept in sessionStorage under the EXACT path + query; when
 * the same URL is mounted again in the same tab session, the position
 * is restored once. A different query (a changed filter) is a different
 * key, so filtered views always start at the top. Storage rides the
 * shared guarded pattern — blocked storage just means no memory.
 * Mounted on the main list pages only (see docs/p2g-list-search-census.md).
 */

export function ListScrollRestore() {
  const path = usePathname();
  const searchParams = useSearchParams();

  useEffect(() => {
    if (!path) return;
    const key = scrollStorageKey(path, searchParams.toString());
    const storage = sessionStorageOrNull();

    const saved = parseScrollY(guardedGet(storage, key));
    let raf = 0;
    if (saved !== null && saved > 0) {
      // Restore after first paint; content above the fold is server
      // rendered, so one frame is enough for the height to exist.
      raf = requestAnimationFrame(() => window.scrollTo(0, saved));
    }

    let ticking = false;
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        ticking = false;
        guardedSet(storage, key, String(Math.floor(window.scrollY)));
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [path, searchParams]);

  return null;
}
