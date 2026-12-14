// Pricelist plan S2 (build item B2) — the importer staging command.
//
// Usage:
//   npm run db:import-pricelist -- \
//     --file <list.csv|list.xlsx> --actor <admin-user-id> \
//     --supplier <internal-code> --brand <vendor/brand> \
//     --list-date <YYYY-MM-DD> [--valid-until <YYYY-MM-DD>] \
//     [--sheet <sheet-name|sheet-number>] [--header-row <n>] \
//     [--map <mapping.json>] [--categories <section-map.json>] \
//     [--profile <id>] [--include-hidden] \
//     [--lineage <label>] [--lineage-new <label>] \
//     [--confirm-file-change] [--dry-run]
//
// Real distributor workbooks open with cover/title sheets and carry
// title rows above the header: --sheet picks the sheet to read (its
// exact name, case-sensitive, or its 1-based position in the
// workbook; XLSX only) and --header-row names the row the column
// headers sit on (default 1). Defaults read the first sheet with the
// header on row 1, as before. Two things to know: an all-digits
// --sheet value is read as the position, so a sheet whose name is
// all digits is picked by its position; and for a CSV the header row
// counts the rows the CSV reader returns (blank lines are skipped),
// while for an XLSX it counts the sheet's own rows. The duplicate
// guard keys on the SELECTION (hash-guard amendment §4): the same
// file under the same sheet and header row is staged once, while a
// different sheet of the same file — or the same sheet under a
// different header row — stages as its own import.
//
// The batch joins a LINEAGE of its (supplier, brand) pair: by
// default the lineage label is the resolved sheet name. --lineage
// <label> continues an existing lineage by pick (a label that does
// not exist yet is refused — continuation is a pick, never a
// free-typed label); --lineage-new <label> is the explicit
// confirmation founding a new lineage under that label. When the
// lineage already exists and this file arrives under a name the
// lineage has not carried, staging refuses unless
// --confirm-file-change confirms the rename-continuation.
//
// Parser v2 (full-scope plan §3): --profile <id> names the sheet's
// layout profile (laser, copier-consumables, configurator, lfp,
// scanners, server-block, wsi-summary) — it supplies the model
// source for sheets whose model is not a column. A mapping JSON may
// also pin a field to a column by letters, as "col:D" (the override
// of last resort for a header that cannot be named exactly). A
// HIDDEN sheet refuses to stage unless --include-hidden confirms it
// (§3.5) — a hidden sheet is never staged by default.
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
import { isLayoutProfileId, type LayoutProfileId } from "../src/lib/pricelist/import/profiles.ts";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function parseDate(text: string, flag: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) throw new Error(`${flag} must be YYYY-MM-DD (got "${text}").`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

/** --sheet takes a sheet name or its 1-based position: an all-digits
 * value is the position, anything else is the exact name. */
function parseSheetArg(text: string | undefined): string | number | undefined {
  if (text === undefined) return undefined;
  return /^\d+$/.test(text) ? Number(text) : text;
}

function parseHeaderRowArg(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  if (!/^\d+$/.test(text) || Number(text) < 1) {
    throw new Error(`--header-row must be a whole number from 1 up (got "${text}").`);
  }
  return Number(text);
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
  const sheet = parseSheetArg(arg("--sheet"));
  const headerRow = parseHeaderRowArg(arg("--header-row"));
  const profileText = arg("--profile");
  let profile: LayoutProfileId | undefined;
  if (profileText !== undefined) {
    if (!isLayoutProfileId(profileText)) {
      throw new Error(
        `--profile must be one of: laser, copier-consumables, configurator, lfp, scanners, server-block, wsi-summary (got "${profileText}").`,
      );
    }
    profile = profileText;
  }
  const includeHidden = process.argv.includes("--include-hidden");
  const lineagePick = arg("--lineage");
  const lineageNew = arg("--lineage-new");
  const confirmFileChange = process.argv.includes("--confirm-file-change");
  const dryRun = process.argv.includes("--dry-run");
  if (lineagePick !== undefined && lineageNew !== undefined) {
    throw new Error("Pass only one of --lineage (continue an existing lineage) and --lineage-new (confirm a new lineage).");
  }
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
      sheet,
      headerRow,
      profile,
      includeHidden,
      lineage:
        lineageNew !== undefined
          ? { mode: "new", label: lineageNew }
          : lineagePick !== undefined
            ? { mode: "pick", label: lineagePick }
            : undefined,
      confirmDifferentFileName: confirmFileChange,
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
