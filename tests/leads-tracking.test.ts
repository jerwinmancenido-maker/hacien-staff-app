import { describe, expect, it } from "vitest";
import { isLeadReference } from "@/lib/leads/tracking";

// Scenario-hunt M1: the public tracking shape must not be tied to the LEAD
// prefix — the lookup is an exact match on the unique Lead.number, so any
// issued reference stays trackable.
describe("isLeadReference", () => {
  it("accepts a reference with a non-LEAD prefix", () => {
    expect(isLeadReference("ENQ-2026-000001")).toBe(true);
  });

  it("still accepts LEAD references and rejects malformed ones", () => {
    expect(isLeadReference("LEAD-2026-000001")).toBe(true);
    expect(isLeadReference("LEAD-XYZ")).toBe(false);
    expect(isLeadReference("LEAD-2026")).toBe(false);
    expect(isLeadReference("garbage")).toBe(false);
    expect(isLeadReference("lead-2026-000001")).toBe(false);
    expect(isLeadReference("")).toBe(false);
  });
});
