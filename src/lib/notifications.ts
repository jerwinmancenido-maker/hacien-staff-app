import { db } from "@/lib/db";
import { addDays, formatDate, manilaToday } from "@/lib/format";
import { can, canSeeCosts, type PermissionUser } from "@/lib/permissions";
import { accessReviewDue } from "@/lib/access-review";
import { arAgingSummary } from "@/lib/billing/views";
import { billingBalance } from "@/lib/billing/status";
import { money } from "@/lib/documents/common";
import { countWarrantiesEndingSoon, listWarrantiesEndingSoon } from "@/lib/purchasing/views";
import { storeOrderBellData } from "@/lib/store-orders/views";
import {
  capNotificationSectionItems,
  NOTIFICATION_ITEM_LIMIT,
  type NotificationSection,
} from "./notification-types";
import { annotateNotificationReads } from "./notification-reads";
export type { NotificationItem, NotificationSection } from "./notification-types";

/**
 * S-57: notifications bell. Sections, each with a count and its item
 * list — read state, the unread badge and mark-all cover every item
 * the section carries; the panel renders at most five per section
 * (fix round F1). A section carries at most NOTIFICATION_ITEM_LIMIT
 * items (micro-round: the F1 full lists get the warranty helper's
 * long-standing 500 ceiling); counts stay the true totals.
 * Every item carries a stable identity fragment (`key`) from its
 * source record, so items that share an href keep separate read
 * state (fix round F2):
 * - Approvals: quotes waiting for approval (approvers only).
 * - Overdue: AR overdue total from the aging summary (grace + government
 *   rules applied there, so the bell never disagrees with /billing/aging).
 * - Payment reminders: unpaid billings due in the next 7 days.
 * - Late delivery: sent/partially-received POs past their expected date
 * - Goods received: POSTED receiving reports from the last 7 days
 *   (adoption item 5, the bell twin of the receiving email).
 *   (cost viewers only — the PO pages are cost-gated).
 * - Access review (S-58 sync addition): Admin only, shown when the last
 *   access review is over 90 Manila days old or never happened.
 * - SL-05 Warranty ending soon: POSTED receiving lines whose supplier
 *   warranty ends in the next 30 Manila days (everyone with view).
 */

export async function getNotifications(user: PermissionUser & { id: string }): Promise<NotificationSection[]> {
  const today = manilaToday();
  const sections: NotificationSection[] = [];

  if (can(user, "approve")) {
    const pending = await db.quote.findMany({
      where: { approvalStatus: "PENDING", status: { not: "VOID" } },
      select: { id: true, number: true, customer: { select: { name: true } } },
      orderBy: { date: "asc" },
      take: NOTIFICATION_ITEM_LIMIT,
    });
    const count = await db.quote.count({ where: { approvalStatus: "PENDING", status: { not: "VOID" } } });
    if (count > 0) {
      sections.push({
        key: "approvals",
        label: "Waiting for approval",
        count,
        href: "/quotes",
        items: pending.map((q) => ({ label: `${q.number} · ${q.customer.name}`, href: `/quotes/${q.id}`, key: q.id })),
      });
    }
  }

  if (can(user, "edit_data")) {
    const storeOrders = await storeOrderBellData();
    if (storeOrders.count > 0) {
      sections.push({
        key: "store-orders",
        label: "Store orders to convert",
        count: storeOrders.count,
        href: "/store-orders",
        items: storeOrders.items,
      });
    }
  }

  const aging = await arAgingSummary();
  if (aging.overdueCount > 0) {
    sections.push({
      key: "overdue",
      label: "Overdue",
      count: aging.overdueCount,
      href: "/billing/aging",
      items: [
        {
          label: `${aging.overdueCount} billing${aging.overdueCount === 1 ? "" : "s"} overdue`,
          href: "/billing/aging",
          // One synthetic item for the whole section: its identity is
          // a fingerprint of its membership — the count plus the
          // newest overdue billing's id. A changed count resurfaces
          // it as unread (F1), and so does a same-count swap that
          // changes which billing is newest — one paid, a different
          // one overdue (micro-round).
          key: `${aging.overdueCount}:${aging.newestOverdueBillingId ?? ""}`,
        },
      ],
    });
  }

  const dueSoon = await db.billing.findMany({
    where: {
      status: { not: "VOID" },
      dueDate: { gte: today, lte: addDays(today, 7) },
    },
    select: {
      id: true,
      number: true,
      invoiceNo: true,
      amount: true,
      dueDate: true,
      customer: { select: { name: true } },
      allocations: { where: { collection: { status: "POSTED" } }, select: { cashApplied: true, withholdingApplied: true } },
      // Settlement-only shares placed on the billing settle it without
      // cash — a billing they fully settle is not still owed, so it must
      // not raise a payment reminder.
      collectionDeductions: {
        where: { kind: "OTHER", cashAffecting: false, collection: { status: "POSTED" } },
        select: { amount: true },
      },
    },
    orderBy: { dueDate: "asc" },
  });
  const dueSoonOpen = dueSoon.filter((b) => {
    const cashApplied = b.allocations.reduce((sum, a) => sum + Number(a.cashApplied), 0);
    const withholdingApplied = b.allocations.reduce((sum, a) => sum + Number(a.withholdingApplied), 0);
    const settledApplied = b.collectionDeductions.reduce((sum, d) => sum + Number(d.amount), 0);
    return (
      Number(
        billingBalance(money(b.amount), {
          cashApplied: String(cashApplied),
          withholdingApplied: String(withholdingApplied),
          settledApplied: String(settledApplied),
        }),
      ) > 0
    );
  });
  if (dueSoonOpen.length > 0) {
    sections.push({
      key: "due-soon",
      label: "Payment reminders",
      count: dueSoonOpen.length,
      href: "/billing/aging",
      items: dueSoonOpen.map((b) => ({
        label: `${b.number} · ${b.customer.name} · due ${formatDate(b.dueDate)}`,
        href: `/billing/billings/${b.id}`,
        key: b.id,
      })),
    });
  }

  if (canSeeCosts(user)) {
    const late = await db.purchaseOrder.findMany({
      where: {
        status: { in: ["SENT", "PARTIALLY_RECEIVED"] },
        expectedDate: { not: null, lt: today },
      },
      select: { id: true, number: true, supplier: { select: { name: true } } },
      orderBy: { expectedDate: "asc" },
      take: NOTIFICATION_ITEM_LIMIT,
    });
    const lateCount = await db.purchaseOrder.count({
      where: {
        status: { in: ["SENT", "PARTIALLY_RECEIVED"] },
        expectedDate: { not: null, lt: today },
      },
    });
    if (lateCount > 0) {
      sections.push({
        key: "late",
        label: "Late delivery",
        count: lateCount,
        href: "/purchase-orders",
        items: late.map((po) => ({ label: `${po.number} · ${po.supplier.name}`, href: `/purchase-orders/${po.id}`, key: po.id })),
      });
    }
  }

  // Adoption item 5 (bell twin of the receiving email): POSTED receiving
  // reports from the last 7 days. Computed like every other section - a
  // voided report drops out on its own. Quantities only, no prices, so -
  // like the receiving pages - it is visible to everyone who can view.
  // Items key on the REPORT id: two reports on one PO link to the same
  // page but are separate bell items with separate read state (F2).
  const receivedSince = addDays(today, -7);
  const recentReceipts = await db.receivingReport.findMany({
    where: { status: "POSTED", createdAt: { gte: receivedSince } },
    select: {
      id: true,
      number: true,
      purchaseOrderId: true,
      purchaseOrder: { select: { number: true, supplier: { select: { name: true } } } },
    },
    orderBy: { createdAt: "desc" },
    take: NOTIFICATION_ITEM_LIMIT,
  });
  const recentReceiptCount = await db.receivingReport.count({
    where: { status: "POSTED", createdAt: { gte: receivedSince } },
  });
  if (recentReceiptCount > 0) {
    sections.push({
      key: "goods-received",
      label: "Goods received",
      count: recentReceiptCount,
      href: "/receiving",
      items: recentReceipts.map((r) => ({
        label: `${r.number} · ${r.purchaseOrder.number} · ${r.purchaseOrder.supplier.name}`,
        href: `/receiving/${r.purchaseOrderId}`,
        key: r.id,
      })),
    });
  }

  if (can(user, "manage_settings")) {
    const last = await db.accessReview.findFirst({ orderBy: { reviewedAt: "desc" }, select: { reviewedAt: true } });
    if (accessReviewDue(last?.reviewedAt ?? null)) {
      sections.push({
        key: "access-review",
        label: "Access review",
        count: 1,
        href: "/settings?tab=users",
        items: [
          {
            label: "Review who can sign in and with which roles",
            href: "/settings?tab=users",
            // Keyed by the review it waits on: the next due cycle (after
            // a fresh review ages out) is a new item and reads unread.
            key: last?.reviewedAt ? last.reviewedAt.toISOString() : "never",
          },
        ],
      });
    }
  }

  // SL-05: visible to everyone with view (layout already gates the app).
  // The list helper's default take (500) bounds the items; the count
  // stays the true total.
  const warrantySoonCount = await countWarrantiesEndingSoon(today);
  if (warrantySoonCount > 0) {
    const warrantySoon = await listWarrantiesEndingSoon({ now: today });
    sections.push({
      key: "warranty-soon",
      label: "Warranty ending soon",
      count: warrantySoonCount,
      href: "/receiving?warranty=soon",
      items: warrantySoon.map((r) => ({
        label: `${r.purchaseOrderNumber} · ${r.supplierName} · ends ${formatDate(new Date(`${r.warrantyEndDate}T00:00:00.000Z`))}`,
        href: `/receiving/${r.purchaseOrderId}`,
        // Keyed by the receiving LINE id: two lines on one PO link to
        // the same page but keep separate read state (F2).
        key: r.id,
      })),
    });
  }

  // Micro-round: bound every section's carried items before read
  // state is annotated — the per-query takes above keep the database
  // honest; this cap is the uniform guarantee for sections built in
  // memory (due-soon is filtered after its query).
  const bounded = capNotificationSectionItems(sections);
  // P2-A: flag each item read/unread for this user (one query).
  return annotateNotificationReads(user.id, bounded);
}
