// Pricelist plan S3 (build item B3) — the apply command.
//
// Usage:
//   node --experimental-strip-types scripts/apply-pricelist.mts \
//     --batch <batch-id> --actor <admin-user-id> \
//     --decisions <decisions.json> [--review] [--dry-run]
//   node --experimental-strip-types scripts/apply-pricelist.mts \
//     --batch <batch-id> --actor <admin-user-id> --rollback
//
// The flow is review, then apply (plan §3.1.1(b)): --review records a
// person's per-row decisions for a STAGED batch (nothing is written but
// the batch status + journal); a plain run applies EXACTLY the reviewed
// set — changed decisions are refused until re-reviewed. --rollback
// reverses an applied batch as a data-preserving status act.
// --dry-run validates and computes everything, then rolls back.
//
// --retire (slice P2-R, full-scope plan §6.2): retire a STAGED batch
// — an audited admin act; the batch becomes non-actionable and
// invisible to the machinery, and its selection is released so the
// same file and sheet can be staged again. No decisions file.
//
// --phase-b (slice P2-O, §7.4): the batch's SECOND decision set — its
// option rows. With --review it records the Phase B review while the
// batch is STAGED (either set may be reviewed first); a plain run
// applies Phase B, which runs only after the batch's Phase A apply.
// --rollback needs no flag: one rollback reverses both segments
// (Phase B first, §8.1).
//
// The decisions file is a JSON object: { "rows": [ { "rowId": "…",
// "action": "apply" | "skip", "attachToItemId"?: "…",
// "createItem"?: { "unit": "pc", "name"?: "…", "kind"?: "GOODS",
// "brand"?: "…" }, "firm"?: true } ] } — row ids come from the staged
// rows (see the B2 staging report / the batch's PricelistImportRow ids).
import { readFileSync } from "node:fs";
import { db } from "../src/lib/db.ts";
import { pricelistApply, type ApplyDecisions } from "../src/lib/pricelist/apply.ts";
import { pricelistRetire } from "../src/lib/pricelist/retire.ts";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function has(name: string): boolean {
  return process.argv.includes(name);
}

async function main(): Promise<void> {
  const batchId = arg("--batch");
  const actorId = arg("--actor");
  if (!batchId) throw new Error("--batch <batch-id> is required.");
  if (!actorId) throw new Error("--actor <admin-user-id> is required.");
  const actor = await db.user.findUnique({ where: { id: actorId } });
  if (!actor) throw new Error(`No user with id ${actorId}.`);
  if (!actor.isAdmin) throw new Error("The actor must be an Admin — apply is an admin act.");

  // --retire stands alone, checked before any act branch can consume
  // a flag: combined with another act it refuses, never falls through
  // to that act.
  if (has("--retire") && (has("--rollback") || has("--review") || has("--phase-b") || arg("--decisions"))) {
    throw new Error("--retire stands alone: it cannot be combined with --rollback, --review, --phase-b or --decisions.");
  }

  if (has("--rollback")) {
    const report = await pricelistApply.rollbackBatch(batchId, actor);
    console.log(`Batch: ${report.batchId} → ${report.status}`);
    console.log(`Affected Items flagged for review: ${report.affectedItemIds.length}`);
    for (const w of report.warnings) console.log(`Warning: ${w}`);
    return;
  }

  if (has("--retire")) {
    const report = await pricelistRetire.retireBatch(batchId, actor);
    console.log(`Batch: ${report.batchId} → ${report.status}`);
    console.log("Its selection is released: the same file and sheet can be staged again.");
    return;
  }

  const decisionsFile = arg("--decisions");
  if (!decisionsFile) throw new Error("--decisions <decisions.json> is required for --review and apply.");
  const parsed: unknown = JSON.parse(readFileSync(decisionsFile, "utf8"));
  if (typeof parsed !== "object" || parsed === null || !Array.isArray((parsed as { rows?: unknown }).rows)) {
    throw new Error("The decisions file must be a JSON object with a rows array.");
  }
  const decisions = parsed as ApplyDecisions;
  const dryRun = has("--dry-run");

  if (has("--phase-b")) {
    if (has("--review")) {
      const report = await pricelistApply.reviewBatchPhaseB(batchId, decisions, actor, { dryRun });
      console.log(`Batch: ${report.batchId} → ${report.status}`);
      console.log(`Phase B decisions: ${report.decidedRows} rows, digest ${report.digest}`);
      if (dryRun) console.log("Dry run — nothing was written.");
      return;
    }
    const report = await pricelistApply.applyBatchPhaseB(batchId, decisions, actor, { dryRun });
    console.log(`Batch: ${report.batchId} → ${report.status}`);
    console.log(
      `Cost records: ${report.recordsCreated} created, ${report.recordsSuperseded} superseded, ${report.recordsRetired} retired; option Items created: ${report.itemsCreated}; links created: ${report.linksCreated}`,
    );
    for (const u of report.unresolvedLinks) {
      console.log(`Unresolved link: option ${u.optionItemId} → unit row ${u.unitRowId} (${u.unitName ?? u.unitCode ?? "unnamed"})`);
    }
    if (dryRun) console.log("Dry run — everything was rolled back.");
    return;
  }

  if (has("--review")) {
    const report = await pricelistApply.reviewBatch(batchId, decisions, actor, { dryRun });
    console.log(`Batch: ${report.batchId} → ${report.status}`);
    console.log(`Decisions: ${report.decidedRows} rows, digest ${report.digest}`);
    if (dryRun) console.log("Dry run — nothing was written.");
    return;
  }

  const report = await pricelistApply.applyBatch(batchId, decisions, actor, { dryRun });
  console.log(`Batch: ${report.batchId} → ${report.status}`);
  console.log(
    `Cost records: ${report.recordsCreated} created, ${report.recordsSuperseded} superseded, ${report.recordsRetired} retired; Items created: ${report.itemsCreated}`,
  );
  console.log(
    `Catalogue: ${report.attachedItemIds.length} attached, ${report.notedItemIds.length} noted, ${report.demotedItemIds.length} demoted`,
  );
  console.log(`Affected Items flagged for review: ${report.affectedItemIds.length}`);
  if (dryRun) console.log("Dry run — everything was rolled back.");
}

main()
  .then(async () => {
    await db.$disconnect();
  })
  .catch(async (err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    await db.$disconnect();
    process.exit(1);
  });
