/**
 * P2-G #46: the pure half of the list scroll memory — the storage key
 * and the value parser, split out so they are unit-testable without a
 * browser. The component (components/ListScrollRestore.tsx) does the
 * window work; the values ride the shared guarded storage pattern.
 */

export const SCROLL_KEY_PREFIX = "hsa:scroll:";

/** Scroll memory is keyed on the EXACT path + query: a changed filter is a different view and starts at the top. */
export function scrollStorageKey(path: string, search: string): string {
  return search ? `${SCROLL_KEY_PREFIX}${path}?${search}` : `${SCROLL_KEY_PREFIX}${path}`;
}

/** A stored scroll value is only ever a non-negative pixel count. */
export function parseScrollY(raw: string | null): number | null {
  if (raw === null) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}
