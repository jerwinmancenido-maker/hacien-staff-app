// Retention for the sync feed's change history (sync plan §3.2/§6.3):
// tombstones and sequence history are retained for at least 90 days.
// This prune is the retention job the build confirms: it deletes
// change rows older than the retention window — except, per entry, the
// newest row at or below the prune boundary, which is the row that
// still answers "was this record in the served set?" for a cursor
// sitting exactly on the boundary — and advances the counter's
// floorSeq to that boundary. A cursor below floorSeq can no longer be
// honoured exactly and is refused 409 cursor_expired (§3.2), which is
// what "the oldest retained position" means after pruning.
//
// Deletes run one row at a time through the app's delete-allowance
// gate, scoped to exactly this table — the same sanctioned pattern the
// catalogue service uses for its child rows. Nothing else in the app
// deletes change history.

import { deleteAllowanceGate } from "../no-delete";
import { DELETE_ALLOWANCE_KEY } from "../delete-allowance-key";
import { db } from "../db";
import { COUNTER_ID, lockSyncCounter } from "./stamp";

const withDeleteAllowance = deleteAllowanceGate[DELETE_ALLOWANCE_KEY];
const CHANGE_HISTORY_MODELS = ["StoreCatalogueChange"] as const;

export const SYNC_RETENTION_DAYS = 90;

export type SyncPruneReport = {
  /** The boundary the floor advanced to (null when nothing was old enough to prune). */
  boundarySeq: bigint | null;
  deletedRows: number;
  floorSeq: bigint;
};

export async function pruneStoreCatalogueChangeHistory(
  now: Date = new Date(),
  retentionDays: number = SYNC_RETENTION_DAYS,
): Promise<SyncPruneReport> {
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
  const oldest = await db.storeCatalogueChange.aggregate({
    where: { at: { lt: cutoff } },
    _max: { syncSeq: true },
  });
  const boundary = oldest._max.syncSeq;
  if (boundary === null) {
    const counter = await db.storeCatalogueSyncCounter.findUnique({ where: { id: COUNTER_ID } });
    return { boundarySeq: null, deletedRows: 0, floorSeq: counter?.floorSeq ?? 0n };
  }

  return db.$transaction(async (tx) => {
    await lockSyncCounter(tx);
    const counter = await tx.storeCatalogueSyncCounter.findUnique({ where: { id: COUNTER_ID } });
    if (!counter) throw new Error("The store catalogue sync counter row is missing — the catalogue migration seeds it.");

    // The carried row per entry: the newest row at or below the
    // boundary. It survives the prune so membership at the boundary
    // stays exactly answerable.
    const carrierEntries = await tx.storeCatalogueChange.findMany({
      where: { syncSeq: { lte: boundary } },
      select: { catalogueItemId: true },
      distinct: ["catalogueItemId"],
    });
    const carriedIds = new Set<string>();
    for (const { catalogueItemId } of carrierEntries) {
      const carried = await tx.storeCatalogueChange.findFirst({
        where: { catalogueItemId, syncSeq: { lte: boundary } },
        orderBy: { syncSeq: "desc" },
        select: { id: true },
      });
      if (carried) carriedIds.add(carried.id);
    }

    const doomed = await tx.storeCatalogueChange.findMany({
      where: { syncSeq: { lt: boundary }, id: { notIn: [...carriedIds] } },
      select: { id: true },
    });
    let deletedRows = 0;
    if (doomed.length > 0) {
      await withDeleteAllowance(CHANGE_HISTORY_MODELS, async () => {
        for (const row of doomed) {
          await tx.storeCatalogueChange.delete({ where: { id: row.id } });
          deletedRows++;
        }
      });
    }

    const floorSeq = counter.floorSeq > boundary ? counter.floorSeq : boundary;
    if (floorSeq !== counter.floorSeq) {
      await tx.storeCatalogueSyncCounter.update({ where: { id: COUNTER_ID }, data: { floorSeq } });
    }
    return { boundarySeq: boundary, deletedRows, floorSeq };
  });
}
