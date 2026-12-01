import { db } from "@/lib/db";
import { notificationItemKey, type NotificationSection } from "./notification-types";

/**
 * Phase 2 P2-A: per-user read state for the notifications bell.
 * An item is UNREAD until a NotificationRead row exists for
 * (userId, itemKey). Rows are only ever added — marking read never
 * deletes, and an item whose key changes (a new href) has no row
 * under the new key, so it surfaces as unread again.
 */

/** One query for the user's read keys, then flags every listed item. */
export async function annotateNotificationReads(
  userId: string,
  sections: NotificationSection[],
): Promise<NotificationSection[]> {
  const keys = sections.flatMap((s) => s.items.map((i) => notificationItemKey(s.key, i.href)));
  if (keys.length === 0) return sections;
  const rows = await db.notificationRead.findMany({
    where: { userId, itemKey: { in: keys } },
    select: { itemKey: true },
  });
  const readKeys = new Set(rows.map((r) => r.itemKey));
  return sections.map((s) => ({
    ...s,
    items: s.items.map((i) => ({ ...i, read: readKeys.has(notificationItemKey(s.key, i.href)) })),
  }));
}

/** Idempotent: re-marking an item read keeps the original row. */
export async function markNotificationRead(userId: string, itemKey: string): Promise<void> {
  await db.notificationRead.upsert({
    where: { userId_itemKey: { userId, itemKey } },
    create: { userId, itemKey },
    update: {},
  });
}

/** Bulk mark-read for "Mark all read"; duplicate keys are tolerated. */
export async function markAllNotificationsRead(userId: string, itemKeys: string[]): Promise<void> {
  const unique = [...new Set(itemKeys)];
  if (unique.length === 0) return;
  await db.notificationRead.createMany({
    data: unique.map((itemKey) => ({ userId, itemKey })),
    skipDuplicates: true,
  });
}
