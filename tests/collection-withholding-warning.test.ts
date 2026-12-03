// Finding 1666 (Step 5 task 3.1, Major, HIGH RISK money): a ₱10,200
// withholding — 51% of a ₱20,000 billing — typed into the collection
// form's 2307 line posted with no warning; the form validated totals
// arithmetic only. Business withholding runs 1–6%, so the form now warns
// (never blocks) when the total withholding share of the settled amount
// passes a 15% ceiling — headroom above the ruled 6%, mirroring the
// warn-only credit-limit posture (CreditLimitWarning). The collector can
// still record the collection: a legitimate large deduction stays
// possible.
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CollectionForm, type OpenBillingRow } from "@/components/billing/CollectionForm";
import { withholdingWarningText } from "@/lib/billing/deductions";
import type { FormState } from "@/lib/validation/forms";

const read = (p: string) => readFileSync(path.resolve(__dirname, "..", p), "utf8");

describe("withholding share warning (finding 1666)", () => {
  it("is silent at the ruled business range (6% of the settled amount)", () => {
    expect(withholdingWarningText({ withholdingApplied: "1200.00", settledAmount: "20000.00" })).toBeNull();
  });

  it("is silent exactly at the 15% ceiling", () => {
    expect(withholdingWarningText({ withholdingApplied: "3000.00", settledAmount: "20000.00" })).toBeNull();
  });

  it("warns one centavo above the ceiling", () => {
    const text = withholdingWarningText({ withholdingApplied: "3000.01", settledAmount: "20000.00" });
    expect(text).not.toBeNull();
    expect(text).toContain("₱3,000.01");
  });

  it("the round's 51% case warns, naming the percentage and the amount", () => {
    const text = withholdingWarningText({ withholdingApplied: "10200.00", settledAmount: "20000.00" });
    expect(text).not.toBeNull();
    expect(text).toContain("51%");
    expect(text).toContain("₱10,200.00");
    expect(text).toContain("₱20,000.00");
  });

  it("is silent when nothing is withheld or nothing is settled", () => {
    expect(withholdingWarningText({ withholdingApplied: "0.00", settledAmount: "20000.00" })).toBeNull();
    expect(withholdingWarningText({ withholdingApplied: "10200.00", settledAmount: "0.00" })).toBeNull();
    expect(withholdingWarningText({ withholdingApplied: "", settledAmount: "" })).toBeNull();
  });
});

const billingWith = (codeAmount: string): OpenBillingRow => ({
  id: "b-1",
  invoiceNo: 7,
  number: "BL-2026-0007",
  dueDate: "2026-12-15",
  amount: "20000.00",
  balance: "20000.00",
  defaultRate: "0.0600",
  defaultAtc: "WC160",
  defaultCodes: [{ rate: "0.0600", atcCode: "WC160", amount: codeAmount }],
});

const action = async (): Promise<FormState> => ({});

function renderForm(codeAmount: string, amountReceived: string): string {
  return renderToStaticMarkup(
    createElement(CollectionForm, {
      action,
      customerId: "cust-1",
      customerName: "Acme Corp",
      defaults: { date: "2026-12-03", amountReceived, method: "CASH", receiptNo: "" },
      openBillings: [billingWith(codeAmount)],
      canEdit: true,
      canOverrideRates: false,
      atcOptions: [],
    }),
  );
}

describe("CollectionForm renders the withholding warning", () => {
  it("the 51% case (₱10,200 of ₱20,000) shows the warning before posting", () => {
    const html = renderForm("10200.00", "9800.00");
    expect(html).toContain("51%");
    expect(html).toContain("₱10,200.00");
    expect(html).toMatch(/alert warn/);
  });

  it("at the 15% ceiling (₱3,000 of ₱20,000) the form stays silent", () => {
    const html = renderForm("3000.00", "17000.00");
    expect(html).not.toContain("alert warn");
  });

  it("the warning never blocks: the submit stays enabled above the ceiling", () => {
    const html = renderForm("10200.00", "9800.00");
    // The Record collection button renders without the disabled attribute.
    expect(html).toMatch(/<button class="btn" type="submit">/);
    // And the source never wires the warning into the submit's disabled
    // condition — only the two hard errors (deductions, over-allocation) do.
    const src = read("src/components/billing/CollectionForm.tsx");
    const buttonLine = src.split("\n").find((l) => l.includes("disabled={pending"));
    expect(buttonLine).toBeDefined();
    expect(buttonLine).not.toMatch(/wh|Warning/);
  });
});
