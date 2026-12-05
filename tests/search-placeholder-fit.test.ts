// Step 5 task 7.12 (findings 111 + 229, D30 family): long list search
// placeholders clipped mid-word. The fix shortens ONLY the placeholders
// that clip, to fit their narrowest rendered width, keeping the fields
// each search actually covers (the full field list stays in each input's
// sr-only label where one exists).
//
// Measured on a live instance at base d3d15e4b (canvas text width in the
// input's own computed font vs the input's usable inner width):
//   .search-pill input: 244px usable @16px (390) / 198px @13px (1280)
//   .search-box input:  232px usable @16px (390) / 194px @14px (1280)
//   expenses .filters input: 232px @16px (390) / 194px @14px (1280)
// Clipping at BOTH widths before the fix: Items catalog, Contacts,
// Sales orders, Purchase orders, Customers, Receiving (both forms),
// Expenses, Items compare + Items history lookups. Fitting at both
// widths and therefore UNCHANGED: Quotes, Suppliers, SO aging, SO
// dispatch, Items history tab, Receiving claims, Payments, Billings,
// Collections, Billing home. The shared GLOBAL_SEARCH_PLACEHOLDER is
// task 6.2's truthful global text and is not touched here.
//
// These pins bite on revert: restoring any old placeholder text (or
// dropping a shortened one) fails this file.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(path.join(process.cwd(), rel), "utf8");

/** file -> [old (clipping) placeholder, new (fitting) placeholder] */
const SHORTENED: Record<string, [string, string][]> = {
  "src/app/(app)/items/page.tsx": [
    ["Search name, brand, model, SKU", "Name, brand, model, SKU"],
  ],
  "src/app/(app)/contacts/page.tsx": [
    ["Search name, email, phone or company", "Name, email, phone, company"],
  ],
  "src/app/(app)/sales-orders/page.tsx": [
    ["Search SO no., buyer PO, customer, or serial", "Search SO/PO/customer/serial"],
  ],
  "src/app/(app)/customers/page.tsx": [
    ["Search by name, TIN, or contact phone", "Search name, TIN, or phone"],
  ],
  "src/app/(app)/purchase-orders/page.tsx": [
    ["Search PO no., supplier or SO no.", "Search PO, supplier, SO no."],
  ],
  "src/app/(app)/receiving/page.tsx": [
    ["Search PO no., supplier, or serial", "Search PO no., supplier, serial"],
  ],
  "src/app/(app)/cash/expenses/page.tsx": [
    ["Search number, payee, receipt…", "Search no., payee, receipt"],
  ],
  "src/app/(app)/items/compare/page.tsx": [
    ["Type the item description exactly", "Exact item description"],
  ],
  "src/app/(app)/items/history/page.tsx": [
    ["Type the item description exactly", "Exact item description"],
  ],
};

/** Placeholders measured as already fitting at 390 and 1280 — this task
 *  must not churn them. file -> placeholder texts still rendered there. */
const UNCHANGED_FIT: Record<string, string[]> = {
  "src/app/(app)/quotes/page.tsx": ["Search QT no. or customer"],
  "src/app/(app)/suppliers/page.tsx": ["Search by name or TIN"],
  "src/app/(app)/sales-orders/aging/page.tsx": ["Search SO no. or customer"],
  "src/app/(app)/sales-orders/dispatch/page.tsx": ["Search SO no. or customer"],
  "src/app/(app)/payables/payments/page.tsx": ["Search number, reference, supplier"],
  "src/app/(app)/billing/billings/page.tsx": ["Search number, customer, booklet no."],
  "src/app/(app)/billing/collections/page.tsx": ["Search number, receipt, customer"],
};

describe("task 7.12 — clipping list search placeholders are shortened", () => {
  for (const [file, pairs] of Object.entries(SHORTENED)) {
    it(`${file} renders the shortened placeholder, never the clipping one`, () => {
      const src = read(file);
      for (const [oldText, newText] of pairs) {
        expect(src, `${file} new placeholder`).toContain(`placeholder="${newText}"`);
        expect(src, `${file} old placeholder`).not.toContain(`placeholder="${oldText}"`);
      }
    });
  }

  // Fix round (cold review of 5a410b3): the first shortening dropped
  // "company", a field listAllContacts really searches (customer.name /
  // supplier.name) and named nowhere else in the Contacts UI. The pin
  // therefore also forbids that intermediate text.
  it("contacts never renders the company-dropping intermediate placeholder", () => {
    const src = read("src/app/(app)/contacts/page.tsx");
    expect(src).not.toContain('placeholder="Search name, email, or phone"');
  });

  it("receiving shortens BOTH PO/supplier/serial forms (awaiting + history/warranty)", () => {
    const src = read("src/app/(app)/receiving/page.tsx");
    const occurrences = src.split('placeholder="Search PO no., supplier, serial"').length - 1;
    expect(occurrences).toBe(2);
    // The claims form's short placeholder already fit and stays.
    expect(src).toContain('placeholder="Search claims"');
  });

  it("items history tab placeholder already fit and stays", () => {
    const src = read("src/app/(app)/items/page.tsx");
    expect(src).toContain('placeholder="Search item description"');
  });
});

describe("task 7.12 — placeholders that already fit are not churned", () => {
  for (const [file, texts] of Object.entries(UNCHANGED_FIT)) {
    it(`${file} keeps its fitting placeholder`, () => {
      const src = read(file);
      for (const text of texts) {
        expect(src, `${file} placeholder`).toContain(text);
      }
    });
  }
});

// ---------------------------------------------------------------------------
// Release 22 task B6 (finding 763, N-21 leg — the leg 7.12 left open):
// Driver C (run 125) could not confirm the Contacts placeholder unclipped
// (within ~2px of the inner edge at both widths), and the 6.2 global
// enumeration was cut off mid-word on both global surfaces. B6 census
// (canvas measureText in each input's computed font, rendered instance at
// staging 9e5defc): tightest list margins were Contacts 15.7px @1280 /
// 18.7px @390, Receiving 17.8 @1280, Sales orders 18.2 @390; the global
// enumeration measured -374.7px (TopbarSearch @1280), -153.3px (Finder
// @1280), -409.7px / -420.7px @390. Fix: list pills grow (300px min-width
// on desktop; full toolbar row on phone widths) and the global placeholder
// becomes the summary pinned in search-affordances.test.ts. These pins
// bite on revert: shrinking the pill back or dropping the phone rule
// fails this file.
describe("task B6 — search-pill text space is grown so placeholders fit with margin", () => {
  it("the desktop pill is 300px minimum, not the borderline 260px", () => {
    const css = read("src/app/globals.css");
    expect(css).toMatch(/\.search-pill \{[^}]*min-width: calc\(300px/);
    expect(css).not.toMatch(/\.search-pill \{[^}]*min-width: calc\(260px/);
  });

  it("on phone widths the toolbar pill takes the full row", () => {
    const css = read("src/app/globals.css");
    expect(css).toMatch(/\.toolbar \.search-pill \{\s*flex: 1 1 100%;/);
  });

  // Cold-review fix (B6): flex-basis 100% alone did not stop the pill
  // overflowing — the base rule's 300px min-width floor still applied,
  // and at a 320px viewport the toolbar content box is only 288px.
  // The phone rule must reset that floor (capped at 100% of the row);
  // dropping the reset fails this pin.
  it("on phone widths the toolbar pill resets the 300px min-width floor so it cannot overflow its row", () => {
    const css = read("src/app/globals.css");
    expect(css).toMatch(
      /\.toolbar \.search-pill \{\s*flex: 1 1 100%;[^}]*min-width: min\(calc\(300px \* var\(--ui-scale, 1\)\), 100%\);/,
    );
  });
});
