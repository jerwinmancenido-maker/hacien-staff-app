// Pricelist limb (iii) — the composed-identity mirror (R34
// cold-review Major).
//
// Limb (iii) verifies, before any effect, that an untouched
// record-writing row's target Item holds no ACTIVE pair record
// outside the batch's decided-apply touch set. The mirror once
// resolved targets through the OLD rules — a brand-scoped
// normalised-MPN match on SKU for CONFLICT winners, and the raw
// row name for CANDIDATE/create (G-2) targets — while apply
// resolves through the NEW composed-identity rules (composed
// final identity for CONFLICT, composeItemName for G-2). For a
// variant product the mirror therefore checked the wrong Item
// (or none) and passed while apply went on to supersede an
// ACTIVE pair record the staged diff never saw.
//
// These tests call verifyApplyLimbs directly with a fake
// transaction shaped like the committed state after another
// batch created the variant's Item + ACTIVE pair record, and
// pin that the limb now refuses for both variant shapes.

import { describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));

import { verifyApplyLimbs } from "@/lib/pricelist/lineage";
import type { RowDecision } from "@/lib/pricelist/apply";

const SUPPLIER = "SUP-LIMB";
const BRAND = "Canon";
const T0 = new Date("2027-01-01T00:00:00Z");
const T1 = new Date("2027-01-02T00:00:00Z");

function item(overrides: Record<string, unknown>) {
  return {
    id: "item-x",
    brand: BRAND,
    sku: null,
    name: "Variant Widget",
    kind: "GOODS",
    unit: "pc",
    active: true,
    isOption: false,
    pricelistIdentity: null,
    createdAt: T0,
    ...overrides,
  };
}

function record(overrides: Record<string, unknown>) {
  return {
    id: "rec-x",
    itemId: "item-x",
    supplierCode: SUPPLIER,
    normalizedMpn: "",
    distributorPartCode: null,
    model: null,
    configuration: null,
    rowClass: "unit",
    status: "ACTIVE",
    createdAt: T1,
    ...overrides,
  };
}

/** A fake Tx over a fixed committed state: `items` and their
 * ACTIVE records (records carry `item: { brand, name }`, as the
 * identity composer's include shapes them). */
function fakeTx(state: { items: unknown[]; records: unknown[]; rows: unknown[] }) {
  const records = state.records as { itemId: string; status: string }[];
  return {
    pricelistImportBatch: {
      findMany: async () => [], // no applied predecessor — limb (i) stands
    },
    pricelistImportRow: {
      findMany: async (args: { where?: Record<string, unknown> }) =>
        args?.where && "batchId" in args.where ? state.rows : state.rows,
    },
    item: {
      findMany: async () => state.items,
    },
    itemCostRecord: {
      findMany: async (args: { where?: Record<string, unknown> }) => {
        const where = args?.where ?? {};
        if ("itemId" in where) {
          return records.filter((r) => r.itemId === where.itemId && r.status === "ACTIVE");
        }
        return records;
      },
      findUnique: async () => null,
    },
  };
}

function batch(overrides: Record<string, unknown> = {}) {
  return {
    id: "batch-x",
    supplierCode: SUPPLIER,
    vendorBrand: BRAND,
    lineageLabel: "",
    classificationPredecessorId: null,
    classificationBaseline: null,
    foldedCodeKeys: [],
    ...overrides,
  };
}

function row(overrides: Record<string, unknown>) {
  return {
    id: "row-1",
    batchId: "batch-x",
    classification: "CANDIDATE",
    matchedItemId: null,
    matchedCostRecordId: null,
    suggestions: null,
    nearMatches: null,
    optionAttach: false,
    distributorPartCode: null,
    normalizedMpn: null,
    model: null,
    configuration: null,
    name: "Variant Widget",
    section: null,
    rowClass: "unit",
    configKey: null,
    ...overrides,
  };
}

describe("limb (iii) — composed-identity mirror", () => {
  it("CANDIDATE: a configured variant whose composed-name Item gained an ACTIVE pair record after staging is refused", async () => {
    // The variant Item another batch created: composed name and
    // composed SKU slug — neither equals the raw row name / code.
    const variantItem = item({
      id: "item-alpha",
      name: "Variant Widget — Alpha Config",
      sku: "LIMBCODE1-ALPHA-CONFIG",
      createdAt: T0,
    });
    const variantRecord = record({
      id: "rec-alpha",
      itemId: "item-alpha",
      normalizedMpn: "LIMBCODE1",
      distributorPartCode: "LIMBCODE-1",
      configuration: "Alpha Config",
      item: { brand: BRAND, name: "Variant Widget — Alpha Config" },
    });
    const stagedRow = row({
      distributorPartCode: "LIMBCODE-1",
      normalizedMpn: "LIMBCODE1",
      configuration: "Alpha Config",
      configKey: "alpha config",
    });
    const decisions: RowDecision[] = [{ rowId: "row-1", action: "apply", createItem: { unit: "pc" } }];
    const result = await verifyApplyLimbs(
      fakeTx({ items: [variantItem], records: [variantRecord], rows: [stagedRow] }) as never,
      batch() as never,
      decisions,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.limb).toBe("iii");
  });

  it("CONFLICT: an in-batch winner on a folded code is checked against its OWN model's Item, not the sibling sharing the part code", async () => {
    const code = "FOLDCODE-1";
    const mpn = "FOLDCODE1";
    const oneItem = item({
      id: "item-one",
      name: "Folded Widget — Model One · Standard",
      sku: "FOLDCODE1-MODEL-ONE-STANDARD",
      createdAt: T0,
    });
    const twoItem = item({
      id: "item-two",
      name: "Folded Widget — Model Two · Standard",
      sku: "FOLDCODE1-MODEL-TWO-STANDARD",
      createdAt: T1,
    });
    const oneRecord = record({
      id: "rec-one",
      itemId: "item-one",
      normalizedMpn: mpn,
      distributorPartCode: code,
      model: "Model One",
      item: { brand: BRAND, name: "Folded Widget — Model One · Standard" },
    });
    const twoRecord = record({
      id: "rec-two",
      itemId: "item-two",
      normalizedMpn: mpn,
      distributorPartCode: code,
      model: "Model Two",
      item: { brand: BRAND, name: "Folded Widget — Model Two · Standard" },
    });
    const winnerRow = row({
      classification: "CONFLICT",
      name: "Folded Widget",
      distributorPartCode: code,
      normalizedMpn: mpn,
      model: "Model Two",
    });
    const decisions: RowDecision[] = [{ rowId: "row-1", action: "apply", createItem: { unit: "pc" } }];
    const result = await verifyApplyLimbs(
      fakeTx({ items: [oneItem, twoItem], records: [oneRecord, twoRecord], rows: [winnerRow] }) as never,
      batch({ foldedCodeKeys: [`${SUPPLIER}|${BRAND}|${mpn}`] }) as never,
      decisions,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.limb).toBe("iii");
  });

  it("control: a bare-code CANDIDATE on truly recordless ground still passes limb (iii)", async () => {
    const stagedRow = row({
      distributorPartCode: "BARECODE-1",
      normalizedMpn: "BARECODE1",
      name: "Bare Widget",
    });
    const decisions: RowDecision[] = [{ rowId: "row-1", action: "apply", createItem: { unit: "pc" } }];
    const result = await verifyApplyLimbs(
      fakeTx({ items: [], records: [], rows: [stagedRow] }) as never,
      batch() as never,
      decisions,
    );
    expect(result).toEqual({ ok: true });
  });
});
