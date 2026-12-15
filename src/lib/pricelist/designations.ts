// Pricelist plan §3.3 — committed-source designations.
//
// A pricelist (one import batch) may carry FIRM prices only when Jerwin
// has designated it a committed source. The designation is his act,
// recorded by an admin on his word (or by Jerwin himself): who, when,
// the evidence reference (the chat message that carries his word), and
// the scope. It is revocable; revocation is recorded with its reason.
// Until a designation exists for a batch, nothing sourced from it can
// be FIRM — the catalogue's own write rules read the designation state
// through this service; this module owns the designation record and
// its audit. The review-flag consequence of a revocation (§3.3 +
// §5.3, AT-S4) landed with B5: revoke() runs the event demotion
// (./demotion) inside the same transaction, so a revocation and its
// consequence are never seen apart. The demotion writes no
// designation state — the funnel holds.
//
// Every write is audited (acceptance AT-D2) and gated on
// `manage_settings`: recording a designation is an admin act, never a
// general staff one.
//
// Concurrency (§3.3's one-active invariant): designate() and revoke()
// both take the batch row lock (FOR UPDATE) as the FIRST step inside
// the transaction — the lockCatalogueEntry discipline from the store
// catalogue — and decide on reads taken under that lock, at
// ReadCommitted. Concurrent designate/revoke calls on one batch
// therefore serialise on the batch row; check-then-create can no
// longer interleave into two active designations.

import { Prisma, type CommittedSourceDesignation } from "@prisma/client";
import { writeAudit } from "../audit";
import { db, type Tx } from "../db";
import { can, type PermissionUser } from "../permissions";
import { demoteBatchDependents } from "./demotion";
import { PricelistRuleError } from "./errors";

export type PricelistActor = PermissionUser & { id: string };

export type DesignationInput = {
  batchId: string;
  /** Where Jerwin's word is on record (e.g. "main chat 2026-12-13 00:16 PHT"). */
  evidenceRef: string;
  /** "all rows", or the named sections the designation covers. */
  scope: string;
};

function toPlain(d: CommittedSourceDesignation) {
  return {
    batchId: d.batchId,
    designatedById: d.designatedById,
    designatedAt: d.designatedAt,
    evidenceRef: d.evidenceRef,
    scope: d.scope,
    revokedById: d.revokedById,
    revokedAt: d.revokedAt,
    revokeReason: d.revokeReason,
  };
}

function requireAdmin(actor: PricelistActor): void {
  if (!can(actor, "manage_settings")) {
    throw new PricelistRuleError("Only an admin can record or revoke a committed-source designation.");
  }
}

/** Lock the batch row itself (FOR UPDATE) — the serialisation point for
 * every designation write on that batch. Returns false when the batch
 * does not exist. Mirrors lockCatalogueEntry in the store catalogue. */
async function lockBatchRow(tx: Tx, batchId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT \`id\` FROM \`PricelistImportBatch\` WHERE \`id\` = ${batchId} FOR UPDATE`;
  return rows.length > 0;
}

export class CommittedSourceDesignationService {
  /** Record Jerwin's designation of one import batch as a committed source. */
  async designate(input: DesignationInput, actor: PricelistActor): Promise<CommittedSourceDesignation> {
    requireAdmin(actor);
    const evidenceRef = input.evidenceRef.trim();
    const scope = input.scope.trim();
    if (!evidenceRef) throw new PricelistRuleError("Name where Jerwin's designation is on record.", "evidenceRef");
    if (!scope) throw new PricelistRuleError("Say what the designation covers (all rows, or the named sections).", "scope");
    return db.$transaction(
      async (tx) => {
        // The batch lock comes FIRST and the active-designation check
        // happens under it: a concurrent designate or revoke on this
        // batch queues on the row lock, and the loser re-checks against
        // the state the winner committed.
        const batchExists = await lockBatchRow(tx, input.batchId);
        if (!batchExists) throw new PricelistRuleError("That import batch does not exist.", "batchId");
        // Slice P2-R (full-scope plan §6.2): a retired batch is
        // non-actionable — a designation against it could never be
        // read by an apply (the batch can never apply), so the act
        // refuses it at the door instead of recording a dead letter.
        const batchRow = await tx.pricelistImportBatch.findUnique({
          where: { id: input.batchId },
          select: { status: true },
        });
        if (batchRow?.status === "RETIRED") {
          throw new PricelistRuleError("That import batch is retired — a retired batch cannot be acted on.", "batchId");
        }
        const active = await tx.committedSourceDesignation.findFirst({
          where: { batchId: input.batchId, revokedAt: null },
        });
        if (active) {
          throw new PricelistRuleError(
            "This list already has a committed-source designation. Revoke it before recording a new one.",
            "batchId",
          );
        }
        const created = await tx.committedSourceDesignation.create({
          // designatedById names the recording admin, not Jerwin — the designation is Jerwin's act, on the word carried by evidenceRef.
          data: { batchId: input.batchId, designatedById: actor.id, evidenceRef, scope },
        });
        await writeAudit(tx, {
          userId: actor.id,
          entityType: "CommittedSourceDesignation",
          entityId: created.id,
          action: "create",
          before: null,
          after: toPlain(created),
        });
        return created;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }

  /** Revoke a designation. The record stays; the revocation is stamped on it. */
  async revoke(designationId: string, actor: PricelistActor, reason: string): Promise<CommittedSourceDesignation> {
    requireAdmin(actor);
    const trimmed = reason.trim();
    if (!trimmed) throw new PricelistRuleError("Say why the designation is being revoked.", "reason");
    return db.$transaction(
      async (tx) => {
        const located = await tx.committedSourceDesignation.findUnique({
          where: { id: designationId },
          select: { batchId: true },
        });
        if (!located) throw new PricelistRuleError("That designation does not exist.", "designationId");
        // The same batch-row serialisation as designate(): queue behind
        // any in-flight designate/revoke on this batch, then re-read the
        // designation under the lock — a concurrent revoke that committed
        // while this call waited is seen and refused as already revoked,
        // instead of stamping a second revocation over the first.
        await lockBatchRow(tx, located.batchId);
        const existing = await tx.committedSourceDesignation.findUnique({ where: { id: designationId } });
        if (!existing) throw new PricelistRuleError("That designation does not exist.", "designationId");
        if (existing.revokedAt) throw new PricelistRuleError("That designation is already revoked.", "designationId");
        const updated = await tx.committedSourceDesignation.update({
          where: { id: designationId },
          data: { revokedById: actor.id, revokedAt: new Date(), revokeReason: trimmed },
        });
        // §3.3 + §5.3 (B5, AT-S4): the revocation's consequence lands
        // in the SAME transaction — every Item depending on this
        // batch is review-flagged, and published priced dependents
        // demote, before the revocation can be seen by anyone.
        const demotion = await demoteBatchDependents(tx, located.batchId, actor.id);
        await writeAudit(tx, {
          userId: actor.id,
          entityType: "CommittedSourceDesignation",
          entityId: updated.id,
          action: "update",
          before: toPlain(existing),
          after: {
            ...toPlain(updated),
            flaggedItems: demotion.flaggedItemIds.length,
            demotedItems: demotion.demotedItemIds.length,
          },
        });
        return updated;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }

  /** The batch's live designation, or null when none is in force. */
  async activeForBatch(batchId: string): Promise<CommittedSourceDesignation | null> {
    return db.committedSourceDesignation.findFirst({
      where: { batchId, revokedAt: null },
      orderBy: { designatedAt: "desc" },
    });
  }
}

export const committedSourceDesignations = new CommittedSourceDesignationService();
