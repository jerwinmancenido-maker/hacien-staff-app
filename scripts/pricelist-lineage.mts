// Pricelist plan — the lineage command (hash-guard amendment §4/§5).
//
// Usage:
//   npm run db:pricelist-lineage -- coverage [--supplier <code>] [--brand <brand>]
//   npm run db:pricelist-lineage -- reclassify --batch <batch-id> --actor <admin-user-id>
//   npm run db:pricelist-lineage -- relabel --batch <batch-id> --actor <admin-user-id> \
//     (--to <existing-label> | --to-new <new-label>)
//   npm run db:pricelist-lineage -- merge-preview --supplier <code> --brand <brand> \
//     --from <source-label> --into <target-label>
//   npm run db:pricelist-lineage -- merge --supplier <code> --brand <brand> \
//     --from <source-label> --into <target-label> --digest <preview-digest> --actor <admin-user-id>
//   npm run db:pricelist-lineage -- retire-preview --supplier <code> --brand <brand> --label <label>
//   npm run db:pricelist-lineage -- retire --supplier <code> --brand <brand> \
//     --label <label> --digest <preview-digest> --actor <admin-user-id>
//   npm run db:pricelist-lineage -- unretire --supplier <code> --brand <brand> \
//     --label <label> --actor <admin-user-id>
//
// The correction ladder's acts, service + CLI like the rest of the
// pipeline. Merge and retire are digest-bound: run the *-preview
// first, read what will change, then confirm with its digest — any
// change to the enumerated state in between refuses the act.
// Coverage is read-only and needs no actor: every batch of a pair
// with its designation state, grouped by source file name and by
// lineage, so partial coverage is visible at designation time.
import { db } from "../src/lib/db.ts";
import { lineageDisplayLabel, pricelistLineage } from "../src/lib/pricelist/lineage.ts";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function need(name: string): string {
  const value = arg(name);
  if (!value) throw new Error(`${name} is required for this command.`);
  return value;
}

async function adminActor() {
  const actorId = arg("--actor");
  if (!actorId) {
    throw new Error("Pass --actor <admin-user-id> — lineage acts require a named acting Admin; the audit rows carry that actor.");
  }
  const actorRow = await db.user.findUnique({ where: { id: actorId } });
  if (!actorRow) throw new Error(`No user with id ${actorId} exists.`);
  if (!actorRow.isAdmin) throw new Error(`User ${actorId} (${actorRow.name}) is not an Admin — lineage acts refuse to run.`);
  return actorRow;
}

function pairArgs(): { supplierCode: string; vendorBrand: string } {
  return { supplierCode: need("--supplier"), vendorBrand: need("--brand") };
}

async function main(): Promise<void> {
  const command = process.argv[2];
  switch (command) {
    case "coverage": {
      const report = await pricelistLineage.designationCoverage({
        supplierCode: arg("--supplier"),
        vendorBrand: arg("--brand"),
      });
      const printGroup = (title: string, groups: typeof report.byFile) => {
        console.log(title);
        for (const group of groups) {
          console.log(
            `  ${group.supplierCode} / ${group.vendorBrand} — ${group.groupLabel}${group.retired ? " (retired)" : ""}: ${group.designatedCount}/${group.batches.length} batch(es) designated`,
          );
          for (const b of group.batches) {
            console.log(
              `    - batch ${b.batchId} [${b.status}] file ${b.sourceFileName} (sha ${b.sourceFileHash.slice(0, 12)}…) sheet "${b.sheetIdentity}" header row ${b.headerRow} lineage "${lineageDisplayLabel(b.lineageLabel)}" list ${b.listDate.slice(0, 10)} — ${b.designated ? "DESIGNATED" : "not designated"}`,
            );
          }
        }
      };
      printGroup("Coverage by source file (the workbook as delivered):", report.byFile);
      printGroup("Coverage by lineage (survives the monthly file rename):", report.byLineage);
      return;
    }
    case "reclassify": {
      const actor = await adminActor();
      const result = await pricelistLineage.reclassify(need("--batch"), actor);
      console.log(
        `Batch ${result.batchId} re-classified (predecessor: ${result.predecessorId ?? "none"}, re-based rows: ${result.rebasedRowCount}). Status: STAGED — review it again before applying.`,
      );
      return;
    }
    case "relabel": {
      const actor = await adminActor();
      const to = arg("--to");
      const toNew = arg("--to-new");
      if ((to === undefined) === (toNew === undefined)) {
        throw new Error("Pass exactly one of --to <existing-label> (a pick) or --to-new <label> (confirm a new lineage).");
      }
      const result = await pricelistLineage.relabel(
        need("--batch"),
        toNew !== undefined ? { label: toNew, isNew: true } : { label: to!, isNew: false },
        actor,
      );
      console.log(
        `Batch ${result.batchId} re-labelled and re-classified (predecessor: ${result.predecessorId ?? "none"}, re-based rows: ${result.rebasedRowCount}). Status: STAGED — review it again before applying.`,
      );
      return;
    }
    case "merge-preview": {
      const preview = await pricelistLineage.previewMerge({
        ...pairArgs(),
        sourceLabel: need("--from"),
        targetLabel: need("--into"),
      });
      console.log(`Merge "${preview.sourceLabel}" into "${preview.targetLabel}"`);
      console.log(`Batches moved: ${preview.batchesMoved.length}`);
      for (const b of preview.batchesMoved) console.log(`  - batch ${b.id} [${b.status}] list ${b.listDate.slice(0, 10)}`);
      console.log(preview.rollbackNote);
      console.log(`Digest: ${preview.digest}`);
      console.log("Confirm with: merge --digest <this digest> (any change to either lineage in between refuses).");
      return;
    }
    case "merge": {
      const actor = await adminActor();
      const result = await pricelistLineage.merge(
        { ...pairArgs(), sourceLabel: need("--from"), targetLabel: need("--into"), digest: need("--digest") },
        actor,
      );
      console.log(`Merged "${result.sourceLabel}" into "${result.targetLabel}" — ${result.batchesMoved} batch(es) moved. Records did not move.`);
      return;
    }
    case "retire-preview": {
      const preview = await pricelistLineage.previewRetire({ ...pairArgs(), label: need("--label") });
      console.log(`Retire lineage "${lineageDisplayLabel(preview.label)}"`);
      if (preview.alreadyRetired) console.log("This lineage already stands retired.");
      console.log(`ACTIVE records that will retire: ${preview.activeRecordCount}`);
      console.log(`Affected Items: ${preview.affectedItemIds.length}`);
      console.log(`Digest: ${preview.digest}`);
      console.log("Confirm with: retire --digest <this digest> (any change to the enumerated state in between refuses).");
      return;
    }
    case "retire": {
      const actor = await adminActor();
      const result = await pricelistLineage.retire(
        { ...pairArgs(), label: need("--label"), digest: need("--digest") },
        actor,
      );
      console.log(
        `Lineage "${lineageDisplayLabel(result.label)}" retired — ${result.recordsRetired} record(s) retired, ${result.affectedItemIds.length} Item(s) affected. Un-retire lifts the tombstone; the records stay retired.`,
      );
      return;
    }
    case "unretire": {
      const actor = await adminActor();
      const result = await pricelistLineage.unretire({ ...pairArgs(), label: need("--label") }, actor);
      console.log(`Lineage "${lineageDisplayLabel(result.label)}" un-retired — it can receive batches again. Its retired records stay retired.`);
      return;
    }
    default:
      throw new Error(
        "Name a command: coverage | reclassify | relabel | merge-preview | merge | retire-preview | retire | unretire.",
      );
  }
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
