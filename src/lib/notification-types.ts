/** S-57: notification section shapes — pure, safe to import from client components. */
export type NotificationItem = {
  label: string;
  href: string;
  /**
   * Stable per-item identity from the source record (quote id, receiving
   * report id, warranty line id, ...). Read state is keyed by this
   * fragment when present — NOT by the href — so two items that link to
   * the same page (two receiving reports on one PO share
   * /receiving/<poId>) keep separate read state (fix round F2).
   * Aggregate items fold their count into the fragment, so a changed
   * count resurfaces them as unread.
   */
  key?: string;
  read?: boolean;
};
export type NotificationSection = {
  key: string;
  label: string;
  count: number;
  href: string;
  items: NotificationItem[];
};

export function notificationBadgeTotal(sections: readonly NotificationSection[]): number {
  return sections.reduce((n, s) => n + s.count, 0);
}

/**
 * The stored read-state key for one bell item: the section key plus the
 * item's identity fragment (its `key`, else its href). The fragment
 * changes with the underlying record, so an item whose fragment changes
 * has no read row under the new key and surfaces as unread again.
 */
export function notificationItemKey(
  sectionKey: string,
  item: Pick<NotificationItem, "href" | "key">,
): string {
  return `${sectionKey}:${item.key ?? item.href}`;
}

/**
 * Micro-round: which of the client's mark-all snapshot keys may be
 * marked read — exactly the intersection with the server's own
 * current feed keys for this user. Snapshot semantics WITH server
 * validation: an item that arrived after the client's snapshot is
 * not in the snapshot and stays unread; a key outside the caller's
 * feed (foreign, forged, or long-gone) is ignored. Non-string,
 * empty, and over-length entries are dropped (the stored key column
 * is VarChar(191) — the same guard the single mark-read route uses).
 * A missing or malformed snapshot intersects to nothing.
 */
export function markAllKeyIntersection(clientKeys: unknown, serverKeys: Iterable<string>): string[] {
  if (!Array.isArray(clientKeys)) return [];
  const server = new Set(serverKeys);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const k of clientKeys) {
    if (typeof k !== "string" || k.length === 0 || k.length > 191) continue;
    if (!server.has(k) || seen.has(k)) continue;
    seen.add(k);
    out.push(k);
  }
  return out;
}

/**
 * The bell badge counts UNREAD items over the FULL per-section item
 * lists. (P2-A originally counted only the items the panel displays;
 * fix round F1 superseded that — sections now carry every item, and
 * the panel display caps separately at NOTIFICATION_DISPLAY_LIMIT.)
 */
export function notificationUnreadTotal(sections: readonly NotificationSection[]): number {
  return sections.reduce((n, s) => n + s.items.filter((i) => i.read !== true).length, 0);
}

/** How many items of a section the panel renders before the "+N more" line. */
export const NOTIFICATION_DISPLAY_LIMIT = 5;

/** The items the panel renders for a section: the first NOTIFICATION_DISPLAY_LIMIT. */
export function notificationDisplayedItems(section: NotificationSection): NotificationItem[] {
  return section.items.slice(0, NOTIFICATION_DISPLAY_LIMIT);
}

/**
 * How many of a section's items exist beyond the rendered slice: the
 * section's TRUE total minus the displayed count, so the "+N more"
 * line always reconciles with the "· {count}" header (displayed + N
 * = count). The carried list is bounded at NOTIFICATION_ITEM_LIMIT
 * while `count` stays the true total, so this must be count-based —
 * an items-based figure would understate whenever the cap bites.
 */
export function notificationMoreCount(section: NotificationSection): number {
  return Math.max(0, section.count - notificationDisplayedItems(section).length);
}

/**
 * Micro-round: the server bound on the items one section carries.
 * Fix round F1 made sections carry their full lists (read state, the
 * badge and mark-all cover every carried item); the re-review asked
 * for the ceiling the warranty helper has always had (its list
 * defaults to a take of 500). Section `count` fields stay the true
 * totals — only the carried list is bounded, so behaviour below the
 * bound is unchanged.
 */
export const NOTIFICATION_ITEM_LIMIT = 500;

/** Sections with each item list cut to NOTIFICATION_ITEM_LIMIT. Inputs are not mutated. */
export function capNotificationSectionItems(
  sections: readonly NotificationSection[],
): NotificationSection[] {
  return sections.map((s) =>
    s.items.length > NOTIFICATION_ITEM_LIMIT
      ? { ...s, items: s.items.slice(0, NOTIFICATION_ITEM_LIMIT) }
      : s,
  );
}

/**
 * Fix round F4: the bell's ordering rule for async responses. Every
 * path that APPLIES state in the bell (a local mark-read / mark-all
 * flip, a mark-all success, a poll result, a feed refresh, a
 * server-props resync) advances a generation counter; a poll/feed
 * request remembers the generation at request time, and its response
 * may apply only while that generation is still current — anything
 * newer means the response is older than the screen and is dropped.
 * (A mark-all FAILURE is the one path that does not advance the
 * generation when it restores the pre-click state: responses gathered
 * during the flight reflect the server's unchanged truth, which is
 * exactly the restored state.)
 */
export function responseIsCurrent(requestEpoch: number, currentEpoch: number): boolean {
  return requestEpoch === currentEpoch;
}

/** Where an unread-count change came from: the light poll, or this tab itself. */
export type NotificationCountSource = "poll" | "local";

/**
 * Phase 2 P2-B (#49/#50): should the badge play its single pop beat?
 * Only a poll-driven INCREASE pops — the same beat bumps the number (#50),
 * never two stacked animations. A decrease (read here or elsewhere) and an
 * unchanged count stay silent; `previous === null` means no baseline has
 * been established yet (first paint from server props), so nothing pops on
 * page load; a same-tab local change (mark-all, item click, feed refresh)
 * never pops; reduced motion suppresses the beat entirely (the number
 * itself still updates).
 */
export function shouldPopUnreadBadge(
  previous: number | null,
  next: number,
  source: NotificationCountSource,
  reducedMotion = false,
): boolean {
  if (reducedMotion) return false;
  if (source !== "poll") return false;
  if (previous === null) return false;
  return next > previous;
}

/**
 * Phase 2 P2-D (#33): the instant-show flip for "Mark all read" — every
 * item read, as a NEW sections array. Inputs are never mutated,
 * so the pre-click array stays intact as the rollback target.
 */
export function sectionsWithAllItemsRead(
  sections: readonly NotificationSection[],
): NotificationSection[] {
  return sections.map((s) => ({ ...s, items: s.items.map((i) => ({ ...i, read: true })) }));
}

/**
 * Phase 2 P2-D (#33): may a failed mark-all save roll the bell back?
 * Only while the sections on screen are still the exact flipped array
 * that save produced (identity). If anything newer has landed since —
 * a feed refresh, an item click — the failure must NOT roll back over
 * it: the last user action wins.
 */
export function shouldRollbackMarkAll(
  current: readonly NotificationSection[],
  flipped: readonly NotificationSection[],
): boolean {
  return current === flipped;
}
