import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Finding 604 (Step 5 task 7.19): the SO Aging rows were not clickable
// through to the order and the sortable columns showed no sort state.
// The page is a server component, so both legs are pinned at source and
// proven live by the build-719 captures: rows carry the app's server-table
// clickable pattern (the same .clickable / stretched-link mechanics the
// billings and collections lists use), and the sortable headers render
// the main lists' sort treatment (aria-sort + the .sort arrow) driven by
// the pure sortSoAging in lib/sales-orders/aging.ts (unit-tested there).
const page = readFileSync(join(process.cwd(), "src/app/(app)/sales-orders/aging/page.tsx"), "utf8");

describe("SO aging page — clickable rows + visible sort state (finding 604)", () => {
  it("rows are clickable through to the sales order (stretched-link pattern)", () => {
    expect(page).toContain('className="clickable row-has-link"');
    expect(page).toContain('<a href={`/sales-orders/${r.id}`} className="row-stretched-link" tabIndex={-1} aria-hidden />');
    expect(page).toContain('<Link className="link" href={`/sales-orders/${r.id}`}>{r.number}</Link>');
  });

  it("sortable headers carry the main lists' sort state (aria-sort + .sort arrow)", () => {
    expect(page).toContain('aria-sort={active ? (sortDir === "asc" ? "ascending" : "descending") : undefined}');
    expect(page).toContain('<span className="sort" aria-hidden>');
    expect(page).toContain('sortDir === "asc" ? "↑" : "↓"');
  });

  it("the page sorts through the shared pure sorter, validated against the sortable set", () => {
    expect(page).toContain("SO_AGING_SORT_KEYS.includes(s.sort as SoAgingSortKey)");
    expect(page).toContain("sortSoAging(view, sortKey, sortDir)");
    for (const col of ["number", "customer", "date", "total"]) {
      expect(page).toContain(`colKey="${col}"`);
    }
  });

  it("phone width: the aging tables reset the sticky first cell so the stretched link spans the row", () => {
    // At <=640px globals.css makes every scrolling list's first cell
    // position: sticky, and a positioned cell becomes the containing block
    // for the row's absolute inset:0 stretched link — the link shrank to
    // the first cell and taps on the rest of the row did nothing (the main
    // lists' phone-cards layout resets the first cell to static; this
    // scrolling table applies the same reset, scoped to .aging-table).
    // Source pin: the page is a server component and the mechanism is a
    // CSS containing-block rule, so the live 390px link-box measurement in
    // the fix-round captures is the behavioural proof.
    expect(page).toContain(
      "@media (max-width: 640px) { .table-wrap table.list.aging-table th:first-child, .table-wrap table.list.aging-table td:first-child { position: static; } }",
    );
  });

  it("days open, billed and left to bill stay plain (not sortable) headers", () => {
    expect(page).toContain('<th className="num">Days open</th>');
    expect(page).toContain('<th className="num col-phone-hide col-tab-hide">Billed</th>');
    expect(page).toContain('<th className="num">Left to bill</th>');
    expect(page).not.toContain('colKey="days"');
    expect(page).not.toContain('colKey="billed"');
    expect(page).not.toContain('colKey="left"');
  });
});
