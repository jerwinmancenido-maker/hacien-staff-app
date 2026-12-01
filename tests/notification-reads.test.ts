import { describe, expect, it } from "vitest";
import {
  notificationItemKey,
  notificationUnreadTotal,
  type NotificationSection,
} from "@/lib/notification-types";

function section(key: string, items: NotificationSection["items"]): NotificationSection {
  return { key, label: key, count: items.length, href: `/${key}`, items };
}

describe("P2-A notification read-state helpers", () => {
  it("item key joins the section key and the item href", () => {
    expect(notificationItemKey("approvals", "/quotes/abc123")).toBe("approvals:/quotes/abc123");
    expect(notificationItemKey("overdue", "/billing/aging")).toBe("overdue:/billing/aging");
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

  it("an item whose key changed counts as unread again", () => {
    const before = [section("approvals", [{ label: "A", href: "/quotes/1", read: true }])];
    expect(notificationUnreadTotal(before)).toBe(0);
    // Same record surfacing under a new href = a new key = no read row yet.
    const after = [section("approvals", [{ label: "A", href: "/quotes/1?status=pending", read: false }])];
    expect(notificationItemKey("approvals", "/quotes/1?status=pending")).not.toBe(
      notificationItemKey("approvals", "/quotes/1"),
    );
    expect(notificationUnreadTotal(after)).toBe(1);
  });
});
