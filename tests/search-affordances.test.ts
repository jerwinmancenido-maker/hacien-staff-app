// Step 5 task 6.2 (findings 201 Major + 204): search affordances tell the
// truth. (201) Both global search surfaces render ONE shared placeholder
// constant that names the FINAL coverage of the search groups (after task
// 6.1 added collections + deliveries) — the old "Search quotes, SOs,
// customers…" text survives nowhere. (204) The four submit-on-Enter lists
// (Quotes, Sales orders, Purchase orders, Customers) carry the visible
// "Press Enter to search" hint inside their search form; the live-filter
// lists (Billings / Collections via BillingListFilters) carry NO hint —
// the hint is exactly the visible difference between the two behaviours.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GLOBAL_SEARCH_PLACEHOLDER } from "@/lib/search/top-search";
import { SEARCH_SUBMIT_HINT_TEXT } from "@/components/SearchSubmitHint";

const read = (rel: string) => readFileSync(path.join(process.cwd(), rel), "utf8");

const COVERAGE_TERMS = [
  "quotes",
  "SOs",
  "billings",
  "collections",
  "deliveries",
  "POs",
  "items",
  "suppliers",
  "receiving",
  "customers",
];

describe("201: the global search placeholder names the final coverage, written once", () => {
  it("the shared constant names every group the search actually covers", () => {
    for (const term of COVERAGE_TERMS) {
      expect(GLOBAL_SEARCH_PLACEHOLDER).toContain(term);
    }
    expect(GLOBAL_SEARCH_PLACEHOLDER.startsWith("Search ")).toBe(true);
  });

  it("the constant's coverage matches the groups the search core builds", () => {
    const groups = read("src/app/(app)/search/groups.ts");
    for (const title of [
      "Quotes",
      "Sales orders",
      "Billings",
      "Collections",
      "Deliveries",
      "Purchase Orders",
      "Items",
      "Suppliers",
      "Receiving",
      "Customers",
    ]) {
      expect(groups).toContain(`title: "${title}"`);
    }
  });

  it("both global surfaces render the shared constant, not a literal", () => {
    for (const rel of ["src/components/TopbarSearch.tsx", "src/components/FinderPalette.tsx"]) {
      const src = read(rel);
      expect(src).toContain("placeholder={GLOBAL_SEARCH_PLACEHOLDER}");
      expect(src).toContain("GLOBAL_SEARCH_PLACEHOLDER");
    }
  });

  it("the old short placeholder text survives nowhere in src", () => {
    const surfaces = [
      "src/components/TopbarSearch.tsx",
      "src/components/FinderPalette.tsx",
      "src/lib/search/top-search.ts",
    ];
    for (const rel of surfaces) {
      expect(read(rel)).not.toContain('placeholder="Search quotes, SOs, customers');
    }
  });
});

const SUBMIT_LISTS: Record<string, string> = {
  quotes: "src/app/(app)/quotes/page.tsx",
  "sales-orders": "src/app/(app)/sales-orders/page.tsx",
  "purchase-orders": "src/app/(app)/purchase-orders/page.tsx",
  customers: "src/app/(app)/customers/page.tsx",
};

describe("204: submit-on-Enter lists carry the hint; live-filter lists do not", () => {
  it("the hint text is the plain instruction", () => {
    expect(SEARCH_SUBMIT_HINT_TEXT).toBe("Press Enter to search");
  });

  for (const [name, rel] of Object.entries(SUBMIT_LISTS)) {
    it(`${name}: the hint sits in the toolbar right after the search form — never inside the pill`, () => {
      const src = read(rel);
      const formStart = src.indexOf('<form className="search-pill"');
      const formEnd = src.indexOf("</form>", formStart);
      const hintAt = src.indexOf("<SearchSubmitHint />", formStart);
      const inputAt = src.indexOf('name="q"', formStart);
      expect(formStart).toBeGreaterThan(-1);
      expect(inputAt).toBeGreaterThan(formStart);
      expect(inputAt).toBeLessThan(formEnd);
      // Beside the pill, not inside it: inside, the hint steals input width
      // and clips the placeholder mid-word (D30 family, seen in captures).
      expect(hintAt).toBeGreaterThan(formEnd);
      expect(src.slice(formEnd, hintAt)).not.toContain("<Link");
      expect(src).toContain('import { SearchSubmitHint } from "@/components/SearchSubmitHint";');
    });
  }

  it("the four lists still submit (server form, no live onChange filter on the search input)", () => {
    for (const rel of Object.values(SUBMIT_LISTS)) {
      const src = read(rel);
      const formStart = src.indexOf('<form className="search-pill"');
      const formEnd = src.indexOf("</form>", formStart);
      const form = src.slice(formStart, formEnd);
      expect(form).toContain('role="search"');
      expect(form).not.toContain("onChange");
    }
  });

  it("Billings / Collections stay live-filtered and carry no hint", () => {
    const filters = read("src/components/billing/BillingListFilters.tsx");
    expect(filters).toContain("onChange");
    expect(filters).toContain("onSearchChange");
    expect(filters).not.toContain("SearchSubmitHint");
    for (const rel of ["src/app/(app)/billing/billings/page.tsx", "src/app/(app)/billing/collections/page.tsx"]) {
      expect(read(rel)).not.toContain("SearchSubmitHint");
    }
  });
});
