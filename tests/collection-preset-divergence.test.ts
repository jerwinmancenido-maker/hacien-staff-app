// Finding 1667 (Step 5 task 3.2, Major, HIGH RISK money): the collection
// form presets WI640 @ 1% + WI157 @ 2% (= ₱600 on ₱20,000) from the
// customer's stored rates, but Jerwin's ruled forecast split is 1% + 5%
// (₱1,200) — and the difference was never shown. The defect is the
// silence, not the rates: this task SURFACES the divergence only. Which
// rates prefill does not change, and no stored customer rate is edited.
// The notice is warn-only, like the finding-1666 plausibility warning it
// sits beside, and it re-evaluates live as the form's rates are edited.
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CollectionForm, type OpenBillingRow } from "@/components/billing/CollectionForm";
import { presetDivergenceText } from "@/lib/billing/deductions";
import type { FormState } from "@/lib/validation/forms";

const read = (p: string) => readFileSync(path.resolve(__dirname, "..", p), "utf8");

const billing = (settledAmount: string, withholdingApplied: string, rates: string[]) => ({
  settledAmount,
  withholdingApplied,
  rates,
});

describe("preset divergence from the ruled 1% + 5% split (finding 1667)", () => {
  it("is silent when the preset equals the ruled split (1% + 5%)", () => {
    expect(
      presetDivergenceText({ billings: [billing("20000.00", "1200.00", ["0.0100", "0.0500"])] }),
    ).toBeNull();
  });

  it("is silent when the combined preset effect equals the ruled 6% by another split", () => {
    expect(
      presetDivergenceText({ billings: [billing("20000.00", "1200.00", ["0.0600"])] }),
    ).toBeNull();
    expect(
      presetDivergenceText({ billings: [billing("20000.00", "1200.00", ["0.0500", "0.0100"])] }),
    ).toBeNull();
  });

  it("the round's case shows the exact ₱ difference (preset 1% + 2% = ₱600 vs ruled ₱1,200 on ₱20,000)", () => {
    const text = presetDivergenceText({
      billings: [billing("20000.00", "600.00", ["0.0100", "0.0200"])],
    });
    expect(text).not.toBeNull();
    expect(text).toContain("1% + 5%");
    expect(text).toContain("₱600.00");
    expect(text).toContain("₱1,200.00");
    expect(text).toContain("a difference of ₱600.00");
    expect(text).toContain("₱20,000.00");
  });

  it("shows the difference the other way when the preset withholds more than the ruled split", () => {
    const text = presetDivergenceText({
      billings: [billing("20000.00", "2000.00", ["0.0500", "0.0500"])],
    });
    expect(text).not.toBeNull();
    expect(text).toContain("₱2,000.00");
    expect(text).toContain("₱1,200.00");
    expect(text).toContain("a difference of ₱800.00");
  });

  it("manual rate edits re-evaluate the notice", () => {
    // The preset as prefilled (1% + 2%) diverges.
    expect(
      presetDivergenceText({ billings: [billing("20000.00", "600.00", ["0.0100", "0.0200"])] }),
    ).not.toBeNull();
    // Staff correct the second line's rate to the ruled 5% — the notice clears.
    expect(
      presetDivergenceText({ billings: [billing("20000.00", "1200.00", ["0.0100", "0.0500"])] }),
    ).toBeNull();
    // A different manual edit (2% + 2%) still diverges, by the new exact amount.
    const edited = presetDivergenceText({
      billings: [billing("20000.00", "800.00", ["0.0200", "0.0200"])],
    });
    expect(edited).not.toBeNull();
    expect(edited).toContain("a difference of ₱400.00");
  });

  it("aggregates across billings being settled in the same collection", () => {
    const text = presetDivergenceText({
      billings: [
        billing("10000.00", "300.00", ["0.0100", "0.0200"]),
        billing("10000.00", "300.00", ["0.0100", "0.0200"]),
      ],
    });
    expect(text).not.toBeNull();
    expect(text).toContain("₱600.00");
    expect(text).toContain("₱1,200.00");
    expect(text).toContain("a difference of ₱600.00");
    expect(text).toContain("₱20,000.00");
  });

  it("rounds each billing's split effect to the nearest centavo", () => {
    const text = presetDivergenceText({
      billings: [billing("333.33", "10.00", ["0.0100", "0.0200"])],
    });
    expect(text).not.toBeNull();
    // The shown amounts are asserted, not just the difference: the exact
    // preset effect on ₱333.33 at 1% + 2% is ₱9.9999 and the ruled
    // effect at 6% is ₱19.9998, so half-up rounding shows ₱10.00 /
    // ₱20.00. Truncating each leg would show ₱9.99 / ₱19.99 while
    // leaving the difference at ₱10.00 — the difference alone cannot
    // catch that mutation.
    expect(text).toContain("withhold ₱10.00 of the ₱333.33");
    expect(text).toContain("that would be ₱20.00");
    expect(text).toContain("a difference of ₱10.00");
  });

  it("rounds per billing before summing — never truncated, never rounded once on the total", () => {
    // Two billings of ₱100.20 at the preset 1% + 2%: the exact preset
    // effect per billing is 300.6 centavos, so per-billing half-up gives
    // 301 + 301 = ₱6.02. Truncating each leg gives 300 + 300 = ₱6.00;
    // rounding once on the summed total gives round(601.2) = ₱6.01. Only
    // per-billing half-up shows ₱6.02. The ruled 6% effect per billing is
    // 601.2 centavos → 601 + 601 = ₱12.02 either way, so the difference
    // is ₱6.00 only under per-billing half-up.
    const text = presetDivergenceText({
      billings: [
        billing("100.20", "3.01", ["0.0100", "0.0200"]),
        billing("100.20", "3.01", ["0.0100", "0.0200"]),
      ],
    });
    expect(text).not.toBeNull();
    expect(text).toContain("withhold ₱6.02 of the ₱200.40");
    expect(text).toContain("that would be ₱12.02");
    expect(text).toContain("a difference of ₱6.00");
  });

  it("is silent when nothing is withheld, nothing is settled, or no usable rate is on the lines", () => {
    expect(
      presetDivergenceText({ billings: [billing("20000.00", "0.00", ["0.0100", "0.0200"])] }),
    ).toBeNull();
    expect(
      presetDivergenceText({ billings: [billing("0.00", "0.00", ["0.0100", "0.0200"])] }),
    ).toBeNull();
    expect(presetDivergenceText({ billings: [billing("20000.00", "600.00", [])] })).toBeNull();
    expect(
      presetDivergenceText({ billings: [billing("20000.00", "600.00", ["", ""])] }),
    ).toBeNull();
    expect(presetDivergenceText({ billings: [] })).toBeNull();
  });
});

const billingWith = (codes: { rate: string; atcCode: string; amount: string }[]): OpenBillingRow => ({
  id: "b-1",
  invoiceNo: 7,
  number: "BL-2026-0007",
  dueDate: "2026-12-15",
  amount: "20000.00",
  balance: "20000.00",
  defaultRate: codes[0]?.rate ?? "0.0000",
  defaultAtc: codes[0]?.atcCode ?? null,
  defaultCodes: codes,
});

const action = async (): Promise<FormState> => ({});

function renderForm(codes: { rate: string; atcCode: string; amount: string }[], amountReceived: string): string {
  return renderToStaticMarkup(
    createElement(CollectionForm, {
      action,
      customerId: "cust-1",
      customerName: "Acme Corp",
      defaults: { date: "2026-12-03", amountReceived, method: "CASH", receiptNo: "" },
      openBillings: [billingWith(codes)],
      canEdit: true,
      canOverrideRates: false,
      atcOptions: [],
    }),
  );
}

// The round's preset: WI640 @ 1% (₱200) + WI157 @ 2% (₱400) on a ₱20,000
// billing, fully settled (cash ₱19,400 + withholding ₱600).
const PRESET_CODES = [
  { rate: "0.0100", atcCode: "WI640", amount: "200.00" },
  { rate: "0.0200", atcCode: "WI157", amount: "400.00" },
];

// The same billing preset at the ruled split: 1% (₱200) + 5% (₱1,000).
const RULED_CODES = [
  { rate: "0.0100", atcCode: "WI640", amount: "200.00" },
  { rate: "0.0500", atcCode: "WV010/WV020", amount: "1000.00" },
];

describe("CollectionForm renders the preset-divergence notice", () => {
  it("the round's preset (1% + 2%) shows the ₱600 difference before posting", () => {
    const html = renderForm(PRESET_CODES, "19400.00");
    expect(html).toContain("Check the 2307 split");
    expect(html).toContain("1% + 5%");
    expect(html).toContain("a difference of ₱600.00");
    expect(html).toMatch(/alert warn/);
  });

  it("a preset equal to the ruled split (1% + 5%) shows nothing", () => {
    const html = renderForm(RULED_CODES, "18800.00");
    expect(html).not.toContain("Check the 2307 split");
    expect(html).not.toContain("alert warn");
  });

  it("editing the preset rates to the ruled split silences the notice (re-evaluation)", () => {
    // Same billing, same settlement — only the second line's rate changed
    // from the preset 2% to the ruled 5%.
    const before = renderForm(PRESET_CODES, "19400.00");
    const after = renderForm(RULED_CODES, "18800.00");
    expect(before).toContain("a difference of ₱600.00");
    expect(after).not.toContain("Check the 2307 split");
  });

  it("the notice never blocks: the submit stays enabled while it shows", () => {
    const html = renderForm(PRESET_CODES, "19400.00");
    expect(html).toMatch(/<button class="btn" type="submit">/);
    const src = read("src/components/billing/CollectionForm.tsx");
    const buttonLine = src.split("\n").find((l) => l.includes("disabled={pending"));
    expect(buttonLine).toBeDefined();
    expect(buttonLine).not.toMatch(/presetDivergence/);
  });
});
