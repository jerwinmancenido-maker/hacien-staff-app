// Centavos regression guard (unit half) — the typed-amount validation
// and the pure centavo math behind Record Collection.
// Pins: a typed amount with more than 2 decimals is REJECTED by
// validation (never rounded), and unapplied / balance math is exact
// to the centavo. The service-level storage pins live in
// tests/db/collection-centavos.db.test.ts.

import { describe, expect, it } from "vitest";
import { billingBalance, unappliedCash } from "@/lib/billing/status";
import { collectionInputSchema, parseCollectionForm } from "@/lib/validation/billing";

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

describe("record collection — entry layer (parseCollectionForm)", () => {
  // Browser-shaped FormData mirroring CollectionForm.tsx field names exactly:
  // customerId/date/method/amountReceived/receiptNo plus the allocation
  // hidden/typed fields allocBillingId/allocCash/allocWithholding/allocRate/allocAtc.
  function collectionForm(amountReceived: string, cashApplied: string) {
    const form = new FormData();
    form.set("customerId", "cust-1");
    form.set("date", "2027-03-15");
    form.set("method", "CASH");
    form.set("reference", "");
    form.set("checkBank", "");
    form.set("checkDate", "");
    form.set("receiptNo", "OR-CENT-ENTRY-1");
    form.set("amountReceived", amountReceived);
    form.set("feeAmount", "");
    form.set("cashAccountId", "");
    form.set("notes", "");
    form.append("allocBillingId", "bill-1");
    form.append("allocCash", cashApplied);
    form.append("allocWithholding", "0");
    form.append("allocRate", "");
    form.append("allocAtc", "");
    return form;
  }

  it("passes 90364.80 through the entry layer verbatim — amountReceived and allocation cashApplied", () => {
    const parsed = parseCollectionForm(collectionForm("90364.80", "90364.80"));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.data.amountReceived).toBe("90364.80");
      expect(parsed.data.amountReceived).not.toBe("90365");
      expect(parsed.data.amountReceived).not.toBe("90365.00");
      expect(parsed.data.allocations).toHaveLength(1);
      expect(parsed.data.allocations[0]?.cashApplied).toBe("90364.80");
    }
  });

  it("rejects a >2dp amountReceived (90364.805) at the entry layer with the up-to-2-decimals error", () => {
    const parsed = parseCollectionForm(collectionForm("90364.805", "90364.80"));
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.fieldErrors.amountReceived).toMatch(/up to 2 decimals/);
    }
  });

  it("rejects a >2dp amountReceived (10.005) at the entry layer", () => {
    const parsed = parseCollectionForm(collectionForm("10.005", "10.00"));
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.fieldErrors.amountReceived).toMatch(/up to 2 decimals/);
    }
  });

  it("passes the 0.01 boundary through the entry layer verbatim", () => {
    const parsed = parseCollectionForm(collectionForm("0.01", "0.01"));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.data.amountReceived).toBe("0.01");
      expect(parsed.data.allocations[0]?.cashApplied).toBe("0.01");
    }
  });
});
