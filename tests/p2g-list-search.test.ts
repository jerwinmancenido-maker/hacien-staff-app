import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

/**
 * P2-G census lock (#42): every list page's filter bar is classified in
 * docs/p2g-list-search-census.md as the shared search-pill pattern, the
 * txn-filters family, or a recorded deliberate difference. If a page's
 * bar changes shape, this lock fails until the census is updated.
 */
describe("P2-G #42 filter-bar census lock", () => {
  const SEARCH_PILL_LISTS = [
    "src/app/(app)/customers/page.tsx",
    "src/app/(app)/suppliers/page.tsx",
    "src/app/(app)/quotes/page.tsx",
    "src/app/(app)/sales-orders/page.tsx",
    "src/app/(app)/purchase-orders/page.tsx",
    "src/app/(app)/receiving/page.tsx",
    "src/app/(app)/contacts/page.tsx",
    "src/app/(app)/items/page.tsx",
  ];

  it("shared-pattern lists lead with a search-pill form", () => {
    for (const file of SEARCH_PILL_LISTS) {
      expect(read(file), file).toContain('className="search-pill"');
    }
  });

  it("contacts and items no longer hand-roll the old search-box bar", () => {
    for (const file of ["src/app/(app)/contacts/page.tsx", "src/app/(app)/items/page.tsx"]) {
      const src = read(file);
      expect(src, file).not.toContain('className="search-box"');
      expect(src, file).not.toContain('className="toolbar" method="get"');
    }
  });

  it("contacts keeps its Show inactive toggle, as a chip in the shared shape", () => {
    const src = read("src/app/(app)/contacts/page.tsx");
    expect(src).toContain("Showing inactive");
    expect(src).toContain("Show inactive");
    expect(src).toContain('name="inactive" value="1"');
  });

  it("items keeps its Show inactive toggle and history tab on the pill form", () => {
    const src = read("src/app/(app)/items/page.tsx");
    expect(src).toContain("Showing inactive");
    expect(src).toContain('name="showInactive" value="1"');
    expect(src).toContain('name="tab" value="history"');
  });

  it("recorded deliberate differences keep their own shape", () => {
    // Exact-description lookup forms (button is the action, not a filter).
    expect(read("src/app/(app)/items/history/page.tsx")).toContain("Show history");
    expect(read("src/app/(app)/items/compare/page.tsx")).toContain("Compare");
    // Transaction family: date/select filters with explicit submit.
    expect(read("src/app/(app)/payables/payments/page.tsx")).toContain("txn-filters");
    expect(read("src/app/(app)/billing/2307/page.tsx")).toContain("txn-filters");
    expect(read("src/app/(app)/payables/2307/page.tsx")).toContain("txn-filters");
    // Billing lists ride the shared BillingListFilters component.
    expect(read("src/app/(app)/billing/billings/page.tsx")).toContain("BillingListFilters");
    expect(read("src/app/(app)/billing/collections/page.tsx")).toContain("BillingListFilters");
  });

  it("the census doc records a verdict for every classified list", () => {
    const census = read("docs/p2g-list-search-census.md");
    for (const name of ["Customers", "Suppliers", "Quotes", "Sales orders", "Purchase orders", "Receiving", "Store orders", "Billings", "Collections", "Contacts", "Items"]) {
      expect(census, name).toContain(name);
    }
  });
});
