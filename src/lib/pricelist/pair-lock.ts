// Pricelist — the shared batch-row locks (hash-guard amendment §5
// item 5: ONE pair lock serialises every lineage-sensitive act).
//
// lockBatchRow — the single batch row (FOR UPDATE). The serialisation
// point for the designation service's writes on that batch
// (designations.ts keeps its own copy; the amendment leaves the
// designation funnel's locking exactly as shipped).
//
// lockPairBatchRows — EVERY batch row of one (supplierCode,
// vendorBrand) pair, in id order. Born in apply.ts for the review
// act's one-REVIEWED-per-pair invariant (S3 fix round, Major A); the
// amendment adopts it for staging's lineage decision, re-classification,
// re-label, lineage-merge, retire-lineage and un-retire, and apply /
// rollback adopt it in place of their shipped single-row lock — one
// lock, one acquisition order (all of the pair's batch rows, id
// order), so no interleaving and no lock-order inversion. The stable
// id order keeps concurrent pair locks deadlock-free; single-row acts
// (designation) hold at most one of these rows and never wait on a
// second batch row, so they cannot form a lock cycle with it.

import type { Tx } from "../db";

/** Lock the batch row itself (FOR UPDATE). Returns false when the
 * batch does not exist. */
export async function lockBatchRow(tx: Tx, batchId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT \`id\` FROM \`PricelistImportBatch\` WHERE \`id\` = ${batchId} FOR UPDATE`;
  return rows.length > 0;
}

/** Lock EVERY batch row of one (supplierCode, vendorBrand) pair, in
 * id order — see the module header. */
export async function lockPairBatchRows(tx: Tx, supplierCode: string, vendorBrand: string): Promise<void> {
  await tx.$queryRaw<{ id: string }[]>`
    SELECT \`id\` FROM \`PricelistImportBatch\`
    WHERE \`supplierCode\` = ${supplierCode} AND \`vendorBrand\` = ${vendorBrand}
    ORDER BY \`id\` FOR UPDATE`;
}
