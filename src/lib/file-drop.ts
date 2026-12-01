/**
 * Phase 2 P2-I (#54): the pure decisions behind FileInput's drag-and-drop —
 * which dropped files count, and whether a dragleave really left the
 * surface. Kept here so the component stays a thin shell and the rules are
 * unit-testable without a DOM.
 */

/** A drop on a single-file input keeps only the first file, like picking. */
export function filesFromDrop<T>(files: readonly T[], multiple?: boolean): T[] {
  return multiple ? [...files] : files.slice(0, 1);
}

/**
 * dragleave fires when the pointer moves onto a child element too; the
 * drag only ends when the related target is outside the surface (or gone
 * entirely, e.g. the pointer left the window).
 */
export function dragEndsAt(
  surface: { contains(node: Node | null): boolean },
  relatedTarget: Node | null,
): boolean {
  return relatedTarget === null || !surface.contains(relatedTarget);
}
