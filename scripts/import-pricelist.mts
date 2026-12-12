// Pricelist plan S2 (build item B2) — the importer staging command.
//
// Usage:
//   node --experimental-strip-types scripts/import-pricelist.mts \
//     --file <list.csv|list.xlsx> --actor <admin-user-id> \
//     --supplier <internal-code> --brand <vendor/brand> \
//     --list-date <YYYY-MM-DD> [--valid-until <YYYY-MM-DD>] \
//     [--map <mapping.json>] [--categories <section-map.json>] [--dry-run]
//
// STAGING ONLY (plan §3.1, §7A.2 B2): the run parses the file in the
// sandbox, classifies every row against the ERP's Items and the
// previous applied list, and — unless --dry-run — writes the private
// batch + staged rows. It never applies: no Item is created, no cost
// record is written, nothing is published (apply is build item B3).
// The acting Admin is REQUIRED, exactly like the catalogue seed: the
// run refuses to start without one, and the batch + audit rows carry
// that actor. A dry run writes nothing and prints the same report.
import { readFileSync } from "node:fs";
import { db } from "../src/lib/db.ts";
import { formatImportReport, pricelistImportStaging } from "../src/lib/pricelist/import/stage.ts";
import type { ColumnMapping } from "../src/lib/pricelist/import/parse.ts";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function parseDate(text: string, flag: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) throw new Error(`${flag} must be YYYY-MM-DD (got "${text}").`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

function readJsonObject<T>(file: string, flag: string): T {
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${flag} file must be a JSON object.`);
  }
  return parsed as T;
}

async function main(): Promise<void> {
  const file = arg("--file");
  const actorId = arg("--actor");
  const supplier = arg("--supplier");
  const brand = arg("--brand");
  const listDateText = arg("--list-date");
  const validUntilText = arg("--valid-until");
  const mapFile = arg("--map");
  const categoriesFile = arg("--categories");
  const dryRun = process.argv.includes("--dry-run");
  if (!file) throw new Error("Pass --file <list.csv|list.xlsx>.");
  if (!actorId) {
    throw new Error(
      "Pass --actor <admin-user-id> — staging requires a named acting Admin; the batch and audit rows carry that actor.",
    );
  }
  if (!supplier) throw new Error("Pass --supplier <internal-code> (the distributor code recorded on the batch).");
  if (!brand) throw new Error("Pass --brand <vendor/brand> (the brand this list covers).");
  if (!listDateText) throw new Error("Pass --list-date <YYYY-MM-DD> (the list's own date).");
  const actorRow = await db.user.findUnique({ where: { id: actorId } });
  if (!actorRow) throw new Error(`No user with id ${actorId} exists.`);
  if (!actorRow.isAdmin) throw new Error(`User ${actorId} (${actorRow.name}) is not an Admin — staging refuses to run.`);

  const bytes = readFileSync(file);
  const sourceFileName = file.split("/").pop() ?? file;
  const report = await pricelistImportStaging.stage(
    {
      supplierCode: supplier,
      vendorBrand: brand,
      listDate: parseDate(listDateText, "--list-date"),
      validUntil: validUntilText ? parseDate(validUntilText, "--valid-until") : null,
      sourceFileName,
      bytes,
      mapping: mapFile ? readJsonObject<ColumnMapping>(mapFile, "--map") : undefined,
      categoryBySection: categoriesFile
        ? readJsonObject<Record<string, string>>(categoriesFile, "--categories")
        : undefined,
      dryRun,
    },
    actorRow,
  );
  console.log(formatImportReport(report));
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
