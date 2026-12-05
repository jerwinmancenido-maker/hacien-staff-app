// Release 22 task B4 — supplier TIN masking (follow-up to finding 162).
// PR #487 masked CUSTOMER TINs on the customers list + top-search Customers
// group; its cold review flagged the mirror image for SUPPLIERS, confirmed
// in code: the suppliers list and the top-search Suppliers group rendered
// the supplier TIN unmasked. These tests pin every new call point, plus
// the kept-full detail surfaces the census names.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

const SUPPLIER = {
  id: "sup1",
  name: "Acme Supply Co",
  tin: "010-123-456-00001",
  active: true,
};

vi.mock("@/lib/billing/views", () => ({
  BILLING_STATUS_LABELS: { OPEN: "Open", PARTIALLY_PAID: "Partially paid", PAID: "Paid", VOID: "Void" },
  COLLECTION_STATUS_LABELS: { POSTED: "Posted", VOID: "Void" },
  listBillings: vi.fn(async () => []),
  listCollections: vi.fn(async () => []),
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
  listSuppliers: vi.fn(async ({ q }: { q?: string }) =>
    q && SUPPLIER.name.toLowerCase().includes(q.toLowerCase()) ? [SUPPLIER] : [],
  ),
  suggestCustomersByName: vi.fn(async () => []),
  suggestSuppliersByName: vi.fn(async () => []),
}));
vi.mock("@/lib/services/items", () => ({ listItems: vi.fn(async () => []) }));
vi.mock("@/lib/services/deliveries", () => ({ searchDeliveries: vi.fn(async () => []) }));
vi.mock("@/lib/permissions", () => ({
  canSeeTin: vi.fn(() => true),
  canSeeCosts: vi.fn((u: { canSeeCosts?: boolean } | null) => !!u?.canSeeCosts),
}));

import { getTopSearchResults } from "@/app/(app)/search/groups";

const tinUser = { id: "u1", active: true, canSeeCosts: false, role: "ADMIN" } as never;

describe("top-search Suppliers group — supplier TIN masked (B4)", () => {
  it("shows only the masked tail as the hit secondary, never the full TIN", async () => {
    const { groups } = await getTopSearchResults("Acme", tinUser);
    const g = groups.find((x) => x.key === "suppliers");
    expect(g?.hits).toHaveLength(1);
    expect(g?.hits[0]?.secondary).toBe("•••• 0001");
    expect(g?.hits[0]?.secondary).not.toContain("010");
    expect(JSON.stringify(g)).not.toContain(SUPPLIER.tin);
  });
});

const read = (rel: string) => readFileSync(path.resolve(__dirname, "..", rel), "utf8");

describe("suppliers list call points — supplier TIN masked (B4)", () => {
  const src = read("src/app/(app)/suppliers/page.tsx");

  it("masks the row subtitle", () => {
    expect(src).toContain("{maskTin(x.tin)}");
  });

  it("masks the TIN meta value (tile view)", () => {
    expect(src).toContain('value: x.tin ? maskTin(x.tin)');
  });

  it("masks sortValues.tin (RecordList is a client component: sort values ship in the payload)", () => {
    expect(src).toContain('tin: showTin ? maskTin(x.tin)');
  });

  it("leaves no raw supplier TIN rendering on the list surface", () => {
    expect(src).not.toContain("{x.tin}");
    expect(src).not.toContain("value: x.tin ?? ");
    expect(src).not.toContain("tin: showTin ? (x.tin");
  });
});

describe("kept-full surfaces stay full (B4 census)", () => {
  it("supplier record page header keeps the full TIN behind canSeeTin", () => {
    const src = read("src/app/(app)/suppliers/[id]/page.tsx");
    expect(src).toContain("TIN: $" + "{supplier.tin}");
    expect(src).toContain("canSeeTin(user)");
  });

  it("supplier overview keeps the full TIN behind its canSeeTin gate", () => {
    const src = read("src/components/SupplierOverview.tsx");
    expect(src).toContain("{supplier.tin ??");
    expect(src).toContain("canSeeTin ? (");
  });
});
