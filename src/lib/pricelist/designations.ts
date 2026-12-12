// Pricelist plan §3.3 — committed-source designations.
//
// A pricelist (one import batch) may carry FIRM prices only when Jerwin
// has designated it a committed source. The designation is his act,
// recorded by an admin on his word (or by Jerwin himself): who, when,
// the evidence reference (the chat message that carries his word), and
// the scope. It is revocable; revocation is recorded with its reason.
// Until a designation exists for a batch, nothing sourced from it can
// be FIRM — the catalogue's own write rules read the designation state
// through this service from B5 on; this module owns the record and its
// audit, nothing else. (The review-flag consequence of a revocation is
// an event-demotion act — plan §5.3, build item B5 — not a side effect
// buried in this write.)
//
// Every write is audited (acceptance AT-D2) and gated on
// `manage_settings`: recording a designation is an admin act, never a
// general staff one.

import type { CommittedSourceDesignation } from "@prisma/client";
import { writeAudit } from "../audit";
import { db } from "../db";
import { can, type PermissionUser } from "../permissions";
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

export class CommittedSourceDesignationService {
  /** Record Jerwin's designation of one import batch as a committed source. */
  async designate(input: DesignationInput, actor: PricelistActor): Promise<CommittedSourceDesignation> {
    requireAdmin(actor);
    const evidenceRef = input.evidenceRef.trim();
    const scope = input.scope.trim();
    if (!evidenceRef) throw new PricelistRuleError("Name where Jerwin's designation is on record.", "evidenceRef");
    if (!scope) throw new PricelistRuleError("Say what the designation covers (all rows, or the named sections).", "scope");
    return db.$transaction(async (tx) => {
      const batch = await tx.pricelistImportBatch.findUnique({ where: { id: input.batchId } });
      if (!batch) throw new PricelistRuleError("That import batch does not exist.", "batchId");
      const active = await tx.committedSourceDesignation.findFirst({
        where: { batchId: batch.id, revokedAt: null },
      });
      if (active) {
        throw new PricelistRuleError(
          "This list already has a committed-source designation. Revoke it before recording a new one.",
          "batchId",
        );
      }
      const created = await tx.committedSourceDesignation.create({
        data: { batchId: batch.id, designatedById: actor.id, evidenceRef, scope },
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
    });
  }

  /** Revoke a designation. The record stays; the revocation is stamped on it. */
  async revoke(designationId: string, actor: PricelistActor, reason: string): Promise<CommittedSourceDesignation> {
    requireAdmin(actor);
    const trimmed = reason.trim();
    if (!trimmed) throw new PricelistRuleError("Say why the designation is being revoked.", "reason");
    return db.$transaction(async (tx) => {
      const existing = await tx.committedSourceDesignation.findUnique({ where: { id: designationId } });
      if (!existing) throw new PricelistRuleError("That designation does not exist.", "designationId");
      if (existing.revokedAt) throw new PricelistRuleError("That designation is already revoked.", "designationId");
      const updated = await tx.committedSourceDesignation.update({
        where: { id: designationId },
        data: { revokedById: actor.id, revokedAt: new Date(), revokeReason: trimmed },
      });
      await writeAudit(tx, {
        userId: actor.id,
        entityType: "CommittedSourceDesignation",
        entityId: updated.id,
        action: "update",
        before: toPlain(existing),
        after: toPlain(updated),
      });
      return updated;
    });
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
