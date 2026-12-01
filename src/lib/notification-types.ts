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
