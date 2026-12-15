// Full-scope plan §6.2 / §12 slice P2-R — AT-P4c at the database seam.
//
// The retire act, end to end through the real services:
// - a STAGED batch retires: status + stamp + audit row, and its
//   selection is released (selectionKey NULL);
// - retire refuses every other state, a non-admin, a missing batch,
//   and a second retire;
// - a retired batch refuses review / Phase B review / apply /
//   Phase B apply / rollback / restore / bulk-confirm / re-classify
//   / re-label / designate — every acting door — and stays
//   untouched (designation REVOKE stays available on purpose: it is
//   the designation's own audited cleanup act, and its demotion
//   consequence is empty for a batch that never applied);
// - the selection-key guard no longer sees it: the same file under
//   the same selection stages again (the §8 transfer's shape), while
//   the database guarantee still stands for a live selection;
// - the folded-set universe ignores it: a model-less successor row
//   whose code was folded only by the retired batch's staged rows
//   matches the sole ACTIVE sibling again — and a sibling reviewed
//   against the folded state is NOT spuriously marked stale by the
//   retire (folded -> unfolded never trips the limbs);
// - the REMOVED comparison still reads the lineage's APPLIED
//   predecessor exactly as before, retired batches notwithstanding.

import { describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));

import { db } from "@/lib/db";
import { pricelistImportStaging, selectionKeyFor } from "@/lib/pricelist/import/stage";
import { pricelistApply, type ApplyDecisions, type RowDecision } from "@/lib/pricelist/apply";
import { pricelistRetire } from "@/lib/pricelist/retire";
import { pricelistRestore } from "@/lib/pricelist/restore";
import { pricelistConfirm } from "@/lib/pricelist/confirm";
import { latestAppliedBatchOfLineage, pricelistLineage } from "@/lib/pricelist/lineage";
import { committedSourceDesignations } from "@/lib/pricelist/designations";
import { PricelistRuleError } from "@/lib/pricelist/errors";
import { makeUser, tag } from "./fixtures";

const hasDb = env.hasDb;
const TODAY = new Date("2027-01-10T00:00:00Z");
const HEADER = "Part Number,Description,Model,Configuration,DP,Quote Date,Valid Until,Stock\n";

async function stageBytes(
  actor: Awaited<ReturnType<typeof makeUser>>,
  bytes: Uint8Array,
  overrides: Record<string, unknown> = {},
) {
  return pricelistImportStaging.stage(
    {
      supplierCode: `P2R-${tag()}`,
      vendorBrand: "Canon",
      listDate: new Date("2027-01-05T00:00:00Z"),
      validUntil: new Date("2027-01-31T00:00:00Z"),
      sourceFileName: "p2r-list.csv",
      bytes,
      today: TODAY,
      ...overrides,
    },
    actor,
  );
}

async function stageCsv(
  actor: Awaited<ReturnType<typeof makeUser>>,
  text: string,
  overrides: Record<string, unknown> = {},
) {
  return stageBytes(actor, new TextEncoder().encode(`${text}RUN-${tag()},,,,,,,,\n`), overrides);
}

type StagedRow = Awaited<ReturnType<typeof rowsOf>>[number];
async function rowsOf(batchId: string) {
  return db.pricelistImportRow.findMany({
    where: { batchId },
    orderBy: [{ rowNumber: "asc" }, { createdAt: "asc" }],
  });
}

function decisionsFor(rows: StagedRow[]): ApplyDecisions {
  const out: RowDecision[] = [];
  for (const row of rows) {
    const base: RowDecision = { rowId: row.id, action: "apply" };
    if (row.classification === "REJECTED" || row.classification === "MATCHED_UNCHANGED" || row.classification === "REMOVED") {
      base.action = "skip";
    }
    if (row.classification === "CANDIDATE" || row.classification === "NEAR_MATCH") {
      base.createItem = { unit: "pc" };
    }
    out.push(base);
  }
  return { rows: out };
}

async function batchOf(batchId: string) {
  return db.pricelistImportBatch.findUniqueOrThrow({ where: { id: batchId } });
}

describe.skipIf(!hasDb)("pricelist P2-R — the retire act (AT-P4c)", () => {
  it("retires a STAGED batch: status, stamp, released selection, audit row with actor + batch", async () => {
    const admin = await makeUser("costs");
    const report = await stageCsv(admin, HEADER + "P2R-1,Retire Widget,Model One,Standard,100,2027-01-05,2027-01-31,\n");
    const batchId = report.batchId!;
    const before = await batchOf(batchId);
    expect(before.status).toBe("STAGED");
    expect(before.selectionKey).toBe(selectionKeyFor(before.sourceFileHash, before.sheetIdentity, before.headerRow));

    const result = await pricelistRetire.retireBatch(batchId, admin);
    expect(result.status).toBe("RETIRED");

    const after = await batchOf(batchId);
    expect(after.status).toBe("RETIRED");
    expect(after.retiredById).toBe(admin.id);
    expect(after.retiredAt).not.toBeNull();
    expect(after.selectionKey).toBeNull();
    // The record itself is untouched: file, hash and rows stand.
    expect(after.sourceFileHash).toBe(before.sourceFileHash);
    expect((await rowsOf(batchId)).length).toBeGreaterThan(0);

    const audits = await db.auditLog.findMany({
      where: { entityType: "PricelistImportBatch", entityId: batchId, userId: admin.id },
      orderBy: { at: "desc" },
    });
    const retireAudit = audits.find((a) => (a.after as { status?: string } | null)?.status === "RETIRED");
    expect(retireAudit).toBeDefined();
    expect((retireAudit!.before as { status?: string }).status).toBe("STAGED");
    expect((retireAudit!.after as { selectionReleased?: boolean }).selectionReleased).toBe(true);
  });

  it("refuses a non-admin, a missing batch, a REVIEWED batch, an APPLIED batch, and a second retire", async () => {
    const admin = await makeUser("costs");
    const viewer = await makeUser("viewer");

    const staged = await stageCsv(admin, HEADER + "P2R-2,Refusal Widget,Model One,Standard,100,2027-01-05,2027-01-31,\n");
    await expect(pricelistRetire.retireBatch(staged.batchId!, viewer)).rejects.toThrow(PricelistRuleError);
    await expect(pricelistRetire.retireBatch("no-such-batch", admin)).rejects.toThrow(/does not exist/);
    expect((await batchOf(staged.batchId!)).status).toBe("STAGED");

    // REVIEWED: the review is a person's recorded decision set.
    const reviewed = await stageCsv(admin, HEADER + "P2R-3,Reviewed Widget,Model One,Standard,100,2027-01-05,2027-01-31,\n");
    await pricelistApply.reviewBatch(reviewed.batchId!, decisionsFor(await rowsOf(reviewed.batchId!)), admin);
    await expect(pricelistRetire.retireBatch(reviewed.batchId!, admin)).rejects.toThrow(/Only a staged batch can be retired/);
    expect((await batchOf(reviewed.batchId!)).status).toBe("REVIEWED");

    // APPLIED: reversed by rollback, not retired.
    const applied = await stageCsv(admin, HEADER + "P2R-4,Applied Widget,Model One,Standard,100,2027-01-05,2027-01-31,\n");
    const decisions = decisionsFor(await rowsOf(applied.batchId!));
    await pricelistApply.reviewBatch(applied.batchId!, decisions, admin);
    await pricelistApply.applyBatch(applied.batchId!, decisions, admin, { today: TODAY });
    await expect(pricelistRetire.retireBatch(applied.batchId!, admin)).rejects.toThrow(/Only a staged batch can be retired/);
    expect((await batchOf(applied.batchId!)).status).toBe("APPLIED");

    // Second retire: already retired.
    await pricelistRetire.retireBatch(staged.batchId!, admin);
    await expect(pricelistRetire.retireBatch(staged.batchId!, admin)).rejects.toThrow(/already retired/);
  });

  it("a retired batch refuses every act door and stays untouched", async () => {
    const admin = await makeUser("costs");
    const report = await stageCsv(admin, HEADER + "P2R-5,Door Widget,Model One,Standard,100,2027-01-05,2027-01-31,\n");
    const batchId = report.batchId!;
    const rows = await rowsOf(batchId);
    const decisions = decisionsFor(rows);
    await pricelistRetire.retireBatch(batchId, admin);

    await expect(pricelistApply.reviewBatch(batchId, decisions, admin)).rejects.toThrow(PricelistRuleError);
    await expect(pricelistApply.reviewBatchPhaseB(batchId, decisions, admin)).rejects.toThrow(PricelistRuleError);
    await expect(pricelistApply.applyBatch(batchId, decisions, admin)).rejects.toThrow(PricelistRuleError);
    await expect(pricelistApply.applyBatchPhaseB(batchId, decisions, admin)).rejects.toThrow(PricelistRuleError);
    await expect(pricelistApply.rollbackBatch(batchId, admin)).rejects.toThrow(PricelistRuleError);
    await expect(
      pricelistRestore.restore(batchId, [{ itemId: "any-item" }], admin),
    ).rejects.toThrow(/retired/);
    await expect(pricelistConfirm.confirmMatches(batchId, [rows[0]!.id], admin)).rejects.toThrow(PricelistRuleError);
    await expect(pricelistConfirm.listConfirmable(batchId)).rejects.toThrow(PricelistRuleError);
    await expect(pricelistLineage.reclassify(batchId, admin)).rejects.toThrow(PricelistRuleError);
    await expect(
      pricelistLineage.relabel(batchId, { label: "Some Other Lineage", isNew: true }, admin),
    ).rejects.toThrow(PricelistRuleError);
    await expect(
      committedSourceDesignations.designate({ batchId, evidenceRef: "AT-P4c pin", scope: "all rows" }, admin),
    ).rejects.toThrow(/retired/);

    const after = await batchOf(batchId);
    expect(after.status).toBe("RETIRED");
    expect(after.applyJournal).toBeNull();
  });

  it("the selection is released: the same file stages again after retire; the guarantee stands while a selection is live", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `P2R-SEL-${tag()}`;
    const bytes = new TextEncoder().encode(HEADER + "P2R-6,Selection Widget,Model One,Standard,100,2027-01-05,2027-01-31,\n");
    const first = await stageBytes(admin, bytes, { supplierCode });
    const firstBatch = await batchOf(first.batchId!);
    const key = selectionKeyFor(firstBatch.sourceFileHash, firstBatch.sheetIdentity, firstBatch.headerRow);
    expect(firstBatch.selectionKey).toBe(key);

    // While the selection is live, the service door refuses a dupe...
    await expect(stageBytes(admin, bytes, { supplierCode })).rejects.toThrow(/already imported/);
    // ...and the database itself refuses a transfer-shaped insert
    // of the same selection (the generated column computes its key;
    // it cannot be named in the insert at all).
    await expect(
      db.pricelistImportBatch.create({
        data: {
          supplierCode,
          vendorBrand: "Canon",
          sourceFileName: "transfer-copy.csv",
          sourceFileHash: firstBatch.sourceFileHash,
          sheetIdentity: firstBatch.sheetIdentity,
          headerRow: firstBatch.headerRow,
          listDate: new Date("2027-01-05T00:00:00Z"),
          createdById: admin.id,
        },
      }),
    ).rejects.toThrow();

    await pricelistRetire.retireBatch(first.batchId!, admin);

    // AT-P4c's headline: a same-selection batch lands against the
    // retired original — through the service door...
    const second = await stageBytes(admin, bytes, { supplierCode });
    expect(second.batchId).not.toBe(first.batchId);
    const secondBatch = await batchOf(second.batchId!);
    expect(secondBatch.status).toBe("STAGED");
    expect(secondBatch.selectionKey).toBe(key);
    // ...and the retired original still stands, visibly retired.
    expect((await batchOf(first.batchId!)).status).toBe("RETIRED");
  });

  it("the folded-set universe ignores a retired batch: the model-less successor matches the sole ACTIVE sibling again", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `P2R-FOLD-${tag()}`;
    // Model One: staged + applied — the sole Item/record for the code.
    const first = await stageCsv(
      admin,
      HEADER + "P2R-7,Folded Widget,Model One,Standard,100,2027-01-05,2027-01-31,\n",
      { supplierCode },
    );
    const firstDecisions = decisionsFor(await rowsOf(first.batchId!));
    await pricelistApply.reviewBatch(first.batchId!, firstDecisions, admin);
    await pricelistApply.applyBatch(first.batchId!, firstDecisions, admin, { today: TODAY });
    const recA = await db.itemCostRecord.findFirstOrThrow({ where: { distributorPartCode: "P2R-7", status: "ACTIVE" } });
    expect(recA.model).toBe("Model One");

    // Model Two: staged only — its rows fold the code for everyone.
    const second = await stageCsv(
      admin,
      HEADER + "P2R-7,Folded Widget,Model Two,Standard,200,2027-01-05,2027-01-31,\n",
      { supplierCode, listDate: new Date("2027-01-06T00:00:00Z") },
    );
    // A model-less successor staged now is blinded by the fold.
    const blindBefore = await stageCsv(
      admin,
      HEADER + "P2R-7,Folded Widget Renewal,,Standard,150,2027-01-08,2027-01-31,\n",
      { supplierCode, listDate: new Date("2027-01-08T00:00:00Z") },
    );
    const blindRowBefore = (await rowsOf(blindBefore.batchId!)).find((r) => r.name === "Folded Widget Renewal")!;
    expect(blindRowBefore.classification).toBe("NEAR_MATCH");
    expect(blindRowBefore.matchedItemId).toBeNull();
    // Review it in that state: the retire below must not spuriously
    // stale it (folded -> unfolded never trips the limbs).
    await pricelistApply.reviewBatch(blindBefore.batchId!, decisionsFor(await rowsOf(blindBefore.batchId!)), admin);

    await pricelistRetire.retireBatch(second.batchId!, admin);

    const reviewedSibling = await batchOf(blindBefore.batchId!);
    expect(reviewedSibling.status).toBe("REVIEWED");
    expect(reviewedSibling.classificationStale).toBe(false);

    // A fresh model-less successor now sees the unfolded universe:
    // it matches Model One's record, at its changed price.
    const blindAfter = await stageCsv(
      admin,
      HEADER + "P2R-7,Folded Widget Renewal,,Standard,150,2027-01-08,2027-01-31,\n",
      { supplierCode, listDate: new Date("2027-01-09T00:00:00Z") },
    );
    const blindRowAfter = (await rowsOf(blindAfter.batchId!)).find((r) => r.name === "Folded Widget Renewal")!;
    expect(blindRowAfter.classification).toBe("MATCHED_CHANGED");
    expect(blindRowAfter.matchedItemId).toBe(recA.itemId);
  });

  it("the REMOVED comparison still reads the APPLIED predecessor, retired batches notwithstanding", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `P2R-REM-${tag()}`;
    const first = await stageCsv(
      admin,
      HEADER +
        "P2R-8,Kept Widget,Model One,Standard,100,2027-01-05,2027-01-31,\n" +
        "P2R-9,Dropped Widget,Model One,Standard,200,2027-01-05,2027-01-31,\n",
      { supplierCode },
    );
    const firstDecisions = decisionsFor(await rowsOf(first.batchId!));
    await pricelistApply.reviewBatch(first.batchId!, firstDecisions, admin);
    await pricelistApply.applyBatch(first.batchId!, firstDecisions, admin, { today: TODAY });

    // An unrelated STAGED batch of the pair, retired.
    const stray = await stageCsv(
      admin,
      HEADER + "P2R-10,Stray Widget,Model One,Standard,300,2027-01-05,2027-01-31,\n",
      { supplierCode, listDate: new Date("2027-01-06T00:00:00Z") },
    );
    await pricelistRetire.retireBatch(stray.batchId!, admin);

    // The successor list drops P2R-9: it classifies REMOVED against
    // the applied predecessor — the retired stray plays no part.
    const successor = await stageCsv(
      admin,
      HEADER + "P2R-8,Kept Widget,Model One,Standard,100,2027-01-08,2027-01-31,\n",
      { supplierCode, listDate: new Date("2027-01-08T00:00:00Z") },
    );
    const succRows = await rowsOf(successor.batchId!);
    const removed = succRows.find((r) => r.classification === "REMOVED");
    expect(removed).toBeDefined();
    expect(removed!.distributorPartCode).toBe("P2R-9");
    const succBatch = await batchOf(successor.batchId!);
    expect(succBatch.classificationPredecessorId).toBe(first.batchId);
    // The machinery's own lookup, asked directly: the lineage's
    // latest applied batch is the applied predecessor — the retired
    // stray (staged later, never applied) is not a candidate.
    const predecessor = await db.$transaction((tx) =>
      latestAppliedBatchOfLineage(tx, supplierCode, "Canon", ""),
    );
    expect(predecessor?.id).toBe(first.batchId);
  });

  it("a ROLLED_BACK batch still holds its selection — RETIRED is the only release (guard-filter width pin)", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `P2R-RB-${tag()}`;
    const bytes = new TextEncoder().encode(HEADER + "P2R-11,Rolled Widget,Model One,Standard,100,2027-01-05,2027-01-31,\n");
    const first = await stageBytes(admin, bytes, { supplierCode });
    const decisions = decisionsFor(await rowsOf(first.batchId!));
    await pricelistApply.reviewBatch(first.batchId!, decisions, admin);
    await pricelistApply.applyBatch(first.batchId!, decisions, admin, { today: TODAY });
    await pricelistApply.rollbackBatch(first.batchId!, admin);
    expect((await batchOf(first.batchId!)).status).toBe("ROLLED_BACK");
    // The amendment's rule stands for every non-RETIRED status: the
    // same selection is still refused.
    await expect(stageBytes(admin, bytes, { supplierCode })).rejects.toThrow(/already imported/);
  });

  it("panel M1: the generated selectionKey column — no insert path stands outside the guarantee", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `P2R-TRG-${tag()}`;
    const hash = `p2r-trg-${tag()}${tag()}`.slice(0, 64);
    const rawBatch = (sourceFileName: string, extra: Record<string, unknown> = {}) => ({
      supplierCode,
      vendorBrand: "Canon",
      sourceFileName,
      sourceFileHash: hash,
      sheetIdentity: "",
      headerRow: 1,
      listDate: new Date("2027-01-05T00:00:00Z"),
      createdById: admin.id,
      ...extra,
    });
    // A transfer-shaped insert that never names selectionKey: the
    // generated column computes it, so the row stands INSIDE the
    // index.
    const inserted = await db.pricelistImportBatch.create({ data: rawBatch("transfer-one.csv") });
    expect(inserted.selectionKey).toBe(selectionKeyFor(hash, "", 1));
    // A second key-less insert of the same selection now meets the
    // database guarantee, exactly as if stage() had staged it.
    await expect(db.pricelistImportBatch.create({ data: rawBatch("transfer-two.csv") })).rejects.toThrow();
    // The column accepts no written value at all: a raw UPDATE that
    // tries to null the key is rejected by the database, a Prisma
    // create that names the key is refused the same way, and an
    // ordinary update leaves the computed key standing.
    await expect(
      db.$executeRaw`UPDATE PricelistImportBatch SET selectionKey = NULL WHERE id = ${inserted.id}`,
    ).rejects.toThrow();
    await expect(
      db.pricelistImportBatch.create({ data: { ...rawBatch("transfer-three.csv"), selectionKey: "bogus-key" } }),
    ).rejects.toThrow();
    await db.pricelistImportBatch.update({ where: { id: inserted.id }, data: { sourceFileName: "transfer-one-renamed.csv" } });
    expect((await batchOf(inserted.id)).selectionKey).toBe(selectionKeyFor(hash, "", 1));
    // But a RETIRED row is never forced into the index: its key
    // stays released.
    const retired = await db.pricelistImportBatch.create({
      data: rawBatch("already-retired.csv", { status: "RETIRED" }),
    });
    expect(retired.selectionKey).toBeNull();
  });
});
