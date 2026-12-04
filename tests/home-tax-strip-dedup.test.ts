// Finding 151 / Step 5 task 7.15: the phone-only 1701Q strip at the top of
// IncomeTaxFilingsCard duplicated the card's first filing row — same form,
// same due date ("1701Q · Due May 15, 2025") — and linked to the same
// tax-calendar href as the card header's "Tax calendar →" link. It showed
// nothing the card's own rows lack (the rows add period, filed status and
// the Mark-as-filed action), so the strip was removed: the fact renders
// ONCE at phone width, in the filings list. These pins bite if the strip
// is re-added to the card.
//
// Follow-up (cold review of PR #485): the strip also had a FALLBACK text
// for the state where NO income-tax filing exists (both q1701 and a1701
// null) — the next tax deadline across ALL obligations (e.g. "NOV 16 ·
// Tax calendar"). In that state tax.dueDetail sat in a container that is
// display:none at every width, so the strip was the only visible rendering
// of that date. The fix renders the next-deadline fact once inside the
// card's empty state (class home-tax-next-deadline, tax.dueDetail), gated
// on the empty-filings condition so it can never duplicate the filing
// rows. The pins below bite both ways: removing the fallback render fails,
// and re-adding the strip fails.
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

  it("renders the next-deadline fallback inside the empty-filings state", () => {
    // The fallback element exists, carries tax.dueDetail, and sits inside
    // the empty-filings branch (after the "No income tax filings" line,
    // which itself follows the q1701/a1701 rows) — removing the fallback
    // render makes this fail.
    expect(card).toContain("home-tax-next-deadline");
    expect(card).toContain("Next tax deadline: {tax.dueDetail}");
    const emptyIdx = card.indexOf("No income tax filings to show.");
    const fallbackIdx = card.indexOf("home-tax-next-deadline");
    expect(emptyIdx).toBeGreaterThan(-1);
    expect(fallbackIdx).toBeGreaterThan(emptyIdx);
    // dueDetail now renders twice in source: the pre-existing hidden
    // selector container plus the visible empty-state fallback. Dropping
    // the fallback render drops this count to 1.
    expect(card.split("{tax.dueDetail}").length - 1).toBe(2);
  });

  it("gates the fallback on the empty state so filings never duplicate it", () => {
    // The fallback block is inside the !q1701 && !a1701 branch and guarded
    // by an actual next deadline — with filings present, no fallback line
    // renders and the strip stays absent (asserted above).
    const branchIdx = card.lastIndexOf("!filings?.q1701 && !filings?.a1701");
    const fallbackIdx = card.indexOf("home-tax-next-deadline");
    expect(branchIdx).toBeGreaterThan(-1);
    expect(fallbackIdx).toBeGreaterThan(branchIdx);
    expect(card).toContain("tax.dueYmd ?");
    expect(card).not.toContain("home-tax-strip");
  });
});
