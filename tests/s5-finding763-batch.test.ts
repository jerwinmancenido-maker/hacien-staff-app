import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { gracePeriodLabel, pastDueGraceLabel } from "@/lib/billing/dates";
import { showLineWithholding } from "@/components/docs/DocParts";

// Finding 763 (Step 5 task 6.9): the batch filing's five still-reproducing
// points — N-8 (grace plural), N-13 (bare "WH 0%" line), N-22 (Reminders
// empty-state voices), N-23 (tax calendar FORM/DESCRIPTION duplication),
// N-24 (Payables whole-app disclaimer). The other eleven points were closed
// by evidence in the task's enumeration (hidden_files/build-69-enumeration.md);
// N-21 stays open under 763 for the delta round.

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

describe("finding 763 N-8: grace wording is pluralised, one helper for both billing surfaces", () => {
  it("pluralises day/days by the grace value", () => {
    expect(pastDueGraceLabel(0)).toBe("Past due + 0 days grace");
    expect(pastDueGraceLabel(1)).toBe("Past due + 1 day grace");
    expect(pastDueGraceLabel(7)).toBe("Past due + 7 days grace");
  });

  it("pluralises the AR aging subtitle grace wording the same way", () => {
    expect(gracePeriodLabel(0)).toBe("Grace period: 0 days.");
    expect(gracePeriodLabel(1)).toBe("Grace period: 1 day.");
    expect(gracePeriodLabel(7)).toBe("Grace period: 7 days.");
    const aging = read("src/app/(app)/billing/aging/page.tsx");
    expect(aging).toContain("gracePeriodLabel(summary.graceDays)");
    expect(aging).not.toContain("Grace period: ${summary.graceDays} days.");
  });

  it("both billing stat cards render the helper, not the singular-only literal", () => {
    for (const rel of ["src/app/(app)/billing/page.tsx", "src/app/(app)/billing/aging/page.tsx"]) {
      const src = read(rel);
      expect(src).toContain("pastDueGraceLabel(summary.graceDays)");
      expect(src).not.toContain("{summary.graceDays} day grace");
    }
  });
});

describe("finding 763 N-13: the per-line WH note only shows when it says something", () => {
  it("hides a stored 0% rate with no ATC (the bare 'WH 0%' case)", () => {
    expect(showLineWithholding({ withholdingRate: "0", withholdingAtc: null })).toBe(false);
    expect(showLineWithholding({ withholdingRate: "0.00", withholdingAtc: null })).toBe(false);
    expect(showLineWithholding({ withholdingRate: null, withholdingAtc: null })).toBe(false);
    expect(showLineWithholding({ withholdingRate: undefined, withholdingAtc: undefined })).toBe(false);
  });

  it("still shows a real rate, and an ATC code even at 0%", () => {
    expect(showLineWithholding({ withholdingRate: "0.01", withholdingAtc: null })).toBe(true);
    expect(showLineWithholding({ withholdingRate: "0", withholdingAtc: "WB082" })).toBe(true);
    expect(showLineWithholding({ withholdingRate: null, withholdingAtc: "WB082" })).toBe(true);
  });

  it("the items table gates the WH line on the predicate", () => {
    expect(read("src/components/docs/DocParts.tsx")).toContain("{showLineWithholding(i) && (");
  });
});

describe("finding 763 N-22: Reminders empty states speak in one parallel voice", () => {
  const src = read("src/app/(app)/reminders/page.tsx");

  it("uses parallel 'No … reminders' empties and drops 'Nothing done yet'", () => {
    expect(src).toContain('"No overdue reminders."');
    expect(src).toContain('"No done reminders yet."');
    expect(src).not.toContain("Nothing done yet");
    expect(src).not.toContain("Nothing overdue.");
  });
});

describe("finding 763 N-23: tax calendar FORM column no longer duplicates DESCRIPTION", () => {
  const src = read("src/components/books/TaxCalendarDesktopBody.tsx");

  it("renders the description exactly once (its own column)", () => {
    expect(src.match(/r\.description/g)).toHaveLength(1);
    expect(src).toContain('<td className="tax-cal-desc">');
    expect(src).not.toContain("tax-cal-plain");
  });

  it("the FORM cell carries the form code only", () => {
    expect(src).toContain('<td className="tax-cal-form">\n          <b>{r.form}</b>\n        </td>');
  });
});

describe("finding 763 N-24: the Payables disclaimer is scoped to Payables", () => {
  const src = read("src/app/(app)/payables/page.tsx");

  it("no longer claims the whole app never sends email", () => {
    expect(src).toContain("Payables never connects to a bank or emails suppliers.");
    expect(src).not.toContain("Payables never connects to a bank and sends no email.");
    expect(src).not.toContain("The app never connects to a bank or sends email.");
  });
});
