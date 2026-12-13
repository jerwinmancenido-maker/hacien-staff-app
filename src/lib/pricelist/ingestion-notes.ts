// Pricelist plan S3 (B3) + typed-product plan §11 G-2 — the
// ingestionPriceNote marker.
//
// When an ingestion (an applied pricelist batch) has price data for an
// Item but the G-2 attach may not write it — the Item's catalogue record
// is not fresh, or the Item has no catalogue record at all (ingestion
// never creates one) — the data is NOT dropped: it is carried by this
// marker on the Item's audit trail, and the Item Website panel shows the
// standing notes so a person can act on them at the pick-and-price pass.
// Notes accumulate, one per batch; clearing them is the person's act at
// that pass, not the ingestion's.

import { writeAudit } from "../audit";
import { db, type Tx } from "../db";

export type IngestionPriceNote = {
  /** The proposed formula price (§4.1), as a fixed-2 string; null when
   * the Item's governing records carry no usable price. */
  figure: string | null;
  /** The state the figure would carry: INDICATIVE, FIRM (a person's
   * firm decision on a designated list), or ON_QUOTATION (no figure). */
  priceState: string;
  /** The committed-source code the attach would have written. */
  specSource: string;
  batchId: string;
  supplierCode: string;
  vendorBrand: string;
};

export async function writeIngestionNote(
  tx: Tx,
  input: { itemId: string; actorId: string; note: IngestionPriceNote },
): Promise<void> {
  await writeAudit(tx, {
    userId: input.actorId,
    entityType: "Item",
    entityId: input.itemId,
    action: "update",
    after: { ingestionPriceNote: { ...input.note } },
  });
}

export type StandingIngestionNote = { note: IngestionPriceNote; at: Date; byId: string | null };

/** The Item's standing ingestion notes, newest first (panel display). */
export async function listIngestionNotes(itemId: string): Promise<StandingIngestionNote[]> {
  const rows = await db.auditLog.findMany({
    where: { entityType: "Item", entityId: itemId },
    orderBy: { at: "desc" },
  });
  const out: StandingIngestionNote[] = [];
  for (const row of rows) {
    const note = (row.after as { ingestionPriceNote?: IngestionPriceNote } | null)?.ingestionPriceNote;
    if (note) out.push({ note, at: row.at, byId: row.userId });
  }
  return out;
}
