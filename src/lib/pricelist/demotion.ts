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
// the revoked batch. Each dependent with a catalogue record is
// flagged with the revoked batch's id; a dependent that is published
// with a price showing is demoted (price set aside, ON_QUOTATION)
// with its own audit row, and the change is stamped for the sync
// feed. An unpublished dependent keeps its stored price — the flag
// alone carries the review duty, exactly as in apply (B3).

import { writeAudit } from "../audit";
import type { Tx } from "../db";
import { lockCatalogueEntry, stampCatalogueChange } from "../store-catalogue/stamp";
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
  const flaggedItemIds: string[] = [];
  const demotedItemIds: string[] = [];
  const stampIds: string[] = [];
  for (const itemId of itemIds) {
    const item = await tx.item.findUnique({ where: { id: itemId }, select: { active: true } });
    if (!item?.active) continue;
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
    if (!demoted && !wasFlagged) {
      await writeAudit(tx, {
        userId: actorId,
        entityType: "StoreCatalogueItem",
        entityId: record.id,
        action: "update",
        before: { reviewFlag: false },
        after: { reviewFlag: true, reviewFlagBatchId: batchId, reason: "committed-source designation revoked" },
      });
    }
    stampIds.push(record.id);
  }
  // Stamps last — the counter lock closes the act (stamp.ts discipline).
  for (const id of stampIds) await stampCatalogueChange(tx, id);
  return { flaggedItemIds, demotedItemIds };
}
