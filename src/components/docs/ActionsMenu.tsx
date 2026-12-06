"use client";

// "Actions ▾" dropdown used at the top right of quote and sales order pages.

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useViewportClamp } from "../useViewportClamp";

export type MenuItem = {
  key: string;
  label: string;
  href?: string;
  newTab?: boolean;
  onSelect?: () => void;
  danger?: boolean;
};

export function ActionsMenu({ items, label = "Actions" }: { items: MenuItem[]; label?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useViewportClamp<HTMLDivElement>(open);
  // Finding 1648 (fix round): when an item is selected, focus the
  // persistent trigger button BEFORE the item's action runs. The menu
  // item itself is ephemeral — it is removed in the same commit that
  // opens a dialog, and removing the focused element resets focus to
  // <body> before the dialog's layout-effect capture can read it. With
  // focus moved to the trigger (which survives the commit), the opening
  // dialog captures the trigger and returns focus to it on close. This
  // mirrors AccountMenu's close(returnFocus) pattern.

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!items.length) return null;
  return (
    <div className="menu-wrap" ref={ref}>
      <button ref={triggerRef} type="button" className="btn btn-secondary" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {label} ▾
      </button>
      {open && (
        <div className="menu" role="menu" ref={dropdownRef}>
          {items.map((i) =>
            i.href ? (
              <Link
                key={i.key}
                role="menuitem"
                href={i.href}
                className={`menu-item${i.danger ? " danger" : ""}`}
                target={i.newTab ? "_blank" : undefined}
                rel={i.newTab ? "noopener" : undefined}
                onClick={() => {
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
              >
                {i.label}
              </Link>
            ) : (
              <button
                key={i.key}
                role="menuitem"
                type="button"
                className={`menu-item${i.danger ? " danger" : ""}`}
                onClick={() => {
                  setOpen(false);
                  triggerRef.current?.focus();
                  i.onSelect?.();
                }}
              >
                {i.label}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}
