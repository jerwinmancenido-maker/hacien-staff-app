// PR-D (134 guard) — billing-address completeness rule and nudge wiring.
// The rule is field-based: street, city/municipality, province and ZIP
// all non-empty; barangay optional. The judged record is the default
// BILLING address only — the OFFICE fallback is never judged.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { addressIsComplete, addressMissingFields } from "../src/lib/addresses/rules";

const read = (rel: string) => readFileSync(path.join(process.cwd(), rel), "utf8");

const COMPLETE = { street: "12 Rizal St", cityMunicipality: "Cainta", province: "Rizal", zip: "1900" };

describe("address completeness rule (134 guard)", () => {
  it("passes a fully filled address", () => {
    expect(addressIsComplete(COMPLETE)).toBe(true);
    expect(addressMissingFields(COMPLETE)).toEqual([]);
  });

  it("does not require barangay", () => {
    expect(addressIsComplete({ ...COMPLETE })).toBe(true);
  });

  it("flags each missing field by its label, in form order", () => {
    expect(addressMissingFields({ street: "", cityMunicipality: "", province: "", zip: "" })).toEqual([
      "street",
      "city/municipality",
      "province",
      "ZIP",
    ]);
    expect(addressMissingFields({ ...COMPLETE, zip: "" })).toEqual(["ZIP"]);
    expect(addressMissingFields({ ...COMPLETE, street: "  " })).toEqual(["street"]);
    expect(addressMissingFields({ ...COMPLETE, province: null })).toEqual(["province"]);
  });

  it("treats whitespace-only values as missing", () => {
    expect(addressIsComplete({ ...COMPLETE, cityMunicipality: "   " })).toBe(false);
  });
});

describe("billing-address nudge wiring (134 guard)", () => {
  it("the customer Addresses section judges the default BILLING record", () => {
    const cards = read("src/components/AddressCards.tsx");
    expect(cards).toContain("addressMissingFields(defaultBilling)");
    expect(cards).toContain("default billing address is incomplete");
  });

  it("the quote detail view and page carry the judged flag", () => {
    const view = read("src/lib/quotes/views.ts");
    expect(view).toContain("defaultAddress({ kind: \"customer\", id: q.customer.id }, \"BILLING\")");
    expect(view).toContain("billingAddressIncomplete");
    const page = read("src/app/(app)/quotes/[id]/page.tsx");
    expect(page).toContain("q.customer.billingAddressIncomplete");
  });

  it("the quote editor path judges the BILLING record, not the fallback", () => {
    const data = read("src/app/(app)/quotes/editor-data.ts");
    expect(data).toContain("billingAddressIncomplete");
    const editor = read("src/components/docs/QuoteEditor.tsx");
    expect(editor).toContain("customer?.billingAddressIncomplete");
  });

  it("printed documents carry no nudge", () => {
    const printViews = read("src/lib/print/views.ts");
    expect(printViews).not.toContain("billingAddressIncomplete");
  });
});
