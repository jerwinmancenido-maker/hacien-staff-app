import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import {
  classifyRows,
  type ExistingRecord,
  type MatchableItem,
} from "../src/lib/pricelist/import/match";
import type { ParsedRow } from "../src/lib/pricelist/import/parse";

// Slice P2-O (§8 of the full-scope plan): the option fence. An
// option-flagged Item is an INELIGIBLE attach target for standalone
// candidates — a later list's standalone row with the same code
// creates its own listing — while remaining MATCHABLE by future
// option rows through its composed identity. These pins exercise
// classifyRows directly: identity matches, G-1 suggestions, MPN
// near-matches, cross-source conflicts and REMOVED presence are all
// scoped to the row's own side of the fence.

let seq = 0;

function item(overrides: Partial<MatchableItem> = {}): MatchableItem {
  seq += 1;
  return {
    id: `item-${seq}`,
    name: `Widget ${seq}`,
    brand: "Dell",
    sku: `SKU-${seq}`,
    kind: "GOODS",
    unit: "pc",
    active: true,
    isOption: false,
    createdAt: new Date(2026, 0, seq),
    ...overrides,
  };
}

function record(overrides: Partial<ExistingRecord> = {}): ExistingRecord {
  seq += 1;
  return {
    id: `rec-${seq}`,
    itemId: "item-1",
    itemName: "Widget",
    itemBrand: "Dell",
    itemIsOption: false,
    batchId: "batch-prev",
    supplierCode: "BRIDGE",
    normalizedMpn: "PART1",
    model: null,
    configuration: null,
    rowClass: null,
    distributorPartCode: "PART-1",
    createdAt: new Date("2026-11-05T00:00:00Z"),
    dp: "100.00",
    vatIncluded: true,
    vatUnsure: false,
    stockRemark: null,
    orderBasis: false,
    leadTimeDays: null,
    quoteDate: new Date("2026-11-05T00:00:00Z"),
    validUntil: new Date("2026-12-31T00:00:00Z"),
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
    quoteDate: new Date("2026-11-05T00:00:00Z"),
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

const BASE = { brand: "Dell", supplierCode: "BRIDGE" } as const;

function calRecords() {
  const optionRecord = record({
    itemId: "item-opt",
    itemName: "Windows Server Device CAL",
    itemIsOption: true,
    distributorPartCode: "25381",
    normalizedMpn: "25381",
    rowClass: "compatibility",
    dp: "13000.00",
  });
  const standaloneRecord = record({
    itemId: "item-std",
    itemName: "Windows Server Device CAL",
    distributorPartCode: "25381",
    normalizedMpn: "25381",
    rowClass: "unit",
    dp: "13000.00",
  });
  const optionItem = item({ id: "item-opt", name: "Windows Server Device CAL", sku: "25381", isOption: true });
  const standaloneItem = item({ id: "item-std", name: "Windows Server Device CAL", sku: "25381" });
  return { optionRecord, standaloneRecord, optionItem, standaloneItem };
}

describe("P2-O fence — identity matching is scoped to the row's side", () => {
  it("an option row matches the option Item's record; the standalone Item with the same code is invisible", () => {
    const { optionRecord, standaloneRecord, optionItem, standaloneItem } = calRecords();
    const out = classifyRows({
      ...BASE,
      items: [optionItem, standaloneItem],
      previousRecords: [optionRecord, standaloneRecord],
      otherRecords: [],
      allRecords: [optionRecord, standaloneRecord],
      rows: [
        row({
          distributorPartCode: "25381",
          name: "Windows Server Device CAL",
          rowClass: "compatibility",
          optionAttach: true,
          dp: new Prisma.Decimal("13000.00"),
        }),
      ],
    });
    expect(out[0]!.classification).toBe("MATCHED_UNCHANGED");
    expect(out[0]!.matchedItemId).toBe("item-opt");
  });

  it("a standalone row matches the standalone Item; the option Item with the same code is invisible", () => {
    const { optionRecord, standaloneRecord, optionItem, standaloneItem } = calRecords();
    const out = classifyRows({
      ...BASE,
      items: [optionItem, standaloneItem],
      previousRecords: [optionRecord, standaloneRecord],
      otherRecords: [],
      allRecords: [optionRecord, standaloneRecord],
      rows: [
        row({
          distributorPartCode: "25381",
          name: "Windows Server Device CAL",
          rowClass: "unit",
          dp: new Prisma.Decimal("13000.00"),
        }),
      ],
    });
    expect(out[0]!.classification).toBe("MATCHED_UNCHANGED");
    expect(out[0]!.matchedItemId).toBe("item-std");
  });

  it("a standalone row never attaches to an option Item — it stands as its own candidate, unsuggested", () => {
    const { optionRecord, optionItem } = calRecords();
    const out = classifyRows({
      ...BASE,
      items: [optionItem],
      previousRecords: [optionRecord],
      otherRecords: [],
      allRecords: [optionRecord],
      rows: [
        row({
          distributorPartCode: "25381",
          name: "Windows Server Device CAL",
          rowClass: "unit",
          dp: new Prisma.Decimal("13000.00"),
        }),
      ],
    });
    expect(out[0]!.classification).toBe("CANDIDATE");
    expect(out[0]!.matchedItemId).toBeNull();
    expect(JSON.stringify(out[0]!.suggestions ?? [])).not.toContain("item-opt");
    expect(JSON.stringify(out[0]!.nearMatches ?? [])).not.toContain("item-opt");
  });

  it("an option row never attaches to a standalone Item — it stands as its own candidate, unsuggested", () => {
    const { standaloneRecord, standaloneItem } = calRecords();
    const out = classifyRows({
      ...BASE,
      items: [standaloneItem],
      previousRecords: [standaloneRecord],
      otherRecords: [],
      allRecords: [standaloneRecord],
      rows: [
        row({
          distributorPartCode: "25381",
          name: "Windows Server Device CAL",
          rowClass: "compatibility",
          optionAttach: true,
          dp: new Prisma.Decimal("13000.00"),
        }),
      ],
    });
    expect(out[0]!.classification).toBe("CANDIDATE");
    expect(out[0]!.matchedItemId).toBeNull();
    expect(JSON.stringify(out[0]!.suggestions ?? [])).not.toContain("item-std");
    expect(JSON.stringify(out[0]!.nearMatches ?? [])).not.toContain("item-std");
  });

  it("the same code as a unit row and as an option row in ONE batch are two products — no in-batch conflict", () => {
    const out = classifyRows({
      ...BASE,
      items: [],
      previousRecords: [],
      otherRecords: [],
      profile: "server-block",
      rows: [
        row({
          rowNumber: 7,
          distributorPartCode: "25381",
          name: "PowerEdge Server",
          rowClass: "unit",
          dp: new Prisma.Decimal("207000.00"),
        }),
        row({
          rowNumber: 40,
          distributorPartCode: "25381",
          name: "Windows Server Device CAL",
          section: "MS WINDOWS R2 ROK",
          rowClass: "compatibility",
          dp: new Prisma.Decimal("13000.00"),
        }),
      ],
    });
    expect(out.map((r) => r.classification)).toEqual(["CANDIDATE", "CANDIDATE"]);
    expect(out[1]!.optionAttach).toBe(true);
    expect(out[0]!.optionAttach).toBe(false);
  });
});

describe("P2-O fence — cross-source conflicts and REMOVED presence are side-scoped", () => {
  it("another supplier's STANDALONE record at a different price does not conflict an option row", () => {
    const foreign = record({
      itemId: "item-foreign",
      supplierCode: "OTHER-DIST",
      distributorPartCode: "25381",
      normalizedMpn: "25381",
      rowClass: "unit",
      dp: "12500.00",
    });
    const out = classifyRows({
      ...BASE,
      items: [],
      previousRecords: [],
      otherRecords: [foreign],
      rows: [
        row({
          distributorPartCode: "25381",
          name: "Windows Server Device CAL",
          rowClass: "compatibility",
          optionAttach: true,
          dp: new Prisma.Decimal("13000.00"),
        }),
      ],
    });
    expect(out[0]!.classification).toBe("CANDIDATE");
    expect(out[0]!.conflict).toBeNull();
  });

  it("another supplier's OPTION record at a different price DOES conflict an option row", () => {
    const foreign = record({
      itemId: "item-foreign",
      itemIsOption: true,
      supplierCode: "OTHER-DIST",
      distributorPartCode: "25381",
      normalizedMpn: "25381",
      rowClass: "compatibility",
      dp: "12500.00",
    });
    const out = classifyRows({
      ...BASE,
      items: [],
      previousRecords: [],
      otherRecords: [foreign],
      rows: [
        row({
          distributorPartCode: "25381",
          name: "Windows Server Device CAL",
          rowClass: "compatibility",
          optionAttach: true,
          dp: new Prisma.Decimal("13000.00"),
        }),
      ],
    });
    expect(out[0]!.classification).toBe("CONFLICT");
  });

  it("a standalone row does not cover an option record's REMOVED presence", () => {
    const { optionRecord } = calRecords();
    const out = classifyRows({
      ...BASE,
      items: [],
      previousRecords: [optionRecord],
      otherRecords: [],
      allRecords: [optionRecord],
      rows: [
        row({
          distributorPartCode: "25381",
          name: "Windows Server Device CAL",
          rowClass: "unit",
          dp: new Prisma.Decimal("13000.00"),
        }),
      ],
    });
    const removed = out.filter((r) => r.classification === "REMOVED");
    expect(removed).toHaveLength(1);
    expect(removed[0]!.optionAttach).toBe(true);
    expect(removed[0]!.matchedItemId).toBe("item-opt");
  });

  it("an option row does not cover a standalone record's REMOVED presence", () => {
    const { standaloneRecord } = calRecords();
    const out = classifyRows({
      ...BASE,
      items: [],
      previousRecords: [standaloneRecord],
      otherRecords: [],
      allRecords: [standaloneRecord],
      rows: [
        row({
          distributorPartCode: "25381",
          name: "Windows Server Device CAL",
          rowClass: "compatibility",
          optionAttach: true,
          dp: new Prisma.Decimal("13000.00"),
        }),
      ],
    });
    const removed = out.filter((r) => r.classification === "REMOVED");
    expect(removed).toHaveLength(1);
    expect(removed[0]!.optionAttach).toBe(false);
    expect(removed[0]!.matchedItemId).toBe("item-std");
  });
});

describe("P2-O panel M3 — a record-less Item keeps its composed identity", () => {
  it("a configured check-price option Item is matched by its successor row through the stored identity, not the SKU", () => {
    // The Item was created from a check-price row (no cost record)
    // with a configuration; composeItemSku wrote a suffixed SKU
    // whose text does not reverse into the identity. The stored
    // snapshot is what the successor row matches.
    const stored = item({
      id: "item-cp",
      name: "Check Price Widget — Cfg A",
      sku: "WIDGET-1-CFGA",
      isOption: true,
      pricelistIdentity: {
        codeKey: "WIDGET1",
        configKey: "cfg a",
        partCode: "WIDGET-1",
        model: null,
        rowClass: "compatibility",
      },
    });
    const out = classifyRows({
      ...BASE,
      items: [stored],
      previousRecords: [],
      otherRecords: [],
      allRecords: [],
      rows: [
        row({
          distributorPartCode: "WIDGET-1",
          name: "Check Price Widget",
          configuration: "Cfg A",
          rowClass: "compatibility",
          optionAttach: true,
          checkPrice: true,
          dp: null,
        }),
      ],
    });
    expect(out[0]!.matchedItemId).toBe("item-cp");
    expect(out[0]!.classification).toBe("MATCHED_CHANGED");
  });

  it("the same Item WITHOUT the stored snapshot is not matched — the SKU derivation cannot reverse the suffix", () => {
    const bare = item({ id: "item-bare", name: "Check Price Widget — Cfg A", sku: "WIDGET-1-CFGA", isOption: true });
    const out = classifyRows({
      ...BASE,
      items: [bare],
      previousRecords: [],
      otherRecords: [],
      allRecords: [],
      rows: [
        row({
          distributorPartCode: "WIDGET-1",
          name: "Check Price Widget",
          configuration: "Cfg A",
          rowClass: "compatibility",
          optionAttach: true,
          checkPrice: true,
          dp: null,
        }),
      ],
    });
    // No identity match: the row may still name-suggest the Item
    // (a person's call), but it never identity-matches it.
    expect(out[0]!.matchedItemId).toBeNull();
    expect(out[0]!.classification).not.toBe("MATCHED_CHANGED");
  });
});

describe("P2-O — where the option side comes from", () => {
  it("the server-block profile declares its compatibility rows options; other profiles do not", () => {
    const serverBlock = classifyRows({
      ...BASE,
      items: [],
      previousRecords: [],
      otherRecords: [],
      profile: "server-block",
      rows: [row({ rowClass: "compatibility", section: "HARD DRIVE", distributorPartCode: "26203" })],
    });
    expect(serverBlock[0]!.optionAttach).toBe(true);

    const configurator = classifyRows({
      ...BASE,
      brand: "Canon",
      supplierCode: "CANON-PH",
      items: [],
      previousRecords: [],
      otherRecords: [],
      profile: "configurator",
      rows: [row({ rowClass: "compatibility", section: "Print Option", distributorPartCode: "5143B002AA" })],
    });
    expect(configurator[0]!.optionAttach).toBe(false);
  });

  it("a stored optionAttach fact (re-classification carries no profile) is honoured as-is", () => {
    const out = classifyRows({
      ...BASE,
      items: [],
      previousRecords: [],
      otherRecords: [],
      rows: [row({ rowClass: "compatibility", distributorPartCode: "26203", optionAttach: true })],
    });
    expect(out[0]!.optionAttach).toBe(true);
  });
});
