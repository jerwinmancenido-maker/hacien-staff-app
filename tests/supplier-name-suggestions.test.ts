import { describe, expect, it } from "vitest";
import {
  isNameLikeCustomerQuery,
  isNameLikeQuery,
  rankCustomerNameSuggestions,
  rankNameSuggestions,
  type NameSuggestionCandidate,
} from "@/lib/search/suggest-customers";

// Finding 1365 (fix plan F-7): the L25 "Did you mean" engine is shared —
// supplier names get the same spelling tolerance customer names have.
// These tests pin the supplier side against the real module, plus the
// back-compat aliases the customer path still imports. The customer-side
// ranking rules stay pinned in tests/customer-name-suggestions.test.ts.
const SUPPLIERS: NameSuggestionCandidate[] = [
  { id: "s1", name: "Gilmore Street Seller" },
  { id: "s2", name: "Metro IT Parts" },
  { id: "s3", name: "Gilmour Trading" },
  { id: "s4", name: "Gilmore Inactive", active: false },
];

describe("supplier name suggestions (shared engine)", () => {
  it("suggests the supplier behind the run-98 misspelling 'Gillmore'", () => {
    const out = rankNameSuggestions("Gillmore", SUPPLIERS);
    expect(out.map((s) => s.id)).toContain("s1");
    expect(out.find((s) => s.id === "s1")?.name).toBe("Gilmore Street Seller");
  });

  it("requires EVERY query token to match", () => {
    expect(rankNameSuggestions("Gillmore Street", SUPPLIERS).map((s) => s.id)).toEqual(["s1"]);
    expect(rankNameSuggestions("Gillmore Hardware", SUPPLIERS)).toEqual([]);
  });

  it("never suggests inactive suppliers", () => {
    expect(rankNameSuggestions("Gilmore Inactive", SUPPLIERS)).toEqual([]);
  });

  it("document-shaped queries stay exact-only (no fuzzy money-document landings)", () => {
    expect(isNameLikeQuery("PO-2026-0004")).toBe(false);
    expect(isNameLikeQuery("QT-2026-0012")).toBe(false);
    expect(rankNameSuggestions("PO-2026-0004", SUPPLIERS)).toEqual([]);
  });

  it("keeps the customer-era exports as aliases of the same engine", () => {
    expect(isNameLikeCustomerQuery).toBe(isNameLikeQuery);
    expect(rankCustomerNameSuggestions).toBe(rankNameSuggestions);
  });
});
