// Step 5 task 6.1 (finding 200): global search gains Collections and
// Deliveries groups. These tests import the REAL search core
// (src/app/(app)/search/groups.ts) and the real top-search helpers; only
// the list-view/data boundaries are mocked, so the group building, the
// hit shaping and the cost-fence treatment under test are the shipped code.

import { describe, expect, it, vi } from "vitest";

const COLLECTION = {
  id: "col1",
  number: "CR-2026-0009",
  date: "2026-11-20",
  method: "BANK",
  receiptNo: null,
  amountReceived: "20000.00",
  cashAccount: null,
  cashApplied: "20000.00",
  unappliedCredit: "0.00",
  status: "POSTED",
  isDeposit: false,
  customer: { id: "cust1", name: "Acme Corp" },
};

const DELIVERY = {
  id: "del1",
  drNumber: "DR-5",
  deliveryDate: "2026-11-21",
  status: "Delivered",
  salesOrderId: "so1",
  salesOrderNumber: "SO-2026-0002",
  customerName: "Acme Corp",
};

vi.mock("@/lib/billing/views", () => ({
  BILLING_STATUS_LABELS: { OPEN: "Open", PARTIALLY_PAID: "Partially paid", PAID: "Paid", VOID: "Void" },
  COLLECTION_STATUS_LABELS: { POSTED: "Posted", VOID: "Void" },
  listBillings: vi.fn(async () => []),
  listCollections: vi.fn(async ({ q }: { q?: string }) =>
    q && COLLECTION.number.includes(q) ? [COLLECTION] : [],
  ),
}));
vi.mock("@/lib/purchasing/views", () => ({
  listPurchaseOrdersView: vi.fn(async () => []),
  listReceivingView: vi.fn(async () => []),
}));
vi.mock("@/lib/quotes/views", () => ({
  listQuotesView: vi.fn(async () => []),
  listSalesOrdersView: vi.fn(async () => []),
}));
vi.mock("@/lib/services/companies", () => ({
  listCustomers: vi.fn(async () => []),
  listSuppliers: vi.fn(async () => []),
  suggestCustomersByName: vi.fn(async () => []),
  suggestSuppliersByName: vi.fn(async () => []),
}));
vi.mock("@/lib/services/items", () => ({ listItems: vi.fn(async () => []) }));
vi.mock("@/lib/services/deliveries", () => ({
  searchDeliveries: vi.fn(async (q: string) =>
    q === "DR-005" || q === "DR-5" || q === "5" ? [DELIVERY] : [],
  ),
}));
vi.mock("@/lib/permissions", () => ({
  canSeeTin: vi.fn(() => false),
  canSeeCosts: vi.fn((u: { canSeeCosts?: boolean } | null) => !!u?.canSeeCosts),
}));

import { getTopSearchResults } from "@/app/(app)/search/groups";

const noCostUser = { id: "u1", active: true, canSeeCosts: false, role: "STAFF" } as never;
const costUser = { id: "u2", active: true, canSeeCosts: true, role: "ADMIN" } as never;

describe("search groups — collections (finding 200)", () => {
  it("finds a collection by its exact CR number", async () => {
    const { groups } = await getTopSearchResults("CR-2026-0009", costUser);
    const g = groups.find((x) => x.key === "collections");
    expect(g?.title).toBe("Collections");
    expect(g?.seeAllHref).toBe("/billing/collections?q=CR-2026-0009");
    expect(g?.hits).toHaveLength(1);
    expect(g?.hits[0]).toMatchObject({
      id: "col1",
      href: "/billing/collections/col1",
      primary: "CR-2026-0009",
      secondary: "Acme Corp",
      status: "Posted",
      amount: "₱20,000.00",
    });
  });

  it("fence: a role without cost access gets the collection hit with no cost data — amount is customer money, mirroring Billings", async () => {
    const { groups } = await getTopSearchResults("CR-2026-0009", noCostUser);
    const hit = groups.find((x) => x.key === "collections")?.hits[0];
    expect(hit).toBeDefined();
    // The only money on the hit is amountReceived (what the customer paid),
    // shown exactly as the Billings group shows its amount to every viewer.
    // No cost/margin/supplier-price field exists on the hit.
    expect(Object.keys(hit ?? {})).toEqual(["id", "href", "primary", "secondary", "status", "amount", "date"]);
    expect(hit?.amount).toBe("₱20,000.00");
  });

  it("non-match: an unrelated query returns no collections group", async () => {
    const { groups } = await getTopSearchResults("ZZ-NOMATCH-42", costUser);
    expect(groups.find((x) => x.key === "collections")).toBeUndefined();
  });
});

describe("search groups — deliveries (finding 200)", () => {
  it("finds a delivery by its DR booklet number (display-padded spelling)", async () => {
    const { groups } = await getTopSearchResults("DR-005", costUser);
    const g = groups.find((x) => x.key === "deliveries");
    expect(g?.title).toBe("Deliveries");
    expect(g?.hits).toHaveLength(1);
    expect(g?.hits[0]).toMatchObject({
      id: "del1",
      href: "/sales-orders/so1?tab=deliveries",
      primary: "DR-005",
      secondary: "SO-2026-0002 · Acme Corp",
      status: "Delivered",
    });
  });

  it("fence: a role without cost access gets the delivery hit with NO amount at all — deliveries carry no prices by design", async () => {
    const { groups } = await getTopSearchResults("DR-005", noCostUser);
    const hit = groups.find((x) => x.key === "deliveries")?.hits[0];
    expect(hit).toBeDefined();
    expect(hit?.amount).toBeUndefined();
    expect(Object.keys(hit ?? {})).not.toContain("amount");
  });

  it("non-match: an unrelated query returns no deliveries group", async () => {
    const { groups } = await getTopSearchResults("ZZ-NOMATCH-42", costUser);
    expect(groups.find((x) => x.key === "deliveries")).toBeUndefined();
  });
});
