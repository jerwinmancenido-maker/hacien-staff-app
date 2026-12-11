// O4 relocation — operator script (Settings plan §6.4; Settings PR 7).
//
// Moves the stored default quote terms text from its legacy home
// (print.quoteTerms) to its single home in the Quote terms section
// (quotes.quoteTerms) and clears the legacy leaf, via
// src/lib/settings/quote-terms-migration.ts. Idempotent; a conflict
// (the home already holds different text) writes nothing and exits 2.
//
// Usage:
//   node --experimental-strip-types scripts/migrate-quote-terms-home.mts \
//     --actor <admin-user-id> [--dry-run]
//
// NOTE (PR 7 review): on this desk the bare-node strip-types runner
// cannot resolve the extensionless imports in this script's chain
// (pre-existing — the seed/prune scripts share it). The proven
// execution vehicle is the armed ops runner, which executes the same
// module through the repo's test runner:
//   RUN_QUOTE_TERMS_MIGRATION=1 MIGRATION_ACTOR_ID=<admin-user-id> \
//   DATABASE_URL=<target-db-url> \
//   npx vitest run tests/ops/migrate-quote-terms-home.ops.test.ts --project unit
//
// The acting Admin is REQUIRED: the run refuses to start without one,
// and the two settings versions it writes (and their audit rows) carry
// that actor.
import { db } from "../src/lib/db.ts";
import { writeAudit } from "../src/lib/audit.ts";
import { prismaSettingsStore } from "../src/lib/settings/index.ts";
import {
  formatQuoteTermsMigrationReport,
  migrateQuoteTermsHome,
} from "../src/lib/settings/quote-terms-migration.ts";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const actorId = arg("--actor");
  const dryRun = process.argv.includes("--dry-run");
  if (!actorId) {
    throw new Error("Pass --actor <admin-user-id> — the migration requires a named acting Admin.");
  }
  const actorRow = await db.user.findUnique({ where: { id: actorId } });
  if (!actorRow) throw new Error(`No user with id ${actorId} exists.`);
  if (!actorRow.isAdmin) throw new Error(`User ${actorId} (${actorRow.name}) is not an Admin — the migration refuses to run.`);

  const report = await db.$transaction(async (tx) => {
    return migrateQuoteTermsHome(prismaSettingsStore(tx), actorRow.id, {
      dryRun,
      onSave: async (save) => {
        await writeAudit(tx, {
          userId: actorRow.id,
          entityType: "Settings",
          entityId: save.version.id,
          action: "settings_change",
          before: { [save.key]: save.version.before },
          after: { [save.key]: save.version.after },
          diff: false,
        });
      },
    });
  });
  console.log(formatQuoteTermsMigrationReport(report));
  if (report.status === "conflict") process.exitCode = 2;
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
