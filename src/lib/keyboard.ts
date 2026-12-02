/**
 * Phase 3 P3-F (#62): shared rules for the settled safe shortcut set —
 * Ctrl/Cmd+K (finder), / (focus search), Esc (close, owned by each
 * overlay), ? (shortcut help). Row navigation is NOT part of the set
 * (held out by the plan's Final decision) and nothing here supports it.
 */

/** FinderPalette listens for this; the top-bar search box dispatches it on click. */
export const FINDER_OPEN_EVENT = "hacien:open-finder";

/** KeyboardShortcuts dispatches this for "/"; TopbarSearch listens and focuses its box. */
export const SEARCH_FOCUS_EVENT = "hacien:focus-search";

/** The structural minimum of an event target — enough to judge typing, testable without a DOM. */
export type TypingTargetLike = {
  tagName?: string;
  isContentEditable?: boolean;
} | null | undefined;

/**
 * True when a key event lands in a place where keystrokes are text: an
 * input, textarea, select, or content-editable element. The printable
 * shortcuts (/ and ?) must never fire there — the character belongs to
 * the field. Esc is exempt by design and is not routed through here:
 * each overlay closes itself on Esc, typing or not.
 */
export function isTypingTarget(target: TypingTargetLike): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  const tag = (target.tagName ?? "").toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/**
 * Every modal dialog in the app renders the same marker — role
 * "dialog" (or "alertdialog" for confirms) with aria-modal="true":
 * the shared Modal in docs/Dialogs, ConfirmDialog, the quick-add
 * dialogs, and the Finder palette itself. One selector names them
 * all (Phase 3 fix round F5).
 */
export const MODAL_DIALOG_SELECTOR =
  '[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]';

/** The structural minimum of a document — enough to ask whether a modal is up, testable without a DOM. */
export type DialogDocumentLike = {
  querySelector: (selector: string) => unknown;
} | null | undefined;

/**
 * True while a modal dialog is open. While one is up, the printable
 * shortcuts (/ and ?) and the finder opener must not fire: "/" would
 * focus the top-bar search behind the modal's backdrop, "?" would
 * stack the shortcut help over the dialog, and ⌘K would open the
 * palette underneath it — leaving the first Esc to close a hidden
 * layer instead of the visible one.
 */
export function isModalDialogOpen(doc: DialogDocumentLike): boolean {
  if (!doc) return false;
  try {
    return doc.querySelector(MODAL_DIALOG_SELECTOR) != null;
  } catch {
    return false;
  }
}
