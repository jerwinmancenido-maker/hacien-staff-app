// Pricelist — the retire act (full-scope plan §6.2, slice P2-R).
//
// An audited admin act retiring a STAGED import batch. The live pass
// (§8 step 3) retires the 8 superseded Route-C batches with it,
// immediately after the pre-change backup, before the transfer lands
// the programme's proven set with the same selections.
//
// A RETIRED batch, in exactly the plan's terms:
// - NON-ACTIONABLE at every door: review, Phase B review, apply,
//   Phase B apply, rollback, restore, bulk-confirm, re-classify,
//   re-label and designation all refuse it (each door's own status
//   guard does the refusing; the restore and designation doors name
//   RETIRED expressly, the rest admit only the live statuses).
// - INVISIBLE to the machinery: the governing-set computation (§5.1
//   reads APPLIED batches only), the ordering guard (APPLIED only),
//   the REMOVED comparison (its predecessor is the lineage's latest
//   APPLIED batch) and the folded-set universe loaders (their batch
//   status filters exclude RETIRED) never see it.
// - RELEASED from the selection-key guard: selectionKey is a
//   GENERATED column — the database computes it from the batch's
//   own triple for every non-RETIRED row and NULL for a RETIRED
//   one — so this act's status flip releases the selection in the
//   same statement: neither the staging service's guard lookup
//   (which also filters RETIRED) nor the database unique index
//   blocks a later batch — or the §8 transfer — carrying the same
//   selection. No writer can stand outside the guarantee from the
//   other side either: the column accepts no written value, so a
//   transferred batch carries its computed key by construction.
// - Two dispositions, stated so they are not mistaken for doors
//   left open: a designation recorded while the batch was STAGED
//   is NOT revoked by retirement (revoke is its own audited act;
//   the designation can never be consumed — the batch can never
//   apply — and a staged batch has no dependents to demote); and
//   the lineage machinery's READS (pair lineage listings, merge
//   previews) still count a retired batch — visibility, not
//   action: its label and file name remain lineage history, which
//   is what lets a later same-file staging join without a
//   different-file-name confirmation.
// - VISIBLE: the batch stays on the /pricelist page in its retired
//   state (§6.4), and this act is audit-logged with actor + batch.
//
// The act is STAGED-only: a REVIEWED batch's review is a person's
// recorded decision set, and an APPLIED batch's history is reversed
// by rollback, not erased by retirement. Retirement is one-way —
// the plan names no un-retire for batches (the lineage ladder's
// un-retire is a different act, on lineages).

import { Prisma } from "@prisma/client";
import { writeAudit } from "../audit";
import { can } from "../permissions";
import { db, type Tx } from "../db";
import type { PricelistActor } from "./designations";
import { PricelistRuleError } from "./errors";
import { refreshStaleMarkings } from "./lineage";
import { lockPairBatchRows } from "./pair-lock";

const TX_OPTS = {
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
  timeout: 120_000,
  maxWait: 10_000,
} as const;

function requireAdmin(actor: PricelistActor): void {
  if (!can(actor, "manage_settings")) {
    throw new PricelistRuleError("Only an admin can retire a pricelist import batch.");
  }
}

export interface RetireBatchResult {
  batchId: string;
  status: "RETIRED";
  retiredAt: Date;
}

export class PricelistRetireService {
  /** Retire one STAGED batch. The pair lock serialises the act
   * against every other lineage-sensitive act of the pair (the
   * amendment's one-lock rule); the status is re-read under it, so
   * a batch reviewed or applied in the meantime is refused on its
   * true state, never on the probe's. */
  async retireBatch(batchId: string, actor: PricelistActor): Promise<RetireBatchResult> {
    requireAdmin(actor);
    const probe = await db.pricelistImportBatch.findUnique({ where: { id: batchId } });
    if (!probe) throw new PricelistRuleError("That import batch does not exist.", "batchId");
    return db.$transaction(async (tx: Tx) => {
      await lockPairBatchRows(tx, probe.supplierCode, probe.vendorBrand);
      const batch = await tx.pricelistImportBatch.findUniqueOrThrow({ where: { id: batchId } });
      if (batch.status === "RETIRED") {
        throw new PricelistRuleError("That import batch is already retired.", "batchId");
      }
      if (batch.status !== "STAGED") {
        throw new PricelistRuleError(
          `Only a staged batch can be retired — this batch is ${batch.status.toLowerCase().replace("_", " ")}. ` +
            (batch.status === "REVIEWED"
              ? "Its review stands as recorded; apply it and roll it back, or leave it reviewed."
              : batch.status === "APPLIED"
                ? "An applied batch is reversed by rollback, not retired."
                : "It has already left the staged state for good."),
          "batchId",
        );
      }
      const retiredAt = new Date();
      await tx.pricelistImportBatch.update({
        where: { id: batchId },
        data: { status: "RETIRED", retiredById: actor.id, retiredAt },
      });
      await writeAudit(tx, {
        userId: actor.id,
        entityType: "PricelistImportBatch",
        entityId: batchId,
        action: "update",
        before: { status: "STAGED", selectionKey: batch.selectionKey },
        after: { status: "RETIRED", retiredById: actor.id, retiredAt: retiredAt.toISOString(), selectionReleased: true },
      });
      // The marking pass every state-changing act of a pair runs:
      // the retired batch's staged rows leave the folded-set
      // universe, so a pending sibling's snapshot limbs are
      // re-evaluated against the state as it now stands.
      await refreshStaleMarkings(tx, batch.supplierCode, batch.vendorBrand, batchId);
      return { batchId, status: "RETIRED" as const, retiredAt };
    }, TX_OPTS);
  }
}

export const pricelistRetire = new PricelistRetireService();
