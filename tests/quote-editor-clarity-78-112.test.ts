import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Step 5 task 7.8 (findings 78 + 112): quote editor clarity.
// 78 — the icon-only line controls (↑ ↓ ⌄ ✕) carried aria-labels only, so a
// sighted user hovering them got no name. They now carry visible titles,
// following the file's own convention (cf. title="Save the quote first").
// 112 — reproduced live on /quotes/new at the wave base head: the totals
// area showed "Cash we receive after withholding ₱0.00" TWICE (internal box
// + customer totals box) and a never-saved quote showed "Waiting for
// approval" (approvalStatus defaults to "PENDING" and the new-quote page
// passes no approvalStatus). Both legs fixed here.
const editor = readFileSync(
  path.join(process.cwd(), "src/components/docs/QuoteEditor.tsx"),
  "utf8",
);

const count = (needle: string) => editor.split(needle).length - 1;

describe("78: icon-only line controls carry visible titles", () => {
  it("move up/down buttons have titles in both desktop and phone line sets", () => {
    expect(count("title={`Move line ${idx + 1} up`}")).toBe(2);
    expect(count("title={`Move line ${idx + 1} down`}")).toBe(2);
  });

  it("the details toggle title says Show/Hide in both line sets", () => {
    expect(count("`Hide line ${idx + 1} details` : `Show line ${idx + 1} details`")).toBe(2);
  });

  it("remove line buttons have titles in both line sets", () => {
    expect(count("title={`Remove line ${idx + 1}`}")).toBe(2);
  });

  it("component remove and unlink buttons (same icon-only ✕ pattern) have titles", () => {
    expect(count("title={`Remove component ${cIdx + 1} from line ${idx + 1}`}")).toBe(2);
    expect(editor).toContain('title="Unlink product"');
  });
});

describe("112: no duplicate cash-after-withholding row, no approval wait on a new quote", () => {
  it("the editor renders the cash-after-withholding label exactly once", () => {
    // The surviving row is the customer totals box's bottom line — the
    // conclusion of its withholding breakdown. The INTERNAL ONLY box keeps
    // Supplier cost + Margin only.
    expect(count("{INTERNAL_CASH_AFTER_WH_LABEL}")).toBe(1);
  });

  it("the approval-wait span only renders for a saved quote", () => {
    expect(editor).toContain(
      '!isNew && quoteId && (approvalStatus === "PENDING" || approvalStatus === "REJECTED")',
    );
  });
});
