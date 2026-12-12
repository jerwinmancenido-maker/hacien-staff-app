// Pricelist plan §3.1.2 + §11 item 4 — the review flag.
//
// The flag is a separate boolean on the catalogue record, never a
// priceState: apply/rollback (B3) set it on affected Items, and a
// person's review clears it. These two primitives own ONLY the flag
// fields. Demoting a flagged record to ON_QUOTATION is a separate act
// (the apply transaction in B3, the sweep in B6) — never a side effect
// hidden inside the flag write, so the flag can also be set on records
// that carry no public price without changing what the store shows.

import type { Tx } from "../db";

export async function setReviewFlag(tx: Tx, catalogueItemId: string, batchId: string): Promise<void> {
  await tx.storeCatalogueItem.update({
    where: { id: catalogueItemId },
    data: { reviewFlag: true, reviewFlaggedAt: new Date(), reviewFlagBatchId: batchId },
  });
}

export async function clearReviewFlag(tx: Tx, catalogueItemId: string): Promise<void> {
  await tx.storeCatalogueItem.update({
    where: { id: catalogueItemId },
    data: { reviewFlag: false, reviewFlaggedAt: null, reviewFlagBatchId: null },
  });
}
