// Pricelist plan S3 (build item B3) — apply / rollback / guards.
//
// B3 is the write half of the importer (phase map S3; plan §7A.2 B3):
// a person reviews a STAGED batch's rows (decisions), then apply writes
// cost records, creates confirmed Items, and runs the G-2 catalogue
// attach — one transaction per batch (§3.1.1(b)) — and rollback reverses
// it as a data-preserving status act. This suite pins the B3 acceptance
// tests AT-A1…AT-A6 plus the guards around them:
//   AT-A1 apply is atomic (fault injection mid-apply leaves nothing)
//   AT-A2 rollback restores prior records, retires created ones,
//         re-activates removed ones, flags affected Items
//   AT-A3 older-over-newer refused
//   AT-A4 same-hash refused (at apply: an applied batch cannot re-apply)
//   AT-A5 dates-only rows are not affected
//   AT-A6 only affected published Items demote, in the same transaction
// and the G-2 fences from the typed-product plan §11 (attach only on a
// fresh catalogue record, only the three price fields, never
// Item.defaultUnitPrice, INDICATIVE unless a person sets FIRM on a
// designated committed list; the ingestionPriceNote marker otherwise;
// record-less Items get no record).

import { afterAll, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));

import { db } from "@/lib/db";
import { pricelistImportStaging } from "@/lib/pricelist/import/stage";
import { committedSourceDesignations } from "@/lib/pricelist/designations";
import { pricelistLineage } from "@/lib/pricelist/lineage";
import {
  pricelistApply,
  type ApplyDecisions,
  type RowDecision,
} from "@/lib/pricelist/apply";
import { PricelistRuleError } from "@/lib/pricelist/errors";
import { makeUser, tag } from "./fixtures";

const hasDb = env.hasDb;
const TODAY = new Date("2027-01-10T00:00:00Z");
const HEADER = "Part Number,Description,DP,Quote Date,Valid Until,Stock\n";

async function makeItem(overrides: Record<string, unknown> = {}) {
  const t = tag();
  return db.item.create({
    data: {
      name: `B3 Widget ${t}`,
      brand: "Canon",
      model: `W-${t}`,
      category: "Tools",
      sku: `B3-${t}`,
      unit: "pc",
      kind: "GOODS",
      active: true,
      ...overrides,
    },
  });
}

async function stageCsv(
  actor: Awaited<ReturnType<typeof makeUser>>,
  text: string,
  overrides: Record<string, unknown> = {},
) {
  return pricelistImportStaging.stage(
    {
      supplierCode: `CANON-${tag()}`,
      vendorBrand: "Canon",
      listDate: new Date("2027-01-05T00:00:00Z"),
      validUntil: new Date("2027-01-31T00:00:00Z"),
      sourceFileName: "canon-jan.csv",
      bytes: new TextEncoder().encode(`${text}RUN-${tag()},,,,\n`),
      today: TODAY,
      ...overrides,
    },
    actor,
  );
}

type StagedRow = Awaited<ReturnType<typeof rowsOf>>[number];
async function rowsOf(batchId: string) {
  return db.pricelistImportRow.findMany({
    where: { batchId },
    orderBy: [{ rowNumber: "asc" }, { createdAt: "asc" }],
  });
}

/** Default person decisions: apply everything actionable the obvious
 * way; tests override per row id where the case is about the choice. */
function defaultDecisions(rows: StagedRow[], overrides: Record<string, Partial<RowDecision>> = {}): ApplyDecisions {
  const out: RowDecision[] = [];
  for (const row of rows) {
    const base: RowDecision = { rowId: row.id, action: "apply" };
    switch (row.classification) {
      case "REJECTED":
        base.action = "skip";
        break;
      case "MATCHED_UNCHANGED":
        base.action = "skip";
        break;
      case "CANDIDATE":
      case "NEAR_MATCH":
        base.createItem = { unit: "pc" };
        break;
      case "SUGGESTED_MATCH": {
        const s = (row.suggestions as { itemId: string }[] | null)?.[0];
        if (s) base.attachToItemId = s.itemId;
        break;
      }
      default:
        break;
    }
    out.push({ ...base, ...(overrides[row.id] ?? {}) });
  }
  return { rows: out };
}

async function reviewAndApply(
  actor: Awaited<ReturnType<typeof makeUser>>,
  batchId: string,
  decisions: ApplyDecisions,
) {
  await pricelistApply.reviewBatch(batchId, decisions, actor);
  return pricelistApply.applyBatch(batchId, decisions, actor, { today: TODAY });
}

async function batchOf(id: string) {
  return db.pricelistImportBatch.findUniqueOrThrow({ where: { id } });
}

async function notesFor(itemId: string) {
  const rows = await db.auditLog.findMany({ where: { entityType: "Item", entityId: itemId } });
  return rows
    .map((r) => (r.after as { ingestionPriceNote?: Record<string, unknown> } | null)?.ingestionPriceNote)
    .filter((n): n is Record<string, unknown> => !!n);
}

describe.skipIf(!hasDb)("pricelist B3 — review gates apply: admin-only, digest-bound, one reviewed per list", () => {
  it("refuses a non-admin reviewer and a non-admin applier", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const report = await stageCsv(admin, HEADER + "G-1,Gate Product,1000,2027-01-05,2027-01-31,\n");
    const rows = await rowsOf(report.batchId!);
    const decisions = defaultDecisions(rows);
    await expect(pricelistApply.reviewBatch(report.batchId!, decisions, staff)).rejects.toBeInstanceOf(
      PricelistRuleError,
    );
    await pricelistApply.reviewBatch(report.batchId!, decisions, admin);
    await expect(pricelistApply.applyBatch(report.batchId!, decisions, staff, { today: TODAY })).rejects.toBeInstanceOf(
      PricelistRuleError,
    );
  });

  it("refuses apply before review, and apply with decisions that differ from the reviewed set", async () => {
    const admin = await makeUser("costs");
    const report = await stageCsv(admin, HEADER + "G-2,Digest Product,1000,2027-01-05,2027-01-31,\n");
    const rows = await rowsOf(report.batchId!);
    const decisions = defaultDecisions(rows);
    await expect(pricelistApply.applyBatch(report.batchId!, decisions, admin, { today: TODAY })).rejects.toBeInstanceOf(
      PricelistRuleError,
    );
    await pricelistApply.reviewBatch(report.batchId!, decisions, admin);
    const tampered: ApplyDecisions = {
      rows: decisions.rows.map((d) => ({ ...d, action: d.action === "apply" ? "skip" : "apply" })),
    };
    await expect(pricelistApply.applyBatch(report.batchId!, tampered, admin, { today: TODAY })).rejects.toBeInstanceOf(
      PricelistRuleError,
    );
    // The reviewed set itself still applies cleanly.
    const applied = await pricelistApply.applyBatch(report.batchId!, decisions, admin, { today: TODAY });
    expect(applied.status).toBe("APPLIED");
  });

  it("refuses a second REVIEWED batch for the same supplier + brand (§3.1.1(c))", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `CANON-${tag()}`;
    const one = await stageCsv(admin, HEADER + "G-3,First List,1000,2027-01-05,2027-01-31,\n", { supplierCode });
    const two = await stageCsv(admin, HEADER + "G-4,Second List,1100,2027-01-05,2027-01-31,\n", { supplierCode });
    await pricelistApply.reviewBatch(one.batchId!, defaultDecisions(await rowsOf(one.batchId!)), admin);
    await expect(
      pricelistApply.reviewBatch(two.batchId!, defaultDecisions(await rowsOf(two.batchId!)), admin),
    ).rejects.toBeInstanceOf(PricelistRuleError);
  });

  it("refuses an incomplete decision set at review — every actionable row must be decided", async () => {
    const admin = await makeUser("costs");
    const report = await stageCsv(
      admin,
      HEADER + "G-5,Decided,1000,2027-01-05,2027-01-31,\n" + "G-6,Undecided,1200,2027-01-05,2027-01-31,\n",
    );
    const rows = await rowsOf(report.batchId!);
    const partial: ApplyDecisions = { rows: [{ rowId: rows[0]!.id, action: "apply", createItem: { unit: "pc" } }] };
    await expect(pricelistApply.reviewBatch(report.batchId!, partial, admin)).rejects.toBeInstanceOf(
      PricelistRuleError,
    );
  });
});

describe.skipIf(!hasDb)("pricelist B3 — apply writes cost records and creates confirmed Items", () => {
  it("applies a matched change: new record ACTIVE, previous SUPERSEDED, batch stamped", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem({ sku: "A-100" });
    const supplierCode = `CANON-${tag()}`;
    const first = await stageCsv(admin, HEADER + "A-100,Widget A,1000,2027-01-05,2027-01-31,\n", { supplierCode });
    await reviewAndApply(admin, first.batchId!, defaultDecisions(await rowsOf(first.batchId!)));
    const rec1 = await db.itemCostRecord.findFirstOrThrow({ where: { batchId: first.batchId! } });
    expect(rec1.status).toBe("ACTIVE");
    expect(rec1.dp.toFixed(2)).toBe("1000.00");

    const second = await stageCsv(admin, HEADER + "A-100,Widget A,1250,2027-01-05,2027-01-31,\n", { supplierCode });
    const rows2 = await rowsOf(second.batchId!);
    expect(rows2[0]!.classification).toBe("MATCHED_CHANGED");
    const applied = await reviewAndApply(admin, second.batchId!, defaultDecisions(rows2));
    expect(applied.recordsCreated).toBe(1);
    expect(applied.recordsSuperseded).toBe(1);

    const after1 = await db.itemCostRecord.findUniqueOrThrow({ where: { id: rec1.id } });
    expect(after1.status).toBe("SUPERSEDED");
    const rec2 = await db.itemCostRecord.findFirstOrThrow({ where: { batchId: second.batchId! } });
    expect(rec2.status).toBe("ACTIVE");
    expect(rec2.dp.toFixed(2)).toBe("1250.00");
    expect(rec2.itemId).toBe(item.id);

    const batch = await batchOf(second.batchId!);
    expect(batch.status).toBe("APPLIED");
    expect(batch.appliedById).toBe(admin.id);
    expect(batch.appliedAt).toBeTruthy();
  });

  it("creates a confirmed candidate Item: no defaultUnitPrice, no catalogue record, a G-2 note instead", async () => {
    const admin = await makeUser("costs");
    const report = await stageCsv(admin, HEADER + "C-900,Candidate Product,1600,2027-01-05,2027-01-31,\n");
    const rows = await rowsOf(report.batchId!);
    expect(rows[0]!.classification).toBe("CANDIDATE");
    const itemsBefore = await db.item.count();
    const applied = await reviewAndApply(admin, report.batchId!, defaultDecisions(rows));
    expect(applied.itemsCreated).toBe(1);
    expect(await db.item.count()).toBe(itemsBefore + 1);

    const created = await db.item.findFirstOrThrow({ where: { sku: "C-900" } });
    expect(created.name).toBe("Candidate Product");
    expect(created.defaultUnitPrice).toBeNull();
    expect(created.active).toBe(true);
    // The ingestion never creates a catalogue record (G-2).
    expect(await db.storeCatalogueItem.findUnique({ where: { itemId: created.id } })).toBeNull();
    // The price data is carried by the ingestionPriceNote marker (§11 G-2):
    // figure = the §4.1 formula price of DP 1600 → ₱2,060, INDICATIVE.
    const notes = await notesFor(created.id);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.figure).toBe("2060.00");
    expect(notes[0]!.priceState).toBe("INDICATIVE");
    expect(notes[0]!.batchId).toBe(report.batchId);
    const rec = await db.itemCostRecord.findFirstOrThrow({ where: { batchId: report.batchId! } });
    expect(rec.itemId).toBe(created.id);
    expect(rec.status).toBe("ACTIVE");
  });

  it("flags a created Item that near-matches an existing one (G-3 marker, batch as source)", async () => {
    const admin = await makeUser("costs");
    const existing = await makeItem({ name: "Canon Toner 071", sku: "OTHER-1" });
    const report = await stageCsv(admin, HEADER + "NEW-072,Canon Toner 072,900,2027-01-05,2027-01-31,\n");
    const rows = await rowsOf(report.batchId!);
    expect(rows[0]!.classification).toBe("NEAR_MATCH");
    await reviewAndApply(admin, report.batchId!, defaultDecisions(rows));
    const created = await db.item.findFirstOrThrow({ where: { sku: "NEW-072" } });
    const createAudit = await db.auditLog.findFirstOrThrow({
      where: { entityType: "Item", entityId: created.id, action: "create" },
    });
    const after = createAudit.after as {
      possibleDuplicateOf?: { id: string }[];
      possibleDuplicateSource?: { ingestionBatchId?: string };
    };
    expect(after.possibleDuplicateOf?.map((m) => m.id)).toContain(existing.id);
    expect(after.possibleDuplicateSource?.ingestionBatchId).toBe(report.batchId);
  });

  it("G-2 pre-create check: a candidate that now exactly matches an ACTIVE Item attaches instead of duplicating", async () => {
    const admin = await makeUser("costs");
    const report = await stageCsv(admin, HEADER + "EX-1,Exact Match Product,1000,2027-01-05,2027-01-31,\n");
    const rows = await rowsOf(report.batchId!);
    expect(rows[0]!.classification).toBe("CANDIDATE");
    // The Item appears AFTER staging (the §1 key: name + kind + unit).
    const existing = await makeItem({ name: "Exact Match Product", sku: "OTHER-EX" });
    const itemsBefore = await db.item.count();
    await reviewAndApply(admin, report.batchId!, defaultDecisions(rows));
    expect(await db.item.count()).toBe(itemsBefore);
    const rec = await db.itemCostRecord.findFirstOrThrow({ where: { batchId: report.batchId! } });
    expect(rec.itemId).toBe(existing.id);
  });

  it("applies a person-confirmed suggestion: the record lands on the suggested Item, kind/unit visible at staging", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem({ name: "Canon Toner 070", sku: "OTHER-70", unit: "box" });
    const report = await stageCsv(admin, HEADER + "NEW-070,Canon Toner 070,1600,2027-01-05,2027-01-31,\n");
    const rows = await rowsOf(report.batchId!);
    expect(rows[0]!.classification).toBe("SUGGESTED_MATCH");
    // The carried B3 duty: the suggestion carries the Item's kind + unit
    // for the confirming person (staging suggestions are the surface).
    const suggestions = rows[0]!.suggestions as { itemId: string; kind: string; unit: string }[];
    expect(suggestions[0]).toMatchObject({ itemId: item.id, kind: "GOODS", unit: "box" });
    await reviewAndApply(admin, report.batchId!, defaultDecisions(rows));
    const rec = await db.itemCostRecord.findFirstOrThrow({ where: { batchId: report.batchId! } });
    expect(rec.itemId).toBe(item.id);
  });

  it("refuses a suggestion decision that names an Item staging never suggested", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem({ name: "Canon Toner 080", sku: "OTHER-80" });
    const stranger = await makeItem({ name: "Unrelated Product", sku: "OTHER-81" });
    const report = await stageCsv(admin, HEADER + "NEW-080,Canon Toner 080,1600,2027-01-05,2027-01-31,\n");
    const rows = await rowsOf(report.batchId!);
    const decisions = defaultDecisions(rows, { [rows[0]!.id]: { attachToItemId: stranger.id } });
    expect(item.id).not.toBe(stranger.id);
    await expect(pricelistApply.reviewBatch(report.batchId!, decisions, admin)).rejects.toBeInstanceOf(
      PricelistRuleError,
    );
  });

  it("writes the cost record for an inactive matched Item but never touches its catalogue side (G-2 active-only)", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem({ sku: "IN-1", active: false });
    await db.storeCatalogueItem.create({ data: { itemId: item.id, shelf: "PRODUCTS" } });
    const report = await stageCsv(admin, HEADER + "IN-1,Inactive Widget,1000,2027-01-05,2027-01-31,\n");
    const rows = await rowsOf(report.batchId!);
    expect(rows[0]!.matchedItemActive).toBe(false);
    await reviewAndApply(admin, report.batchId!, defaultDecisions(rows));
    const rec = await db.itemCostRecord.findFirstOrThrow({ where: { batchId: report.batchId! } });
    expect(rec.itemId).toBe(item.id);
    const record = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: item.id } });
    expect(record.sellingPrice).toBeNull();
    expect(record.specSource).toBeNull();
    expect(record.priceState).toBe("ON_QUOTATION");
    expect(await notesFor(item.id)).toHaveLength(0);
  });

  it("an unpriced (check_price) matched row supersedes the old record and creates none", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem({ sku: "U-1" });
    const supplierCode = `CANON-${tag()}`;
    const first = await stageCsv(admin, HEADER + "U-1,Unpriced Widget,1000,2027-01-05,2027-01-31,\n", { supplierCode });
    await reviewAndApply(admin, first.batchId!, defaultDecisions(await rowsOf(first.batchId!)));
    const rec1 = await db.itemCostRecord.findFirstOrThrow({ where: { batchId: first.batchId! } });

    const second = await stageCsv(admin, HEADER + "U-1,Unpriced Widget,Check Price,2027-01-05,2027-01-31,\n", {
      supplierCode,
    });
    const rows2 = await rowsOf(second.batchId!);
    expect(rows2[0]!.unpriced).toBe(true);
    const applied = await reviewAndApply(admin, second.batchId!, defaultDecisions(rows2));
    expect(applied.recordsCreated).toBe(0);
    expect(applied.recordsSuperseded).toBe(1);
    expect((await db.itemCostRecord.findUniqueOrThrow({ where: { id: rec1.id } })).status).toBe("SUPERSEDED");
    expect(item.id).toBeTruthy();
  });
});


describe.skipIf(!hasDb)("pricelist B3 — the G-2 catalogue attach and the firmness pin", () => {
  it("attaches onto a FRESH record only: formula price, INDICATIVE, source named; defaultUnitPrice untouched", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem({ sku: "F-1", defaultUnitPrice: "999.00" });
    const record = await db.storeCatalogueItem.create({ data: { itemId: item.id, shelf: "PRODUCTS" } });
    expect(record.sellingPrice).toBeNull();
    expect(record.priceState).toBe("ON_QUOTATION");
    expect(record.specSource).toBeNull();

    const report = await stageCsv(admin, HEADER + "F-1,Fresh Widget,1600,2027-01-05,2027-01-31,\n");
    await reviewAndApply(admin, report.batchId!, defaultDecisions(await rowsOf(report.batchId!)));

    const after = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: item.id } });
    expect(after.sellingPrice?.toFixed(2)).toBe("2060.00");
    expect(after.priceState).toBe("INDICATIVE");
    expect(after.specSource).toContain(report.batchId);
    const itemAfter = await db.item.findUniqueOrThrow({ where: { id: item.id } });
    expect(itemAfter.defaultUnitPrice?.toFixed(2)).toBe("999.00");
    expect(await notesFor(item.id)).toHaveLength(0);
  });

  it("never overwrites a priced record: the data lands as an ingestionPriceNote instead", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem({ sku: "F-2" });
    await db.storeCatalogueItem.create({
      data: {
        itemId: item.id,
        shelf: "PRODUCTS",
        sellingPrice: "3000.00",
        priceState: "INDICATIVE",
        specSource: "MANUAL-CODE",
      },
    });
    const report = await stageCsv(admin, HEADER + "F-2,Priced Widget,1600,2027-01-05,2027-01-31,\n");
    await reviewAndApply(admin, report.batchId!, defaultDecisions(await rowsOf(report.batchId!)));

    const after = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: item.id } });
    expect(after.sellingPrice?.toFixed(2)).toBe("3000.00");
    expect(after.priceState).toBe("INDICATIVE");
    expect(after.specSource).toBe("MANUAL-CODE");
    const notes = await notesFor(item.id);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.figure).toBe("2060.00");
    expect(notes[0]!.batchId).toBe(report.batchId);
  });

  it("FIRM only by a person's explicit decision, on a designated list, by an Approver (§3.3)", async () => {
    // Note: in this codebase's permission model the ADMIN role carries
    // `approve`, so the §3.3 approver gate is can(actor, "approve") —
    // every admin satisfies it; the binding constraints are the
    // designation and the explicit per-row firm decision, pinned here.
    const admin = await makeUser("costs"); // admin + approver
    const firmItem = await makeItem({ sku: "F-3" });
    await db.storeCatalogueItem.create({ data: { itemId: firmItem.id, shelf: "PRODUCTS" } });
    const plainItem = await makeItem({ sku: "F-4" });
    await db.storeCatalogueItem.create({ data: { itemId: plainItem.id, shelf: "PRODUCTS" } });

    const report = await stageCsv(
      admin,
      HEADER + "F-3,Firm Widget,1600,2027-01-05,2027-01-31,\n" + "F-4,Plain Widget,1600,2027-01-05,2027-01-31,\n",
    );
    const rows = await rowsOf(report.batchId!);
    const firmRow = rows.find((r) => r.normalizedMpn === "F3")!;
    const decisions = defaultDecisions(rows, { [firmRow.id]: { firm: true } });
    await pricelistApply.reviewBatch(report.batchId!, decisions, admin);

    // No designation yet: the FIRM decision cannot land.
    await expect(pricelistApply.applyBatch(report.batchId!, decisions, admin, { today: TODAY })).rejects.toBeInstanceOf(
      PricelistRuleError,
    );
    // Jerwin designates the list (recorded by an admin on his word, §3.3).
    await committedSourceDesignations.designate(
      { batchId: report.batchId!, evidenceRef: "main chat 2026-12-13 (test)", scope: "all rows" },
      admin,
    );
    // The Approver applies: F-3 lands FIRM; F-4 (no firm decision) stays
    // INDICATIVE even though the list is designated — never automatic.
    await pricelistApply.applyBatch(report.batchId!, decisions, admin, { today: TODAY });
    const firmAfter = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: firmItem.id } });
    expect(firmAfter.priceState).toBe("FIRM");
    expect(firmAfter.sellingPrice?.toFixed(2)).toBe("2060.00");
    const plainAfter = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: plainItem.id } });
    expect(plainAfter.priceState).toBe("INDICATIVE");
  });
});

describe.skipIf(!hasDb)("pricelist B3 — AT-A5 dates-only fast path and AT-A6 same-transaction demotion", () => {
  it("AT-A5: a dates-only row updates dates in place — the Item is NOT affected, the listing untouched", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem({ sku: "D-1" });
    // The record starts UNPUBLISHED: the first apply flags the Item
    // (record-added is affected) but cannot demote an unpublished one.
    await db.storeCatalogueItem.create({
      data: {
        itemId: item.id,
        shelf: "PRODUCTS",
        sellingPrice: "2060.00",
        priceState: "INDICATIVE",
        specSource: "MANUAL-CODE",
      },
    });
    const supplierCode = `CANON-${tag()}`;
    const first = await stageCsv(admin, HEADER + "D-1,Dates Widget,1600,2027-01-05,2027-01-31,\n", { supplierCode });
    await reviewAndApply(admin, first.batchId!, defaultDecisions(await rowsOf(first.batchId!)));
    const rec1 = await db.itemCostRecord.findFirstOrThrow({ where: { batchId: first.batchId! } });
    // The person reviews and restores (§3.1.2): flag cleared, price
    // confirmed, published. The dates-only apply must not touch any of it.
    await db.storeCatalogueItem.update({
      where: { itemId: item.id },
      data: {
        reviewFlag: false,
        reviewFlaggedAt: null,
        reviewFlagBatchId: null,
        publishedAt: new Date("2027-01-07T00:00:00Z"),
      },
    });

    const second = await stageCsv(admin, HEADER + "D-1,Dates Widget,1600,2027-01-06,2027-02-15,\n", { supplierCode });
    const rows2 = await rowsOf(second.batchId!);
    expect(rows2[0]!.classification).toBe("DATES_ONLY");
    const applied = await reviewAndApply(admin, second.batchId!, defaultDecisions(rows2));
    expect(applied.affectedItemIds).not.toContain(item.id);

    const recAfter = await db.itemCostRecord.findUniqueOrThrow({ where: { id: rec1.id } });
    expect(recAfter.status).toBe("ACTIVE");
    expect(recAfter.quoteDate?.toISOString().slice(0, 10)).toBe("2027-01-06");
    expect(recAfter.validUntil?.toISOString().slice(0, 10)).toBe("2027-02-15");
    const record = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: item.id } });
    expect(record.reviewFlag).toBe(false);
    expect(record.priceState).toBe("INDICATIVE");
    expect(record.sellingPrice?.toFixed(2)).toBe("2060.00");
  });

  it("AT-A6: only affected published Items demote — same transaction, flag set, feed change stamped", async () => {
    const admin = await makeUser("costs");
    const hit = await makeItem({ sku: "D-2" });
    const spared = await makeItem({ sku: "D-3" });
    for (const [item, price] of [
      [hit, "5000.00"],
      [spared, "9000.00"],
    ] as const) {
      await db.storeCatalogueItem.create({
        data: {
          itemId: item.id,
          shelf: "PRODUCTS",
          sellingPrice: price,
          priceState: "INDICATIVE",
          specSource: "MANUAL-CODE",
          publishedAt: new Date("2027-01-06T00:00:00Z"),
        },
      });
    }
    // The spared Item's cost record comes from a DIFFERENT list, so the
    // test lineage never touches it — it is the unaffected control. Its
    // own first apply flagged + demoted it (the plan's event demotion),
    // and the person's review-and-restore put the listing back — the
    // state a settled published Item is in when a new list lands.
    const otherList = await stageCsv(admin, HEADER + "D-3,Spared Widget,7000,2027-01-05,2027-01-31,\n");
    await reviewAndApply(admin, otherList.batchId!, defaultDecisions(await rowsOf(otherList.batchId!)));
    await db.storeCatalogueItem.update({
      where: { itemId: spared.id },
      data: {
        reviewFlag: false,
        reviewFlaggedAt: null,
        reviewFlagBatchId: null,
        sellingPrice: "9000.00",
        priceState: "INDICATIVE",
        specSource: "MANUAL-CODE",
      },
    });

    const supplierCode = `CANON-${tag()}`;
    const first = await stageCsv(admin, HEADER + "D-2,Hit Widget,4000,2027-01-05,2027-01-31,\n", { supplierCode });
    await reviewAndApply(admin, first.batchId!, defaultDecisions(await rowsOf(first.batchId!)));
    // Batch 1 already flagged + demoted the hit Item (its first record
    // is an affected change). The person reviews and restores it, so
    // batch 2's demotion is observable on its own.
    await db.storeCatalogueItem.update({
      where: { itemId: hit.id },
      data: {
        reviewFlag: false,
        reviewFlaggedAt: null,
        reviewFlagBatchId: null,
        sellingPrice: "5000.00",
        priceState: "INDICATIVE",
        specSource: "MANUAL-CODE",
      },
    });

    const second = await stageCsv(admin, HEADER + "D-2,Hit Widget,4500,2027-01-05,2027-01-31,\n", { supplierCode });
    const applied = await reviewAndApply(admin, second.batchId!, defaultDecisions(await rowsOf(second.batchId!)));
    expect(applied.affectedItemIds).toContain(hit.id);
    expect(applied.demotedItemIds).toContain(hit.id);
    expect(applied.demotedItemIds).not.toContain(spared.id);

    const hitRecord = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: hit.id } });
    expect(hitRecord.reviewFlag).toBe(true);
    expect(hitRecord.reviewFlagBatchId).toBe(second.batchId);
    expect(hitRecord.priceState).toBe("ON_QUOTATION");
    expect(hitRecord.sellingPrice).toBeNull();
    // The demotion reached the sync feed's change history.
    const changes = await db.storeCatalogueChange.findMany({ where: { catalogueItemId: hitRecord.id } });
    expect(changes.length).toBeGreaterThanOrEqual(1);

    const sparedRecord = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: spared.id } });
    expect(sparedRecord.reviewFlag).toBe(false);
    expect(sparedRecord.priceState).toBe("INDICATIVE");
    expect(sparedRecord.sellingPrice?.toFixed(2)).toBe("9000.00");
  });
});

describe.skipIf(!hasDb)("pricelist B3 — AT-A1 atomicity, AT-A3 ordering, AT-A4 same-hash at apply", () => {
  it("AT-A1: a fault mid-apply leaves nothing — no records, no Items, no status change", async () => {
    const admin = await makeUser("costs");
    const report = await stageCsv(
      admin,
      HEADER +
        "X-1,Fault One,1000,2027-01-05,2027-01-31,\n" +
        "X-2,Fault Two,1100,2027-01-05,2027-01-31,\n" +
        "X-3,Fault Three,1200,2027-01-05,2027-01-31,\n",
    );
    const rows = await rowsOf(report.batchId!);
    const decisions = defaultDecisions(rows);
    await pricelistApply.reviewBatch(report.batchId!, decisions, admin);
    const itemsBefore = await db.item.count();
    await expect(
      pricelistApply.applyBatch(report.batchId!, decisions, admin, { today: TODAY, failAfterEffects: 1 }),
    ).rejects.toThrow();
    expect((await batchOf(report.batchId!)).status).toBe("REVIEWED");
    expect(await db.itemCostRecord.count({ where: { batchId: report.batchId! } })).toBe(0);
    expect(await db.item.count()).toBe(itemsBefore);
    const journal = (await batchOf(report.batchId!)).applyJournal as { apply?: unknown } | null;
    expect(journal?.apply).toBeUndefined();
  });

  it("AT-A4: an applied batch cannot be applied again", async () => {
    const admin = await makeUser("costs");
    const report = await stageCsv(admin, HEADER + "X-9,Once Only,1000,2027-01-05,2027-01-31,\n");
    const decisions = defaultDecisions(await rowsOf(report.batchId!));
    await reviewAndApply(admin, report.batchId!, decisions);
    await expect(pricelistApply.applyBatch(report.batchId!, decisions, admin, { today: TODAY })).rejects.toBeInstanceOf(
      PricelistRuleError,
    );
  });

  it("AT-A3: an older list is refused over a newer applied one — until the newer is rolled back", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem({ sku: "O-1" });
    const supplierCode = `CANON-${tag()}`;
    const newer = await stageCsv(admin, HEADER + "O-1,Order Widget,1500,2027-01-05,2027-01-31,\n", {
      supplierCode,
      listDate: new Date("2027-01-05T00:00:00Z"),
    });
    await reviewAndApply(admin, newer.batchId!, defaultDecisions(await rowsOf(newer.batchId!)));

    const older = await stageCsv(admin, HEADER + "O-1,Order Widget,1400,2026-12-05,2026-12-31,\n", {
      supplierCode,
      listDate: new Date("2026-12-05T00:00:00Z"),
      validUntil: new Date("2026-12-31T00:00:00Z"),
    });
    const olderDecisions = defaultDecisions(await rowsOf(older.batchId!));
    await pricelistApply.reviewBatch(older.batchId!, olderDecisions, admin);
    await expect(pricelistApply.applyBatch(older.batchId!, olderDecisions, admin, { today: TODAY })).rejects.toBeInstanceOf(
      PricelistRuleError,
    );
    await pricelistApply.rollbackBatch(newer.batchId!, admin);
    // Hash-guard amendment: the rollback stranded the older batch's
    // classification (its snapshot predecessor no longer stands), so
    // the marking returned it to STAGED as classification-stale — it
    // re-classifies and is re-reviewed before it can apply. The
    // ordering point of AT-A3 stands: with the newer list gone, the
    // older list applies.
    const staleOlder = await batchOf(older.batchId!);
    expect(staleOlder.status).toBe("STAGED");
    expect(staleOlder.classificationStale).toBe(true);
    await pricelistLineage.reclassify(older.batchId!, admin);
    const freshDecisions = defaultDecisions(await rowsOf(older.batchId!));
    await pricelistApply.reviewBatch(older.batchId!, freshDecisions, admin);
    const applied = await pricelistApply.applyBatch(older.batchId!, freshDecisions, admin, { today: TODAY });
    expect(applied.status).toBe("APPLIED");
    expect(item.id).toBeTruthy();
  });
});

describe.skipIf(!hasDb)("pricelist B3 — AT-A2 rollback restores the world the batch changed", () => {
  it("restores superseded, retires created, re-activates removed, keeps person-created Items", async () => {
    const admin = await makeUser("costs");
    const x = await makeItem({ sku: "R-1" });
    const y = await makeItem({ sku: "R-2" });
    const supplierCode = `CANON-${tag()}`;
    const first = await stageCsv(
      admin,
      HEADER + "R-1,Restore X,1000,2027-01-05,2027-01-31,\n" + "R-2,Restore Y,500,2027-01-05,2027-01-31,\n",
      { supplierCode },
    );
    await reviewAndApply(admin, first.batchId!, defaultDecisions(await rowsOf(first.batchId!)));
    const recX1 = await db.itemCostRecord.findFirstOrThrow({ where: { batchId: first.batchId!, itemId: x.id } });
    const recY1 = await db.itemCostRecord.findFirstOrThrow({ where: { batchId: first.batchId!, itemId: y.id } });

    const second = await stageCsv(
      admin,
      HEADER + "R-1,Restore X,1200,2027-01-05,2027-01-31,\n" + "R-3,Restore Z,700,2027-01-05,2027-01-31,\n",
      { supplierCode },
    );
    const rows2 = await rowsOf(second.batchId!);
    expect(rows2.map((r) => r.classification)).toContain("REMOVED");
    await reviewAndApply(admin, second.batchId!, defaultDecisions(rows2));
    const zed = await db.item.findFirstOrThrow({ where: { sku: "R-3" } });
    const recX2 = await db.itemCostRecord.findFirstOrThrow({ where: { batchId: second.batchId!, itemId: x.id } });
    const recZ = await db.itemCostRecord.findFirstOrThrow({ where: { batchId: second.batchId!, itemId: zed.id } });
    expect((await db.itemCostRecord.findUniqueOrThrow({ where: { id: recX1.id } })).status).toBe("SUPERSEDED");
    expect((await db.itemCostRecord.findUniqueOrThrow({ where: { id: recY1.id } })).status).toBe("RETIRED");

    const rolled = await pricelistApply.rollbackBatch(second.batchId!, admin);
    expect(rolled.status).toBe("ROLLED_BACK");
    expect((await db.itemCostRecord.findUniqueOrThrow({ where: { id: recX2.id } })).status).toBe("RETIRED");
    expect((await db.itemCostRecord.findUniqueOrThrow({ where: { id: recZ.id } })).status).toBe("RETIRED");
    expect((await db.itemCostRecord.findUniqueOrThrow({ where: { id: recX1.id } })).status).toBe("ACTIVE");
    expect((await db.itemCostRecord.findUniqueOrThrow({ where: { id: recX1.id } })).dp.toFixed(2)).toBe("1000.00");
    expect((await db.itemCostRecord.findUniqueOrThrow({ where: { id: recY1.id } })).status).toBe("ACTIVE");
    // The person-created Item is NOT deleted by rollback (§3.1.1(b)).
    expect(await db.item.findUnique({ where: { id: zed.id } })).toBeTruthy();
    const batch = await batchOf(second.batchId!);
    expect(batch.status).toBe("ROLLED_BACK");
    expect(batch.rolledBackById).toBe(admin.id);
    expect(batch.rolledBackAt).toBeTruthy();
  });

  it("reverses a fresh-record attach back to fresh, and flags the Item again", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem({ sku: "R-9" });
    await db.storeCatalogueItem.create({ data: { itemId: item.id, shelf: "PRODUCTS" } });
    const report = await stageCsv(admin, HEADER + "R-9,Attach Widget,1600,2027-01-05,2027-01-31,\n");
    await reviewAndApply(admin, report.batchId!, defaultDecisions(await rowsOf(report.batchId!)));
    const attached = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: item.id } });
    expect(attached.sellingPrice?.toFixed(2)).toBe("2060.00");

    await pricelistApply.rollbackBatch(report.batchId!, admin);
    const after = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: item.id } });
    expect(after.sellingPrice).toBeNull();
    expect(after.priceState).toBe("ON_QUOTATION");
    expect(after.specSource).toBeNull();
    // The rollback changed the Item's governing set, so it is flagged
    // for review like any rollback-affected Item (§3.1.1(b)).
    expect(after.reviewFlag).toBe(true);
    expect(after.reviewFlagBatchId).toBe(report.batchId);
  });

  it("refuses to roll back an older batch while a newer one stands applied (LIFO)", async () => {
    const admin = await makeUser("costs");
    await makeItem({ sku: "R-7" });
    const supplierCode = `CANON-${tag()}`;
    const first = await stageCsv(admin, HEADER + "R-7,Lifo Widget,1000,2027-01-05,2027-01-31,\n", { supplierCode });
    await reviewAndApply(admin, first.batchId!, defaultDecisions(await rowsOf(first.batchId!)));
    const second = await stageCsv(admin, HEADER + "R-7,Lifo Widget,1100,2027-01-05,2027-01-31,\n", { supplierCode });
    await reviewAndApply(admin, second.batchId!, defaultDecisions(await rowsOf(second.batchId!)));
    await expect(pricelistApply.rollbackBatch(first.batchId!, admin)).rejects.toBeInstanceOf(PricelistRuleError);
    await pricelistApply.rollbackBatch(second.batchId!, admin);
    const rolled = await pricelistApply.rollbackBatch(first.batchId!, admin);
    expect(rolled.status).toBe("ROLLED_BACK");
  });

  it("a REMOVED row a person skips keeps its record ACTIVE", async () => {
    const admin = await makeUser("costs");
    const y = await makeItem({ sku: "R-5" });
    const supplierCode = `CANON-${tag()}`;
    const first = await stageCsv(admin, HEADER + "R-5,Kept Widget,500,2027-01-05,2027-01-31,\n", { supplierCode });
    await reviewAndApply(admin, first.batchId!, defaultDecisions(await rowsOf(first.batchId!)));
    const rec = await db.itemCostRecord.findFirstOrThrow({ where: { batchId: first.batchId!, itemId: y.id } });

    const second = await stageCsv(admin, HEADER + "R-6,Other Widget,600,2027-01-05,2027-01-31,\n", { supplierCode });
    const rows2 = await rowsOf(second.batchId!);
    const removed = rows2.find((r) => r.classification === "REMOVED")!;
    const decisions = defaultDecisions(rows2, { [removed.id]: { action: "skip" } });
    await reviewAndApply(admin, second.batchId!, decisions);
    expect((await db.itemCostRecord.findUniqueOrThrow({ where: { id: rec.id } })).status).toBe("ACTIVE");
  });
});

describe.skipIf(!hasDb)("pricelist B3 — conflicts are never auto-picked (§2, §3.1.1)", () => {
  it("an in-batch conflict needs exactly one winner: both-apply and neither-decided refuse; the winner's DP lands", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem({ sku: "K-1" });
    const report = await stageCsv(
      admin,
      HEADER + "K-1,Conflict Widget,1000,2027-01-05,2027-01-31,\n" + "K-1,Conflict Widget,1100,2027-01-05,2027-01-31,\n",
    );
    const rows = await rowsOf(report.batchId!);
    const firstRow = rows.find((r) => r.rowNumber === 2)!;
    const conflictRow = rows.find((r) => r.classification === "CONFLICT")!;
    expect(conflictRow.conflict).toMatchObject({ kind: "in-batch", firstRowNumber: 2 });

    // Both applied → the conflict is not resolved.
    const both: ApplyDecisions = {
      rows: [
        { rowId: firstRow.id, action: "apply" },
        { rowId: conflictRow.id, action: "apply" },
      ],
    };
    await expect(pricelistApply.reviewBatch(report.batchId!, both, admin)).rejects.toBeInstanceOf(PricelistRuleError);

    // The conflict row wins: the first row is skipped, DP 1100 lands.
    const winner: ApplyDecisions = {
      rows: [
        { rowId: firstRow.id, action: "skip" },
        { rowId: conflictRow.id, action: "apply" },
      ],
    };
    await reviewAndApply(admin, report.batchId!, winner);
    const rec = await db.itemCostRecord.findFirstOrThrow({ where: { batchId: report.batchId!, itemId: item.id } });
    expect(rec.dp.toFixed(2)).toBe("1100.00");
  });
});

describe.skipIf(!hasDb)("pricelist B3 fix round — Major A: one REVIEWED per list, under concurrency", () => {
  it("two concurrent reviews of one supplier + brand land exactly one REVIEWED (§3.1.1(c))", async () => {
    const admin = await makeUser("costs");
    // Several rounds, a fresh pair of batches per round: the panel
    // probe landed BOTH batches REVIEWED in 8/8 rounds pre-fix.
    for (let round = 0; round < 4; round++) {
      const supplierCode = `CANON-${tag()}`;
      const one = await stageCsv(admin, HEADER + `CC-${round}A,Concurrent One,1000,2027-01-05,2027-01-31,\n`, {
        supplierCode,
      });
      const two = await stageCsv(admin, HEADER + `CC-${round}B,Concurrent Two,1100,2027-01-05,2027-01-31,\n`, {
        supplierCode,
      });
      const results = await Promise.allSettled([
        pricelistApply.reviewBatch(one.batchId!, defaultDecisions(await rowsOf(one.batchId!)), admin),
        pricelistApply.reviewBatch(two.batchId!, defaultDecisions(await rowsOf(two.batchId!)), admin),
      ]);
      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r) => r.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(PricelistRuleError);
      expect(await db.pricelistImportBatch.count({ where: { supplierCode, status: "REVIEWED" } })).toBe(1);
    }
  });
});

describe.skipIf(!hasDb)("pricelist B3 fix round — Major B: apply is bound to the reviewed ROWS", () => {
  it("refuses apply when a staged row's DP changed after review — nothing is written", async () => {
    const admin = await makeUser("costs");
    await makeItem({ sku: "T-1" });
    const report = await stageCsv(admin, HEADER + "T-1,Tamper Widget,1000,2027-01-05,2027-01-31,\n");
    const rows = await rowsOf(report.batchId!);
    const decisions = defaultDecisions(rows);
    await pricelistApply.reviewBatch(report.batchId!, decisions, admin);
    // The hunt's tamper: rewrite the staged row's DP directly.
    await db.pricelistImportRow.update({ where: { id: rows[0]!.id }, data: { dp: "9999" } });
    const err = await pricelistApply
      .applyBatch(report.batchId!, decisions, admin, { today: TODAY })
      .then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(PricelistRuleError);
    expect((err as Error).message).toMatch(/changed after it was reviewed/);
    expect((await batchOf(report.batchId!)).status).toBe("REVIEWED");
    expect(await db.itemCostRecord.count({ where: { batchId: report.batchId! } })).toBe(0);
  });

  it("refuses apply when a staged row's matched Item changed after review", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem({ sku: "T-2" });
    const other = await makeItem({ sku: "T-2B" });
    const report = await stageCsv(admin, HEADER + "T-2,Tamper Match,1000,2027-01-05,2027-01-31,\n");
    const rows = await rowsOf(report.batchId!);
    expect(rows[0]!.matchedItemId).toBe(item.id);
    const decisions = defaultDecisions(rows);
    await pricelistApply.reviewBatch(report.batchId!, decisions, admin);
    await db.pricelistImportRow.update({ where: { id: rows[0]!.id }, data: { matchedItemId: other.id } });
    await expect(pricelistApply.applyBatch(report.batchId!, decisions, admin, { today: TODAY })).rejects.toBeInstanceOf(
      PricelistRuleError,
    );
    expect((await batchOf(report.batchId!)).status).toBe("REVIEWED");
    expect(await db.itemCostRecord.count({ where: { batchId: report.batchId! } })).toBe(0);
  });

  it("control: a reviewed batch whose rows nobody touched still applies", async () => {
    const admin = await makeUser("costs");
    await makeItem({ sku: "T-3" });
    const report = await stageCsv(admin, HEADER + "T-3,Untouched Widget,1000,2027-01-05,2027-01-31,\n");
    const rows = await rowsOf(report.batchId!);
    const decisions = defaultDecisions(rows);
    await pricelistApply.reviewBatch(report.batchId!, decisions, admin);
    const applied = await pricelistApply.applyBatch(report.batchId!, decisions, admin, { today: TODAY });
    expect(applied.status).toBe("APPLIED");
    expect(await db.itemCostRecord.count({ where: { batchId: report.batchId! } })).toBe(1);
  });
});

describe.skipIf(!hasDb)("pricelist B3 fix round — rollback warning wording (hunt P3b)", () => {
  it("unpublished: a person's post-apply edit survives rollback, and the warning says it was left as set", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem({ sku: "W-1" });
    await db.storeCatalogueItem.create({ data: { itemId: item.id, shelf: "PRODUCTS" } });
    const report = await stageCsv(admin, HEADER + "W-1,Warning Widget,1600,2027-01-05,2027-01-31,\n");
    await reviewAndApply(admin, report.batchId!, defaultDecisions(await rowsOf(report.batchId!)));
    // A person then sets their own price by hand (record stays unpublished).
    await db.storeCatalogueItem.update({
      where: { itemId: item.id },
      data: { sellingPrice: "2500", priceState: "INDICATIVE", specSource: "MANUAL-CODE" },
    });
    const rolled = await pricelistApply.rollbackBatch(report.batchId!, admin);
    const record = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: item.id } });
    expect(record.sellingPrice?.toFixed(2)).toBe("2500.00");
    expect(rolled.warnings.join(" ")).toMatch(/left it as they set it/);
    expect(rolled.warnings.join(" ")).not.toMatch(/set .* aside/);
  });

  it("published: when the rollback demotes, the warning says the price was set aside — not left live", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem({ sku: "W-2" });
    await db.storeCatalogueItem.create({ data: { itemId: item.id, shelf: "PRODUCTS" } });
    const report = await stageCsv(admin, HEADER + "W-2,Warning Widget,1600,2027-01-05,2027-01-31,\n");
    await reviewAndApply(admin, report.batchId!, defaultDecisions(await rowsOf(report.batchId!)));
    // A person sets their own price by hand AND the listing is published.
    await db.storeCatalogueItem.update({
      where: { itemId: item.id },
      data: { sellingPrice: "2500", priceState: "INDICATIVE", specSource: "MANUAL-CODE", publishedAt: new Date() },
    });
    const rolled = await pricelistApply.rollbackBatch(report.batchId!, admin);
    const record = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: item.id } });
    // The rollback's own demotion set the price aside (§3.1.1(b))...
    expect(record.sellingPrice).toBeNull();
    expect(record.priceState).toBe("ON_QUOTATION");
    // ...so the warning must say exactly that, never "left as they set it".
    expect(rolled.warnings.join(" ")).not.toMatch(/left it as they set it/);
    expect(rolled.warnings.join(" ")).toMatch(/set .* aside/);
  });
});

afterAll(async () => {
  await db.$disconnect();
});
