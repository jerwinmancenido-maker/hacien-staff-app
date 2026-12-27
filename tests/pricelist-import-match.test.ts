// Pricelist plan S2 (build item B2) — staging match + diff classification.
//
// §3.1.1(a): the primary match is the exact normalised MPN (trim,
// upper-case, spaces/hyphens/dots removed; brand-scoped) against
// Item.sku. The G-1 name key (typed-product plan §11) is a SUGGESTION a
// person confirms — never an automatic match — and runs over ACTIVE
// Items only (G-2). Near-matches (§3.1.1(a)(3) + G-3) are listed, never
// attached. The diff classes are §3.1's: matched / price change /
// dates-only / removed / stock change / cross-source conflict /
// near-match / new candidate. This suite runs the classifier in memory.

import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { classifyRows, normalizeMpn, type ExistingRecord, type MatchableItem } from "@/lib/pricelist/import/match";
import type { ParsedRow } from "@/lib/pricelist/import/parse";

let seq = 0;
function item(overrides: Partial<MatchableItem> = {}): MatchableItem {
  seq += 1;
  return {
    id: `item-${seq}`,
    name: `Widget ${seq}`,
    brand: "Canon",
    sku: `SKU-${seq}`,
    kind: "GOODS",
    unit: "pc",
    active: true,
    isOption: false,
    createdAt: new Date(2026, 0, seq),
    ...overrides,
  };
}

function row(overrides: Partial<ParsedRow> = {}): ParsedRow {
  const base: ParsedRow = {
    rowNumber: 1,
    section: null,
    name: "Some Product",
    model: null,
    configuration: null,
    distributorPartCode: "PART-1",
    dp: null,
    dpRaw: null,
    srp: null,
    checkPrice: false,
    vatIncluded: true,
    vatUnsure: false,
    stockRemark: null,
    orderBasis: false,
    leadTimeDays: null,
    quoteDate: new Date("2027-01-05T00:00:00Z"),
    validUntil: new Date("2027-01-31T00:00:00Z"),
    rejected: null,
    flags: [],
    unpriced: false,
    hiddenRow: false,
  };
  const merged = { ...base, ...overrides };
  if (merged.dp === null && merged.dpRaw !== null) {
    merged.dp = new Prisma.Decimal(merged.dpRaw.replace(/[^0-9.]/g, ""));
  }
  return merged;
}

function record(overrides: Partial<ExistingRecord> = {}): ExistingRecord {
  seq += 1;
  return {
    id: `rec-${seq}`,
    itemId: "item-1",
    itemName: "Widget",
    itemBrand: "Canon",
    itemIsOption: false,
    batchId: "batch-prev",
    supplierCode: "CANON-PH",
    normalizedMpn: "PART1",
    model: null,
    configuration: null,
    rowClass: null,
    distributorPartCode: "PART-1",
    createdAt: new Date("2027-01-05T00:00:00Z"),
    dp: "100.00",
    vatIncluded: true,
    vatUnsure: false,
    stockRemark: null,
    orderBasis: false,
    leadTimeDays: null,
    quoteDate: new Date("2027-01-05T00:00:00Z"),
    validUntil: new Date("2027-01-31T00:00:00Z"),
    ...overrides,
  };
}

const BASE = { brand: "Canon", supplierCode: "CANON-PH" };

describe("normalizeMpn — §3.1.1(a)(1)", () => {
  it("trims, upper-cases and removes spaces, hyphens and dots", () => {
    expect(normalizeMpn(" c-exv. 280 ")).toBe("CEXV280");
    expect(normalizeMpn("CF-EXV280")).toBe("CFEXV280");
  });
});

describe("classifyRows — match keys", () => {
  it("matches exactly on the normalised MPN against Item.sku; identical facts are MATCHED_UNCHANGED", () => {
    const it1 = item({ sku: "C-EXV-280" });
    const prev = record({ itemId: it1.id, normalizedMpn: "CEXV280", dp: "1600.00" });
    const out = classifyRows({
      ...BASE,
      items: [it1],
      previousRecords: [prev],
      otherRecords: [],
      rows: [row({ distributorPartCode: "cexV 280", dpRaw: "1600" })],
    });
    expect(out[0]!.classification).toBe("MATCHED_UNCHANGED");
    expect(out[0]!.matchedItemId).toBe(it1.id);
    expect(out[0]!.matchedCostRecordId).toBe(prev.id);
  });

  it("a matched Item with no record from this list yet is MATCHED_CHANGED (record-added)", () => {
    const it1 = item({ sku: "C-EXV-280" });
    const out = classifyRows({
      ...BASE,
      items: [it1],
      previousRecords: [],
      otherRecords: [],
      rows: [row({ distributorPartCode: "CEXV280", dpRaw: "1600" })],
    });
    expect(out[0]!.classification).toBe("MATCHED_CHANGED");
    expect(out[0]!.changeKinds).toContain("record-added");
    expect(out[0]!.matchedItemId).toBe(it1.id);
  });

  it("brand scope: an Item of another brand with the same MPN does not match", () => {
    const it1 = item({ sku: "ABC-1", brand: "Dell" });
    const out = classifyRows({
      ...BASE,
      items: [it1],
      previousRecords: [],
      otherRecords: [],
      rows: [row({ distributorPartCode: "ABC-1", name: "Unrelated Name" })],
    });
    expect(out[0]!.matchedItemId).toBeNull();
    expect(out[0]!.classification).toBe("CANDIDATE");
  });

  it("a name-only exact hit is a SUGGESTION (G-1), never a match (AT-I4)", () => {
    const it1 = item({ name: "Canon Toner 070", sku: "OTHER-1", unit: "pc", kind: "GOODS" });
    const out = classifyRows({
      ...BASE,
      items: [it1],
      previousRecords: [],
      otherRecords: [],
      rows: [row({ distributorPartCode: "NOPE-9", name: "  canon   toner 070 " })],
    });
    expect(out[0]!.classification).toBe("SUGGESTED_MATCH");
    expect(out[0]!.matchedItemId).toBeNull();
    expect(out[0]!.suggestions.map((s) => s.itemId)).toEqual([it1.id]);
  });

  it("an INACTIVE Item with the exact name is not suggested (G-2: active only)", () => {
    const it1 = item({ name: "Canon Toner 070", sku: "OTHER-1", active: false });
    const out = classifyRows({
      ...BASE,
      items: [it1],
      previousRecords: [],
      otherRecords: [],
      rows: [row({ distributorPartCode: "NOPE-9", name: "Canon Toner 070" })],
    });
    expect(out[0]!.classification).not.toBe("SUGGESTED_MATCH");
    expect(out[0]!.suggestions).toEqual([]);
  });

  it("an MPN near-match (same stem, different suffix) is listed, never attached (AT-I4)", () => {
    const it1 = item({ sku: "CEXV280B", name: "Different Product Entirely" });
    const out = classifyRows({
      ...BASE,
      items: [it1],
      previousRecords: [],
      otherRecords: [],
      rows: [row({ distributorPartCode: "CEXV280", name: "Another Name" })],
    });
    expect(out[0]!.classification).toBe("NEAR_MATCH");
    expect(out[0]!.matchedItemId).toBeNull();
    expect(out[0]!.nearMatches.map((n) => n.itemId)).toContain(it1.id);
  });

  it("creates nothing: classification is a report, Items are inputs only", () => {
    const items = [item({ sku: "ZZZ-1" })];
    const out = classifyRows({
      ...BASE,
      items,
      previousRecords: [],
      otherRecords: [],
      rows: [row({ distributorPartCode: "NEW-1", name: "Brand New Thing" })],
    });
    expect(out[0]!.classification).toBe("CANDIDATE");
    expect(items).toHaveLength(1);
  });
});

describe("classifyRows — diff against the previous applied list", () => {
  it("a DP change on a matched Item is MATCHED_CHANGED with the price kind", () => {
    const it1 = item({ sku: "PART-1" });
    const prev = record({ itemId: it1.id, dp: "100.00" });
    const out = classifyRows({
      ...BASE,
      items: [it1],
      previousRecords: [prev],
      otherRecords: [],
      rows: [row({ distributorPartCode: "PART-1", dpRaw: "120" })],
    });
    expect(out[0]!.classification).toBe("MATCHED_CHANGED");
    expect(out[0]!.changeKinds).toContain("price");
    expect(out[0]!.matchedCostRecordId).toBe(prev.id);
  });

  it("same DP and flags with only later dates is DATES_ONLY (the fast path)", () => {
    const it1 = item({ sku: "PART-1" });
    const prev = record({
      itemId: it1.id,
      dp: "100.00",
      quoteDate: new Date("2026-12-01T00:00:00Z"),
      validUntil: new Date("2026-12-31T00:00:00Z"),
    });
    const out = classifyRows({
      ...BASE,
      items: [it1],
      previousRecords: [prev],
      otherRecords: [],
      rows: [row({ distributorPartCode: "PART-1", dpRaw: "100" })],
    });
    expect(out[0]!.classification).toBe("DATES_ONLY");
  });

  it("a stock remark change is MATCHED_CHANGED with the stock kind", () => {
    const it1 = item({ sku: "PART-1" });
    const prev = record({ itemId: it1.id, dp: "100.00", stockRemark: "On stock" });
    const out = classifyRows({
      ...BASE,
      items: [it1],
      previousRecords: [prev],
      otherRecords: [],
      rows: [row({ distributorPartCode: "PART-1", dpRaw: "100", stockRemark: "Incoming" })],
    });
    expect(out[0]!.classification).toBe("MATCHED_CHANGED");
    expect(out[0]!.changeKinds).toContain("stock");
  });

  it("a previous record whose MPN is absent from the new file is a REMOVED entry", () => {
    const it1 = item({ sku: "GONE-1" });
    const prev = record({ itemId: it1.id, normalizedMpn: "GONE1" });
    const out = classifyRows({
      ...BASE,
      items: [it1],
      previousRecords: [prev],
      otherRecords: [],
      rows: [row({ distributorPartCode: "OTHER-2", name: "Other" })],
    });
    const removed = out.find((r) => r.classification === "REMOVED");
    expect(removed).toBeDefined();
    expect(removed!.matchedItemId).toBe(it1.id);
    expect(removed!.matchedCostRecordId).toBe(prev.id);
  });

  it("the same MPN in another supplier's active list at a different DP is a cross-source CONFLICT (§2)", () => {
    const it1 = item({ sku: "PART-1" });
    const other = record({ itemId: it1.id, supplierCode: "WSI", batchId: "batch-wsi", dp: "90.00" });
    const out = classifyRows({
      ...BASE,
      items: [it1],
      previousRecords: [],
      otherRecords: [other],
      rows: [row({ distributorPartCode: "PART-1", dpRaw: "100" })],
    });
    expect(out[0]!.classification).toBe("CONFLICT");
    expect(out[0]!.matchedItemId).toBe(it1.id);
    expect(out[0]!.conflict?.kind).toBe("cross-source");
  });

  it("the same MPN twice in one file: the second row is an in-batch CONFLICT", () => {
    const out = classifyRows({
      ...BASE,
      items: [],
      previousRecords: [],
      otherRecords: [],
      rows: [
        row({ rowNumber: 1, distributorPartCode: "DUP-1", name: "First" }),
        row({ rowNumber: 2, distributorPartCode: "DUP 1", name: "Second" }),
      ],
    });
    expect(out[0]!.classification).toBe("CANDIDATE");
    expect(out[1]!.classification).toBe("CONFLICT");
    expect(out[1]!.conflict?.kind).toBe("in-batch");
  });

  it("a rejected row keeps its REJECTED class and still counts as present for removed-diff", () => {
    const it1 = item({ sku: "PART-1" });
    const prev = record({ itemId: it1.id, normalizedMpn: "PART1" });
    const out = classifyRows({
      ...BASE,
      items: [it1],
      previousRecords: [prev],
      otherRecords: [],
      rows: [row({ distributorPartCode: "PART-1", rejected: "quote date is in the future" })],
    });
    expect(out[0]!.classification).toBe("REJECTED");
    expect(out.find((r) => r.classification === "REMOVED")).toBeUndefined();
  });
});

describe("classifyRows — fix round (PR #570 Major 1): a date DISAPPEARANCE is never dates-only", () => {
  it("a row that drops its quote date while extending valid-until is MATCHED_CHANGED, not DATES_ONLY", () => {
    const it1 = item({ sku: "PART-1" });
    const prev = record({
      itemId: it1.id,
      dp: "100.00",
      quoteDate: new Date("2027-01-05T00:00:00Z"),
      validUntil: new Date("2027-01-31T00:00:00Z"),
    });
    const out = classifyRows({
      ...BASE,
      items: [it1],
      previousRecords: [prev],
      otherRecords: [],
      rows: [row({ distributorPartCode: "PART-1", dpRaw: "100", quoteDate: null, validUntil: new Date("2027-03-31T00:00:00Z") })],
    });
    expect(out[0]!.classification).toBe("MATCHED_CHANGED");
    expect(out[0]!.changeKinds).toContain("dates");
  });

  it("a row that drops its valid-until while moving the quote date forward is MATCHED_CHANGED, not DATES_ONLY", () => {
    const it1 = item({ sku: "PART-1" });
    const prev = record({
      itemId: it1.id,
      dp: "100.00",
      quoteDate: new Date("2027-01-05T00:00:00Z"),
      validUntil: new Date("2027-01-31T00:00:00Z"),
    });
    const out = classifyRows({
      ...BASE,
      items: [it1],
      previousRecords: [prev],
      otherRecords: [],
      rows: [row({ distributorPartCode: "PART-1", dpRaw: "100", quoteDate: new Date("2027-01-20T00:00:00Z"), validUntil: null })],
    });
    expect(out[0]!.classification).toBe("MATCHED_CHANGED");
    expect(out[0]!.changeKinds).toContain("dates");
  });

  it("a date moving BACKWARD is MATCHED_CHANGED (confirming the pre-fix reading still holds)", () => {
    const it1 = item({ sku: "PART-1" });
    const prev = record({
      itemId: it1.id,
      dp: "100.00",
      quoteDate: new Date("2027-01-05T00:00:00Z"),
      validUntil: new Date("2027-01-31T00:00:00Z"),
    });
    const out = classifyRows({
      ...BASE,
      items: [it1],
      previousRecords: [prev],
      otherRecords: [],
      rows: [row({ distributorPartCode: "PART-1", dpRaw: "100", quoteDate: new Date("2026-12-20T00:00:00Z") })],
    });
    expect(out[0]!.classification).toBe("MATCHED_CHANGED");
    expect(out[0]!.changeKinds).toContain("dates");
  });
});
