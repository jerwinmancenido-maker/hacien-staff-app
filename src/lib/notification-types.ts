/** S-57: notification section shapes — pure, safe to import from client components. */
export type NotificationItem = { label: string; href: string; read?: boolean };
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
 * Phase 2 P2-A: the stored read-state key for one bell item — the section
 * key plus the item href. The href changes with the record, so a state
 * change that produces a new key surfaces the item as unread again.
 */
export function notificationItemKey(sectionKey: string, itemHref: string): string {
  return `${sectionKey}:${itemHref}`;
}

/** Phase 2 P2-A: the bell badge counts UNREAD listed items (read !== true). */
export function notificationUnreadTotal(sections: readonly NotificationSection[]): number {
  return sections.reduce((n, s) => n + s.items.filter((i) => i.read !== true).length, 0);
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
 * listed item read, as a NEW sections array. Inputs are never mutated,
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
