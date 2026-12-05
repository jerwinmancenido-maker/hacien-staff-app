/** Shared rules for the header top search → /search page. */

export const TOP_SEARCH_MIN_Q = 2;

/**
 * The global search placeholder, written once for both global search
 * surfaces (TopbarSearch, FinderPalette) so the text can never drift
 * between them. Step 5 task 6.2 (finding 201) originally enumerated the
 * FINAL coverage of src/app/(app)/search/groups.ts (quotes, sales orders,
 * billings, collections, deliveries, purchase orders, items, suppliers,
 * receiving, customers) in the placeholder itself; finding 763's N-21 leg
 * (Release 22, task B6) measured that enumeration at 573px of text against
 * a 198px topbar input at 1280 and 733px against 312px in the Finder at
 * 390 — cut off mid-word on every global surface at both widths, with no
 * room to grow either input at 390. The placeholder is therefore the
 * summary "Search everything\u2026": the coverage claim is unchanged (the
 * search still covers every group, and the groups name themselves in the
 * Finder and on the /search page), only the length changed.
 */
export const GLOBAL_SEARCH_PLACEHOLDER = "Search everything\u2026";
export const TOP_SEARCH_GROUP_LIMIT = 5;

/** Coerce Next.js searchParams `q` (string | string[]) to one trimmed query, or null. */
export function normalizeTopSearchQuery(raw: string | string[] | null | undefined): string | null {
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (typeof first !== "string") return null;
  const q = first.trim();
  return q.length >= TOP_SEARCH_MIN_Q ? q : null;
}

export function topSearchListHref(path: string, q: string, extra?: Record<string, string>): string {
  const params = new URLSearchParams({ q, ...extra });
  return `${path}?${params.toString()}`;
}

/** Prefer the Received tab when any shown hit is history-only (not awaiting delivery). */
export function receivingSeeAllHref(q: string, openIds: ReadonlySet<string>, shownIds: readonly string[]): string {
  const needsHistory = shownIds.some((id) => !openIds.has(id));
  return needsHistory ? topSearchListHref("/receiving", q, { history: "1" }) : topSearchListHref("/receiving", q);
}

export type TopSearchHit = {
  id: string;
  href: string;
  primary: string;
  secondary: string;
  status: string;
  /**
   * P2-G #40: the record's amount and date, already formatted the way the
   * lists format them (formatPeso / formatDate), for record types that
   * have them. Absent — never a placeholder — for types without one, and
   * for PO amounts when the viewer cannot see costs (the list view hands
   * back a null subtotal there).
   */
  amount?: string;
  date?: string;
};

/** The one-line search result: present segments only, in list order. */
export function topSearchHitLine(hit: TopSearchHit): string {
  return [hit.primary, hit.secondary, hit.status, hit.amount, hit.date]
    .filter((s): s is string => typeof s === "string" && s.length > 0)
    .join(" · ");
}

export function takeTopSearchHits<T>(
  rows: T[],
  map: (row: T) => TopSearchHit,
  limit = TOP_SEARCH_GROUP_LIMIT,
): TopSearchHit[] {
  return rows.slice(0, limit).map(map);
}

/** Merge receiving open + history lists by id, keeping first occurrence. */
export function mergeReceivingSearchRows<T extends { id: string }>(open: T[], history: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const row of [...open, ...history]) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    out.push(row);
  }
  return out;
}
