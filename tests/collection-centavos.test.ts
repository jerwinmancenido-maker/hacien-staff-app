// Centavos regression guard (unit half) — the typed-amount validation
// and the pure centavo math behind Record Collection.
// Pins: a typed amount with more than 2 decimals is REJECTED by
// validation (never rounded), and unapplied / balance math is exact
// to the centavo. The service-level storage pins live in
// tests/db/collection-centavos.db.test.ts.

import { describe, expect, it } from "vitest";
import { billingBalance, unappliedCash } from "@/lib/billing/status";
import { collectionInputSchema } from "@/lib/validation/billing";

const baseCollection = {
  customerId: "cust-1",
  date: "2027-03-15",
  method: "CASH" as const,
  reference: "",
  checkBank: "",
  checkDate: "",
  receiptNo: "",
  notes: "",
  allocations: [],
};

describe("record collection — typed amount validation (centavos)", () => {
  it("rejects a >2dp amountReceived (10.005) instead of rounding it", () => {
    const parsed = collectionInputSchema.safeParse({ ...baseCollection, amountReceived: "10.005" });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.some((i) => /up to 2 decimals/.test(i.message))).toBe(true);
    }
  });

  it("rejects a >2dp cashApplied allocation (10.005)", () => {
    const parsed = collectionInputSchema.safeParse({
      ...baseCollection,
      amountReceived: "10.00",
      allocations: [{ billingId: "bill-1", cashApplied: "10.005", withholdingApplied: "0" }],
    });
    expect(parsed.success).toBe(false);
  });

  it("accepts centavo-exact amounts verbatim (90364.80, 0.01, 0.99)", () => {
    for (const amountReceived of ["90364.80", "0.01", "0.99", "100.5", "100.00"]) {
      const parsed = collectionInputSchema.safeParse({ ...baseCollection, amountReceived });
      expect(parsed.success, amountReceived).toBe(true);
      if (parsed.success) expect(parsed.data.amountReceived).toBe(amountReceived);
    }
  });
});

describe("record collection — pure centavo math", () => {
  it("unappliedCash is centavo-exact: 90364.80 received and applied leaves 0.00", () => {
    expect(unappliedCash("90364.80", ["90364.80"])).toBe("0.00");
    expect(unappliedCash("150.25", ["100.00"])).toBe("50.25");
    expect(unappliedCash("100.99", ["100.99"])).toBe("0.00");
  });

  it("billingBalance is centavo-exact: 200.01 - 100.99 = 99.02", () => {
    expect(billingBalance("200.01", { cashApplied: "100.99", withholdingApplied: "0.00" })).toBe("99.02");
    expect(billingBalance("90364.80", { cashApplied: "90364.80", withholdingApplied: "0.00" })).toBe("0.00");
    expect(billingBalance("0.99", { cashApplied: "0.99", withholdingApplied: "0.00" })).toBe("0.00");
  });
});
