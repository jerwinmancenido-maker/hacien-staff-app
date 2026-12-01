"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent } from "react";
import { Avatar } from "@/components/ui";
import { accountMenuNavItems } from "@/lib/account-menu";
import { dirtyForms } from "@/lib/dirty-forms";
import { ConfirmDialog } from "./ConfirmDialog";

type SignOutAction = () => void | Promise<void>;

/**
 * Topbar account control: avatar (+ name on wider screens) opens a menu with
 * name/role, optional Settings (manage_settings), and Sign out for every role.
 */
export function AccountMenu({
  name,
  role,
  showSettings,
  signOutAction,
}: {
  name: string;
  role: string;
  showSettings: boolean;
  signOutAction: SignOutAction;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const navItems = accountMenuNavItems(showSettings);

  // Phase 1b B2: in-app reduce-motion switch, remembered per browser
  // (localStorage only — no database change). The CSS half is the
  // html[data-motion="reduce"] rule in globals.css. State is read through
  // useSyncExternalStore so no setState runs inside an effect.
  // Storage can be hard-blocked (privacy modes, webviews): reads then
  // throw. The switch must never take the menu down with it — a blocked
  // read means "full motion", a blocked write just doesn't persist.
  function readMotionPref(): boolean {
    try {
      return window.localStorage.getItem("hacien-motion") === "reduce";
    } catch {
      return false;
    }
  }
  function writeMotionPref(v: "full" | "reduce") {
    try {
      window.localStorage.setItem("hacien-motion", v);
    } catch {
      // Not persisted; the dataset + change event still apply it now.
    }
  }

  const reduceMotion = useSyncExternalStore(
    (cb) => {
      window.addEventListener("hacien-motion-change", cb);
      return () => window.removeEventListener("hacien-motion-change", cb);
    },
    readMotionPref,
    () => false,
  );

  useEffect(() => {
    if (readMotionPref()) {
      document.documentElement.dataset.motion = "reduce";
    }
  }, []);

  function toggleReduceMotion() {
    if (reduceMotion) {
      delete document.documentElement.dataset.motion;
      writeMotionPref("full");
    } else {
      document.documentElement.dataset.motion = "reduce";
      writeMotionPref("reduce");
    }
    window.dispatchEvent(new Event("hacien-motion-change"));
  }

  // #52 (sign-out heads-up): with unsaved changes in a tracked
  // editor, signing out asks first — the app's ConfirmDialog pattern.
  // Cancel stays signed in; confirming re-submits this same form with
  // the guard bypassed, so sign-out itself never double-asks.
  const signOutFormRef = useRef<HTMLFormElement>(null);
  const signOutConfirmed = useRef(false);
  const [signOutConfirmOpen, setSignOutConfirmOpen] = useState(false);

  function onSignOutSubmit(e: FormEvent<HTMLFormElement>) {
    if (signOutConfirmed.current) {
      // The bypass covers exactly this one confirmed submit — spend
      // it as the submit passes the guard. If the sign-out then fails
      // to complete, the guard is armed again for the next attempt
      // instead of staying off for the rest of the session.
      signOutConfirmed.current = false;
      return;
    }
    if (!dirtyForms.isAnyDirty()) return;
    e.preventDefault();
    setSignOutConfirmOpen(true);
  }

  function close(returnFocus = true) {
    setOpen(false);
    if (returnFocus) triggerRef.current?.focus();
  }

  useEffect(() => {
    if (!open) return;

    function onDocPointer(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        // Same as Escape: close and return focus to the avatar trigger.
        // Defer focus so it wins over the browser focusing the mousedown target.
        setOpen(false);
        queueMicrotask(() => triggerRef.current?.focus());
      }
    }
    function onDocKey(e: globalThis.KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener("mousedown", onDocPointer);
    document.addEventListener("keydown", onDocKey);

    const id = window.requestAnimationFrame(() => {
      menuItems()[0]?.focus();
    });
    return () => {
      window.cancelAnimationFrame(id);
      document.removeEventListener("mousedown", onDocPointer);
      document.removeEventListener("keydown", onDocKey);
    };
  }, [open]);

  function menuItems(): HTMLElement[] {
    if (!menuRef.current) return [];
    return [...menuRef.current.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])')];
  }

  function onTriggerKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setOpen(true);
    }
  }

  function onMenuKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const items = menuItems();
    if (items.length === 0) return;
    const i = items.indexOf(document.activeElement as HTMLElement);

    if (e.key === "ArrowDown") {
      e.preventDefault();
      items[(i + 1 + items.length) % items.length]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      items[(i - 1 + items.length) % items.length]?.focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      items[0]?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      items[items.length - 1]?.focus();
    } else if (e.key === "Tab") {
      // Keep focus inside the menu; Shift+Tab from first / Tab from last closes.
      if (!e.shiftKey && i === items.length - 1) {
        e.preventDefault();
        close(true);
      } else if (e.shiftKey && i <= 0) {
        e.preventDefault();
        close(true);
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      close(true);
    }
  }

  return (
    <div className={`account-menu${open ? " is-open" : ""}`} ref={rootRef}>
      <button
        type="button"
        ref={triggerRef}
        className="account-menu-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={`Account menu for ${name}`}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={onTriggerKeyDown}
      >
        <Avatar name={name} small dark />
        <span className="account-menu-name">{name}</span>
      </button>
      {open ? (
        <div
          id={menuId}
          ref={menuRef}
          className="account-menu-panel"
          role="menu"
          aria-label="Account"
          onKeyDown={onMenuKeyDown}
        >
          <div className="account-menu-who" role="presentation">
            <div className="account-menu-who-name">{name}</div>
            <div className="account-menu-who-role">{role}</div>
          </div>
          {navItems.map((item) => (
            <Link
              key={item.key}
              href={item.href}
              className="account-menu-item"
              role="menuitem"
              onClick={() => close(false)}
            >
              {item.label}
            </Link>
          ))}
          <button
            type="button"
            className="account-menu-item"
            role="menuitemcheckbox"
            aria-checked={reduceMotion}
            onClick={toggleReduceMotion}
          >
            Reduce motion: {reduceMotion ? "On" : "Off"}
          </button>
          <div className="account-menu-divider" role="separator" />
          <form ref={signOutFormRef} action={signOutAction} className="account-menu-signout-form" onSubmit={onSignOutSubmit}>
            <button type="submit" className="account-menu-item account-menu-signout" role="menuitem">
              Sign out
            </button>
          </form>
        </div>
      ) : null}
      <ConfirmDialog
        open={signOutConfirmOpen}
        title="Unsaved changes"
        body="You have unsaved changes in an editor. Signing out now will lose them."
        confirmLabel="Sign out anyway"
        danger
        onCancel={() => setSignOutConfirmOpen(false)}
        onConfirm={() => {
          setSignOutConfirmOpen(false);
          signOutConfirmed.current = true;
          signOutFormRef.current?.requestSubmit();
        }}
      />
    </div>
  );
}
