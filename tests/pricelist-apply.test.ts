// Pricelist plan S3 (B3) — pure helpers of the apply service.
//
// proposeFormulaPrice pins the §4.1 formula (selling price = DP ÷ 0.78,
// rounded UP to the next ₱10) on the plan's own worked examples;
// canonicalDecisions / decisionsDigest pin the review→apply binding:
// apply must run exactly the decision set a person reviewed (§3.1.1(b)).

import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import {
  canonicalDecisions,
  decisionsDigest,
  proposeFormulaPrice,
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
