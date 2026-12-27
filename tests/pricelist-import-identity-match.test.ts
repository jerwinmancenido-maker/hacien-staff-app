// Pricelist plan slice P2 — identity in classification (plan §4.1).
//
// Pins classifyRows' identity behaviour: configuration variants of
// one part code are distinct products (no in-batch conflict, no
// silent match onto a sibling), a true same-identity price
// disagreement still conflicts, compatibility-class rows keep ONE
// identity across the models they attach to, a folded code's unit
// rows match only their own model (the sibling is listed as a
// near-match, never matched), and REMOVED rows carry the identity
// they remove.

import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import {
  classifyRows,
  type ExistingRecord,
  type MatchableItem,
} from "@/lib/pricelist/import/match";
import type { ParsedRow } from "@/lib/pricelist/import/parse";

const Q = new Date("2027-01-05T00:00:00Z");
const V = new Date("2027-01-31T00:00:00Z");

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
  return {
    rowNumber: 1,
    section: null,
    name: "Some Product",
    model: null,
    configuration: null,
    distributorPartCode: "PART-1",
    dp: new Prisma.Decimal("100.00"),
    dpRaw: "100.00",
    srp: null,
    checkPrice: false,
    vatIncluded: true,
    vatUnsure: false,
    stockRemark: null,
    orderBasis: false,
    leadTimeDays: null,
    quoteDate: Q,
    validUntil: V,
    rejected: null,
    flags: [],
    unpriced: false,
    hiddenRow: false,
    ...overrides,
  };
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
    createdAt: Q,
    dp: "100.00",
    vatIncluded: true,
    vatUnsure: false,
    stockRemark: null,
    orderBasis: false,
    leadTimeDays: null,
    quoteDate: Q,
    validUntil: V,
    ...overrides,
  };
}

const BASE = { brand: "Canon", supplierCode: "CANON-PH" } as const;

describe("configuration variants of one code (§4.1)", () => {
  it("stage as two CANDIDATEs — no in-batch conflict, distinct identities", () => {
    const out = classifyRows({
      ...BASE,
      items: [],
      previousRecords: [],
      otherRecords: [],
      rows: [
        row({ rowNumber: 1, distributorPartCode: "G25", configuration: "2P 1U 16core", dp: new Prisma.Decimal("845000") }),
        row({ rowNumber: 2, distributorPartCode: "G25", configuration: "1P 1U 16core", dp: new Prisma.Decimal("697000") }),
      ],
    });
    expect(out.map((r) => r.classification)).toEqual(["CANDIDATE", "CANDIDATE"]);
    expect(out[0]!.identityKey).not.toBe(out[1]!.identityKey);
    expect(out[0]!.configKey).toBe("2p 1u 16core");
  });

  it("still conflict when the SAME identity disagrees on price in one batch", () => {
    const out = classifyRows({
      ...BASE,
      items: [],
      previousRecords: [],
      otherRecords: [],
      rows: [
        row({ rowNumber: 1, distributorPartCode: "G25", configuration: "2P 1U 16core", dp: new Prisma.Decimal("845000") }),
        row({ rowNumber: 2, distributorPartCode: "G25", configuration: "2P 1U 16core", dp: new Prisma.Decimal("840000") }),
      ],
    });
    // The pair semantics are v1's: the later row carries the
    // CONFLICT and points back at the first; apply refuses to
    // apply both.
    expect(out.map((r) => r.classification)).toEqual(["CANDIDATE", "CONFLICT"]);
    expect(out[1]!.conflict).toEqual({ kind: "in-batch", firstRowNumber: 1 });
  });

  it("split configurator unit rows by their section-carried configuration", () => {
    const out = classifyRows({
      ...BASE,
      items: [],
      previousRecords: [],
      otherRecords: [],
      profile: "configurator",
      rows: [
        row({ rowNumber: 1, distributorPartCode: "7188C003AA", model: "imageFORCE 1440", section: "Standard Configuration", name: "imageFORCE 1440" }),
        row({ rowNumber: 2, distributorPartCode: "7188C003AA", model: "imageFORCE 1440", section: "Single Tray Configuration", name: "imageFORCE 1440" }),
      ],
    });
    expect(out.map((r) => r.classification)).toEqual(["CANDIDATE", "CANDIDATE"]);
    expect(out[0]!.configKey).toBe("standard configuration");
    expect(out[1]!.configKey).toBe("single tray configuration");
  });

  it("keeps a configurator unit row and an option row apart by class", () => {
    const out = classifyRows({
      ...BASE,
      items: [],
      previousRecords: [],
      otherRecords: [],
      profile: "configurator",
      rows: [
        row({ rowNumber: 1, distributorPartCode: "7188C003AA", model: "imageFORCE 1440", section: "Standard Configuration", name: "imageFORCE 1440" }),
        row({ rowNumber: 2, distributorPartCode: "5143B002AA", model: "imageFORCE 1440", section: "Print Option", name: "Barcode Printing Kit-E1E" }),
      ],
    });
    expect(out.map((r) => r.classification)).toEqual(["CANDIDATE", "CANDIDATE"]);
    expect(out[0]!.rowClass).toBe("unit");
    expect(out[1]!.rowClass).toBe("compatibility");
  });
});

describe("compatibility-class identity (§4.1.1)", () => {
  it("matches a Device CAL to its record from another server model's sheet — one identity", () => {
    // Slice P2-O fixture note: a Device CAL record written from a
    // server-block sheet lives on an OPTION Item (the §8 fence), and
    // the row — classified under the same server-block profile — is
    // an option row. The pair models the post-P2-O world; the §4.1.1
    // intent (one identity across server models' sheets) is unchanged.
    const calItem = item({ id: "item-cal", name: "Windows Server 2022 Device CAL", brand: "Dell", isOption: true });
    const calRecord = record({
      itemId: "item-cal",
      itemBrand: "Dell",
      itemIsOption: true,
      supplierCode: "DELL-PH",
      normalizedMpn: "25381",
      distributorPartCode: "25381",
      model: "Windows Server 2022 Device CAL",
      rowClass: "compatibility",
      dp: "13000.00",
    });
    const out = classifyRows({
      brand: "Dell",
      supplierCode: "DELL-PH",
      items: [calItem],
      previousRecords: [calRecord],
      otherRecords: [],
      allRecords: [calRecord],
      profile: "server-block",
      rows: [
        row({
          rowNumber: 9,
          distributorPartCode: "25381",
          model: "Windows Server 2022 Device CAL",
          section: "MS WINDOWS R2 ROK",
          name: "Device CAL",
          dp: new Prisma.Decimal("13000.00"),
        }),
      ],
    });
    expect(out[0]!.classification).toBe("MATCHED_UNCHANGED");
    expect(out[0]!.matchedItemId).toBe("item-cal");
  });

  it("matches an accessory to its record under a different unit model — model is context, not identity", () => {
    const kitItem = item({ id: "item-kit", name: "Barcode Printing Kit-E1E", sku: "5143B002AA" });
    const laserRecord = record({
      itemId: "item-kit",
      normalizedMpn: "5143B002AA",
      distributorPartCode: "5143B002AA",
      model: "Barcode Printing Kit-E1E",
      rowClass: "compatibility",
      dp: "26100.00",
    });
    const out = classifyRows({
      ...BASE,
      items: [kitItem],
      previousRecords: [laserRecord],
      otherRecords: [],
      allRecords: [laserRecord],
      profile: "configurator",
      rows: [
        row({
          rowNumber: 24,
          distributorPartCode: "5143B002AA",
          model: "imageFORCE 1440",
          section: "Print Option",
          name: "Barcode Printing Kit-E1E",
          dp: new Prisma.Decimal("26100.00"),
        }),
      ],
    });
    expect(out[0]!.classification).toBe("MATCHED_UNCHANGED");
    expect(out[0]!.matchedItemId).toBe("item-kit");
  });
});

describe("folded codes (§4.1.1)", () => {
  const siblingItem = item({ id: "item-4125", name: "imageFORCE 4100 — iF 4125", sku: "7230C008AA-IF-4125" });
  const siblingRecord = record({
    itemId: "item-4125",
    normalizedMpn: "7230C008AA",
    distributorPartCode: "7230C008AA",
    model: "iF 4125",
    configuration: "Standard Configuration",
    rowClass: "unit",
    dp: "249900.00",
  });
  const unitRow = (model: string, dp: string) =>
    row({
      rowNumber: 5,
      distributorPartCode: "7230C008AA",
      model,
      section: "Standard Configuration",
      name: "imageFORCE 4100 series (4145/4135/4125) 230V",
      dp: new Prisma.Decimal(dp),
    });

  // The two sheets are two batches (two lineages): each sheet's
  // staging is its own classification, against the same record
  // universe.
  it("matches the row to its OWN model's product", () => {
    const out = classifyRows({
      ...BASE,
      items: [siblingItem],
      previousRecords: [siblingRecord],
      otherRecords: [],
      allRecords: [siblingRecord],
      profile: "configurator",
      rows: [unitRow("iF 4125", "249900.00")],
    });
    expect(out[0]!.classification).toBe("MATCHED_UNCHANGED");
    expect(out[0]!.matchedItemId).toBe("item-4125");
  });

  it("never matches the folded sibling — it surfaces as a NEAR_MATCH for a person's create/attach decision", () => {
    const out = classifyRows({
      ...BASE,
      items: [siblingItem],
      previousRecords: [],
      otherRecords: [],
      allRecords: [siblingRecord],
      profile: "configurator",
      rows: [unitRow("iF 4135,4145", "331500.00")],
    });
    expect(out[0]!.classification).toBe("NEAR_MATCH");
    expect(out[0]!.matchedItemId).toBeNull();
    expect(out[0]!.nearMatches.map((n) => n.itemId)).toContain("item-4125");
  });
});

describe("folded scoping gates the model rules (§4.1.1)", () => {
  it("two unit rows of one folded code with different models in ONE batch do not conflict", () => {
    const out = classifyRows({
      ...BASE,
      items: [],
      previousRecords: [],
      otherRecords: [],
      profile: "configurator",
      rows: [
        row({ rowNumber: 1, distributorPartCode: "7230C008AA", model: "iF 4125", section: "Standard Configuration", name: "imageFORCE 4100 series", dp: new Prisma.Decimal("249900") }),
        row({ rowNumber: 2, distributorPartCode: "7230C008AA", model: "iF 4135,4145", section: "Standard Configuration", name: "imageFORCE 4100 series", dp: new Prisma.Decimal("331500") }),
      ],
    });
    expect(out.map((r) => r.classification)).toEqual(["CANDIDATE", "CANDIDATE"]);
  });

  it("a third row conflicts against its OWN identity's first occurrence, not the batch's first row", () => {
    const out = classifyRows({
      ...BASE,
      items: [],
      previousRecords: [],
      otherRecords: [],
      profile: "configurator",
      rows: [
        row({ rowNumber: 1, distributorPartCode: "7230C008AA", model: "iF 4125", section: "Standard Configuration", name: "imageFORCE 4100 series", dp: new Prisma.Decimal("249900") }),
        row({ rowNumber: 2, distributorPartCode: "7230C008AA", model: "iF 4135,4145", section: "Standard Configuration", name: "imageFORCE 4100 series", dp: new Prisma.Decimal("331500") }),
        row({ rowNumber: 3, distributorPartCode: "7230C008AA", model: "iF 4135,4145", section: "Standard Configuration", name: "imageFORCE 4100 series", dp: new Prisma.Decimal("398900") }),
      ],
    });
    expect(out.map((r) => r.classification)).toEqual(["CANDIDATE", "CANDIDATE", "CONFLICT"]);
    expect(out[2]!.conflict).toEqual({ kind: "in-batch", firstRowNumber: 2 });
  });

  it("a configured successor still matches its pre-P2 record — configuration never captured is unknown, not none (H-M3)", () => {
    const item = { id: "item-1", brand: "Canon", name: "Widget", active: true, isOption: false, sku: "PART-1", kind: "GOODS" as const, unit: "pc", createdAt: Q };
    const preP2 = record({ itemId: item.id }); // configuration/rowClass/model all NULL by default
    const out = classifyRows({
      ...BASE,
      items: [item],
      previousRecords: [preP2],
      otherRecords: [],
      rows: [row({ distributorPartCode: "PART-1", configuration: "2P 1U", dp: new Prisma.Decimal("110") })],
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.classification).toBe("MATCHED_CHANGED");
    expect(out[0]!.matchedItemId).toBe("item-1");
  });

  it("a pre-P2 record of another supplier still clashes cross-source against a configured row (H-M3)", () => {
    const other = record({ id: "rec-other", supplierCode: "OTHER-9", dp: "90.00" });
    const out = classifyRows({
      ...BASE,
      items: [],
      previousRecords: [],
      otherRecords: [other],
      rows: [row({ distributorPartCode: "PART-1", configuration: "2P 1U", dp: new Prisma.Decimal("110") })],
    });
    expect(out[0]!.classification).toBe("CONFLICT");
    expect(out[0]!.conflict?.kind).toBe("cross-source");
  });

  it("a model-string variation on a NON-folded code still matches its record (capture variation, v1 reach)", () => {
    const it1 = item({ id: "item-w1", name: "Widget One", sku: "W-1" });
    const rec = record({
      itemId: "item-w1",
      normalizedMpn: "W1",
      distributorPartCode: "W-1",
      model: "ABC-1000",
      rowClass: "unit",
    });
    const out = classifyRows({
      ...BASE,
      items: [it1],
      previousRecords: [rec],
      otherRecords: [],
      allRecords: [rec],
      rows: [row({ distributorPartCode: "W-1", model: "ABC 1000", name: "Widget One" })],
    });
    expect(out[0]!.classification).toBe("MATCHED_UNCHANGED");
    expect(out[0]!.matchedItemId).toBe("item-w1");
  });

  it("with several identity-equal candidates and no fold, the first by creation matches (v1) and the rest are listed", () => {
    const first = item({ id: "item-first", name: "Widget", sku: "W-1", createdAt: new Date(2026, 0, 1) });
    const second = item({ id: "item-second", name: "Widget", sku: "W-1", createdAt: new Date(2026, 0, 2) });
    const recA = record({ itemId: "item-first", normalizedMpn: "W1", distributorPartCode: "W-1" });
    const recB = record({ itemId: "item-second", normalizedMpn: "W1", distributorPartCode: "W-1" });
    const out = classifyRows({
      ...BASE,
      items: [second, first],
      previousRecords: [recA],
      otherRecords: [],
      allRecords: [recA, recB],
      rows: [row({ distributorPartCode: "W-1", name: "Widget" })],
    });
    expect(out[0]!.classification).toBe("MATCHED_UNCHANGED");
    expect(out[0]!.matchedItemId).toBe("item-first");
    expect(out[0]!.nearMatches.map((n) => n.itemId)).toContain("item-second");
  });

  it("a code-less product matches the record its first apply wrote — and is not REMOVED while present", () => {
    const server = item({ id: "item-r360", name: "DellEMC PowerEdge® R360 | 8C | 32GB | H355", brand: "Dell", sku: null });
    const rec = record({
      itemId: "item-r360",
      itemName: "DellEMC PowerEdge® R360 | 8C | 32GB | H355",
      itemBrand: "Dell",
      supplierCode: "DELL-PH",
      normalizedMpn: "",
      distributorPartCode: null,
      model: "DellEMC PowerEdge® R360 | 8C | 32GB | H355",
      rowClass: "unit",
      dp: "325000.00",
    });
    const out = classifyRows({
      brand: "Dell",
      supplierCode: "DELL-PH",
      items: [server],
      previousRecords: [rec],
      otherRecords: [],
      allRecords: [rec],
      profile: "server-block",
      rows: [
        row({
          rowNumber: 7,
          distributorPartCode: null,
          model: "DellEMC PowerEdge® R360 | 8C | 32GB | H355",
          name: "DellEMC PowerEdge® R360 | 8C | 32GB | H355",
          dp: new Prisma.Decimal("325000.00"),
        }),
      ],
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.classification).toBe("MATCHED_UNCHANGED");
    expect(out[0]!.matchedItemId).toBe("item-r360");
  });

  it("a folded sibling's row does not cover the other variant's record — it is REMOVED-flagged for a person", () => {
    const siblingItem2 = item({ id: "item-4125b", name: "imageFORCE 4100 — iF 4125", sku: "7230C008AA-IF-4125" });
    const siblingRecord2 = record({
      itemId: "item-4125b",
      normalizedMpn: "7230C008AA",
      distributorPartCode: "7230C008AA",
      model: "iF 4125",
      configuration: "Standard Configuration",
      rowClass: "unit",
      dp: "249900.00",
    });
    const out = classifyRows({
      ...BASE,
      items: [siblingItem2],
      previousRecords: [siblingRecord2],
      otherRecords: [],
      allRecords: [siblingRecord2],
      profile: "configurator",
      rows: [
        row({
          rowNumber: 5,
          distributorPartCode: "7230C008AA",
          model: "iF 4135,4145",
          section: "Standard Configuration",
          name: "imageFORCE 4100 series (4145/4135/4125) 230V",
          dp: new Prisma.Decimal("331500.00"),
        }),
      ],
    });
    const removed = out.find((r) => r.classification === "REMOVED");
    expect(removed?.matchedItemId).toBe("item-4125b");
    const staged = out.find((r) => r.rowNumber === 5)!;
    expect(staged.classification).toBe("NEAR_MATCH");
  });
});

describe("cross-source and REMOVED under composed identity", () => {
  it("conflicts cross-source on the composed identity, not the bare code", () => {
    const other = record({
      supplierCode: "OTHER-PH",
      batchId: "batch-other",
      normalizedMpn: "G25",
      distributorPartCode: "G25",
      configuration: "2P 1U 16core",
      rowClass: "unit",
      dp: "800000.00",
    });
    const out = classifyRows({
      ...BASE,
      items: [],
      previousRecords: [],
      otherRecords: [other],
      rows: [row({ distributorPartCode: "G25", configuration: "2P 1U 16core", dp: new Prisma.Decimal("845000") })],
    });
    expect(out[0]!.classification).toBe("CONFLICT");
    expect(out[0]!.conflict?.kind).toBe("cross-source");
    // The other configuration of the same code does NOT cross-source conflict.
    const out2 = classifyRows({
      ...BASE,
      items: [],
      previousRecords: [],
      otherRecords: [other],
      rows: [row({ distributorPartCode: "G25", configuration: "1P 1U 16core", dp: new Prisma.Decimal("697000") })],
    });
    expect(out2[0]!.classification).toBe("CANDIDATE");
  });

  it("emits the REMOVED row carrying the record's composed identity", () => {
    const prev = record({
      normalizedMpn: "G25",
      distributorPartCode: "G25",
      model: "1288 V8",
      configuration: "2P 1U 16core",
      rowClass: "unit",
    });
    const out = classifyRows({
      ...BASE,
      items: [],
      previousRecords: [prev],
      otherRecords: [],
      rows: [],
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.classification).toBe("REMOVED");
    expect(out[0]!.identityKey).toBe("G25|2p 1u 16core");
    expect(out[0]!.model).toBe("1288 V8");
    expect(out[0]!.configuration).toBe("2P 1U 16core");
  });
});
