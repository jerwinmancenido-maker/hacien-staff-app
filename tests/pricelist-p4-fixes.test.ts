// P4 fix build — the two adjudicated defects, unit level.
//
// (A) NEAR_MATCH re-basing (adjudication 2026-12-22: 2 ALIAS / 24
// DISTINCT of the 26 re-based governing rows): the gate that the
// lineage re-classification consults before re-basing a NEAR_MATCH
// row onto a near-match target's record. Same code re-bases (the
// existing path); the adjudicated alias shape (identical name,
// identical DP, codes differing only in trailing letters) re-bases;
// every other different-code pair is a DISTINCT product and must
// not re-base.
//
// (B) WAP coverage-duration identity: the Canon WAP sheet lists one
// part code (815ZZ721) per model family per warranty duration at
// different prices. Coverage duration stated in the row's name
// composes into the identity, so the durations are distinct
// products at classification — no in-batch conflict between them —
// while a genuine same-identity price disagreement still conflicts.

import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import {
  classifyRows,
  nearMatchRebaseAllowed,
  type ClassifiedRow,
  type ExistingRecord,
  type MatchableItem,
} from "@/lib/pricelist/import/match";
import { coverageKeyFor, identityComponentsFor, provisionalKeyOf } from "@/lib/pricelist/import/identity";
import type { ParsedRow } from "@/lib/pricelist/import/parse";

const CANON = { supplierCode: "CANON", brand: "Canon" } as const;

function classifiedRow(overrides: Partial<ClassifiedRow> = {}): ClassifiedRow {
  return {
    rowNumber: 1,
    section: null,
    name: "Print Head PF-10",
    model: null,
    configuration: null,
    distributorPartCode: "0861C001AA",
    normalizedMpn: "0861C001AA",
    dp: new Prisma.Decimal("31120.00"),
    dpRaw: "31120",
    srp: null,
    checkPrice: false,
    vatIncluded: true,
    vatUnsure: false,
    stockRemark: null,
    orderBasis: false,
    leadTimeDays: null,
    quoteDate: new Date("2026-10-05T00:00:00Z"),
    validUntil: new Date("2026-12-31T00:00:00Z"),
    rejected: null,
    flags: [],
    unpriced: false,
    classification: "NEAR_MATCH",
    changeKinds: [],
    rowClass: "unit",
    configKey: "",
    identityKey: "0861C001AA|",
    optionAttach: false,
    matchedItemId: null,
    matchedItemActive: null,
    matchedCostRecordId: null,
    suggestions: [],
    nearMatches: [],
    conflict: null,
    ...overrides,
  };
}

function existingRecord(overrides: Partial<ExistingRecord> = {}): ExistingRecord {
  return {
    id: "rec-1",
    itemId: "item-1",
    itemName: "Print Head PF-06",
    itemBrand: "Canon",
    itemIsOption: false,
    batchId: "batch-prev",
    supplierCode: "CANON",
    normalizedMpn: "2352C001AB",
    dp: "24930.00",
    vatIncluded: true,
    vatUnsure: false,
    stockRemark: null,
    orderBasis: false,
    leadTimeDays: null,
    quoteDate: new Date("2026-10-05T00:00:00Z"),
    validUntil: new Date("2026-12-31T00:00:00Z"),
    model: null,
    configuration: null,
    rowClass: null,
    distributorPartCode: "2352C001AB",
    createdAt: new Date("2026-10-05T00:00:00Z"),
    ...overrides,
  };
}

describe("nearMatchRebaseAllowed — the P4 adjudication gate", () => {
  it("DISTINCT: PF-10 (0861C001AA, ₱31,120) never re-bases onto PF-06's record (2352C001AB, ₱24,930)", () => {
    expect(nearMatchRebaseAllowed(classifiedRow(), existingRecord())).toBe(false);
  });

  it("DISTINCT: RU-23 (1152C005AC, ₱39,400) never re-bases onto RU-44's record (2455C011AA)", () => {
    const row = classifiedRow({
      name: "Roll Unit RU-23",
      distributorPartCode: "1152C005AC",
      normalizedMpn: "1152C005AC",
      dp: new Prisma.Decimal("39400.00"),
    });
    const rec = existingRecord({ itemName: "Roll Unit RU-44", normalizedMpn: "2455C011AA", distributorPartCode: "2455C011AA", dp: "72100.00" });
    expect(nearMatchRebaseAllowed(row, rec)).toBe(false);
  });

  it("DISTINCT: RU-43 (1152C006AC, ₱44,900) never re-bases onto RU-44's record either", () => {
    const row = classifiedRow({
      name: "Roll Unit RU-43",
      distributorPartCode: "1152C006AC",
      normalizedMpn: "1152C006AC",
      dp: new Prisma.Decimal("44900.00"),
    });
    const rec = existingRecord({ itemName: "Roll Unit RU-44", normalizedMpn: "2455C011AA", distributorPartCode: "2455C011AA", dp: "72100.00" });
    expect(nearMatchRebaseAllowed(row, rec)).toBe(false);
  });

  it("DISTINCT: Paper Deck F2 (6595C003AA) vs F3 (6595C006AA) — same price, but a digit differs and the designator differs", () => {
    const row = classifiedRow({
      name: "Paper Deck Unit-F2",
      distributorPartCode: "6595C003AA",
      normalizedMpn: "6595C003AA",
      dp: new Prisma.Decimal("95400.00"),
    });
    const rec = existingRecord({ itemName: "Paper Deck Unit-F3", normalizedMpn: "6595C006AA", distributorPartCode: "6595C006AA", dp: "95400.00" });
    expect(nearMatchRebaseAllowed(row, rec)).toBe(false);
  });

  it("DISTINCT: alias shape but a different price is not an alias (price must be identical)", () => {
    const row = classifiedRow({
      name: "Maintenance Cartridge MC-30",
      distributorPartCode: "1156C002AA",
      normalizedMpn: "1156C002AA",
      dp: new Prisma.Decimal("3700.00"),
    });
    const rec = existingRecord({ itemName: "Maintenance Cartridge MC-30", normalizedMpn: "1156C002AB", distributorPartCode: "1156C002AB", dp: "3610.00" });
    expect(nearMatchRebaseAllowed(row, rec)).toBe(false);
  });

  it("ALIAS: MC-30 1156C002AA -> 1156C002AB re-bases (identical name, identical ₱3,610, trailing-letter variant code)", () => {
    const row = classifiedRow({
      name: "Maintenance Cartridge MC-30",
      distributorPartCode: "1156C002AA",
      normalizedMpn: "1156C002AA",
      dp: new Prisma.Decimal("3610.00"),
    });
    const rec = existingRecord({ itemName: "Maintenance Cartridge MC-30", normalizedMpn: "1156C002AB", distributorPartCode: "1156C002AB", dp: "3610.00" });
    expect(nearMatchRebaseAllowed(row, rec)).toBe(true);
  });

  it("ALIAS: Utility Tray-B1 0165C001BA -> 0165C001AA re-bases (identical name, identical ₱3,000, trailing-letter variant code)", () => {
    const row = classifiedRow({
      name: "Utility Tray-B1",
      distributorPartCode: "0165C001BA",
      normalizedMpn: "0165C001BA",
      dp: new Prisma.Decimal("3000.00"),
    });
    const rec = existingRecord({ itemName: "Utility Tray-B1", normalizedMpn: "0165C001AA", distributorPartCode: "0165C001AA", dp: "3000.00" });
    expect(nearMatchRebaseAllowed(row, rec)).toBe(true);
  });

  it("same code keeps the existing re-base path, whatever the name/price (the row's own product)", () => {
    const row = classifiedRow({ name: "Renamed Widget", dp: new Prisma.Decimal("999.00") });
    const rec = existingRecord({ itemName: "Original Widget", normalizedMpn: "0861C001AA", distributorPartCode: "0861C001AA", dp: "111.00" });
    expect(nearMatchRebaseAllowed(row, rec)).toBe(true);
  });

  it("DISTINCT (isolating): identical name + identical DP + digit-differing codes deny — the stem is the sole guard", () => {
    const row = classifiedRow({
      name: "Paper Deck Unit",
      distributorPartCode: "6595C003AA",
      normalizedMpn: "6595C003AA",
      dp: new Prisma.Decimal("95400.00"),
    });
    const rec = existingRecord({ itemName: "Paper Deck Unit", normalizedMpn: "6595C006AA", distributorPartCode: "6595C006AA", dp: "95400.00" });
    expect(nearMatchRebaseAllowed(row, rec)).toBe(false);
  });

  it("DISTINCT: all-letter codes have an EMPTY stem — an empty stem never proves an alias", () => {
    const row = classifiedRow({
      name: "Letter Widget",
      distributorPartCode: "AAAA",
      normalizedMpn: "AAAA",
      dp: new Prisma.Decimal("100.00"),
    });
    const rec = existingRecord({ itemName: "Letter Widget", normalizedMpn: "AAAB", distributorPartCode: "AAAB", dp: "100.00" });
    expect(nearMatchRebaseAllowed(row, rec)).toBe(false);
  });

  it("UNVERIFIABLE: NPG-71 DRUM UNIT 0488C001BA -> 0488C001BB denied — co-listed on CS CONS_JUL 2026 rows 84/85", () => {
    const row = classifiedRow({
      name: "NPG-71 DRUM UNIT",
      distributorPartCode: "0488C001BA",
      normalizedMpn: "0488C001BA",
      dp: new Prisma.Decimal("58100.00"),
    });
    const rec = existingRecord({ itemName: "NPG-71 DRUM UNIT", normalizedMpn: "0488C001BB", distributorPartCode: "0488C001BB", dp: "58100.00" });
    // The alias shape alone (identical name + DP + stem) would pass;
    // the co-listing fact is what denies it.
    expect(nearMatchRebaseAllowed(row, rec)).toBe(true);
    expect(nearMatchRebaseAllowed(row, rec, new Set(["0488C001BB"]))).toBe(false);
  });

  it("UNVERIFIABLE: NPG-73 DU 0475C001AA -> 0475C001AB denied — co-listed on CS CONS_JUL 2026 rows 93/94", () => {
    const row = classifiedRow({
      name: "NPG-73 DU",
      distributorPartCode: "0475C001AA",
      normalizedMpn: "0475C001AA",
      dp: new Prisma.Decimal("28000.00"),
    });
    const rec = existingRecord({ itemName: "NPG-73 DU", normalizedMpn: "0475C001AB", distributorPartCode: "0475C001AB", dp: "28000.00" });
    expect(nearMatchRebaseAllowed(row, rec)).toBe(true);
    expect(nearMatchRebaseAllowed(row, rec, new Set(["0475C001AB"]))).toBe(false);
  });

  it("ALIAS: RU-23 1152C005AC -> 1152C005AB allowed — never co-listed (codes split by sheet family)", () => {
    const row = classifiedRow({
      name: "Roll Unit RU-23",
      distributorPartCode: "1152C005AC",
      normalizedMpn: "1152C005AC",
      dp: new Prisma.Decimal("39400.00"),
    });
    const rec = existingRecord({ itemName: "Roll Unit RU-23", normalizedMpn: "1152C005AB", distributorPartCode: "1152C005AB", dp: "39400.00" });
    expect(nearMatchRebaseAllowed(row, rec, new Set())).toBe(true);
    // A co-listing set that does not contain the record code does not deny.
    expect(nearMatchRebaseAllowed(row, rec, new Set(["1156C002AB"]))).toBe(true);
  });

  it("UNVERIFIABLE shape: a co-listed alias-shape pair denies even when name + DP + stem all match (MC-30 shape, co-listed)", () => {
    const row = classifiedRow({
      name: "Maintenance Cartridge MC-30",
      distributorPartCode: "1156C002AA",
      normalizedMpn: "1156C002AA",
      dp: new Prisma.Decimal("3610.00"),
    });
    const rec = existingRecord({ itemName: "Maintenance Cartridge MC-30", normalizedMpn: "1156C002AB", distributorPartCode: "1156C002AB", dp: "3610.00" });
    expect(nearMatchRebaseAllowed(row, rec, new Set(["1156C002AB"]))).toBe(false);
  });

  it("a code-less row never re-bases through the near-match limb", () => {
    const row = classifiedRow({ distributorPartCode: null, normalizedMpn: null });
    expect(nearMatchRebaseAllowed(row, existingRecord())).toBe(false);
  });
});

describe("coverageKeyFor — WAP coverage duration", () => {
  it("reads the word-and-digit duration forms from the WAP names", () => {
    expect(coverageKeyFor({ name: "Standard Warranty + one (1) year Additional Warranty" })).toBe("1y");
    expect(coverageKeyFor({ name: "Standard Warranty + two (2) years Additional Warranty" })).toBe("2y");
    expect(coverageKeyFor({ name: "3 year coverage plan" })).toBe("3y");
    expect(coverageKeyFor({ name: "Extended 5-year warranty" })).toBe("");
  });

  it("a bare year or a non-warranty duration is not identity", () => {
    expect(coverageKeyFor({ name: "2026 Model Year Edition" })).toBe("");
    expect(coverageKeyFor({ name: "Print Head PF-10" })).toBe("");
    expect(coverageKeyFor({ name: null })).toBe("");
  });
});

const WAP_1Y = "Standard Warranty + one (1) year Additional Warranty";
const WAP_2Y = "Standard Warranty + two (2) years Additional Warranty";
const WAP_CFG_A = "TX-5420/5330/5430";
const WAP_CFG_B = "TX-5130/5331/5441 (MFP Models includes Z36)";

function wapComponents(name: string, configuration: string) {
  return identityComponentsFor(
    { distributorPartCode: "815ZZ721", model: null, configuration, name, section: null },
    { ...CANON, profile: null },
  );
}

describe("WAP identity composition", () => {
  it("the two coverage durations of one code+configuration compose two distinct identities", () => {
    const one = wapComponents(WAP_1Y, WAP_CFG_A);
    const two = wapComponents(WAP_2Y, WAP_CFG_A);
    expect(one.coverageKey).toBe("1y");
    expect(two.coverageKey).toBe("2y");
    expect(one.codeKey).toBe(two.codeKey);
    expect(one.configKey).toBe(two.configKey);
    expect(provisionalKeyOf(one)).not.toBe(provisionalKeyOf(two));
  });

  it("rows without a coverage duration keep the pre-P4 provisional key shape exactly", () => {
    const plain = identityComponentsFor(
      { distributorPartCode: "PART-1", model: null, configuration: "Alpha Config", name: "Variant Widget", section: null },
      { ...CANON, profile: null },
    );
    expect(plain.coverageKey).toBe("");
    expect(provisionalKeyOf(plain)).toBe("PART1|alpha config");
  });
});

let seq = 0;
function parsedRow(overrides: Partial<ParsedRow> = {}): ParsedRow {
  seq += 1;
  const base: ParsedRow = {
    rowNumber: seq,
    section: null,
    name: WAP_1Y,
    model: null,
    configuration: WAP_CFG_A,
    distributorPartCode: "815ZZ721",
    dp: null,
    dpRaw: null,
    srp: null,
    checkPrice: false,
    vatIncluded: true,
    vatUnsure: false,
    stockRemark: null,
    orderBasis: false,
    leadTimeDays: null,
    quoteDate: new Date("2026-10-05T00:00:00Z"),
    validUntil: new Date("2026-12-31T00:00:00Z"),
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

describe("classifyRows — the WAP batch shape", () => {
  it("four WAP rows (2 configurations x 2 durations) are four CANDIDATEs — no in-batch conflict", () => {
    const out = classifyRows({
      ...CANON,
      items: [] as MatchableItem[],
      previousRecords: [] as ExistingRecord[],
      otherRecords: [] as ExistingRecord[],
      rows: [
        parsedRow({ name: WAP_1Y, configuration: WAP_CFG_A, dpRaw: "38700" }),
        parsedRow({ name: WAP_2Y, configuration: WAP_CFG_A, dpRaw: "99100" }),
        parsedRow({ name: WAP_1Y, configuration: WAP_CFG_B, dpRaw: "57100" }),
        parsedRow({ name: WAP_2Y, configuration: WAP_CFG_B, dpRaw: "114100" }),
      ],
    });
    expect(out.map((r) => r.classification)).toEqual(["CANDIDATE", "CANDIDATE", "CANDIDATE", "CANDIDATE"]);
    expect(new Set(out.map((r) => r.identityKey)).size).toBe(4);
    expect(out.every((r) => r.conflict === null)).toBe(true);
  });

  it("a genuine same-identity price disagreement still conflicts", () => {
    const out = classifyRows({
      ...CANON,
      items: [] as MatchableItem[],
      previousRecords: [] as ExistingRecord[],
      otherRecords: [] as ExistingRecord[],
      rows: [
        parsedRow({ name: WAP_1Y, configuration: WAP_CFG_A, dpRaw: "38700" }),
        parsedRow({ name: WAP_1Y, configuration: WAP_CFG_A, dpRaw: "40000" }),
      ],
    });
    expect(out[0]!.classification).toBe("CANDIDATE");
    expect(out[1]!.classification).toBe("CONFLICT");
    expect(out[1]!.conflict).toEqual({ kind: "in-batch", firstRowNumber: out[0]!.rowNumber });
  });
});

// ---------------------------------------------------------------------------
// (C) Folded-code model gate — the 7230C008AA shape (P4 follow-up,
// 2026-12-22). The Canon copiers workbook carries the imageFORCE
// 4100 base unit under ONE part code (7230C008AA) on two sheets:
// iF 4125 (SL) prices it at 249,900 / 294,000 (Standard / 4 Cassette)
// and iF 4135,4145 (SL) prices it in four blocks — the block title
// gives the configuration, the block's speed-license row gives the
// model (7269C008AA = 4135 licence in blocks 1-2, 7268C008AA = 4145
// licence in blocks 3-4):
//   4135 + Standard    331,500      4145 + Standard    398,900
//   4135 + 4 Cassette  370,000      4145 + 4 Cassette  437,500
// (cassette delta +38,500/+38,600 within a speed; speed delta
// +67,400/+67,500 within a configuration — a deliberate 2x2 matrix.)
// Adjudication: four DISTINCT products, each also distinct from the
// 4125 pair. But once the 4125 batch had applied, the four rows
// classified MATCHED_CHANGED onto the two 4125 Items: classifyRows
// fenced them as folded siblings, then the lineage re-basing wrote
// them onto the sibling records anyway — the near-match gate's
// identical-code limb never looked at the model, and the G-1 name
// suggestion promoted them onto the sibling because the composed
// Item name (series name + configuration suffix) is identical for
// every model of the series (the model discriminator is a substring
// of the series name, so composeItemName never appends it). The
// rehearsal's decision generation then skipped MATCHED rows, and
// the four governing prices landed nowhere. The gate below is the
// folded-model deny: on a folded code, two unit identities whose
// models both stand and provably differ are different products —
// for the re-base gate, for the lineage re-base loop, and for the
// name suggestions alike.

describe("nearMatchRebaseAllowed — the folded-code model deny (7230C008AA)", () => {
  const foldedRow = (model: string | null) =>
    classifiedRow({
      name: "imageFORCE 4100 series (4145/4135/4125) 230V",
      distributorPartCode: "7230C008AA",
      normalizedMpn: "7230C008AA",
      model,
      dp: new Prisma.Decimal("331500.00"),
    });
  const foldedRec = (model: string | null) =>
    existingRecord({
      itemName: "imageFORCE 4100 series (4145/4135/4125) 230V — Standard Configuration",
      normalizedMpn: "7230C008AA",
      distributorPartCode: "7230C008AA",
      model,
      configuration: "Standard Configuration",
      rowClass: "unit",
      dp: "249900.00",
    });

  it("DISTINCT: a 4135 row never re-bases onto the 4125 record of the same code on a folded code", () => {
    expect(nearMatchRebaseAllowed(foldedRow("4135"), foldedRec("4125"), undefined, true)).toBe(false);
    expect(nearMatchRebaseAllowed(foldedRow("4145"), foldedRec("4125"), undefined, true)).toBe(false);
  });

  it("the deny is folded-scoped: without the folded fact the identical-code path is unchanged (v1 reach)", () => {
    expect(nearMatchRebaseAllowed(foldedRow("4135"), foldedRec("4125"))).toBe(true);
    expect(nearMatchRebaseAllowed(foldedRow("4135"), foldedRec("4125"), undefined, false)).toBe(true);
  });

  it("same model on both sides still re-bases on a folded code (the row's own product)", () => {
    expect(nearMatchRebaseAllowed(foldedRow("4135"), foldedRec("4135"), undefined, true)).toBe(true);
  });

  it("a missing model on either side proves nothing — no deny (model-less rows are the lineage R5-S1 fence's charge)", () => {
    expect(nearMatchRebaseAllowed(foldedRow("4135"), foldedRec(null), undefined, true)).toBe(true);
    expect(nearMatchRebaseAllowed(foldedRow(null), foldedRec("4125"), undefined, true)).toBe(true);
  });

  it("a compatibility pair's models are context, never a deny: the alias limb still decides", () => {
    const row = classifiedRow({
      name: "Utility Tray-B1",
      distributorPartCode: "0165C001BA",
      normalizedMpn: "0165C001BA",
      model: "iF 6100 ACC",
      rowClass: "compatibility",
      dp: new Prisma.Decimal("3000.00"),
    });
    const rec = existingRecord({
      itemName: "Utility Tray-B1",
      normalizedMpn: "0165C001AA",
      distributorPartCode: "0165C001AA",
      model: "iF 4000 ACC",
      rowClass: "compatibility",
      dp: "3000.00",
    });
    expect(nearMatchRebaseAllowed(row, rec, undefined, true)).toBe(true);
  });
});

describe("classifyRows — the 7230C008AA rehearsal shape", () => {
  const SERIES = "imageFORCE 4100 series (4145/4135/4125) 230V";
  function foldItem(overrides: Partial<MatchableItem> = {}): MatchableItem {
    return {
      id: "item-x",
      name: SERIES,
      brand: "Canon",
      sku: null,
      kind: "GOODS",
      unit: "pc",
      active: true,
      createdAt: new Date("2026-10-05T00:00:00Z"),
      isOption: false,
      ...overrides,
    };
  }
  const itemStd4125 = foldItem({
    id: "item-std-4125",
    name: `${SERIES} — Standard Configuration`,
    sku: "7230C008AA-4125-STANDARD-CONFIGURATION",
  });
  const itemCass4125 = foldItem({
    id: "item-cass-4125",
    name: `${SERIES} — 4 Cassette Configuration`,
    sku: "7230C008AA-4125-4-CASSETTE-CONFIGURATION",
    createdAt: new Date("2026-10-06T00:00:00Z"),
  });
  const recStd4125 = existingRecord({
    id: "rec-std-4125",
    itemId: "item-std-4125",
    itemName: itemStd4125.name,
    normalizedMpn: "7230C008AA",
    distributorPartCode: "7230C008AA",
    model: "4125",
    configuration: "Standard Configuration",
    rowClass: "unit",
    dp: "249900.00",
  });
  const recCass4125 = existingRecord({
    id: "rec-cass-4125",
    itemId: "item-cass-4125",
    itemName: itemCass4125.name,
    normalizedMpn: "7230C008AA",
    distributorPartCode: "7230C008AA",
    model: "4125",
    configuration: "4 Cassette Configuration",
    rowClass: "unit",
    dp: "294000.00",
  });
  const unitRow = (rowNumber: number, model: string, section: string, dpRaw: string) =>
    parsedRow({
      rowNumber,
      name: SERIES,
      model,
      configuration: null,
      section,
      distributorPartCode: "7230C008AA",
      dp: null,
      dpRaw,
    });

  it("the four 4135/4145 rows surface as NEAR_MATCH — never matched, never suggested onto the 4125 siblings", () => {
    const out = classifyRows({
      ...CANON,
      items: [itemStd4125, itemCass4125],
      previousRecords: [],
      otherRecords: [],
      allRecords: [recStd4125, recCass4125],
      profile: "configurator",
      rows: [
        unitRow(12, "4135", "Standard Configuration", "331500"),
        unitRow(22, "4135", "4 Cassette Configuration", "370000"),
        unitRow(32, "4145", "Standard Configuration", "398900"),
        unitRow(42, "4145", "4 Cassette Configuration", "437500"),
      ],
    });
    const byRow = new Map(out.filter((r) => r.rowNumber !== null).map((r) => [r.rowNumber, r]));
    for (const n of [12, 22, 32, 42]) {
      const r = byRow.get(n)!;
      expect(r.classification).toBe("NEAR_MATCH");
      expect(r.matchedItemId).toBeNull();
      expect(r.suggestions).toEqual([]);
    }
    expect(byRow.get(12)!.nearMatches.map((x) => x.itemId)).toContain("item-std-4125");
    expect(byRow.get(22)!.nearMatches.map((x) => x.itemId)).toContain("item-cass-4125");
    expect(byRow.get(32)!.nearMatches.map((x) => x.itemId)).toContain("item-std-4125");
    expect(byRow.get(42)!.nearMatches.map((x) => x.itemId)).toContain("item-cass-4125");
  });

  it("the 4125 row itself still matches its own product (regression)", () => {
    const out = classifyRows({
      ...CANON,
      items: [itemStd4125],
      previousRecords: [recStd4125],
      otherRecords: [],
      allRecords: [recStd4125],
      profile: "configurator",
      rows: [unitRow(12, "4125", "Standard Configuration", "249900")],
    });
    const r = out.find((x) => x.rowNumber === 12)!;
    expect(r.classification).toBe("MATCHED_UNCHANGED");
    expect(r.matchedItemId).toBe("item-std-4125");
  });

  it("a name suggestion toward a same-model product still fires (the filter is model-exact, not name-blind)", () => {
    // MC-30's alias twin: the row's own code has no Item; the Item
    // that carries the product sits under the AB code with no model
    // on either side. The G-1 suggestion must still surface it for
    // a person's attach decision.
    const twin = foldItem({ id: "item-mc30-ab", name: "Maintenance Cartridge MC-30", sku: "1156C002AB" });
    const out = classifyRows({
      ...CANON,
      items: [twin],
      previousRecords: [],
      otherRecords: [],
      rows: [
        parsedRow({
          rowNumber: 3,
          name: "Maintenance Cartridge MC-30",
          model: null,
          configuration: null,
          section: null,
          distributorPartCode: "1156C002AA",
          dp: null,
          dpRaw: "3610",
        }),
      ],
    });
    const r = out.find((x) => x.rowNumber === 3)!;
    expect(r.classification).toBe("SUGGESTED_MATCH");
    expect(r.suggestions.map((s) => s.itemId)).toEqual(["item-mc30-ab"]);
  });
});
