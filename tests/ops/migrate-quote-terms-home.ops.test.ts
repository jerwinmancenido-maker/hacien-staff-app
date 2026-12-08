// Operator runner for the O4 quote-terms migration (Settings PR 7) —
// the proven execution vehicle on this desk: the repo's bare-node
// .mts scripts do not run here (their import chains use extensionless
// specifiers the strip-types runner cannot resolve — pre-existing,
// the seed/prune scripts share it), while this runner executes the
// very same module (src/lib/settings/quote-terms-migration.ts)
// through the repo's test runner.
//
// It is SKIPPED in every normal run and in the gate. It executes only
// when explicitly armed, against whatever DATABASE_URL points at:
//
//   RUN_QUOTE_TERMS_MIGRATION=1 MIGRATION_ACTOR_ID=<admin-user-id> \
//   DATABASE_URL=<target-db-url> \
//   npx vitest run tests/ops/migrate-quote-terms-home.ops.test.ts --project unit
//
// Add MIGRATION_DRY_RUN=1 to report without writing. A conflict
// (the home already holds different text) fails the run — nothing is
// written and the operator decides. The actor must be an existing
// Admin; both settings versions and their audit rows carry the actor.
import { describe, expect, it } from "vitest";

const armed = process.env.RUN_QUOTE_TERMS_MIGRATION === "1";

describe.skipIf(!armed)("OPS — migrate quote terms home (armed runs only)", () => {
  it("runs the migration against DATABASE_URL", async () => {
    const actorId = process.env.MIGRATION_ACTOR_ID;
    if (!actorId) throw new Error("MIGRATION_ACTOR_ID is required — the migration requires a named acting Admin.");
    const { db } = await import("@/lib/db");
    const { writeAudit } = await import("@/lib/audit");
    const { prismaSettingsStore } = await import("@/lib/settings");
    const { formatQuoteTermsMigrationReport, migrateQuoteTermsHome } = await import(
      "@/lib/settings/quote-terms-migration"
    );
    const actor = await db.user.findUnique({ where: { id: actorId } });
    if (!actor) throw new Error(`No user with id ${actorId} exists.`);
    if (!actor.isAdmin) throw new Error(`User ${actorId} (${actor.name}) is not an Admin — the migration refuses to run.`);
    const report = await db.$transaction(async (tx) =>
      migrateQuoteTermsHome(prismaSettingsStore(tx), actor.id, {
        dryRun: process.env.MIGRATION_DRY_RUN === "1",
        onSave: async (save) => {
          await writeAudit(tx, {
            userId: actor.id,
            entityType: "Settings",
            entityId: save.version.id,
            action: "settings_change",
            before: { [save.key]: save.version.before },
            after: { [save.key]: save.version.after },
            diff: false,
          });
        },
      }),
    );
    console.log(formatQuoteTermsMigrationReport(report));
    expect(report.status).not.toBe("conflict");
    await db.$disconnect();
  });
});
