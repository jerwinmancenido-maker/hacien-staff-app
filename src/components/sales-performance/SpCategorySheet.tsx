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
// the pointer exactly with no transition (rule 14); dismissal settles at
// 80% of the entrance duration (rule 15); prefers-reduced-motion renders
// the final state immediately (see globals.css .sp-sheet rules).
//
// Every option is a real link to the same URL the desktop menu uses, so
// the filter works identically from the sheet; the current selection is
// announced in a role="status" live region.

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ModalPortal } from "@/components/ModalPortal";

export type SpCategorySheetOption = {
  value: string;
  label: string;
  href: string;
  selected: boolean;
};

const DISMISS_THRESHOLD_PX = 90;

export function SpCategorySheet({
  options,
  selectedLabel,
}: {
  options: SpCategorySheetOption[];
  selectedLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const dragStartY = useRef<number | null>(null);

  const close = () => {
    setOpen(false);
    setDragY(0);
    setDragging(false);
    dragStartY.current = null;
    triggerRef.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open ]);

  const onHandlePointerDown = (e: React.PointerEvent) => {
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
      {open ? (
        <ModalPortal>
          <div className="sp-sheet-backdrop" onClick={close}>
            <div
              className={`sp-sheet${dragging ? " is-dragging" : " is-settling"}`}
              role="dialog"
              aria-modal="true"
              aria-label="Category filter"
              style={dragY > 0 ? { transform: `translateY(${dragY}px)` } : undefined}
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
                  <Link
                    key={opt.value}
                    href={opt.href}
                    aria-current={opt.selected ? "true" : undefined}
                    onClick={() => setOpen(false)}
                  >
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
