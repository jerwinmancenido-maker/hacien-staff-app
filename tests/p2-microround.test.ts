import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  NOTIFICATION_ITEM_LIMIT,
  capNotificationSectionItems,
  markAllKeyIntersection,
  notificationDisplayedItems,
  notificationItemKey,
  notificationMoreCount,
  type NotificationSection,
} from "@/lib/notification-types";

const root = process.cwd();
const src = (p: string) => readFileSync(join(root, p), "utf8");

function section(key: string, n: number): NotificationSection {
  return {
    key,
    label: key,
    count: n,
    href: `/${key}`,
    items: Array.from({ length: n }, (_, i) => ({ label: `${key} ${i + 1}`, href: `/${key}/${i + 1}` })),
  };
}

describe("micro-round — mark-all key intersection (snapshot semantics, server-validated)", () => {
  const serverKeys = ["approvals:q1", "approvals:q2", "overdue:2:bill-a"];

  it("keeps exactly the keys that are in both the snapshot and the server feed", () => {
    expect(markAllKeyIntersection(["approvals:q1", "overdue:2:bill-a"], serverKeys)).toEqual([
      "approvals:q1",
      "overdue:2:bill-a",
    ]);
  });

  it("a feed item missing from the snapshot is not marked (it arrived after the client's view)", () => {
    const marked = markAllKeyIntersection(["approvals:q1"], serverKeys);
    expect(marked).toEqual(["approvals:q1"]);
    expect(marked).not.toContain("approvals:q2");
  });

  it("a bogus or foreign key in the snapshot is ignored", () => {
    expect(markAllKeyIntersection(["approvals:forged", "other-user:q9"], serverKeys)).toEqual([]);
  });

  it("malformed input intersects to nothing instead of throwing", () => {
    expect(markAllKeyIntersection(undefined, serverKeys)).toEqual([]);
    expect(markAllKeyIntersection("approvals:q1", serverKeys)).toEqual([]);
    expect(markAllKeyIntersection([42, null, "", "x".repeat(192)], serverKeys)).toEqual([]);
  });

  it("duplicates in the snapshot collapse to one mark", () => {
    expect(markAllKeyIntersection(["approvals:q1", "approvals:q1"], serverKeys)).toEqual(["approvals:q1"]);
  });

  it("the route intersects and the bell sends its on-screen snapshot", () => {
    const route = src("src/app/api/notifications/mark-all-read/route.ts");
    expect(route).toContain("markAllKeyIntersection(body?.itemKeys, serverKeys)");
    expect(route).toContain("getNotifications(user)");
    const bell = src("src/components/NotificationsBell.tsx");
    const markAll = bell.slice(bell.indexOf("async function markAllRead()"));
    expect(markAll).toContain("body: JSON.stringify({ itemKeys })");
    expect(markAll).toContain("notificationItemKey(s.key, i)");
  });
});

describe("micro-round — overdue aggregate membership fingerprint", () => {
  it("same count with a different newest billing is a different key (resurfaces unread)", () => {
    const a = notificationItemKey("overdue", { href: "/billing/aging", key: "2:bill-a" });
    const b = notificationItemKey("overdue", { href: "/billing/aging", key: "2:bill-b" });
    expect(a).toBe("overdue:2:bill-a");
    expect(a).not.toBe(b);
  });

  it("the feed builds the fragment from the count and the aging summary's newest overdue id", () => {
    const lib = src("src/lib/notifications.ts");
    expect(lib).toContain("key: `${aging.overdueCount}:${aging.newestOverdueBillingId ?? \"\"}`");
    const views = src("src/lib/billing/views.ts");
    expect(views).toContain("newestOverdueBillingId: newestOverdue?.id ?? null");
  });
});

describe("micro-round — feed sections bounded at the shared item limit", () => {
  it("the limit is the warranty helper's long-standing 500", () => {
    expect(NOTIFICATION_ITEM_LIMIT).toBe(500);
  });

  it("a section with more candidate items than the limit is bounded at the limit", () => {
    const capped = capNotificationSectionItems([section("approvals", NOTIFICATION_ITEM_LIMIT + 1)]);
    expect(capped[0]!.items).toHaveLength(NOTIFICATION_ITEM_LIMIT);
    // The count stays the true total; only the carried list is bounded.
    expect(capped[0]!.count).toBe(NOTIFICATION_ITEM_LIMIT + 1);
  });

  it("sections below the limit pass through untouched", () => {
    const small = section("late", 3);
    const capped = capNotificationSectionItems([small]);
    expect(capped[0]!.items).toHaveLength(3);
    expect(capped[0]).toBe(small);
  });

  it("the bound is wired into the feed builders (query takes + the uniform cap)", () => {
    const lib = src("src/lib/notifications.ts");
    expect(lib.split("take: NOTIFICATION_ITEM_LIMIT").length - 1).toBe(3);
    expect(lib).toContain("capNotificationSectionItems(sections)");
    const storeOrders = src("src/lib/store-orders/views.ts");
    const bellData = storeOrders.slice(storeOrders.indexOf("storeOrderBellData"));
    expect(bellData).toContain("take: NOTIFICATION_ITEM_LIMIT");
  });
});

describe("micro-round — '+N more' counts from the section's true total", () => {
  function cappedSection(count: number, carried: number): NotificationSection {
    return {
      key: "approvals",
      label: "approvals",
      count,
      href: "/approvals",
      items: Array.from({ length: carried }, (_, i) => ({
        label: `approvals ${i + 1}`,
        href: `/approvals/${i + 1}`,
      })),
    };
  }

  it("a capped section shows count − displayed, reconciling with the '· count' header", () => {
    // 1,200 true total, 500 carried (the item limit), 5 rendered:
    // displayed (5) + more (1,195) = the header's 1,200.
    const s = cappedSection(1200, NOTIFICATION_ITEM_LIMIT);
    expect(notificationDisplayedItems(s)).toHaveLength(5);
    expect(notificationMoreCount(s)).toBe(1200 - 5);
  });

  it("uncapped sections behave exactly as before (count == carried items)", () => {
    expect(notificationMoreCount(section("approvals", 8))).toBe(3);
    expect(notificationMoreCount(section("approvals", 5))).toBe(0);
    expect(notificationMoreCount(section("approvals", 3))).toBe(0);
  });

  it("the bell renders the count-based figure, not the carried-items figure", () => {
    const bell = src("src/components/NotificationsBell.tsx");
    expect(bell).toContain("notificationMoreCount(section)");
    expect(bell).not.toContain("section.items.length - NOTIFICATION_DISPLAY_LIMIT");
  });
});
