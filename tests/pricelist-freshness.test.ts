// Pricelist plan S5 (build item B5) — the §5.1 freshness classifier,
// pure half. §5.1 is a three-layer rule:
//
//   record layer — every cost record classifies by a precedence list
//     (first match wins): Unpriced → Stale (past valid_until) → Stale
//     (quote older than 45 days) → Order-basis → Aging → Fresh.
//   item layer — the GOVERNING SET is the ACTIVE records from the
//     latest applied list per vendor/brand that are not Stale; the
//     Item takes the most conservative state across that set, the
//     floor DP is its highest DP, and FIRM eligibility needs EVERY
//     governing record to sit on a committed list (§3.3).
//   validity layer — price_valid_until (K5) plus the K6 stop: Mode A
//     Fresh needs today ≤ price_valid_until − 2 business days, the
//     business-day count running on the ERP holiday-calendar setting.
//
// Acceptance pins in this file: AT-S1 (the precedence fixture table,
// multi-record Items, the empty set), AT-S2's pure half (FIRM
// impossible unless every governing record is committed), AT-S3 (the
// K6 stop at 2 business days over the holiday setting).
//
// The governing-set divergence from §4.7's floor screen is pinned
// consciously at the bottom: the classifier's governing set follows
// §5.1's letter (a missing-date record is Unpriced, not Stale, so it
// governs and drags the Item to Unpriced), while the floor screen
// keeps B4's pinned rule that a record with no usable dates cannot
// govern a PRICE. The classifier's state is the stricter output
// wherever they diverge — an Unpriced Item shows no price at all —
// so no public price can ride on the difference.

import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import {
  classifyCostRecord,
  classifyItemFreshness,
  computePriceValidUntil,
  isBusinessDay,
  k6Deadline,
  nextMonthlyRefreshDate,
  subtractBusinessDays,
  type FreshnessBatchInput,
  type FreshnessRecordInput,
} from "@/lib/pricelist/freshness";
import { highestGoverningDp } from "@/lib/pricelist/floor";

const TODAY = new Date("2027-01-15T00:00:00Z"); // a Friday
const d = (iso: string) => new Date(`${iso}T00:00:00Z`);

let seq = 0;
function rec(overrides: Partial<FreshnessRecordInput> = {}): FreshnessRecordInput {
  seq += 1;
  return {
    id: `rec-${seq}`,
    batchId: "batch-1",
    supplierCode: "CANON-T",
    dp: new Prisma.Decimal("1000.00"),
    vatUnsure: false,
    orderBasis: false,
    quoteDate: d("2027-01-10"),
    validUntil: d("2027-02-15"),
    status: "ACTIVE",
    ...overrides,
  };
}

function batch(overrides: Partial<FreshnessBatchInput> = {}): FreshnessBatchInput {
  return {
    id: "batch-1",
    supplierCode: "CANON-T",
    vendorBrand: "Canon",
    listDate: d("2027-01-05"),
    appliedAt: d("2027-01-06"),
    createdAt: d("2027-01-06"),
    status: "APPLIED",
    ...overrides,
  };
}

describe("§5.1 record layer — AT-S1 precedence table", () => {
  it("rule 1 Unpriced: either date missing, or VAT unsure", () => {
    expect(classifyCostRecord(rec({ validUntil: null }), TODAY)).toBe("UNPRICED");
    expect(classifyCostRecord(rec({ quoteDate: null }), TODAY)).toBe("UNPRICED");
    expect(classifyCostRecord(rec({ vatUnsure: true }), TODAY)).toBe("UNPRICED");
    // Rule 1 beats rule 2: VAT-unsure AND past valid_until is Unpriced.
    expect(classifyCostRecord(rec({ vatUnsure: true, validUntil: d("2027-01-14") }), TODAY)).toBe("UNPRICED");
  });

  it("rule 2/3 Stale: past valid_until, or quote older than 45 days", () => {
    expect(classifyCostRecord(rec({ validUntil: d("2027-01-14") }), TODAY)).toBe("STALE");
    expect(classifyCostRecord(rec({ quoteDate: d("2026-11-29"), validUntil: d("2027-03-01") }), TODAY)).toBe("STALE");
    // Stale beats Order-basis (rule 2 before rule 4).
    expect(classifyCostRecord(rec({ orderBasis: true, validUntil: d("2027-01-14") }), TODAY)).toBe("STALE");
  });

  it("rule 4 Order-basis beats rule 5 Aging", () => {
    expect(classifyCostRecord(rec({ orderBasis: true }), TODAY)).toBe("ORDER_BASIS");
    expect(classifyCostRecord(rec({ orderBasis: true, quoteDate: d("2026-12-06") }), TODAY)).toBe("ORDER_BASIS");
  });

  it("rule 5 Aging: within 7 days of valid_until, or quote 31–45 days old", () => {
    expect(classifyCostRecord(rec({ validUntil: d("2027-01-20") }), TODAY)).toBe("AGING");
    expect(classifyCostRecord(rec({ quoteDate: d("2026-12-15"), validUntil: d("2027-03-16") }), TODAY)).toBe("AGING");
    expect(classifyCostRecord(rec({ quoteDate: d("2026-12-01"), validUntil: d("2027-03-16") }), TODAY)).toBe("AGING");
  });

  it("rule 6 Fresh: quote ≤ 30 days AND valid_until more than 7 days away (boundaries inclusive)", () => {
    expect(classifyCostRecord(rec({ quoteDate: d("2026-12-16"), validUntil: d("2027-01-23") }), TODAY)).toBe("FRESH");
    expect(classifyCostRecord(rec(), TODAY)).toBe("FRESH");
  });
});

describe("§5.1 item layer — AT-S1 governing set and conservatism", () => {
  const base = {
    batches: [batch()],
    committedBatchIds: new Set<string>(),
    priceValidUntil: null,
    reviewFlag: false,
    today: TODAY,
    holidayYmds: new Set<string>(),
  };

  it("the empty set: no records at all → Unpriced; records but none governing → Stale", () => {
    const none = classifyItemFreshness({ ...base, records: [] });
    expect(none.itemState).toBe("UNPRICED");
    expect(none.governingRecordIds).toEqual([]);
    expect(none.firmEligible).toBe(false);
    expect(none.mappedPriceState).toBe("ON_QUOTATION");

    const staleOnly = classifyItemFreshness({ ...base, records: [rec({ validUntil: d("2027-01-14") })] });
    expect(staleOnly.itemState).toBe("STALE");
    expect(staleOnly.governingRecordIds).toEqual([]);
  });

  it("the Item takes the most conservative state across the governing set; floor DP is its highest DP", () => {
    const fresh = rec({ dp: new Prisma.Decimal("1000.00") });
    const aging = rec({ dp: new Prisma.Decimal("2000.00"), validUntil: d("2027-01-20") });
    const out = classifyItemFreshness({ ...base, records: [fresh, aging] });
    expect(out.itemState).toBe("AGING");
    expect(out.governingDp?.toFixed(2)).toBe("2000.00");
    expect(new Set(out.governingRecordIds)).toEqual(new Set([fresh.id, aging.id]));

    const withBasis = classifyItemFreshness({ ...base, records: [fresh, rec({ orderBasis: true })] });
    expect(withBasis.itemState).toBe("ORDER_BASIS");

    // A missing-date record is Unpriced, NOT Stale — it stays in the
    // governing set and drags the Item to Unpriced (§5.1's letter).
    const noDates = rec({ dp: new Prisma.Decimal("9000.00"), validUntil: null });
    const withUnpriced = classifyItemFreshness({ ...base, records: [fresh, noDates] });
    expect(withUnpriced.itemState).toBe("UNPRICED");
    expect(withUnpriced.governingDp?.toFixed(2)).toBe("9000.00");
  });

  it("only the LATEST applied list per vendor/brand governs", () => {
    const oldBatch = batch({ id: "batch-old", listDate: d("2027-01-05"), appliedAt: d("2027-01-06") });
    const newBatch = batch({ id: "batch-new", listDate: d("2027-02-01"), appliedAt: d("2027-02-02"), createdAt: d("2027-02-02") });
    const lenovoBatch = batch({ id: "batch-lenovo", supplierCode: "WSI-T", vendorBrand: "Lenovo", listDate: d("2027-01-05") });
    const oldRec = rec({ batchId: "batch-old", dp: new Prisma.Decimal("5000.00"), quoteDate: d("2027-01-05"), validUntil: d("2027-02-20") });
    const newRec = rec({ batchId: "batch-new", dp: new Prisma.Decimal("1000.00"), validUntil: d("2027-03-01") });
    const lenovoRec = rec({ batchId: "batch-lenovo", supplierCode: "WSI-T", dp: new Prisma.Decimal("7000.00"), validUntil: d("2027-03-01") });
    const out = classifyItemFreshness({
      ...base,
      batches: [oldBatch, newBatch, lenovoBatch],
      records: [oldRec, newRec, lenovoRec],
    });
    expect(new Set(out.governingRecordIds)).toEqual(new Set([newRec.id, lenovoRec.id]));
    expect(out.governingDp?.toFixed(2)).toBe("7000.00");
    expect(out.itemState).toBe("FRESH");

    // A superseded record never governs, even on the latest list.
    const superseded = rec({ batchId: "batch-new", status: "SUPERSEDED", dp: new Prisma.Decimal("9999.00") });
    const out2 = classifyItemFreshness({ ...base, batches: [newBatch], records: [newRec, superseded] });
    expect(out2.governingRecordIds).toEqual([newRec.id]);
  });

  it("AT-S2 (pure half): FIRM is impossible unless EVERY governing record is committed", () => {
    const a = rec({ batchId: "batch-1" });
    const b = rec({ batchId: "batch-2", supplierCode: "WSI-T" });
    const batches = [batch(), batch({ id: "batch-2", supplierCode: "WSI-T", vendorBrand: "Lenovo" })];
    const partial = classifyItemFreshness({ ...base, batches, records: [a, b], committedBatchIds: new Set(["batch-1"]) });
    expect(partial.firmEligible).toBe(false);
    expect(partial.mappedPriceState).toBe("INDICATIVE");
    const full = classifyItemFreshness({
      ...base,
      batches,
      records: [a, b],
      committedBatchIds: new Set(["batch-1", "batch-2"]),
      priceValidUntil: d("2027-02-15"),
    });
    expect(full.firmEligible).toBe(true);
    expect(full.mappedPriceState).toBe("FIRM");
  });
});

describe("§5.1 validity layer — AT-S3 the K6 stop at 2 business days", () => {
  it("business days skip weekends and the holiday setting's days", () => {
    const none = new Set<string>();
    expect(isBusinessDay(d("2027-01-15"), none)).toBe(true); // Friday
    expect(isBusinessDay(d("2027-01-16"), none)).toBe(false); // Saturday
    expect(isBusinessDay(d("2027-01-19"), new Set(["2027-01-19"]))).toBe(false); // holiday Tuesday
    expect(subtractBusinessDays(d("2027-01-18"), 1, none).toISOString()).toBe(d("2027-01-15").toISOString());
    expect(subtractBusinessDays(d("2027-01-15"), 0, none).toISOString()).toBe(d("2027-01-15").toISOString());
  });

  it("the K6 deadline is price_valid_until minus 2 business days", () => {
    // pvu Wednesday 2027-01-20 → deadline Monday 2027-01-18.
    expect(k6Deadline(d("2027-01-20"), new Set()).toISOString()).toBe(d("2027-01-18").toISOString());
    // A holiday on Tuesday 19 pushes the deadline back to Friday 15.
    expect(k6Deadline(d("2027-01-20"), new Set(["2027-01-19"])).toISOString()).toBe(d("2027-01-15").toISOString());
    // pvu on a Sunday: minus 2 business days lands on Thursday.
    expect(k6Deadline(d("2027-01-24"), new Set()).toISOString()).toBe(d("2027-01-21").toISOString());
  });

  it("Mode A Fresh holds at the deadline and stops after it; display FIRM survives inside the stop", () => {
    const input = {
      records: [rec()],
      batches: [batch()],
      committedBatchIds: new Set(["batch-1"]),
      priceValidUntil: d("2027-01-20"),
      reviewFlag: false,
      holidayYmds: new Set<string>(),
    };
    const atDeadline = classifyItemFreshness({ ...input, today: d("2027-01-18") });
    expect(atDeadline.withinK6Window).toBe(true);
    expect(atDeadline.modeAFresh).toBe(true);

    const insideStop = classifyItemFreshness({ ...input, today: d("2027-01-19") });
    expect(insideStop.withinK6Window).toBe(false);
    expect(insideStop.modeAFresh).toBe(false);
    expect(insideStop.pastPriceValidUntil).toBe(false);
    // §5.1's mapping: FIRM inside the K6 stop stays FIRM on display;
    // only Mode A turns off.
    expect(insideStop.mappedPriceState).toBe("FIRM");

    const past = classifyItemFreshness({ ...input, today: d("2027-01-21") });
    expect(past.pastPriceValidUntil).toBe(true);
    expect(past.mappedPriceState).toBe("ON_QUOTATION");
  });

  it("a review-flagged Item maps to ON_QUOTATION whatever its dates say (§5.3 step 1)", () => {
    const out = classifyItemFreshness({
      records: [rec()],
      batches: [batch()],
      committedBatchIds: new Set(["batch-1"]),
      priceValidUntil: d("2027-02-15"),
      reviewFlag: true,
      today: TODAY,
      holidayYmds: new Set<string>(),
    });
    expect(out.mappedPriceState).toBe("ON_QUOTATION");
  });

  it("no recorded price_valid_until → the K6 window cannot be certified (fail-safe)", () => {
    const out = classifyItemFreshness({
      records: [rec()],
      batches: [batch()],
      committedBatchIds: new Set(["batch-1"]),
      priceValidUntil: null,
      reviewFlag: false,
      today: TODAY,
      holidayYmds: new Set<string>(),
    });
    expect(out.withinK6Window).toBe(false);
    expect(out.modeAFresh).toBe(false);
    expect(out.pastPriceValidUntil).toBe(false);
  });
});

describe("price_valid_until — the K5 earliest-of formula", () => {
  it("is the earliest of set+15 days, the next monthly refresh, and the governing supplier valid_until", () => {
    expect(computePriceValidUntil(d("2027-01-10"), [d("2027-01-31")]).toISOString()).toBe(d("2027-01-25").toISOString());
    expect(computePriceValidUntil(d("2027-01-10"), [d("2027-01-20")]).toISOString()).toBe(d("2027-01-20").toISOString());
    expect(computePriceValidUntil(d("2027-01-10"), []).toISOString()).toBe(d("2027-01-25").toISOString());
    // The refresh limb bites when the set date is late in the month.
    expect(computePriceValidUntil(d("2027-01-20"), [d("2027-03-01")]).toISOString()).toBe(d("2027-02-01").toISOString());
    expect(nextMonthlyRefreshDate(d("2027-01-20")).toISOString()).toBe(d("2027-02-01").toISOString());
    expect(nextMonthlyRefreshDate(d("2027-12-15")).toISOString()).toBe(d("2028-01-01").toISOString());
  });
});

describe("the governing-screen re-pin (conscious, B5)", () => {
  it("the floor screen keeps B4's rule — a missing-date record cannot govern a price — while the classifier's state set follows §5.1", () => {
    const fresh = rec({ dp: new Prisma.Decimal("1000.00") });
    const noDates = rec({ dp: new Prisma.Decimal("9000.00"), validUntil: null });
    // Floor DP comes from the dated record only (B4 pin, unchanged).
    const floorShape = (dp: string, validUntil: Date | null) => ({
      status: "ACTIVE",
      dp: new Prisma.Decimal(dp),
      quoteDate: d("2027-01-10"),
      validUntil,
    });
    expect(
      highestGoverningDp([floorShape("1000.00", d("2027-02-15")), floorShape("9000.00", null)], TODAY)?.toFixed(2),
    ).toBe("1000.00");
    // The classifier still calls the Item Unpriced, so no price may be
    // shown at all — the divergence can never carry a live price.
    const out = classifyItemFreshness({
      records: [fresh, noDates],
      batches: [batch()],
      committedBatchIds: new Set(["batch-1"]),
      priceValidUntil: null,
      reviewFlag: false,
      today: TODAY,
      holidayYmds: new Set<string>(),
    });
    expect(out.itemState).toBe("UNPRICED");
    expect(out.mappedPriceState).toBe("ON_QUOTATION");
  });
});

describe("§5.1 governing set — fix round (PR #570 Major 2): a ROLLED_BACK list never governs", () => {
  it("the restored previous list governs again after a rollback; the rolled-back list is invisible to the classifier", () => {
    const oldBatch = batch({ id: "batch-rb-old", listDate: d("2027-01-05"), appliedAt: d("2027-01-06") });
    const rolledBack = batch({
      id: "batch-rb-new",
      listDate: d("2027-02-01"),
      appliedAt: d("2027-02-02"),
      createdAt: d("2027-02-02"),
      // A rolled-back batch keeps its appliedAt stamp (the journal
      // reads it) — only its STATUS removes it from governing.
      status: "ROLLED_BACK",
    });
    const oldRec = rec({ batchId: "batch-rb-old", dp: new Prisma.Decimal("2000.00"), quoteDate: d("2027-01-05"), validUntil: d("2027-02-20") });
    const rbRec = rec({ batchId: "batch-rb-new", dp: new Prisma.Decimal("2400.00"), quoteDate: d("2027-02-01"), validUntil: d("2027-03-01") });
    const out = classifyItemFreshness({
      records: [oldRec, rbRec],
      batches: [oldBatch, rolledBack],
      committedBatchIds: new Set<string>(),
      priceValidUntil: null,
      reviewFlag: false,
      today: TODAY,
      holidayYmds: new Set<string>(),
    });
    expect(out.governingRecordIds).toEqual([oldRec.id]);
    expect(out.governingDp?.toFixed(2)).toBe("2000.00");
    expect(out.itemState).toBe("FRESH");
  });
});
