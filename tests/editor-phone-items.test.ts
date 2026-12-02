import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Editor phone fix (Jerwin's feel-check finding on LIVE, 2026-12-02):
// the quote editor's phone card did not match the approved layout (Qty/Unit
// side-by-side, Price sharing its row with the total, line actions overlaid
// on the search field in a ~64x32px block), the SO/PO stacking blocks lost
// the cascade to the desktop column widths so controls rendered as 4-6px
// slivers, and the editor top bar clipped its hint spans at the right edge.
// These pins hold the CSS shape of the fix; behaviour is unchanged.
const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");

/** The declaration block that follows a selector (up to its closing brace). */
const blockAfter = (selector: string) => {
  const start = css.indexOf(selector);
  expect(start, `selector not found: ${selector}`).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf("}", start));
};

/** Whitespace-collapsed text, so pins survive a formatter reflow. */
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * The full @media (max-width: 640px) block that contains `selector`
 * (nearest preceding 640px media query, brace-matched to its close).
 * Assertions run against this slice, so a rule moved OUT of its phone
 * block fails the pin instead of passing on a global text match.
 */
const mediaBlockContaining = (selector: string) => {
  const at = css.indexOf(selector);
  expect(at, `selector not found: ${selector}`).toBeGreaterThan(-1);
  const start = css.lastIndexOf("@media (max-width: 640px)", at);
  expect(start, `no <=640px media block before: ${selector}`).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = css.indexOf("{", start); i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}") {
      depth--;
      if (depth === 0) return css.slice(start, i + 1);
    }
  }
  throw new Error(`unterminated media block for: ${selector}`);
};

/** The declaration block that follows a selector inside `source`. */
const blockIn = (source: string, selector: string) => {
  const start = source.indexOf(selector);
  expect(start, `selector not found in block: ${selector}`).toBeGreaterThan(-1);
  return source.slice(start, source.indexOf("}", start));
};

describe("editor phone fix — quote card", () => {
  it("switches desktop grid -> phone card at 767px, not 639px", () => {
    const start = css.indexOf("@media (max-width: 767px)");
    expect(start).toBeGreaterThan(-1);
    const block = css.slice(start, css.indexOf("}", css.indexOf(".quote-items-mobile", start)));
    expect(block).toContain(".quote-items-desktop");
    expect(block).toContain("display: none");
    expect(block).toContain(".quote-items-mobile");
    expect(block).toContain("display: block");
  });

  it("stacks Qty and Unit full-width (row3 is a single column)", () => {
    const block = blockAfter(".quote-line-card-row3 {");
    expect(block).toContain("grid-template-columns: minmax(0, 1fr);");
    expect(block).not.toContain("1.2fr");
  });

  it("puts Price full-width with the line total on its own row", () => {
    expect(blockAfter(".quote-line-card-price {")).toContain("flex-direction: column");
    const total = blockAfter(".quote-line-card-total {");
    expect(total).toContain("align-self: flex-end");
    expect(total).toContain("font-variant-numeric: tabular-nums");
  });

  it("keeps the line actions in flow (never overlaid) with >=40px hits", () => {
    const actions = blockAfter(".quote-line-card-actions {");
    expect(actions).not.toContain("position: absolute");
    expect(actions).toContain("display: flex");
    const btn = blockAfter(".quote-line-card-actions .btn-link {");
    expect(btn).toContain("min-width: 40px");
    expect(btn).toContain("min-height: 40px");
  });

  it("drops the description's old overlay reserve", () => {
    expect(blockAfter(".quote-line-card-desc {")).not.toContain("72px");
  });
});

describe("editor phone fix — SO/PO stacking cascade", () => {
  it("releases the desktop column widths inside the SO stacking block", () => {
    const block = mediaBlockContaining(".edit-table.so-items-edit td.col-kind,");
    for (const col of ["col-kind", "col-qty", "col-unit", "col-money", "col-supplier", "col-wh"]) {
      expect(block).toContain(`.edit-table.so-items-edit td.${col},`);
    }
    expect(squash(block)).toContain(
      squash(".edit-table.so-items-edit td.col-wh, .edit-table.so-items-edit td.line-actions { width: auto;"),
    );
  });

  it("gives the SO block the control-column guard (WH%/ATC stack, notes under the textarea)", () => {
    const block = mediaBlockContaining(".edit-table.so-items-edit td > * {");
    expect(blockIn(block, ".edit-table.so-items-edit td > * {")).toContain("grid-column: 2");
  });

  it("releases the desktop column widths inside the PO stacking block", () => {
    const block = mediaBlockContaining(".po-editor .edit-table.po-items-edit td.col-kind,");
    for (const col of ["col-kind", "col-qty", "col-unit", "col-money"]) {
      expect(block).toContain(`.po-editor .edit-table.po-items-edit td.${col},`);
    }
    expect(squash(block)).toContain(
      squash(
        ".po-editor .edit-table.po-items-edit td.col-actions, .po-editor .edit-table.po-items-edit td.line-actions { width: auto;",
      ),
    );
  });

  it("gives SO and PO line-action buttons >=40px hits in the stacking blocks", () => {
    const so = mediaBlockContaining(".edit-table.so-items-edit td.line-actions .btn-link {");
    expect(blockIn(so, ".edit-table.so-items-edit td.line-actions .btn-link {")).toContain("min-height: 40px");
    const po = mediaBlockContaining(".po-editor .edit-table.po-items-edit td.line-actions .btn-link {");
    expect(blockIn(po, ".po-editor .edit-table.po-items-edit td.line-actions .btn-link {")).toContain(
      "min-height: 40px",
    );
  });
});

describe("editor phone fix — top bar hints", () => {
  it("gives top-bar hint spans their own full-width row under the buttons", () => {
    const block = mediaBlockContaining(".edit-topbar .quote-sticky-buttons > span.small {");
    const rule = blockIn(block, ".edit-topbar .quote-sticky-buttons > span.small {");
    expect(rule).toContain("flex-basis: 100%");
    expect(rule).toContain("order: 10");
  });
});
