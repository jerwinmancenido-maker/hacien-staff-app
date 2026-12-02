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
