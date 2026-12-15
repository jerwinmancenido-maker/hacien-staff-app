// Full-scope plan §8.1 / §12 slice P2-X — AT-P4d at the database seam.
//
// The rollback-completion inactivation act, end to end through the
// real services:
// - a named set inactivates: each changed Item flips active=false
//   and carries one audit row with the actor and the reason;
// - the pre-publish fence: a set naming an Item whose catalogue
//   record is published is refused WHOLE (nothing written) —
//   published is the catalogue's own fact (publishedAt), so a
//   published-but-hidden record refuses too, while an unpublished
//   record and an option Item (no catalogue record at all)
//   inactivate cleanly;
// - refusals: a non-admin, an unknown id (the whole set stands), a
//   missing or over-long reason, an empty set; duplicate ids fold;
//   an already-inactive Item is reported, never re-audited, so the
//   act can be re-run against its own output;
// - the matching-surface exit (§8.1): an inactivated Item leaves
//   the ACTIVE-only attach surfaces — staging no longer SUGGESTS
//   it (G-1), a same-name candidate creates its own Item instead
//   of G-2-attaching to it, and a later batch's option row creates
//   a fresh option product instead of resolving to the
//   dispositioned one (Phase B's identity index is active-only).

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
import { pricelistApply, type ApplyDecisions, type RowDecision } from "@/lib/pricelist/apply";
import { pricelistInactivation } from "@/lib/pricelist/inactivate";
import { PricelistRuleError } from "@/lib/pricelist/errors";
import { makeUser, tag } from "./fixtures";

const hasDb = env.hasDb;
const TODAY = new Date("2027-01-10T00:00:00Z");
const HEADER = "Part Number,Description,Model,Configuration,DP,Quote Date,Valid Until,Stock\n";
const REASON = "Rollback-all completion — live pass of 2027-01-09 undone";

async function stageCsv(
  actor: Awaited<ReturnType<typeof makeUser>>,
  text: string,
  overrides: Record<string, unknown> = {},
) {
  return pricelistImportStaging.stage(
    {
      supplierCode: `P2X-${tag()}`,
      vendorBrand: "Canon",
      listDate: new Date("2027-01-05T00:00:00Z"),
      validUntil: new Date("2027-01-31T00:00:00Z"),
      sourceFileName: "p2x-list.csv",
      bytes: new TextEncoder().encode(`${text}RUN-${tag()},,,,,,,,\n`),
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

async function makeItem(overrides: Record<string, unknown> = {}) {
  const t = tag();
  return db.item.create({
    data: {
      name: `P2X Widget ${t}`,
      brand: "Canon",
      model: `W-${t}`,
      category: "Tools",
      sku: `P2X-${t}`,
      unit: "pc",
      kind: "GOODS",
      active: true,
      ...overrides,
    },
  });
}

async function inactivationAudits(itemId: string) {
  const rows = await db.auditLog.findMany({ where: { entityType: "Item", entityId: itemId } });
  return rows.filter(
    (r) => (r.after as { inactivationAct?: unknown } | null)?.inactivationAct === "pricelist-rollback-completion",
  );
}

function decisionsFor(rows: StagedRow[], phase: "A" | "B"): ApplyDecisions {
  const out: RowDecision[] = [];
  for (const row of rows) {
    if (phase === "B" ? !row.optionAttach : row.optionAttach) continue;
    const base: RowDecision = { rowId: row.id, action: "apply" };
    if (row.classification === "REJECTED" || row.classification === "MATCHED_UNCHANGED") {
      base.action = "skip";
    }
    if (row.classification === "CANDIDATE" || row.classification === "NEAR_MATCH") {
      base.createItem = { unit: "pc" };
    }
    out.push(base);
  }
  return { rows: out };
}


// Suite hygiene: this file creates option Items and option links —
// the two tables a neighbouring suite (P2-O's AT-P4b) reads with
// global counts ("no option Item exists yet", "every link in the
// DB"). The shared test DB outlives the file and the runner's file
// order is not guaranteed (the full gate's sequencer ran this file
// FIRST, and P2-O's global assertions failed on this suite's
// leftovers), so the suite removes everything it created: after
// this file, the global option-Item and link counts stand exactly
// as they did before it. Scope is the suite's own tags: batches
// carry supplierCode P2X-<tag>, direct Items carry P2X-/P2X2- skus
// or P2X names, and apply-created Items are found through their
// cost records' batch ids.
afterAll(async () => {
  if (!hasDb) return;
  const batches = await db.pricelistImportBatch.findMany({
    where: { supplierCode: { startsWith: "P2X-" } },
    select: { id: true },
  });
  const batchIds = batches.map((b) => b.id);
  const direct = await db.item.findMany({
    where: {
      OR: [{ sku: { startsWith: "P2X-" } }, { sku: { startsWith: "P2X2-" } }, { name: { startsWith: "P2X " } }],
    },
    select: { id: true },
  });
  const applied =
    batchIds.length > 0
      ? await db.item.findMany({
          where: { costRecords: { some: { batchId: { in: batchIds } } } },
          select: { id: true },
        })
      : [];
  const itemIds = [...new Set([...direct, ...applied].map((i) => i.id))];
  if (batchIds.length > 0) {
    await db.itemOptionLink.deleteMany({ where: { batchId: { in: batchIds } } });
    await db.pricelistImportRow.deleteMany({ where: { batchId: { in: batchIds } } });
    await db.itemCostRecord.deleteMany({ where: { batchId: { in: batchIds } } });
  }
  if (itemIds.length > 0) {
    await db.itemOptionLink.deleteMany({
      where: { OR: [{ optionItemId: { in: itemIds } }, { unitItemId: { in: itemIds } }] },
    });
    await db.storeCatalogueItem.deleteMany({ where: { itemId: { in: itemIds } } });
    await db.itemCostRecord.deleteMany({ where: { itemId: { in: itemIds } } });
    await db.item.deleteMany({ where: { id: { in: itemIds } } });
  }
  if (batchIds.length > 0) {
    await db.pricelistImportBatch.deleteMany({ where: { id: { in: batchIds } } });
  }
  await db.pricelistLineage.deleteMany({ where: { supplierCode: { startsWith: "P2X-" } } });
});

describe.skipIf(!hasDb)("pricelist P2-X — the rollback-completion inactivation act (AT-P4d)", () => {
  it("inactivates a named set: active flips and each changed Item carries one audit row with actor + reason", async () => {
    const admin = await makeUser("costs");
    const a = await makeItem();
    const b = await makeItem();
    const report = await pricelistInactivation.inactivateItems([a.id, b.id], REASON, admin);
    expect(report.status).toBe("INACTIVATED");
    expect(report.inactivatedItemIds).toEqual([a.id, b.id]);
    expect(report.alreadyInactiveItemIds).toEqual([]);
    expect(report.reason).toBe(REASON);
    for (const item of [a, b]) {
      expect((await db.item.findUniqueOrThrow({ where: { id: item.id } })).active).toBe(false);
      const audits = await inactivationAudits(item.id);
      expect(audits).toHaveLength(1);
      expect(audits[0]!.userId).toBe(admin.id);
      expect(audits[0]!.action).toBe("update");
      expect(audits[0]!.before).toEqual({ active: true });
      expect(audits[0]!.after).toEqual({
        active: false,
        inactivationReason: REASON,
        inactivationAct: "pricelist-rollback-completion",
        inactivationActId: report.actId,
      });
    }
  });

  it("refuses the whole set when one Item's catalogue record is published — nothing is written", async () => {
    const admin = await makeUser("costs");
    const plain = await makeItem();
    const published = await makeItem();
    await db.storeCatalogueItem.create({
      data: { itemId: published.id, shelf: "PRODUCTS", publishedAt: new Date("2027-01-08T00:00:00Z") },
    });
    await expect(pricelistInactivation.inactivateItems([plain.id, published.id], REASON, admin)).rejects.toThrow(
      PricelistRuleError,
    );
    await expect(pricelistInactivation.inactivateItems([plain.id, published.id], REASON, admin)).rejects.toThrow(
      /rollback tool, not a catalogue tool/,
    );
    // The refusal is whole: even the unpublished member of the set stands.
    expect((await db.item.findUniqueOrThrow({ where: { id: plain.id } })).active).toBe(true);
    expect((await db.item.findUniqueOrThrow({ where: { id: published.id } })).active).toBe(true);
    expect(await inactivationAudits(plain.id)).toHaveLength(0);
    expect(await inactivationAudits(published.id)).toHaveLength(0);
  });

  it("a published-but-hidden catalogue record still refuses — published is the catalogue fact, not the served state", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    await db.storeCatalogueItem.create({
      data: {
        itemId: item.id,
        shelf: "PRODUCTS",
        publishedAt: new Date("2027-01-08T00:00:00Z"),
        availability: "HIDDEN",
      },
    });
    await expect(pricelistInactivation.inactivateItems([item.id], REASON, admin)).rejects.toThrow(/published/i);
    expect((await db.item.findUniqueOrThrow({ where: { id: item.id } })).active).toBe(true);
  });

  it("an unpublished catalogue record does not block inactivation", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    await db.storeCatalogueItem.create({ data: { itemId: item.id, shelf: "PRODUCTS" } });
    const report = await pricelistInactivation.inactivateItems([item.id], REASON, admin);
    expect(report.inactivatedItemIds).toEqual([item.id]);
    expect((await db.item.findUniqueOrThrow({ where: { id: item.id } })).active).toBe(false);
  });

  it("an option Item — no catalogue record at all — inactivates cleanly", async () => {
    const admin = await makeUser("costs");
    const option = await makeItem({ isOption: true, brand: "Dell" });
    expect(await db.storeCatalogueItem.count({ where: { itemId: option.id } })).toBe(0);
    const report = await pricelistInactivation.inactivateItems([option.id], REASON, admin);
    expect(report.inactivatedItemIds).toEqual([option.id]);
    expect((await db.item.findUniqueOrThrow({ where: { id: option.id } })).active).toBe(false);
    expect(await inactivationAudits(option.id)).toHaveLength(1);
  });

  it("refusals: non-admin, unknown id (whole set stands), blank reason, over-long reason, empty set", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const item = await makeItem();
    await expect(pricelistInactivation.inactivateItems([item.id], REASON, staff)).rejects.toThrow(
      /Only an admin/,
    );
    await expect(pricelistInactivation.inactivateItems([item.id, "p2x-no-such-item"], REASON, admin)).rejects.toThrow(
      /do not exist/,
    );
    expect((await db.item.findUniqueOrThrow({ where: { id: item.id } })).active).toBe(true);
    await expect(pricelistInactivation.inactivateItems([item.id], "   ", admin)).rejects.toThrow(/reason is required/i);
    await expect(pricelistInactivation.inactivateItems([item.id], "x".repeat(301), admin)).rejects.toThrow(/too long/);
    await expect(pricelistInactivation.inactivateItems([], REASON, admin)).rejects.toThrow(/No items were named/);
    expect((await db.item.findUniqueOrThrow({ where: { id: item.id } })).active).toBe(true);
    expect(await inactivationAudits(item.id)).toHaveLength(0);
  });

  it("duplicate ids fold to one act; an already-inactive Item is reported, not re-audited — the act re-runs safely", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const first = await pricelistInactivation.inactivateItems([item.id, item.id], REASON, admin);
    expect(first.inactivatedItemIds).toEqual([item.id]);
    expect(await inactivationAudits(item.id)).toHaveLength(1);
    const second = await pricelistInactivation.inactivateItems([item.id], REASON, admin);
    expect(second.inactivatedItemIds).toEqual([]);
    expect(second.alreadyInactiveItemIds).toEqual([item.id]);
    expect(await inactivationAudits(item.id)).toHaveLength(1);
  });

  it("two runs of the act on the same set at once serialise: one inactivates, the other reports already-inactive, one audit row", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const [r1, r2] = await Promise.all([
      pricelistInactivation.inactivateItems([item.id], REASON, admin),
      pricelistInactivation.inactivateItems([item.id], REASON, admin),
    ]);
    const outcomes = [r1, r2].map((r) => (r.inactivatedItemIds.length === 1 ? "did" : "already")).sort();
    expect(outcomes).toEqual(["already", "did"]);
    expect(await inactivationAudits(item.id)).toHaveLength(1);
    expect((await db.item.findUniqueOrThrow({ where: { id: item.id } })).active).toBe(false);
  });

  it("dry run reports the disposition and writes nothing", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const report = await pricelistInactivation.inactivateItems([item.id], REASON, admin, { dryRun: true });
    expect(report.status).toBe("DRY_RUN");
    expect(report.inactivatedItemIds).toEqual([item.id]);
    expect((await db.item.findUniqueOrThrow({ where: { id: item.id } })).active).toBe(true);
    expect(await inactivationAudits(item.id)).toHaveLength(0);
  });
});

describe.skipIf(!hasDb)("pricelist P2-X — inactivated Items exit the ACTIVE-only attach surfaces (AT-P4d)", () => {
  it("staging stops suggesting an inactivated Item (G-1 is active-only)", async () => {
    const admin = await makeUser("costs");
    const t = tag();
    const item = await makeItem({ name: `P2X Suggested ${t}`, sku: `OTHER-SUG-${t}` });
    const supplierCode = `P2X-${tag()}`;
    const before = await stageCsv(admin, HEADER + `NEW-SUG-${t},P2X Suggested ${t},,,1600,2027-01-05,2027-01-31,\n`, {
      supplierCode,
    });
    const beforeRows = await rowsOf(before.batchId!);
    expect(beforeRows[0]!.classification).toBe("SUGGESTED_MATCH");
    expect((beforeRows[0]!.suggestions as { itemId: string }[])[0]!.itemId).toBe(item.id);

    await pricelistInactivation.inactivateItems([item.id], REASON, admin);

    const after = await stageCsv(admin, HEADER + `NEW-SUG-${t},P2X Suggested ${t},,,1600,2027-01-05,2027-01-31,\n`, {
      supplierCode,
    });
    const afterRows = await rowsOf(after.batchId!);
    expect(afterRows[0]!.classification).not.toBe("SUGGESTED_MATCH");
    expect(afterRows[0]!.suggestions ?? []).toEqual([]);
  });

  it("a same-name candidate creates its own Item instead of G-2-attaching to the inactivated one", async () => {
    const admin = await makeUser("costs");
    const t = tag();
    const existing = await makeItem({ name: `P2X Attach ${t}`, sku: `OTHER-ATT-${t}` });
    await pricelistInactivation.inactivateItems([existing.id], REASON, admin);

    const report = await stageCsv(admin, HEADER + `NEW-ATT-${t},P2X Attach ${t},,,1000,2027-01-05,2027-01-31,\n`);
    const rows = await rowsOf(report.batchId!);
    expect(["CANDIDATE", "NEAR_MATCH"]).toContain(rows[0]!.classification);
    const itemsBefore = await db.item.count();
    await pricelistApply.reviewBatch(report.batchId!, decisionsFor(rows, "A"), admin);
    await pricelistApply.applyBatch(report.batchId!, decisionsFor(rows, "A"), admin, { today: TODAY });
    expect(await db.item.count()).toBe(itemsBefore + 1);
    const rec = await db.itemCostRecord.findFirstOrThrow({ where: { batchId: report.batchId! } });
    expect(rec.itemId).not.toBe(existing.id);
    expect(await db.itemCostRecord.count({ where: { itemId: existing.id } })).toBe(0);
  });

  it("Phase B: a dispositioned option Item is not a refresh target — the next batch's option row creates a fresh option product", async () => {
    const admin = await makeUser("costs");
    const t = tag();
    const supplierCode = `P2X-${t}`;
    // Two different servers (as two Dell sheets are) carrying the
    // SAME option code — the shared-CAL shape: each batch's unit
    // row is its own product, the option identity is shared.
    const csvFor = (unitCode: string, unitName: string) =>
      HEADER +
      `${unitCode},${unitName},,,500000,2027-01-05,2027-01-31,\n` +
      "HARD DRIVE,,,,,,,\n" +
      `OPT-${t},Test HDD ${t},,,20000,2027-01-05,2027-01-31,\n`;
    const csv = csvFor(`SVR-A-${t}`, `TestServer A ${t}`);
    // Two sheets of one list = two lineages (as in the real
    // programme, where the label is the sheet name): the batches
    // classify independently, neither one's apply stales the other.
    const stageOpts = { supplierCode, vendorBrand: "Dell", profile: "server-block" as const };
    // Both batches are staged before any apply: batch B's option row
    // is a CANDIDATE whose identity batch A's Phase B will create —
    // the cross-batch dedupe shape find-or-create exists for.
    const batchA = await stageCsv(admin, csv, {
      ...stageOpts,
      sourceFileName: `p2x-srv-a-${t}.csv`,
      lineage: { mode: "new" as const, label: `P2X Sheet A ${t}` },
    });
    const batchB = await stageCsv(admin, csvFor(`SVR-B-${t}`, `TestServer B ${t}`), {
      ...stageOpts,
      sourceFileName: `p2x-srv-b-${t}.csv`,
      lineage: { mode: "new" as const, label: `P2X Sheet B ${t}` },
    });
    const rowsA = await rowsOf(batchA.batchId!);
    const rowsB = await rowsOf(batchB.batchId!);
    const optRowB = rowsB.find((r) => r.distributorPartCode === `OPT-${t}`)!;
    expect(optRowB.optionAttach).toBe(true);
    expect(optRowB.classification).toBe("CANDIDATE");

    // The programme's order, as P2-O's suite runs it: Phase B sets
    // are recorded while both batches stand staged (a Phase B
    // review does not move the batch's status, so the pair's
    // one-reviewed guard is not engaged), Phase A applies run
    // batch by batch (each batch reviewed just before its apply,
    // so no sibling apply can stale its classification first),
    // and only then do the Phase B applies run.
    await pricelistApply.reviewBatchPhaseB(batchA.batchId!, decisionsFor(rowsA, "B"), admin);
    await pricelistApply.reviewBatchPhaseB(batchB.batchId!, decisionsFor(rowsB, "B"), admin);
    await pricelistApply.reviewBatch(batchA.batchId!, decisionsFor(rowsA, "A"), admin);
    await pricelistApply.applyBatch(batchA.batchId!, decisionsFor(rowsA, "A"), admin, { today: TODAY });
    await pricelistApply.reviewBatch(batchB.batchId!, decisionsFor(rowsB, "A"), admin);
    await pricelistApply.applyBatch(batchB.batchId!, decisionsFor(rowsB, "A"), admin, { today: TODAY });
    const phaseBReportA = await pricelistApply.applyBatchPhaseB(batchA.batchId!, decisionsFor(rowsA, "B"), admin);
    expect(phaseBReportA.itemsCreated).toBe(1);
    const optionItem = await db.item.findFirstOrThrow({
      where: { isOption: true, costRecords: { some: { batchId: batchA.batchId! } } },
    });
    expect(optionItem.active).toBe(true);
    expect(await db.itemCostRecord.count({ where: { itemId: optionItem.id } })).toBe(1);

    // The rollback completes: the option Item is dispositioned.
    await pricelistInactivation.inactivateItems([optionItem.id], REASON, admin);

    const phaseBReportB = await pricelistApply.applyBatchPhaseB(batchB.batchId!, decisionsFor(rowsB, "B"), admin);
    // A fresh option product was created; the dispositioned one was
    // not revived and gained no new record.
    expect(phaseBReportB.itemsCreated).toBe(1);
    expect(await db.itemCostRecord.count({ where: { itemId: optionItem.id } })).toBe(1);
    const fresh = await db.item.findFirstOrThrow({
      where: { isOption: true, costRecords: { some: { batchId: batchB.batchId! } } },
    });
    expect(fresh.id).not.toBe(optionItem.id);
    expect(fresh.active).toBe(true);
  });
});

describe.skipIf(!hasDb)("pricelist P2-X — the fence under concurrency, and the plan's definition", () => {
  const makeItem = async () => {
    const t = tag();
    return db.item.create({
      data: { sku: `P2X2-${t}`, name: `P2X fence item ${t}`, kind: "GOODS", unit: "unit", brand: "Dell" },
    });
  };
  const makeCatalogueRecord = async (itemId: string, extra: { publishedAt?: Date } = {}) => {
    return db.storeCatalogueItem.create({
      data: {
        itemId,
        shelf: "PRODUCTS",
        showOnWebsite: true,
        ...(extra.publishedAt ? { publishedAt: extra.publishedAt, everPublished: true } : {}),
      },
    });
  };

  it("serialises against a racing publish: whichever commits second sees the other's state — the act refuses", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const rec = await makeCatalogueRecord(item.id);
    let releaseGate!: () => void;
    const gate = new Promise<void>((r) => {
      releaseGate = r;
    });
    let lockedResolve!: () => void;
    const locked = new Promise<void>((r) => {
      lockedResolve = r;
    });
    // An external transaction takes the catalogue row lock and sets
    // publishedAt, holding both uncommitted — a publish in flight.
    const external = db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT \`id\` FROM \`StoreCatalogueItem\` WHERE \`id\` = ${rec.id} FOR UPDATE`;
        await tx.storeCatalogueItem.update({ where: { id: rec.id }, data: { publishedAt: new Date() } });
        lockedResolve();
        await gate;
      },
      { timeout: 30_000 },
    );
    await locked;
    const actPromise = pricelistInactivation.inactivateItems([item.id], "race pin", admin);
    // Let the act reach the catalogue lock (pre-fix it would read
    // the uncommitted-invisible publishedAt as null and commit —
    // this pin fails there), then let the publish commit land.
    await new Promise((r) => setTimeout(r, 500));
    releaseGate();
    await external;
    await expect(actPromise).rejects.toThrow(/published/);
    const after = await db.item.findUnique({ where: { id: item.id } });
    expect(after?.active).toBe(true);
  });

  it("a published-then-unpublished Item inactivates cleanly — §8.1 defines the act's predicate as the published STATE", async () => {
    // §8.1: '"Catalogue-published" in P2-X means the Item's
    // catalogue record is in the published state'. The "has been
    // published" sentence fences rollback-all's availability (a
    // programme decision), not this act's per-Item predicate — an
    // everPublished record that does not now stand published is
    // outside the refusal, by the plan's own definition.
    const admin = await makeUser("costs");
    const item = await makeItem();
    const rec = await makeCatalogueRecord(item.id);
    await db.storeCatalogueItem.update({ where: { id: rec.id }, data: { publishedAt: null, everPublished: true } });
    const result = await pricelistInactivation.inactivateItems([item.id], "unpublished before the act", admin);
    expect(result.inactivatedItemIds).toEqual([item.id]);
  });

  it("a mixed refusal names every cause at once — missing ids AND the published Item", async () => {
    const admin = await makeUser("costs");
    const publishedItem = await makeItem();
    await makeCatalogueRecord(publishedItem.id, { publishedAt: new Date() });
    const ghost = `missing-${tag()}`;
    await expect(pricelistInactivation.inactivateItems([ghost, publishedItem.id], "mixed set", admin)).rejects.toThrow(
      /do not exist/,
    );
    await expect(pricelistInactivation.inactivateItems([ghost, publishedItem.id], "mixed set", admin)).rejects.toThrow(
      /Published in the set/,
    );
    const after = await db.item.findUnique({ where: { id: publishedItem.id } });
    expect(after?.active).toBe(true);
  });

  it("whitespace-padded ids are trimmed — the hand-carried set does not fail on padding", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const result = await pricelistInactivation.inactivateItems([`  ${item.id} `], "padded set", admin);
    expect(result.inactivatedItemIds).toEqual([item.id]);
  });

  it("one act id stamps every audit row of the run, and the result carries it", async () => {
    const admin = await makeUser("costs");
    const a = await makeItem();
    const b = await makeItem();
    const result = await pricelistInactivation.inactivateItems([a.id, b.id], "act id pin", admin);
    expect(result.actId).toBeTruthy();
    const rows = await db.auditLog.findMany({ where: { entityId: { in: [a.id, b.id] } } });
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect((row.after as { inactivationActId?: string }).inactivationActId).toBe(result.actId);
    }
    const c = await makeItem();
    const second = await pricelistInactivation.inactivateItems([c.id], "act id pin", admin);
    expect(second.actId).not.toBe(result.actId);
  });
});
