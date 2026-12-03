import { describe, expect, it } from "vitest";
import { humanPaymentTermsLabel, printedTermsLabel } from "@/lib/print/terms-block";

// Finding 183 (Step 5 task 5.7): the billing print's meta strip stated the
// payment term only as the bare code "COD". The meta Terms row now reads
// in plain words. The Remarks row is NOT changed — finding 227's decided
// behaviour (lawyer ruling 2026-11-23) pins it to exactly "COD".
describe("humanPaymentTermsLabel (finding 183)", () => {
  it("spells COD out in plain words", () => {
    expect(humanPaymentTermsLabel("COD")).toBe("Cash on Delivery (COD)");
    expect(humanPaymentTermsLabel("cod")).toBe("Cash on Delivery (COD)");
    expect(humanPaymentTermsLabel(" COD ")).toBe("Cash on Delivery (COD)");
  });

  it("keeps every other term verbatim", () => {
    expect(humanPaymentTermsLabel("Net 30 (approved accounts only)")).toBe(
      "Net 30 (approved accounts only)",
    );
    expect(humanPaymentTermsLabel("50% down, 50% on delivery")).toBe("50% down, 50% on delivery");
  });

  it("returns null when no terms are recorded", () => {
    expect(humanPaymentTermsLabel(null)).toBeNull();
    expect(humanPaymentTermsLabel("")).toBeNull();
    expect(humanPaymentTermsLabel(undefined)).toBeNull();
  });

  it("does not change the Remarks-row label (finding 227 stands)", () => {
    expect(printedTermsLabel("COD")).toBe("COD");
  });
});
