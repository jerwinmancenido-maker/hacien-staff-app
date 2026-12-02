import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

// Finding 1365 (fix plan F-7) wiring pins, in the style of
// tests/top-search.test.ts: supplier spelling tolerance on the suppliers
// list + global search, and the item catalogue inside global search.
describe("finding 1365 wiring (F-7)", () => {
  it("suppliers list empty state offers Did-you-mean supplier suggestions, fallback only", () => {
    const src = read("src/app/(app)/suppliers/page.tsx");
    expect(src).toContain("suggestSuppliersByName");
    expect(src).toContain("rawSuppliers.length === 0 ? await suggestSuppliersByName(s.q) : []");
    expect(src).toContain("Did you mean:");
    expect(src).toContain("/suppliers/${sg.id}");
  });

  it("global search offers supplier suggestions on a fully empty result, fallback only", () => {
    // P3-F: the suggestion calls live in the shared search core
    // (search/groups.ts); the page still renders the suggestion links.
    const src = read("src/app/(app)/search/groups.ts");
    const page = read("src/app/(app)/search/page.tsx");
    expect(src).toContain("suggestSuppliersByName");
    expect(src).toContain("groups.length === 0 ? await suggestSuppliersByName(q) : []");
    expect(page).toContain("/suppliers/${s.id}");
  });

  it("global search includes the item catalogue (an exact SKU finds the item)", () => {
    // P3-F: the item group is built in the shared search core now.
    const src = read("src/app/(app)/search/groups.ts");
    expect(src).toContain("listItems({ q, take: TOP_SEARCH_GROUP_LIMIT })");
    expect(src).toContain("See all in Items →");
    expect(src).toContain("/items?cq=");
    expect(src).toContain("`/items/${r.id}`");
  });

  it("the supplier suggestion service wraps the shared engine over active suppliers", () => {
    const src = read("src/lib/services/companies.ts");
    expect(src).toContain("export async function suggestSuppliersByName");
    expect(src).toContain("db.supplier.findMany");
    expect(src).toContain("rankNameSuggestions(q, rows)");
  });
});
