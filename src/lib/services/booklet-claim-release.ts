// Booklet serial claim release (finding 1645): BookletSerialClaim rows are
// append-only, so a claim whose document was hard-deleted would block its
// serial forever. This service is the one release path: an active Admin may
// release a claim only when no live document and no active spoiled row holds
// the number, always with a mandatory reason, always audited.
//
// Deliberately NO booklet-range check: claim existence + the holder guard is
// the rule (ranges can be reconfigured after a claim exists).

import type { BookletType } from "@prisma/client";
import { db, type Tx } from "../db";
import { writeAudit, type AuditEntityType } from "../audit";
import { assertCanReleaseBookletClaim } from "../permissions";
import { DELETE_ALLOWANCE_KEY } from "../delete-allowance-key";
import { DocRuleError, DOC_TX, withTxRetry } from "../documents/common";
import { deleteAllowanceGate } from "../no-delete";
import { formatBookletNumber, parseBookletSerial } from "../billing/booklet";
import type { BookletActor } from "./booklet";

/** The gate's run method, reachable only via DELETE_ALLOWANCE_KEY. */
const withDeleteAllowance = deleteAllowanceGate[DELETE_ALLOWANCE_KEY];

export type ReleaseBookletClaimInput = {
  type: BookletType;
  number: number;
  reason: string;
};

/** One job: release one orphaned booklet serial claim under the holder guard. */
export class BookletClaimRelease {
  constructor(private readonly actor: BookletActor) {}

  async release(input: ReleaseBookletClaimInput) {
    assertCanReleaseBookletClaim(this.actor);

    const reason = (input.reason ?? "").trim();
    if (!reason) {
      throw new DocRuleError("Reason is required.", "reason");
    }
    if (!Number.isInteger(input.number) || input.number < 1) {
      throw new DocRuleError("Enter a whole booklet number.", "number");
    }
    const { type, number } = input;

    return withTxRetry(() =>
      db.$transaction(async (tx) => {
        // Lock the claim row itself, then re-read state inside the tx: two
        // simultaneous releases serialize here, and the loser re-reads after
        // the winner commits and finds no claim (clean refusal, one audit row).
        await this.lockClaimRow(tx, type, number);

        const claim = await tx.bookletSerialClaim.findUnique({
          where: { type_number: { type, number } },
        });
        if (!claim) {
          throw new DocRuleError(
            `${type} no. ${formatBookletNumber(number)} has no claim to release.`,
            "number",
          );
        }

        await this.assertNoLiveDocument(tx, type, number);
        await this.assertNoActiveSpoiledRow(tx, type, number);

        // The app's second gated delete path (coordinator decision, finding
        // 1645): the gate is scoped to BookletSerialClaim only, inside this
        // transaction, mirroring document-delete.ts.
        await withDeleteAllowance(["BookletSerialClaim"], async () => {
          await tx.bookletSerialClaim.delete({
            where: { type_number: { type, number } },
          });
        });

        await writeAudit(tx, {
          userId: this.actor.id,
          // "BookletSerialClaim" fits AuditLog.entityType VarChar(40); the
          // AuditEntityType union predates this entity, so widen locally.
          entityType: "BookletSerialClaim" as AuditEntityType,
          entityId: `${type}-${number}`,
          action: "delete",
          before: { type, number },
          after: { type, number, reason },
          diff: false,
        });

        return { type, number };
      }, DOC_TX),
    );
  }

  /** Row lock on the claim itself (mirrors lockSiBookletNumber's FOR UPDATE style). */
  private async lockClaimRow(tx: Tx, type: BookletType, number: number) {
    await tx.$queryRaw`SELECT \`number\` FROM \`BookletSerialClaim\` WHERE \`type\` = ${type} AND \`number\` = ${number} FOR UPDATE`;
  }

  /**
   * A live document = a document row that EXISTS in any status (a VOID
   * billing/collection/delivery still consumed its number — void keeps the
   * claim by design; only hard-deleted documents orphan a claim).
   */
  private async assertNoLiveDocument(tx: Tx, type: BookletType, number: number) {
    const label = `${type} no. ${formatBookletNumber(number)}`;
    if (type === "SI") {
      const billing = await tx.billing.findFirst({
        where: { invoiceNo: number },
        select: { id: true, number: true },
      });
      if (billing) {
        throw new DocRuleError(
          `${label} cannot be released: billing ${billing.number} still holds this number.`,
          "number",
        );
      }
    } else if (type === "DR") {
      const deliveries = await tx.delivery.findMany({
        select: { id: true, drNumber: true },
      });
      const holder = deliveries.find((d) => parseBookletSerial(d.drNumber) === number);
      if (holder) {
        throw new DocRuleError(
          `${label} cannot be released: delivery ${holder.drNumber} still holds this number.`,
          "number",
        );
      }
    } else {
      const collections = await tx.collection.findMany({
        where: { receiptNo: { not: null } },
        select: { id: true, number: true, receiptNo: true },
      });
      const holder = collections.find((c) => parseBookletSerial(c.receiptNo) === number);
      if (holder) {
        throw new DocRuleError(
          `${label} cannot be released: collection ${holder.number} still holds this number.`,
          "number",
        );
      }
    }
  }

  /** An active spoiled row = SpoiledBookletNumber for (type, number) with voidedAt NULL. */
  private async assertNoActiveSpoiledRow(tx: Tx, type: BookletType, number: number) {
    const spoiled = await tx.spoiledBookletNumber.findFirst({
      where: { type, number, voidedAt: null },
      select: { id: true },
    });
    if (spoiled) {
      throw new DocRuleError(
        `${type} no. ${formatBookletNumber(number)} cannot be released: an active spoiled record still holds this number.`,
        "number",
      );
    }
  }
}

/** Thin wrapper the server action calls. */
export async function releaseBookletSerialClaim(input: ReleaseBookletClaimInput, actor: BookletActor) {
  return new BookletClaimRelease(actor).release(input);
}
