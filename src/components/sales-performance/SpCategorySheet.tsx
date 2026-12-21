"use client";

// P6 — sales-performance mobile category filter sheet (Slice 1, plan §5 +
// §4.2: "the sales-performance mobile filter sheet is Slice 1").
//
// At mobile widths the category filter (the FilterBar .sp-cat-select
// control) is hosted in this bottom sheet instead of the desktop details
// menu. The sheet is built under the ERP's existing ModalPortal discipline
// — the same single overlay system as ConfirmDialog and the Finder — never
// a second overlay system.
//
// Motion (MASTER §15): entry rises from the bottom edge the sheet is
// anchored to, at the --motion-base token duration (rules 10-12); no
// spring or bounce anywhere (rule 13); while dragging, the sheet follows
// the pointer exactly with no transition (rule 14); dismissal runs a
// slide-down exit at 80% of the entrance duration (rule 15) — close()
// keeps the sheet mounted in its exiting state for exactly that long
// (see EXIT handling below) before unmounting; a drag-past-threshold
// dismissal exits from the dragged position. Under
// prefers-reduced-motion the exit is skipped and the sheet unmounts at
// once (final state, no movement), matching the .sp-sheet rules in
// globals.css.
//
// Focus: like ConfirmDialog and FinderPalette, the sheet returns focus
// to its trigger on close (every dismissal path, option clicks included)
// and does NOT trap focus — neither of those existing dialogs traps
// focus, and this slice does not invent a new trap pattern.
//
// Progressive enhancement (fix round 2): the trigger renders only after
// this component has mounted on the client, and mounting adds the
// `sp-sheet-ready` marker class to <html>. The globals.css rule that
// hides the desktop .sp-cat-select details menu at <=768px is gated on
// that marker, so with JavaScript disabled the native <details> filter
// stays visible and usable and no dead sheet trigger is ever presented.
//
// Every option is a real link to the same URL the desktop menu uses, so
// the filter works identically from the sheet; the current selection is
// announced in a role="status" live region.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { ModalPortal } from "@/components/ModalPortal";

// Mounted flag without an effect (the ModalPortal idiom): false for the
// server snapshot, true on the client — so the trigger renders exactly
// when the component has hydrated, never in server markup.
const subscribe = () => () => undefined;
const getClientSnapshot = () => true;
const getServerSnapshot = () => false;

export type SpCategorySheetOption = {
  value: string;
  label: string;
  href: string;
  selected: boolean;
};

const DISMISS_THRESHOLD_PX = 90;
const HYDRATION_MARKER = "sp-sheet-ready";

// A CSS time token ("180ms", ".18s", "0.18s") to milliseconds. The live
// computed value of --motion-base in this app is ".18s" (a later layer
// restates the token in seconds), so a bare parseFloat would read 0.18
// and collapse the exit timer to ~0ms — the unit MUST be honoured.
export function motionTokenToMs(raw: string): number {
  const m = raw.trim().match(/^([\d.]+)\s*(ms|s)$/);
  if (!m) return Number.NaN;
  const v = Number.parseFloat(m[1]!);
  if (!Number.isFinite(v)) return Number.NaN;
  return m[2] === "s" ? v * 1000 : v;
}

// Exit duration (rule 15): 80% of the --motion-base entrance token.
// Read from the live token so the unmount timer matches the CSS exit
// transition exactly; falls back to 80% of the token's current 180ms.
function exitDurationMs(): number {
  if (typeof window === "undefined") return 144;
  const raw = window.getComputedStyle(document.documentElement).getPropertyValue("--motion-base");
  const base = motionTokenToMs(raw);
  if (!Number.isFinite(base) || base <= 0) return 144;
  return Math.round(base * 0.8);
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function SpCategorySheet({
  options,
  selectedLabel,
}: {
  options: SpCategorySheetOption[];
  selectedLabel: string;
}) {
  const hydrated = useSyncExternalStore(subscribe, getClientSnapshot, getServerSnapshot);
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const dragStartY = useRef<number | null>(null);
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Hydration marker: the sheet trigger exists, and the desktop details
  // menu may be hidden at mobile widths, only once this component has
  // actually mounted on the client.
  useEffect(() => {
    document.documentElement.classList.add(HYDRATION_MARKER);
    return () => {
      document.documentElement.classList.remove(HYDRATION_MARKER);
      if (exitTimerRef.current !== null) clearTimeout(exitTimerRef.current);
    };
  }, []);

  const finishClose = useCallback(() => {
    exitTimerRef.current = null;
    setOpen(false);
    setClosing(false);
    setDragY(0);
    setDragging(false);
    dragStartY.current = null;
    triggerRef.current?.focus({ preventScroll: true });
  }, []);

  // The single dismissal path — backdrop, Escape, Close button,
  // drag-past-threshold and option clicks ALL route through here, so
  // every path runs the rule-15 exit and returns focus to the trigger.
  const close = useCallback(() => {
    if (closing) return;
    if (prefersReducedMotion()) {
      finishClose();
      return;
    }
    setClosing(true);
    setDragging(false);
    dragStartY.current = null;
    exitTimerRef.current = setTimeout(finishClose, exitDurationMs());
  }, [closing, finishClose]);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, close ]);

  const onHandlePointerDown = (e: React.PointerEvent) => {
    if (closing) return;
    dragStartY.current = e.clientY;
    setDragging(true);
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };
  const onHandlePointerMove = (e: React.PointerEvent) => {
    if (dragStartY.current === null) return;
    // Drag follows the pointer exactly — no tweening while held (rule 14).
    setDragY(Math.max(0, e.clientY - dragStartY.current));
  };
  const endDrag = () => {
    if (dragStartY.current === null) return;
    const past = dragY > DISMISS_THRESHOLD_PX;
    dragStartY.current = null;
    setDragging(false);
    if (past) close();
    else setDragY(0);
  };

  return (
    <>
      {hydrated ? (
        <button
          ref={triggerRef}
          type="button"
          className="sp-chip sp-cat-sheet-trigger"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={`Category filter: ${selectedLabel}`}
          onClick={() => setOpen(true)}
        >
          {selectedLabel} <span aria-hidden="true">▾</span>
        </button>
      ) : null}
      {open ? (
        <ModalPortal>
          <div className="sp-sheet-backdrop" onClick={close}>
            <div
              className={`sp-sheet${closing ? " is-exiting" : dragging ? " is-dragging" : " is-settling"}`}
              role="dialog"
              aria-modal="true"
              aria-label="Category filter"
              style={
                closing
                  ? { transform: "translateY(100%)" }
                  : dragY > 0
                    ? { transform: `translateY(${dragY}px)` }
                    : undefined
              }
              onClick={(e) => e.stopPropagation()}
            >
              <div
                className="sp-sheet-handle"
                aria-hidden="true"
                onPointerDown={onHandlePointerDown}
                onPointerMove={onHandlePointerMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
              >
                <i />
              </div>
              <div className="sp-sheet-head">
                <h2>Category</h2>
                <button ref={closeRef} type="button" className="sp-sheet-close" onClick={close}>
                  Close
                </button>
              </div>
              <p className="sp-sr" role="status">
                Category filter: {selectedLabel} selected
              </p>
              <nav className="sp-sheet-list" aria-label="Category options">
                {options.map((opt) => (
                  <Link key={opt.value} href={opt.href} aria-current={opt.selected ? "true" : undefined} onClick={close}>
                    {opt.label}
                  </Link>
                ))}
              </nav>
            </div>
          </div>
        </ModalPortal>
      ) : null}
    </>
  );
}
