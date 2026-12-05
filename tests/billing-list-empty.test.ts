import { describe, expect, it } from "vitest";
import { billingListIsFiltered, billingNoMatchesLine } from "@/lib/billing/list-href";

// Task 6.3 (findings 203 + 205): the billing lists branch their empty state on
// an active filter via these shared helpers — a no-result search must not
// render the genuine empty-database message.
describe("billingListIsFiltered", () => {
  it("is false when no filter is active", () => {
    expect(billingListIsFiltered({})).toBe(false);
    expect(billingListIsFiltered({ q: "", status: undefined, customerId: undefined, from: undefined, to: undefined })).toBe(false);
  });

  it("is true for a text query alone", () => {
    expect(billingListIsFiltered({ q: "BL-2026" })).toBe(true);
  });

  it("is true for each non-text filter on its own", () => {
    expect(billingListIsFiltered({ status: "OPEN" })).toBe(true);
    expect(billingListIsFiltered({ customerId: "cust-1" })).toBe(true);
    expect(billingListIsFiltered({ from: "2026-01-01" })).toBe(true);
    expect(billingListIsFiltered({ to: "2026-01-31" })).toBe(true);
  });

  it("paging params alone do not count as a filter", () => {
    expect(billingListIsFiltered({ page: "2", pageSize: "50" })).toBe(false);
  });
});

describe("billingNoMatchesLine", () => {
  it("names the active query", () => {
    expect(billingNoMatchesLine("ZZZNOMATCH63")).toBe(
      'No matches for "ZZZNOMATCH63" — try another number or customer, or clear the filter.',
    );
  });

  it("falls back to the SO list's proven line when the filter is not a query", () => {
    expect(billingNoMatchesLine(undefined)).toBe("Try another number or customer, or clear the filter.");
    expect(billingNoMatchesLine("")).toBe("Try another number or customer, or clear the filter.");
  });
});
