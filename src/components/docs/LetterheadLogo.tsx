"use client";

// PR-A client leaf for the letterhead logo, rendered by CompanyLetterhead
// (the shared letterhead component, so every print surface inherits this).
// The browser's decode is the ground truth for "the uploaded logo is
// broken": on error (404, broken file, or a truncated file the header sniff
// passes but the browser cannot decode) the leaf swaps the source to the
// brand-kit letterhead logo. The leaf owns the settled mark in
// letterhead-settled.ts: it resets the store to unsettled on mount BEFORE
// its mount check (soft-navigation safety — a settled mark from a previous
// print page must never enable Print on this one), then settles once the
// displayed image has loaded; if the brand image itself errors it settles
// anyway (fail-open, no second swap).

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { BRAND_LETTERHEAD_LOGO } from "@/lib/print/company";
import {
  letterheadErrorAction,
  letterheadMountAction,
  resetLetterheadSettled,
  setLetterheadSettled,
} from "./letterhead-settled";

// Layout effect on the client (the reset + mount check must land before the
// user can act on a stale mark), plain effect during SSR.
const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

export function LetterheadLogo({
  src,
  alt,
  isBrandLogo,
}: {
  src: string;
  alt: string;
  isBrandLogo: boolean;
}) {
  const [currentSrc, setCurrentSrc] = useState(src);
  const [showingBrand, setShowingBrand] = useState(isBrandLogo);
  const imgRef = useRef<HTMLImageElement | null>(null);
  // Guards the mount check against React strict-mode double effects and
  // against re-running after the swap has already been applied.
  const mountChecked = useRef(false);

  const swapToBrand = () => {
    setShowingBrand(true);
    setCurrentSrc(BRAND_LETTERHEAD_LOGO);
  };

  useIsomorphicLayoutEffect(() => {
    // Reset FIRST: the mark belongs to the currently mounted letterhead.
    resetLetterheadSettled();
    if (mountChecked.current) return;
    mountChecked.current = true;
    const img = imgRef.current;
    if (!img) return;
    const action = letterheadMountAction({
      complete: img.complete,
      naturalWidth: img.naturalWidth,
      showingBrand: isBrandLogo,
    });
    if (action === "settle") setLetterheadSettled();
    else if (action === "swap") swapToBrand();
    // "wait": unsettled; the load/error events below decide.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    // eslint-disable-next-line @next/next/no-img-element -- print/PDF; brand kit SVG as-is
    <img
      ref={imgRef}
      className="pp-logo"
      src={currentSrc}
      alt={showingBrand ? "HACIEN" : alt}
      data-brand-logo={showingBrand ? "full" : "custom"}
      onLoad={() => setLetterheadSettled()}
      onError={() => {
        if (letterheadErrorAction(showingBrand) === "settle") setLetterheadSettled();
        else swapToBrand();
      }}
    />
  );
}
