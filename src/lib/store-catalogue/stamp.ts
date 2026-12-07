// The stamping funnel (catalogue plan §3.4, settlement X1/G1): one function
// assigns the next syncSeq from the single counter row and writes it onto
// the catalogue entry, appending the ChangeLog row with the post-change
// lifecycle. Lock discipline: the counter row is locked LAST, in the
// caller's transaction's final phase — callers do their own row writes
// first and call this immediately before commit. A rolled-back change
// consumes no visible position. Stamping never touches the epoch.

import type { Tx } from "../db";

export const COUNTER_ID = "singleton";

/** Lock the counter row (FOR UPDATE) and read its current pair. */
export async function lockSyncCounter(tx: Tx): Promise<{ value: bigint; epoch: string }> {
  const rows = await tx.$queryRaw<{ value: bigint; epoch: string }[]>`
    SELECT \`value\`, \`epoch\` FROM \`StoreCatalogueSyncCounter\` WHERE \`id\` = ${COUNTER_ID} FOR UPDATE`;
  const row = rows[0];
  if (!row) throw new Error("The store catalogue sync counter row is missing — the catalogue migration seeds it. Restore it before stamping.");
  return { value: BigInt(row.value), epoch: row.epoch };
}

export async function readSyncCounter(tx: Tx): Promise<{ value: bigint; epoch: string }> {
  const row = await tx.storeCatalogueSyncCounter.findUnique({ where: { id: COUNTER_ID } });
  if (!row) throw new Error("The store catalogue sync counter row is missing — the catalogue migration seeds it.");
  return { value: row.value, epoch: row.epoch };
}

export type RemovedReason = "deactivated" | "hidden" | "unpublished";

/** The served-set test (catalogue plan §5.2): published AND Item active AND
 * availability ≠ HIDDEN. For Shelf-2 records the Item condition is vacuous. */
export function isServed(record: { publishedAt: Date | null; availability: string }, item: { active: boolean } | null): boolean {
  if (!record.publishedAt) return false;
  if (record.availability === "HIDDEN") return false;
  if (item && !item.active) return false;
  return true;
}

export async function stampCatalogueChange(
  tx: Tx,
  catalogueItemId: string,
  opts?: { removedReason?: RemovedReason },
): Promise<bigint> {
  const counter = await lockSyncCounter(tx);
  const next = counter.value + 1n;
  await tx.storeCatalogueSyncCounter.update({ where: { id: COUNTER_ID }, data: { value: next } });
  const entry = await tx.storeCatalogueItem.update({ where: { id: catalogueItemId }, data: { syncSeq: next } });
  const item = entry.itemId ? await tx.item.findUnique({ where: { id: entry.itemId }, select: { active: true } }) : null;
  const live = isServed(entry, item);
  let removedReason: RemovedReason | null = null;
  if (!live) {
    removedReason =
      opts?.removedReason ??
      (entry.publishedAt && item && !item.active ? "deactivated" : entry.publishedAt && entry.availability === "HIDDEN" ? "hidden" : "unpublished");
  }
  await tx.storeCatalogueChangeLog.create({
    data: { catalogueItemId, syncSeq: next, lifecycle: live ? "live" : "removed", removedReason },
  });
  return next;
}

/**
 * The deciding served-set SKU check for the final phase. Entry
 * transactions (publish, unhide, reactivation) run READ COMMITTED, so a
 * plain read made AFTER the counter lock is held sees the latest
 * committed state — every competing entry needed the same counter lock
 * to stamp, so any entry that committed before this check is visible,
 * and any still in flight has not entered yet and will see this entry
 * when its own final phase runs. It deliberately takes NO row locks on
 * other entries: locking them would deadlock against their entry writes.
 * Returns the holding record's id, or null when the SKU is free.
 */
export async function servedSkuHolderIdLocked(tx: Tx, sku: string, exceptRecordId: string): Promise<string | null> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT c.\`id\` FROM \`StoreCatalogueItem\` c JOIN \`Item\` i ON i.\`id\` = c.\`itemId\`
    WHERE c.\`publishedAt\` IS NOT NULL AND c.\`availability\` <> 'HIDDEN' AND i.\`active\` = 1
      AND i.\`sku\` = ${sku} AND c.\`id\` <> ${exceptRecordId}`;
  return rows[0]?.id ?? null;
}
