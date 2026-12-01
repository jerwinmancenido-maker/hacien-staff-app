import { describe, expect, it } from "vitest";
import {
  NOTIFICATION_DISPLAY_LIMIT,
  notificationDisplayedItems,
  notificationItemKey,
  notificationUnreadTotal,
  type NotificationSection,
} from "@/lib/notification-types";

function section(key: string, items: NotificationSection["items"]): NotificationSection {
  return { key, label: key, count: items.length, href: `/${key}`, items };
}

describe("P2-A notification read-state helpers", () => {
  it("item key joins the section key and the item href when no fragment is set", () => {
    expect(notificationItemKey("approvals", { href: "/quotes/abc123" })).toBe("approvals:/quotes/abc123");
    expect(notificationItemKey("overdue", { href: "/billing/aging" })).toBe("overdue:/billing/aging");
  });

  it("item key prefers the item's identity fragment over its href (fix round F2)", () => {
    expect(notificationItemKey("goods-received", { href: "/receiving/po1", key: "rr1" })).toBe(
      "goods-received:rr1",
    );
  });

  it("two items sharing an href get distinct keys from their fragments (fix round F2)", () => {
    const a = notificationItemKey("goods-received", { href: "/receiving/po1", key: "rr1" });
    const b = notificationItemKey("goods-received", { href: "/receiving/po1", key: "rr2" });
    expect(a).not.toBe(b);
  });

  it("an aggregate item resurfaces when its count fragment changes (fix round F1)", () => {
    const at30 = notificationItemKey("overdue", { href: "/billing/aging", key: "30" });
    const at31 = notificationItemKey("overdue", { href: "/billing/aging", key: "31" });
    expect(at30).toBe("overdue:30");
    expect(at30).not.toBe(at31);
  });

  it("unread total counts only items not marked read", () => {
    const sections = [
      section("approvals", [
        { label: "A", href: "/quotes/1", read: true },
        { label: "B", href: "/quotes/2", read: false },
        { label: "C", href: "/quotes/3" },
      ]),
      section("late", [{ label: "D", href: "/purchase-orders/9", read: true }]),
    ];
    expect(notificationUnreadTotal(sections)).toBe(2);
    expect(notificationUnreadTotal([])).toBe(0);
  });

  it("unread total covers the FULL list while the panel renders only the display limit (fix round F1)", () => {
    const items = Array.from({ length: 8 }, (_, i) => ({
      label: `Q${i + 1}`,
      href: `/quotes/${i + 1}`,
      read: i < 3,
    }));
    const sections = [section("approvals", items)];
    // 8 items, 3 read — the badge counts all 5 unread, not just the
    // ones the panel displays (the P2-A listed-only count is superseded).
    expect(notificationUnreadTotal(sections)).toBe(5);
    expect(NOTIFICATION_DISPLAY_LIMIT).toBe(5);
    expect(notificationDisplayedItems(sections[0]!)).toHaveLength(NOTIFICATION_DISPLAY_LIMIT);
    expect(notificationDisplayedItems(sections[0]!).map((i) => i.label)).toEqual(["Q1", "Q2", "Q3", "Q4", "Q5"]);
  });

  it("an item whose key changed counts as unread again", () => {
    const before = [section("approvals", [{ label: "A", href: "/quotes/1", read: true }])];
    expect(notificationUnreadTotal(before)).toBe(0);
    // Same record surfacing under a new href = a new key = no read row yet.
    const after = [section("approvals", [{ label: "A", href: "/quotes/1?status=pending", read: false }])];
    expect(notificationItemKey("approvals", { href: "/quotes/1?status=pending" })).not.toBe(
      notificationItemKey("approvals", { href: "/quotes/1" }),
    );
    expect(notificationUnreadTotal(after)).toBe(1);
  });
});
