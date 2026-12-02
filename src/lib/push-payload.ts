/**
 * Phase 3 P3-E (#64/#65): Web Push payload shapes — pure, safe to import
 * from client components and the service worker's tests.
 *
 * LOCK-SCREEN PRIVACY, by construction: a payload is built from a
 * section key and two counts ONLY (the section's count and the user's
 * unread total). The builder accepts no customer name, no amount and
 * no document number, so a payload can never carry one — there is
 * nothing to filter. tests/push-payload.test.ts pins the exact output
 * of every section; adding a field to a payload fails there.
 *
 * The three sections are the settled push candidates. AR overdue and
 * billings due are deliberately absent: they stay bell-only.
 */
export const PUSH_SECTION_KEYS = ["approvals", "goods-received", "collections"] as const;
export type PushSectionKey = (typeof PUSH_SECTION_KEYS)[number];

export type PushPayload = {
  /** Section label, e.g. "Waiting for approval" — safe for a lock screen. */
  title: string;
  /** Generic line. Never names a record, a customer or an amount. */
  body: string;
  /** The section page a notification click opens. */
  url: string;
  section: PushSectionKey;
  /** The recipient's bell unread total — the #65 icon badge value. */
  badge: number;
};

const SECTION_SHAPE: Record<PushSectionKey, { title: string; url: string; body: (sectionCount: number) => string }> = {
  approvals: {
    title: "Waiting for approval",
    url: "/quotes",
    body: (n) => `${n} approval${n === 1 ? "" : "s"} waiting`,
  },
  "goods-received": {
    title: "Goods received",
    url: "/receiving",
    body: () => "New goods received",
  },
  collections: {
    title: "Collection recorded",
    url: "/billing/collections",
    body: () => "A collection was recorded",
  },
};

/**
 * Build the payload for one recipient. `sectionCount` is the section's
 * count in THAT recipient's own notification feed (their role-filtered
 * view); `unreadTotal` is their bell unread total. Counts are numbers —
 * the only per-user data a payload may carry.
 */
export function buildPushPayload(section: PushSectionKey, sectionCount: number, unreadTotal: number): PushPayload {
  const shape = SECTION_SHAPE[section];
  const safeSectionCount = Number.isFinite(sectionCount) && sectionCount > 0 ? Math.floor(sectionCount) : 0;
  const safeUnread = Number.isFinite(unreadTotal) && unreadTotal > 0 ? Math.floor(unreadTotal) : 0;
  return {
    title: shape.title,
    body: shape.body(Math.max(1, safeSectionCount)),
    url: shape.url,
    section,
    badge: safeUnread,
  };
}

/**
 * #65: the installed app's icon badge is the bell's UNREAD count —
 * set while anything is unread, cleared at zero. Pure decision so the
 * bell (while the app is open) and the service worker (on push arrival
 * while it is closed) apply the identical rule.
 */
export type AppBadgeAction = { kind: "set"; count: number } | { kind: "clear" };

export function appBadgeAction(unread: number): AppBadgeAction {
  return Number.isFinite(unread) && unread > 0 ? { kind: "set", count: Math.floor(unread) } : { kind: "clear" };
}
