// Store catalogue sync — the change-history retention prune
// (sync plan §3.2/§6.3: tombstones and sequence history are retained
// for at least 90 days; this job is the retention job the build
// confirms).
//
// Usage:
//   node --experimental-strip-types scripts/prune-store-catalogue-sync.mts [--days 90]
//
// Deletes change rows older than the retention window — keeping, per
// entry, the newest row at or below the prune boundary — and advances
// the sync counter's floorSeq to the boundary. Cursors below the new
// floor are refused 409 cursor_expired from then on; the website's
// recovery is a full sync. Safe to re-run: a run with nothing old
// enough to prune changes nothing.
import { db } from "../src/lib/db.ts";
import { pruneStoreCatalogueChangeHistory, SYNC_RETENTION_DAYS } from "../src/lib/store-catalogue/sync-retention.ts";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const daysRaw = arg("--days");
  const days = daysRaw === undefined ? SYNC_RETENTION_DAYS : Number(daysRaw);
  if (!Number.isInteger(days) || days < 1) throw new Error("--days must be a whole number of at least 1.");
  const report = await pruneStoreCatalogueChangeHistory(new Date(), days);
  if (report.boundarySeq === null) {
    console.log(`Nothing old enough to prune. Floor stays at ${report.floorSeq}.`);
  } else {
    console.log(
      `Pruned ${report.deletedRows} change row(s) below sequence ${report.boundarySeq}. ` +
        `Oldest honoured cursor position (floorSeq) is now ${report.floorSeq}.`,
    );
  }
  await db.$disconnect();
}

main().catch(async (e) => {
  console.error(e instanceof Error ? e.message : e);
  await db.$disconnect().catch(() => undefined);
  process.exit(1);
});
