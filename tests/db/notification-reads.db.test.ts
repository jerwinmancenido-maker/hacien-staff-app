// Phase 2 P2-A: notification read state (NotificationRead table). Runs on
// MySQL 8 (TEST_DATABASE_URL); skipped locally. The db project's global
// setup applies migrations first, so a green run also proves the
// 20261201230000_notification_read migration deploys cleanly.
// Pins:
// - every item starts unread; the unread total counts every item in the feed
// - mark-read flips only that item and is idempotent (still one row)
// - mark-all-read flips everything listed; duplicate keys tolerated
// - an item whose key changes (new href) surfaces as unread again
// - per-user isolation: one user's reads never affect another user

import { beforeAll, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

import { db } from "@/lib/db";
import {
  annotateNotificationReads,
  markAllNotificationsRead,
  markNotificationRead,
} from "@/lib/notification-reads";
import {
  markAllKeyIntersection,
  notificationItemKey,
  notificationUnreadTotal,
  type NotificationSection,
} from "@/lib/notification-types";
import { makeUser, tag } from "./fixtures";

type TestUser = Awaited<ReturnType<typeof makeUser>>;

function feed(hrefs: string[]): NotificationSection[] {
  return [
    {
      key: "approvals",
      label: "Waiting for approval",
      count: hrefs.length,
      href: "/quotes",
      items: hrefs.map((href, i) => ({ label: `Item ${i + 1}`, href })),
    },
  ];
}

/** Read-state key for a feed item with no identity fragment — the href keys it. */
function keyOf(href: string): string {
  return notificationItemKey("approvals", { href });
}

describe.skipIf(!env.hasDb)("notification read state (MySQL)", () => {
  const t = tag();
  const href = (name: string) => `/quotes/p2a-${t}-${name}`;
  let userA: TestUser;
  let userB: TestUser;

  beforeAll(async () => {
    userA = await makeUser("staff");
    userB = await makeUser("viewer");
  });

  // No cleanup: the app never deletes records (the client blocks
  // deleteMany), and these rows hang off throwaway test users in the
  // throwaway test database, keyed by this file's unique tag.

  it("starts fully unread", async () => {
    const sections = await annotateNotificationReads(userA.id, feed([href("s1"), href("s2")]));
    expect(sections[0]!.items.map((i) => i.read)).toEqual([false, false]);
    expect(notificationUnreadTotal(sections)).toBe(2);
  });

  it("mark-read flips only that item and is idempotent", async () => {
    const key = keyOf(href("m1"));
    await markNotificationRead(userA.id, key);
    await markNotificationRead(userA.id, key);
    const sections = await annotateNotificationReads(userA.id, feed([href("m1"), href("m2")]));
    expect(sections[0]!.items.map((i) => i.read)).toEqual([true, false]);
    expect(notificationUnreadTotal(sections)).toBe(1);
    const rows = await db.notificationRead.findMany({ where: { userId: userA.id, itemKey: key } });
    expect(rows).toHaveLength(1);
  });

  it("mark-all-read flips everything listed; duplicate keys tolerated", async () => {
    const keys = [href("a1"), href("a2")].map((h) => keyOf(h));
    await markAllNotificationsRead(userA.id, [...keys, keys[0]!]);
    const sections = await annotateNotificationReads(userA.id, feed([href("a1"), href("a2")]));
    expect(sections[0]!.items.map((i) => i.read)).toEqual([true, true]);
    expect(notificationUnreadTotal(sections)).toBe(0);
  });

  it("an item whose key changes surfaces as unread again", async () => {
    await markNotificationRead(userA.id, keyOf(href("c1")));
    const changed = await annotateNotificationReads(userA.id, feed([`${href("c1")}?status=pending`]));
    expect(changed[0]!.items[0]!.read).toBe(false);
    expect(notificationUnreadTotal(changed)).toBe(1);
  });

  it("per-user isolation: user B is unaffected by user A's reads", async () => {
    const shared = href("shared");
    await markNotificationRead(userA.id, keyOf(shared));
    const forB = await annotateNotificationReads(userB.id, feed([shared]));
    expect(forB[0]!.items[0]!.read).toBe(false);
    await markNotificationRead(userB.id, keyOf(shared));
    const forA = await annotateNotificationReads(userA.id, feed([shared]));
    const forBAgain = await annotateNotificationReads(userB.id, feed([shared]));
    expect(forA[0]!.items[0]!.read).toBe(true);
    expect(forBAgain[0]!.items[0]!.read).toBe(true);
    const counts = await db.notificationRead.groupBy({
      by: ["userId"],
      where: { itemKey: keyOf(shared) },
      _count: true,
    });
    expect(counts).toHaveLength(2);
  });

  it("two items sharing an href keep separate read state via their key fragments (fix round F2)", async () => {
    const sharedHref = `/receiving/p2a-${t}-po1`;
    const sections: NotificationSection[] = [
      {
        key: "goods-received",
        label: "Goods received",
        count: 2,
        href: "/receiving",
        items: [
          { label: "RR one", href: sharedHref, key: `rr-${t}-1` },
          { label: "RR two", href: sharedHref, key: `rr-${t}-2` },
        ],
      },
    ];
    await markNotificationRead(userA.id, notificationItemKey("goods-received", sections[0]!.items[0]!));
    const annotated = await annotateNotificationReads(userA.id, sections);
    expect(annotated[0]!.items.map((i) => i.read)).toEqual([true, false]);
    expect(notificationUnreadTotal(annotated)).toBe(1);
  });

  it("mark-all intersection: snapshot items marked, feed-only items stay unread, bogus keys ignored (micro-round)", async () => {
    // The server's current feed for this user: three items.
    const serverFeed: NotificationSection[] = [
      {
        key: "approvals",
        label: "Waiting for approval",
        count: 3,
        href: "/quotes",
        items: [
          { label: "Snap 1", href: href("snap1"), key: `snap-${t}-1` },
          { label: "Snap 2", href: href("snap2"), key: `snap-${t}-2` },
          { label: "Arrived later", href: href("snap3"), key: `snap-${t}-3` },
        ],
      },
    ];
    const serverKeys = serverFeed.flatMap((s) => s.items.map((i) => notificationItemKey(s.key, i)));
    // The client's snapshot holds only the first two — the third
    // arrived after its last view — plus a bogus key in nobody's feed.
    const bogusKey = `approvals:bogus-${t}`;
    const snapshot = [serverKeys[0]!, serverKeys[1]!, bogusKey];
    // The route's exact composition: intersect, then bulk-mark.
    const toMark = markAllKeyIntersection(snapshot, serverKeys);
    expect(toMark).toEqual([serverKeys[0], serverKeys[1]]);
    await markAllNotificationsRead(userA.id, toMark);
    const annotated = await annotateNotificationReads(userA.id, serverFeed);
    expect(annotated[0]!.items.map((i) => i.read)).toEqual([true, true, false]);
    expect(notificationUnreadTotal(annotated)).toBe(1);
    // The bogus key produced no read row at all.
    const bogusRows = await db.notificationRead.findMany({ where: { userId: userA.id, itemKey: bogusKey } });
    expect(bogusRows).toHaveLength(0);
  });

  it("overdue aggregate resurfaces when the newest billing changes at the same count (micro-round)", async () => {
    const overdueFeed = (newestId: string): NotificationSection[] => [
      {
        key: "overdue",
        label: "Overdue",
        count: 2,
        href: "/billing/aging",
        items: [{ label: "2 billings overdue", href: "/billing/aging", key: `2:${newestId}` }],
      },
    ];
    const billA = `bill-${t}-a`;
    const billB = `bill-${t}-b`;
    await markNotificationRead(userA.id, notificationItemKey("overdue", overdueFeed(billA)[0]!.items[0]!));
    const same = await annotateNotificationReads(userA.id, overdueFeed(billA));
    expect(same[0]!.items[0]!.read).toBe(true);
    // Same count (2), different newest billing — a composition change:
    // no read row exists under the new fingerprint, so it is unread.
    const swapped = await annotateNotificationReads(userA.id, overdueFeed(billB));
    expect(swapped[0]!.items[0]!.read).toBe(false);
    expect(notificationUnreadTotal(swapped)).toBe(1);
  });
});
