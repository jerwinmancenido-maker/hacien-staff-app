// Finding 1664 (Step 5 task 3.3): a manually added collection 2307 line
// posts with rate 0.0000 and no validation — the payables side already
// refuses a withheld amount with no rate (validation/payables.ts); the
// collections path must fail closed the same way. These tests mirror the
// payables rate-rule tests in tests/payables.test.ts.
import { describe, expect, it } from "vitest";
import { collectionInputSchema, parseCollectionForm } from "@/lib/validation/billing";
import { assertCodeLineRates } from "@/lib/services/collections";
import { DocRuleError } from "@/lib/documents/common";

const base = (allocation: Record<string, unknown>) => ({
  customerId: "c1",
  date: "2026-12-03",
  method: "CASH" as const,
  reference: "",
  checkBank: "",
  checkDate: "",
  receiptNo: "",
  cashAccountId: "",
  notes: "",
  amountReceived: "1000.00",
  allocations: [allocation],
});

const allocWithCode = (rate: string, amount = "100.00") => ({
  billingId: "b1",
  cashApplied: "900.00",
  withholdingApplied: "100.00",
  withholdingRate: null,
  atcCode: null,
  codes: [{ rate, atcCode: "WB080", amount }],
});

describe("collection 2307 line rate (finding 1664)", () => {
  it("rejects a 2307 line with an amount but no rate (stops 0.0000 on the 2307 row)", () => {
    const parsed = collectionInputSchema.safeParse(base(allocWithCode("0.0000")));
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.map((i) => i.message).join(" ")).toMatch(/withholding rate/i);
      expect(parsed.error.issues.map((i) => i.path.join("."))).toContain("allocations.0.codes.0.rate");
    }
  });

  it("rejects an allocation whose typed withholding rate is 0 while withholding is applied", () => {
    const parsed = collectionInputSchema.safeParse(
      base({
        billingId: "b1",
        cashApplied: "900.00",
        withholdingApplied: "100.00",
        withholdingRate: "0.0000",
        atcCode: "WB080",
      }),
    );
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.map((i) => i.message).join(" ")).toMatch(/withholding rate/i);
    }
  });

  it("accepts a 2307 line with a rate present", () => {
    expect(collectionInputSchema.safeParse(base(allocWithCode("0.0100"))).success).toBe(true);
  });

  it("accepts an allocation with a typed withholding rate present", () => {
    const parsed = collectionInputSchema.safeParse(
      base({
        billingId: "b1",
        cashApplied: "900.00",
        withholdingApplied: "100.00",
        withholdingRate: "0.0100",
        atcCode: "WB080",
      }),
    );
    expect(parsed.success).toBe(true);
  });

  it("leaves amount-0 lines unaffected (a zero line with no rate still parses)", () => {
    expect(collectionInputSchema.safeParse(base(allocWithCode("0.0000", "0.00"))).success).toBe(true);
  });

  it("leaves a no-withholding allocation with no rate unaffected", () => {
    const parsed = collectionInputSchema.safeParse(
      base({
        billingId: "b1",
        cashApplied: "1000.00",
        withholdingApplied: "0",
        withholdingRate: null,
        atcCode: null,
      }),
    );
    expect(parsed.success).toBe(true);
  });

  it("service guard refuses a resolved line with an amount but no rate (incl. the 0.0000 fallback line)", () => {
    expect(() => assertCodeLineRates([{ rate: "0.0000", atcCode: "WB080", amount: "100.00" }])).toThrow(DocRuleError);
    expect(() => assertCodeLineRates([{ rate: "0.0000", atcCode: "WB080", amount: "100.00" }])).toThrow(/withholding rate/i);
    expect(() => assertCodeLineRates([{ rate: "0.0100", atcCode: "WB080", amount: "100.00" }])).not.toThrow();
    expect(() => assertCodeLineRates([{ rate: "0.0000", atcCode: "WB080", amount: "0.00" }])).not.toThrow();
    expect(() => assertCodeLineRates([])).not.toThrow();
  });

  it("form path: a manually added line with a blank rate is refused, not posted as 0.0000", () => {
    const form = new FormData();
    form.set("customerId", "c1");
    form.set("date", "2026-12-03");
    form.set("method", "CASH");
    form.set("amountReceived", "1000.00");
    form.append("allocBillingId", "b1");
    form.append("allocCash", "900.00");
    form.append("allocWithholding", "100.00");
    form.append("allocRate", "");
    form.append("allocAtc", "");
    // Manually added 2307 line: amount typed, rate left blank — the form
    // parser defaults the blank rate to "0.0000" (the defect in 1664).
    form.append("allocCodeBillingId", "b1");
    form.append("allocCodeRate", "");
    form.append("allocCodeAtc", "WB080");
    form.append("allocCodeAmount", "100.00");
    const parsed = parseCollectionForm(form);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(Object.values(parsed.fieldErrors).join(" ")).toMatch(/withholding rate/i);
    }
  });
});
