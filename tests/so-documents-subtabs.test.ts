import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// SO Documents sub-tabs (Jerwin, 2026-12-05): the Documents tab shows one
// document type at a time behind a PillTabs row in the page's own tab
// style — Source | Billings | Collections | Delivery receipts |
// Purchase orders, each carrying its true count; Source is the default.
// The groups themselves (heading, count, None-yet line, shared list
// table) are the adoption-item-12 rendering, unchanged.

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const page = () => read("src/app/(app)/sales-orders/[id]/page.tsx");

describe("SO Documents sub-tabs", () => {
  it("declares the five document types in order, Source first", () => {
    expect(page()).toContain(
      'const DOC_TABS = ["source", "billings", "collections", "deliveries", "purchase-orders"] as const',
    );
  });

  it("reads the doc param and defaults an absent or unknown value to Source", () => {
    const src = page();
    expect(src).toContain("doc?: string");
    expect(src).toContain("doc: rawDoc");
    expect(src).toContain('DOC_TABS.includes(rawDoc as DocTab) ? (rawDoc as DocTab) : "source"');
  });

  it("renders a PillTabs row with each type's label, true count and deep link", () => {
    const src = page();
    expect(src).toContain('ariaLabel="Document types"');
    expect(src).toContain(
      '{ key: "source", label: "Source", count: sourceCount, href: `${base}?tab=documents&doc=source` }',
    );
    expect(src).toContain(
      '{ key: "billings", label: "Billings", count: billings.length, href: `${base}?tab=documents&doc=billings` }',
    );
    expect(src).toContain(
      '{ key: "collections", label: "Collections", count: collections.length, href: `${base}?tab=documents&doc=collections` }',
    );
    expect(src).toContain(
      '{ key: "deliveries", label: "Delivery receipts", count: deliveries.length, href: `${base}?tab=documents&doc=deliveries` }',
    );
    expect(src).toContain(
      '{ key: "purchase-orders", label: "Purchase orders", count: documentPurchaseOrders.length, href: `${base}?tab=documents&doc=purchase-orders` }',
    );
  });

  it("shows exactly one group at a time, each behind its own sub-tab", () => {
    const src = page();
    for (const key of ["source", "billings", "collections", "deliveries", "purchase-orders"]) {
      expect(src).toContain(`{docTab === "${key}" && (`);
    }
    // The groups themselves are unchanged.
    expect(src).toContain('<DocGroup label="Source" count={sourceCount}>');
    expect(src).toContain('<DocGroup label="Billings" count={billings.length}>');
    expect(src).toContain('<DocGroup label="Collections" count={collections.length}>');
    expect(src).toContain('<DocGroup label="Delivery receipts" count={deliveries.length}>');
    expect(src).toContain('<DocGroup label="Purchase orders" count={documentPurchaseOrders.length}>');
  });

  it("the Overview billing card's View billings link lands on the Billings sub-tab", () => {
    expect(page()).toContain(
      "<Link href={`${base}?tab=documents&doc=billings`}>View billings →</Link>",
    );
  });
});
