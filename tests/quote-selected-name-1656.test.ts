import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Finding 1656 (Step 5 task 4.3): at phone width the quote editor's closed
// Business <select> sliced "HACIEN INFORMATION TECHNOLOGY S…" mid-word and
// the two HACIEN businesses — which differ exactly in that cut suffix —
// read identically; the Customer SearchPicker above it was likewise cut.
// A closed native select and a single-line input cannot wrap, so the full
// selected value repeats in a wrapping .quote-selected-name line under the
// control, phone widths only. These pins keep that line wired for every
// details-card picker whose value can be a long name. Fix round (F1, cold
// review of PR #453): the census extends to the line-item Supplier
// SearchPickers — line supplier and lot-component supplier, desktop and
// phone — which are closed pickers in the same editor carrying long names
// in a single-line input; they get the same repeated-name line, bound to
// the same supplier selection state the picker displays.
const editor = readFileSync(
  path.join(process.cwd(), "src/components/docs/QuoteEditor.tsx"),
  "utf8",
);
const css = readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8");

describe("quote editor closed selects stay identifiable at phone width (1656)", () => {
  it("the Business select repeats the full selected business name under the control", () => {
    expect(editor).toContain('className="quote-selected-name"');
    expect(editor).toContain("businesses.find((b) => b.id === businessId)?.name");
    expect(editor).toContain("`${ownCompanyName} (own company)`");
  });

  it("the Business select carries the full name as its title", () => {
    expect(editor).toContain('title={businessId ? (businesses.find((b) => b.id === businessId)?.name');
  });

  it("the Customer picker repeats the full customer name under the control", () => {
    expect(editor).toContain('{customer && <div className="quote-selected-name" aria-hidden="true">{customer.name}</div>}');
  });

  it("the Contact picker repeats the full contact name under the control", () => {
    expect(editor).toContain("contacts.find((c) => c.id === h.contactId)?.name");
  });


  it("the line Supplier pickers (desktop and phone) repeat the full supplier name under the control", () => {
    expect(editor).toContain("id={`sup-${i.key}`}");
    expect(editor).toContain("id={`m-sup-${i.key}`}");
    // Guard + body at each of the two instances.
    expect(editor.split("(s) => s.id === i.supplierId").length - 1).toBe(4);
    expect(editor).toContain("{(supplierList ?? []).find((s) => s.id === i.supplierId)?.name}");
  });

  it("the lot-component Supplier pickers (desktop and phone) repeat the full supplier name under the control", () => {
    expect(editor).toContain("id={`comp-sup-${c.key}`}");
    expect(editor).toContain("id={`m-comp-sup-${c.key}`}");
    // Guard + body at each of the two instances.
    expect(editor.split("(s) => s.id === c.supplierId").length - 1).toBe(4);
    expect(editor).toContain("{(supplierList ?? []).find((s) => s.id === c.supplierId)?.name}");
  });

  it("the supplier repeated-name lines render nothing when no supplier is picked", () => {
    expect(editor).toContain("i.supplierId && (supplierList ?? []).find((s) => s.id === i.supplierId)");
    expect(editor).toContain("c.supplierId && (supplierList ?? []).find((s) => s.id === c.supplierId)");
  });

  it("the repeated-name line is hidden above phone width and wraps on a phone", () => {
    const base = css.slice(css.indexOf(".quote-selected-name {"), css.indexOf(".quote-selected-name {") + 60);
    expect(base).toContain("display: none");
    const media = css.slice(css.indexOf("@media (max-width: 640px)", css.indexOf("Finding 1656")));
    expect(media).toContain(".quote-selected-name");
    expect(media).toContain("display: block");
    expect(media).toContain("overflow-wrap: break-word");
  });
});
