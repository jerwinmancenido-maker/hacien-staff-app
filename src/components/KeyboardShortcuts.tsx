"use client";

import { useEffect, useState } from "react";
import { Modal } from "@/components/docs/Dialogs";
import { SEARCH_FOCUS_EVENT, isModalDialogOpen, isTypingTarget, type TypingTargetLike } from "@/lib/keyboard";

/**
 * Phase 3 P3-F (#62): the printable half of the settled safe shortcut
 * set. "/" jumps to the top-bar search box and "?" opens the shortcut
 * help below. Neither ever fires while the user is typing in a field
 * (the character belongs to the field — isTypingTarget guards both),
 * neither fires behind a modifier, and neither fires while a modal
 * dialog is open (fix round F5 — the keystroke belongs to the dialog,
 * not to the page behind its backdrop). Esc is NOT handled here: every
 * overlay (dialog, menu, bell, palette) already closes itself on Esc,
 * typing or not, and the unsaved-changes guard keeps its own say over
 * what closing a dirty editor means. Row navigation (arrow keys,
 * letter keys, Enter-to-open) is held out by the plan — not built.
 */
export function KeyboardShortcuts() {
  const [helpOpen, setHelpOpen] = useState(false);

  useEffect(() => {
    if (helpOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isModalDialogOpen(document)) return;
      if (isTypingTarget(e.target as TypingTargetLike)) return;
      if (e.key === "/") {
        e.preventDefault();
        window.dispatchEvent(new Event(SEARCH_FOCUS_EVENT));
      } else if (e.key === "?") {
        e.preventDefault();
        setHelpOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [helpOpen]);

  if (!helpOpen) return null;

  return (
    <Modal title="Keyboard shortcuts" onClose={() => setHelpOpen(false)} labelId="shortcut-help-title">
      <ul className="plain-list shortcut-help-list">
        <li>
          <span className="kbd-shortcut">⌘K / Ctrl+K</span> Open the finder
        </li>
        <li>
          <span className="kbd-shortcut">/</span> Jump to the search box
        </li>
        <li>
          <span className="kbd-shortcut">Esc</span> Close a dialog, menu or panel
        </li>
        <li>
          <span className="kbd-shortcut">?</span> Show this shortcut help
        </li>
      </ul>
    </Modal>
  );
}
