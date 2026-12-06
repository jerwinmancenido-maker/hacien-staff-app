"use client";

import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import Link from "next/link";
import { ChevronDownIcon } from "./Icons";
import { useViewportClamp } from "./useViewportClamp";

export type MoreMenuItem = {
  label: ReactNode;
  danger?: boolean;
  onClick?: (e: MouseEvent) => void;
  href?: string;
  disabled?: boolean;
};

export function MoreMenu({
  items,
  label = "More",
  primary = false,
}: {
  items: MoreMenuItem[];
  label?: string;
  primary?: boolean;
}) {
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
    function onDocClick(e: globalThis.MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function onKeyDown(e: globalThis.KeyboardEvent) {
      if (e.key === "Escape") {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (!items || items.length === 0) return null;

  return (
    <div className="more-menu" ref={ref}>
      <button
        ref={triggerRef}
        type="button"
        className={`btn ${primary ? "" : "btn-secondary"}`}
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <span>{label}</span>
        <ChevronDownIcon size={14} />
      </button>
      {open && (
        <div className="more-menu-dropdown" role="menu" ref={dropdownRef}>
          {items.map((item, idx) => {
            const className = `more-menu-item${item.danger ? " danger" : ""}`;
            if (item.href) {
              return (
                <Link
                  key={idx}
                  href={item.href}
                  className={className}
                  role="menuitem"
                  onClick={(e) => {
                    setOpen(false);
                    triggerRef.current?.focus();
                    if (item.onClick) item.onClick(e);
                  }}
                >
                  {item.label}
                </Link>
              );
            }
            return (
              <button
                key={idx}
                type="button"
                className={className}
                role="menuitem"
                disabled={item.disabled}
                onClick={(e) => {
                  setOpen(false);
                  triggerRef.current?.focus();
                  if (item.onClick) item.onClick(e);
                }}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
