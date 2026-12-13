// Pricelist plan S3 (B3) — pure helpers of the apply service.
//
// proposeFormulaPrice pins the §4.1 formula (selling price = DP ÷ 0.78,
// rounded UP to the next ₱10) on the plan's own worked examples;
// canonicalDecisions / decisionsDigest pin the review→apply binding:
// apply must run exactly the decision set a person reviewed (§3.1.1(b)).

import { describe, expect, it } from "vitest";
import { Prisma, type PricelistImportRow } from "@prisma/client";
import {
  canonicalDecisions,
  decisionsDigest,
  proposeFormulaPrice,
  rowsDigest,
  type ApplyDecisions,
} from "@/lib/pricelist/apply";

describe("proposeFormulaPrice — §4.1 worked examples", () => {
  it("DP ₱1,600 → ₱2,060.00", () => {
    expect(proposeFormulaPrice(new Prisma.Decimal("1600"))?.toFixed(2)).toBe("2060.00");
  });

  it("DP ₱207,000 → ₱265,390.00", () => {
    expect(proposeFormulaPrice(new Prisma.Decimal("207000"))?.toFixed(2)).toBe("265390.00");
  });

  it("DP ₱147 → ₱190.00", () => {
    expect(proposeFormulaPrice(new Prisma.Decimal("147"))?.toFixed(2)).toBe("190.00");
  });

  it("an exact boundary is not rounded past itself: DP ₱780 → ₱1,000.00", () => {
    expect(proposeFormulaPrice(new Prisma.Decimal("780"))?.toFixed(2)).toBe("1000.00");
  });

  it("centavos round up through the formula: DP ₱123.46 → ₱160.00", () => {
    expect(proposeFormulaPrice(new Prisma.Decimal("123.46"))?.toFixed(2)).toBe("160.00");
  });

  it("no DP (unpriced) → no proposed price", () => {
    expect(proposeFormulaPrice(null)).toBeNull();
  });
});

describe("decisionsDigest — the review/apply binding", () => {
  const base: ApplyDecisions = {
    rows: [
      { rowId: "row-b", action: "apply", attachToItemId: "item-1" },
      { rowId: "row-a", action: "skip" },
      { rowId: "row-c", action: "apply", createItem: { unit: "pc", kind: "GOODS" }, firm: true },
    ],
  };

  it("is stable across row order and object key order", () => {
    const reordered: ApplyDecisions = {
      rows: [
        { firm: true, createItem: { kind: "GOODS", unit: "pc" }, action: "apply", rowId: "row-c" },
        { rowId: "row-a", action: "skip" },
        { attachToItemId: "item-1", action: "apply", rowId: "row-b" },
      ],
    };
    expect(decisionsDigest(reordered)).toBe(decisionsDigest(base));
    expect(canonicalDecisions(reordered)).toBe(canonicalDecisions(base));
  });

  it("changes when any decision changes", () => {
    const changed: ApplyDecisions = {
      rows: base.rows.map((r) => (r.rowId === "row-a" ? { ...r, action: "apply" as const } : r)),
    };
    expect(decisionsDigest(changed)).not.toBe(decisionsDigest(base));
    const firmDropped: ApplyDecisions = {
      rows: base.rows.map((r) => (r.rowId === "row-c" ? { ...r, firm: false } : r)),
    };
    expect(decisionsDigest(firmDropped)).not.toBe(decisionsDigest(base));
  });

  it("is a sha256 hex digest", () => {
    expect(decisionsDigest(base)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("rowsDigest — the review binds the staged ROWS too (Major B)", () => {
  const row = (over: Record<string, unknown> = {}): PricelistImportRow =>
    ({
      id: "row-1",
      batchId: "batch-1",
      rowNumber: 2,
      section: null,
      name: "Widget",
      distributorPartCode: "W-1",
      normalizedMpn: "W1",
      dp: new Prisma.Decimal("1000.00"),
      dpRaw: "1000",
      checkPrice: false,
      vatIncluded: true,
      vatUnsure: false,
      stockRemark: null,
      orderBasis: false,
      leadTimeDays: null,
      quoteDate: new Date("2027-01-05T00:00:00Z"),
      validUntil: new Date("2027-01-31T00:00:00Z"),
      unpriced: false,
      classification: "MATCHED_CHANGED",
      changeKinds: null,
      flags: null,
      matchedItemId: "item-1",
      matchedItemActive: true,
      matchedCostRecordId: null,
      suggestions: null,
      nearMatches: null,
      conflict: null,
      rejectReason: null,
      categorySuggestion: null,
      createdAt: new Date("2027-01-05T00:00:00Z"),
      updatedAt: new Date("2027-01-05T00:00:00Z"),
      ...over,
    }) as unknown as PricelistImportRow;

  it("is stable across row order", () => {
    const a = row();
    const b = row({ id: "row-2", distributorPartCode: "W-2", normalizedMpn: "W2" });
    expect(rowsDigest([b, a])).toBe(rowsDigest([a, b]));
  });

  it("changes when the DP changes", () => {
    expect(rowsDigest([row({ dp: new Prisma.Decimal("9999.00") })])).not.toBe(rowsDigest([row()]));
  });

  it("changes when the matched Item changes", () => {
    expect(rowsDigest([row({ matchedItemId: "item-2" })])).not.toBe(rowsDigest([row()]));
  });

  it("changes when the classification or the dates change", () => {
    expect(rowsDigest([row({ classification: "DATES_ONLY" })])).not.toBe(rowsDigest([row()]));
    expect(rowsDigest([row({ validUntil: new Date("2027-02-28T00:00:00Z") })])).not.toBe(rowsDigest([row()]));
  });
});
