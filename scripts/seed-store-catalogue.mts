// Store Catalogue PR 5 — the seed script (catalogue plan §6 PR 5).
//
// Usage:
//   node --experimental-strip-types scripts/seed-store-catalogue.mts \
//     --file <store-entries.json> --actor <admin-user-id> [--dry-run]
//
// The file is a JSON array of the Website lane's store entries (the
// interim data file's then-current state, frozen as JSON — item-source
// clause (h)). The acting Admin is REQUIRED: the run refuses to start
// without one, and every seeded audit row carries that actor. A dry run
// writes nothing and names what would happen per entry.
import { readFileSync } from "node:fs";
import { db } from "../src/lib/db.ts";
import { formatSeedReport, runStoreCatalogueSeed } from "../src/lib/store-catalogue/seed.ts";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const file = arg("--file");
  const actorId = arg("--actor");
  const dryRun = process.argv.includes("--dry-run");
  if (!file) throw new Error("Pass --file <store-entries.json>.");
  if (!actorId) {
    throw new Error(
      "Pass --actor <admin-user-id> — the seed requires a named acting Admin; every seeded audit row carries that actor.",
    );
  }
  const actorRow = await db.user.findUnique({ where: { id: actorId } });
  if (!actorRow) throw new Error(`No user with id ${actorId} exists.`);
  if (!actorRow.isAdmin) throw new Error(`User ${actorId} (${actorRow.name}) is not an Admin — the seed refuses to run.`);
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(parsed)) throw new Error("The seed file must be a JSON array of store entries.");
  const report = await runStoreCatalogueSeed(parsed, actorRow, { dryRun });
  console.log(formatSeedReport(report));
}

main()
  .then(async () => {
    await db.$disconnect();
  })
  .catch(async (e) => {
    console.error(e instanceof Error ? e.message : e);
    await db.$disconnect().catch(() => undefined);
    process.exit(1);
  });
