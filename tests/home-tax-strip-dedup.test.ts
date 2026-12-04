// Finding 151 / Step 5 task 7.15: the phone-only 1701Q strip at the top of
// IncomeTaxFilingsCard duplicated the card's first filing row — same form,
// same due date ("1701Q · Due May 15, 2025") — and linked to the same
// tax-calendar href as the card header's "Tax calendar →" link. It showed
// nothing the card's own rows lack (the rows add period, filed status and
// the Mark-as-filed action), so the strip was removed: the fact renders
// ONCE at phone width, in the filings list. These pins bite if the strip
// is re-added to the card.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const card = readFileSync(
  join(process.cwd(), "src/components/home/IncomeTaxFilingsCard.tsx"),
  "utf8",
);

describe("Home income-tax card: 1701Q fact renders once (no duplicate phone strip)", () => {
  it("renders no phone strip element in the card", () => {
    expect(card).not.toContain("home-tax-strip");
    expect(card).not.toContain("home-tax-strip-text");
    expect(card).not.toContain("home-tax-strip-arrow");
  });

  it("does not render the strip label in the card", () => {
    expect(card).not.toContain("stripLabel");
  });

  it("keeps the filings list that carries the fact once", () => {
    expect(card).toContain("income-tax-filings-list");
    expect(card).toContain("IncomeTaxFilingRow");
    expect(card).toContain("filings.q1701");
    expect(card).toContain("filings.a1701");
  });

  it("keeps the header tax-calendar link (the strip's only destination)", () => {
    expect(card).toContain("home-tax-head");
    expect(card).toContain("Tax calendar");
    expect(card).toContain("href={tax.href}");
  });
});
