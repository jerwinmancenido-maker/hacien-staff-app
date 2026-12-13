// Pricelist plan §5.3 + §3.3 — event demotion for designation
// revocation (build item B5, AT-S4's revoke limb).
//
// §3.3: "Revoking a designation sets the review flag on every Item
// that depends on it." §5.3 step 1: a review-flagged Item shows
// ON_QUOTATION immediately, whatever its dates say. So a revocation
// is not fully recorded until its dependents are flagged and their
// published prices set aside — in the SAME transaction as the
// revocation itself, which is why the designation service calls this
// helper inside its own transaction (designations.ts owns the
// designation write; this module owns the catalogue consequence —
// the funnel is preserved: no designation state is written here).
//
// Dependents: Items holding at least one ACTIVE cost record from
// the revoked batch — §3.3 says EVERY Item that depends on it, so an
// inactive Item's record is flagged too (it cannot be served while
// inactive, but the review duty must be waiting when it is
// reactivated; fix round, PR #570 Minor (b)). Each dependent with a
// catalogue record is flagged with the revoked batch's id; a
// dependent that is published with a price showing is demoted
// (price set aside, ON_QUOTATION) with its own audit row, and the
// change is stamped for the sync feed. An unpublished dependent
// keeps its stored price — the flag alone carries the review duty,
// exactly as in apply (B3). Every flag this act sets OR re-points
// writes its own audit row: moving a flag's provenance (batch id /
// flagged-at) is a recorded act, never a silent overwrite.
// The act also journals an affectedDetail entry per flagged
// dependent onto the revoked batch (fix round, Minor (a)): the
// §3.1.2 queue and the restore act read the set-aside price from the
// batch journal, and before this, a revocation journaled nothing —
// the restore increase gate had no baseline for revoke-flagged rows
// and the queue showed "—" for a price this act had just set aside.
// A revocation does not move cost records, so the governing DP and
// formula price are the same before and after; the price columns
// carry the set-aside.

import { Prisma } from "@prisma/client";
import { writeAudit } from "../audit";
import type { Tx } from "../db";
import { lockCatalogueEntry, stampCatalogueChange } from "../store-catalogue/stamp";
import { proposeFormulaPrice, type AffectedDetailEntry } from "./apply";
import { highestGoverningDp } from "./floor";
import { setReviewFlag } from "./review-flag";

export interface BatchDemotionResult {
  flaggedItemIds: string[];
  demotedItemIds: string[];
}

export async function demoteBatchDependents(
  tx: Tx,
  batchId: string,
  actorId: string,
): Promise<BatchDemotionResult> {
  const records = await tx.itemCostRecord.findMany({
    where: { batchId, status: "ACTIVE" },
    select: { itemId: true },
  });
  const itemIds = [...new Set(records.map((r) => r.itemId))].sort();
  // The governing view per dependent (all of the Item's ACTIVE
  // records, any batch) for the journal detail below.
  const allActive = itemIds.length
    ? await tx.itemCostRecord.findMany({ where: { itemId: { in: itemIds }, status: "ACTIVE" } })
    : [];
  const recordsByItem = new Map<string, typeof allActive>();
  for (const r of allActive) {
    const list = recordsByItem.get(r.itemId) ?? [];
    list.push(r);
    recordsByItem.set(r.itemId, list);
  }
  const flaggedItemIds: string[] = [];
  const demotedItemIds: string[] = [];
  const stampIds: string[] = [];
  const detailEntries: AffectedDetailEntry[] = [];
  const today = new Date();
  for (const itemId of itemIds) {
    const item = await tx.item.findUnique({ where: { id: itemId }, select: { active: true } });
    if (!item) continue;
    const record = await tx.storeCatalogueItem.findUnique({ where: { itemId } });
    if (!record) continue; // no catalogue presence — nothing to flag
    await lockCatalogueEntry(tx, record.id);
    const wasFlagged = record.reviewFlag;
    await setReviewFlag(tx, record.id, batchId);
    flaggedItemIds.push(itemId);
    let demoted = false;
    if (record.publishedAt && record.sellingPrice != null && record.priceState !== "ON_QUOTATION") {
      const updated = await tx.storeCatalogueItem.update({
        where: { id: record.id },
        data: { priceState: "ON_QUOTATION", sellingPrice: null },
      });
      await writeAudit(tx, {
        userId: actorId,
        entityType: "StoreCatalogueItem",
        entityId: record.id,
        action: "update",
        before: { sellingPrice: record.sellingPrice?.toFixed(2) ?? null, priceState: record.priceState },
        after: { sellingPrice: updated.sellingPrice?.toFixed(2) ?? null, priceState: updated.priceState },
      });
      demotedItemIds.push(itemId);
      demoted = true;
    }
    if (!demoted) {
      // The flag set — and equally a RE-POINT of an existing flag to
      // this batch — is audited (Minor (b)(a)): before this, moving a
      // flag's provenance overwrote reviewFlagBatchId/reviewFlaggedAt
      // with no audit row at all.
      await writeAudit(tx, {
        userId: actorId,
        entityType: "StoreCatalogueItem",
        entityId: record.id,
        action: "update",
        before: { reviewFlag: wasFlagged, reviewFlagBatchId: record.reviewFlagBatchId },
        after: {
          reviewFlag: true,
          reviewFlagBatchId: batchId,
          reason: wasFlagged
            ? "flag re-pointed: committed-source designation revoked"
            : "committed-source designation revoked",
        },
      });
    }
    const governingDp = highestGoverningDp(recordsByItem.get(itemId) ?? [], today);
    const formula = governingDp ? proposeFormulaPrice(governingDp) : null;
    detailEntries.push({
      itemId,
      beforeGoverningDp: governingDp?.toFixed(2) ?? null,
      afterGoverningDp: governingDp?.toFixed(2) ?? null,
      beforeFormulaPrice: formula?.toFixed(2) ?? null,
      afterFormulaPrice: formula?.toFixed(2) ?? null,
      beforePrice: record.sellingPrice?.toFixed(2) ?? null,
      afterPrice: demoted ? null : (record.sellingPrice?.toFixed(2) ?? null),
    });
    stampIds.push(record.id);
  }
  // Journal the detail onto the revoked batch, inside this same
  // transaction (the batch row is already locked by revoke()): the
  // §3.1.2 queue for this batch reads its set-aside prices from here.
  if (detailEntries.length > 0) {
    const batchRow = await tx.pricelistImportBatch.findUnique({
      where: { id: batchId },
      select: { applyJournal: true },
    });
    const journal = (batchRow?.applyJournal ?? {}) as { [key: string]: unknown };
    await tx.pricelistImportBatch.update({
      where: { id: batchId },
      data: {
        applyJournal: {
          ...journal,
          demotion: { at: today.toISOString(), byId: actorId, affectedDetail: detailEntries },
        } as Prisma.InputJsonValue,
      },
    });
  }
  // Stamps last — the counter lock closes the act (stamp.ts discipline).
  for (const id of stampIds) await stampCatalogueChange(tx, id);
  return { flaggedItemIds, demotedItemIds };
}
