// FIX 6 — two CollectionForm defects (Bugbot Mediums on the Release 11
// batch):
//  A. The 2307 ATC picker keyed its options by ATC alone, so when one ATC
//     carries two rates, the second rate was unselectable and any pick
//     overwrote the line's rate with the first catalogue row's — the
//     submitted allocCodeRate on the 2307 line could be wrong.
//  B. Editing a 2307 code line recomputed the row's withholding but never
//     adjusted an auto-filled cash take, so correcting a certificate after
//     the auto-fill left cash + withholding over the billing's balance
//     (the service refused at submit — a confusing late error).
// The behaviour is pinned through the pure helpers the form now uses; the
// wiring (composite option values, the hand-touched exemption, the
// submit-blocking over-applied flag) is pinned by render + source checks —
// the same pattern as tests/collection-deposit.test.ts.
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  CollectionForm,
  atcOptionValue,
  atcSelectValue,
  type OpenBillingRow,
} from "@/components/billing/CollectionForm";
import { rederivedCashAfterCodesEdit } from "@/lib/billing/allocations";
import {
  distributeSettlementOnly,
  normaliseDeductions,
  settlementOnlyTotal,
  settlementProof,
} from "@/lib/billing/deductions";
import type { FormState } from "@/lib/validation/forms";

const read = (p: string) => readFileSync(path.resolve(__dirname, "..", p), "utf8");

// One ATC (WI640) at two rates — the catalogue shape the new-collection
// page's `${atc}|${rate}` dedupe anticipates.
const atcOptions = [
  { atc: "WI640", rate: "0.0100", label: "Goods · WI640 · 1%" },
  { atc: "WI640", rate: "0.0500", label: "Goods, government · WI640 · 5%" },
  { atc: "WC160", rate: "0.0200", label: "Services · WC160 · 2%" },
];

describe("ATC picker keeps the rate (Fix A)", () => {
  it("identifies an option by ATC + rate, not ATC alone", () => {
    expect(atcOptionValue(atcOptions[0]!)).toBe("WI640|0.0100");
    expect(atcOptionValue(atcOptions[1]!)).toBe("WI640|0.0500");
    expect(atcOptionValue(atcOptions[0]!)).not.toBe(atcOptionValue(atcOptions[1]!));
  });

  it("the picker's value names the line's own rate when one ATC has two", () => {
    expect(atcSelectValue(atcOptions, { atc: "WI640", rate: "0.0500" })).toBe("WI640|0.0500");
    expect(atcSelectValue(atcOptions, { atc: "WI640", rate: "0.0100" })).toBe("WI640|0.0100");
    // Rate formatting from the prefill need not match the catalogue's 4dp.
    expect(atcSelectValue(atcOptions, { atc: "WI640", rate: "0.05" })).toBe("WI640|0.0500");
    // A blank line, or a rate the catalogue no longer carries, picks nothing.
    expect(atcSelectValue(atcOptions, { atc: "WI640", rate: "" })).toBe("");
    expect(atcSelectValue(atcOptions, { atc: "", rate: "" })).toBe("");
    expect(atcSelectValue(atcOptions, { atc: "WI640", rate: "0.0300" })).toBe("");
  });

  it("picking the second rate submits that rate as the line's rate", () => {
    // The picker's onChange resolves the chosen option by its composite
    // value — this same lookup — and setCodeRateAtc writes that option's
    // rate into the line, which the hidden allocCodeRate input submits.
    const picked = atcOptions.find((o) => atcOptionValue(o) === "WI640|0.0500");
    expect(picked?.rate).toBe("0.0500");
    // The old ATC-only lookup landed on the first row for the ATC instead.
    expect(atcOptions.find((o) => o.atc === "WI640")?.rate).toBe("0.0100");
  });

  it("renders the picker on the line's own rate and submits it", () => {
    const billing: OpenBillingRow = {
      id: "b-1",
      invoiceNo: 7,
      number: "BL-2026-0007",
      dueDate: "2026-12-15",
      amount: "10000.00",
      balance: "10000.00",
      defaultRate: "0.0500",
      defaultAtc: "WI640",
      defaultCodes: [{ rate: "0.0500", atcCode: "WI640", amount: "" }],
    };
    const action = async (): Promise<FormState> => ({});
    const html = renderToStaticMarkup(
      createElement(CollectionForm, {
        action,
        customerId: "cust-1",
        customerName: "Acme Corp",
        defaults: { date: "2026-11-30", amountReceived: "", method: "CASH", receiptNo: "" },
        openBillings: [billing],
        canEdit: true,
        canOverrideRates: false,
        atcOptions,
      }),
    );
    // The hidden inputs carry the line's rate to the service.
    expect(html).toContain('name="allocCodeRate" value="0.0500"');
    // The 5% option is the selected one; the 1% option for the same ATC is not.
    expect(html).toMatch(/<option value="WI640\|0\.0500"[^>]*selected/);
    expect(html).not.toMatch(/<option value="WI640\|0\.0100"[^>]*selected/);
    // Both rates for the ATC are offered, keyed by the composite value.
    expect(html).toContain('value="WI640|0.0100"');
    expect(html).toContain('value="WI640|0.0500"');
  });
});

describe("certificate edits re-derive auto-filled cash (Fix B)", () => {
  it("cash ₱9,400 + withholding ₱600, certificate corrected to ₱800 → cash ₱9,200, applied stays ₱10,000", () => {
    const cash = rederivedCashAfterCodesEdit({
      prevCash: "9400.00",
      prevWithholding: "600.00",
      newWithholding: "800.00",
      balance: "10000.00",
      amountReceived: "10000.00",
      otherCash: "0.00",
    });
    expect(cash).toBe("9200.00");
    expect(Number(cash) + 800).toBe(10000);
  });

  it("clearing the certificate gives the whole applied total back to cash", () => {
    expect(
      rederivedCashAfterCodesEdit({
        prevCash: "9400.00",
        prevWithholding: "600.00",
        newWithholding: "",
        balance: "10000.00",
        amountReceived: "10000.00",
        otherCash: "0.00",
      }),
    ).toBe("10000.00");
  });

  it("amount first, certificate second: the certificate no longer eats the cash (Errands R2 item 2)", () => {
    // ₱5,000 received typed first on a ₱10,000 billing (auto-filled cash
    // ₱5,000), then the ₱600 certificate is entered. The old applied-total
    // rule re-derived the cash to ₱4,400 and stranded ₱600 as unapplied
    // credit; the certificate-first order posts cash ₱5,000 + WHT ₱600.
    const cash = rederivedCashAfterCodesEdit({
      prevCash: "5000.00",
      prevWithholding: "",
      newWithholding: "600.00",
      balance: "10000.00",
      amountReceived: "5000.00",
      otherCash: "0.00",
    });
    expect(cash).toBe("5000.00");
    // Applied ₱5,600, remaining ₱4,400, and the cash still sums to the
    // amount received — no unapplied credit is created.
    expect(Number(cash) + 600).toBe(5600);
    expect(10000 - (Number(cash) + 600)).toBe(4400);
    expect(Number(cash)).toBe(5000);
  });

  it("amount first on a full payment: cash + certificate over the balance trims by the excess only", () => {
    // ₱10,000 received typed first (auto-filled cash ₱10,000), then the
    // ₱600 certificate: the pair passes the balance by ₱600, so the cash
    // trims by exactly that excess — the same ₱9,400 the certificate-first
    // auto-fill takes.
    expect(
      rederivedCashAfterCodesEdit({
        prevCash: "10000.00",
        prevWithholding: "",
        newWithholding: "600.00",
        balance: "10000.00",
        amountReceived: "10000.00",
        otherCash: "0.00",
      }),
    ).toBe("9400.00");
  });

  it("a small auto-filled take keeps its cash when a bigger certificate is typed against it", () => {
    // This row took the last ₱100 of a ₱10,000 collection (earlier rows
    // hold the other ₱9,900). The old rule zeroed its cash when a ₱600
    // certificate was typed (100 + 0 − 600 < 0); the cash is real money
    // received, so it stays and the certificate adds on top.
    expect(
      rederivedCashAfterCodesEdit({
        prevCash: "100.00",
        prevWithholding: "0.00",
        newWithholding: "600.00",
        balance: "10000.00",
        amountReceived: "10000.00",
        otherCash: "9900.00",
      }),
    ).toBe("100.00");
  });

  it("never goes negative — a certificate that takes the whole balance leaves cash blank", () => {
    expect(
      rederivedCashAfterCodesEdit({
        prevCash: "9400.00",
        prevWithholding: "600.00",
        newWithholding: "10000.00",
        balance: "10000.00",
        amountReceived: "10000.00",
        otherCash: "0.00",
      }),
    ).toBe("");
    expect(
      rederivedCashAfterCodesEdit({
        prevCash: "9400.00",
        prevWithholding: "600.00",
        newWithholding: "12000.00",
        balance: "10000.00",
        amountReceived: "10000.00",
        otherCash: "0.00",
      }),
    ).toBe("");
  });

  it("is capped by the cash still unallocated from the amount received", () => {
    // Another row already holds ₱500 of the ₱10,000 received, so this row's
    // cash can rise to ₱9,500 at most even though its applied total is ₱10,000.
    expect(
      rederivedCashAfterCodesEdit({
        prevCash: "9400.00",
        prevWithholding: "600.00",
        newWithholding: "100.00",
        balance: "10000.00",
        amountReceived: "10000.00",
        otherCash: "500.00",
      }),
    ).toBe("9500.00");
  });

  it("is capped at the billing's balance", () => {
    expect(
      rederivedCashAfterCodesEdit({
        prevCash: "10000.00",
        prevWithholding: "600.00",
        newWithholding: "0.00",
        balance: "10000.00",
        amountReceived: "10600.00",
        otherCash: "0.00",
      }),
    ).toBe("10000.00");
  });
});

describe("Fix 6 wiring in the form", () => {
  const src = read("src/components/billing/CollectionForm.tsx");

  it("setCodes re-derives cash only for rows whose cash was not hand-typed", () => {
    expect(src).toContain("touched.has(billingIndex)");
    expect(src).toContain("rederivedCashAfterCodesEdit({");
    expect(src).toContain("? row.cash");
  });

  it("setCodes passes the billing's reserved settlement share to the re-derivation", () => {
    expect(src).toContain("settledShare: settledShare > 0 ? settledShare.toFixed(2)");
    expect(src).toContain("settlementOnlyOf(dedRows)");
  });

  it("an over-applied row blocks submit on the form's error surface", () => {
    expect(src).toContain("overAllocError");
    expect(src).toContain("disabled={pending || !!dedError || !!overAllocError}");
    expect(src).toContain("lower the cash or the 2307 total");
  });

  it("the ATC picker is keyed by ATC + rate end to end", () => {
    expect(src).toContain("value={atcSelectValue(atcOptions, code)}");
    expect(src).toContain("atcOptionValue(o) === ev.target.value");
    expect(src).not.toContain("value={o.atc}");
  });
});

// COMBINED (PR #392 x PR #398 merge): a billing partly settled by a
// settlement-only deduction row, then its 2307 certificate is corrected.
// The two fixes meet in this row: #398's computeAlloc reserved the
// settlement share out of the cash take, and #392's setCodes re-derivation
// (recomputed as the auto-fill's take, with the reserved share passed in)
// must leave that share its room — so the share must still fit exactly
// afterwards and the live proof must still balance to the billing's
// balance. Pinned through the same exported helpers the form calls, in
// the form's own order.
describe("settlement-only share survives a certificate edit (combined)", () => {
  it("cash re-derives against the corrected certificate and the placed share still settles the billing in full", () => {
    const rows = normaliseDeductions({
      deductions: [{ kind: "OTHER", label: "Settled by agreement", amount: "1000.00", cashAffecting: false }],
    });
    const settleTotal = settlementOnlyTotal(rows);
    expect(settleTotal).toBe("1000.00");

    // Auto-fill (computeAlloc's arithmetic): balance 10000, certificate
    // 600 -> share room 9400, share 1000, cash take 8400.
    const placedBefore = distributeSettlementOnly(settleTotal, [
      { billingId: "b-1", room: (10000 - 8400 - 600).toFixed(2) },
    ]);
    expect(placedBefore).toEqual([{ billingId: "b-1", amount: "1000.00" }]);
    expect(
      settlementProof({
        cashApplied: "8400.00",
        withholdingApplied: "600.00",
        rows,
        settledWithoutCash: "1000.00",
      }).applied,
    ).toBe("10000.00");

    // Certificate corrected 600 -> 800: the auto-filled cash re-derives
    // as the auto-fill's take under the new lines — balance 10000, less
    // the corrected certificate 800, less the reserved share 1000 —
    // capped by the ₱8,400 received: 8200.
    const cash = rederivedCashAfterCodesEdit({
      prevCash: "8400.00",
      prevWithholding: "600.00",
      newWithholding: "800.00",
      balance: "10000.00",
      amountReceived: "8400.00",
      otherCash: "0.00",
      settledShare: "1000.00",
    });
    expect(cash).toBe("8200.00");

    // The share still fits exactly in the room the corrected row leaves,
    // and the proof still balances to the billing's full balance.
    const placedAfter = distributeSettlementOnly(settleTotal, [
      { billingId: "b-1", room: (10000 - Number(cash) - 800).toFixed(2) },
    ]);
    expect(placedAfter).toEqual([{ billingId: "b-1", amount: "1000.00" }]);
    const proof = settlementProof({
      cashApplied: cash,
      withholdingApplied: "800.00",
      rows,
      settledWithoutCash: placedAfter[0]!.amount,
    });
    expect(proof.applied).toBe("10000.00");
    expect(proof.settled).toBe("1000.00");
    expect(proof.cash).toBe("8200.00");
  });
});
