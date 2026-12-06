"use client";

import { useEffect, useLayoutEffect, useRef } from "react";

// Release 22 B1 (finding 1668 + the 1654 residual band) — ONE
// width-independent mechanism shared by every dropdown menu in the app
// (RowMenu, MoreMenu, ActionsMenu): when a menu opens, measure its box
// and shift it horizontally so the whole box sits inside the viewport
// with an 8px margin, at EVERY width. This replaces breakpoint-scoped
// clamping: the old CSS anchored menus with `right: 0`, so a trigger
// near the left edge (card rows at phone width, the stacked record
// header in the 641–768 band) pushed the menu off-screen left
// (measured x −80 → 42 on Customers at 390px; left = −85 for the
// record Actions menu at 700px). Re-measures on window resize and on
// scroll (capture phase, so scrolls of ancestor containers such as
// .table-wrap are seen) while the menu stays open. Desktop placement
// is unchanged wherever the menu already fits: the shift is 0.
const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

export function useViewportClamp<T extends HTMLElement>(open: boolean) {
  const ref = useRef<T | null>(null);

  useIsomorphicLayoutEffect(() => {
    if (!open) return;
    const el = ref.current;
    if (!el) return;
    const apply = () => {
      el.style.transform = "";
      const rect = el.getBoundingClientRect();
      const vw = window.innerWidth;
      let dx = 0;
      if (rect.left < 8) dx = 8 - rect.left;
      else if (rect.right > vw - 8) dx = vw - 8 - rect.right;
      if (dx !== 0) el.style.transform = `translateX(${dx}px)`;
    };
    apply();
    window.addEventListener("resize", apply);
    window.addEventListener("scroll", apply, true);
    return () => {
      window.removeEventListener("resize", apply);
      window.removeEventListener("scroll", apply, true);
    };
  }, [open ]);

  return ref;
}
