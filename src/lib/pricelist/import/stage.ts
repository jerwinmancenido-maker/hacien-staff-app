/**
 * Pricelist import staging — plan §3.1 (upload → sandboxed parse →
 * staging → diff report), §3.1.1(c) (same-hash guard), build item B2.
 *
 * Staging is the WHOLE of B2. It writes exactly two private things: the
 * import batch (status STAGED, with §3.1's six counts) and its staged
 * rows. It NEVER applies: no Item is created, no cost record is
 * written, no catalogue field moves — apply/rollback/guards are B3,
 * and the G-2 catalogue attach fences bind there. A dry run computes
 * the identical report and writes nothing (the seed command's house
 * discipline, §11 item 3's pattern ruling).
 *
 * Batch count semantics (the plan names six counters; the report's
 * class table carries the rest): new = CANDIDATE + NEAR_MATCH rows
 * (products with no confirmed Item); changed = MATCHED_CHANGED;
 * dates-only = DATES_ONLY; removed = REMOVED; conflict = CONFLICT;
 * near-match = every row carrying at least one near-match entry.
 *
 * Admin-only (`manage_settings`), like every pricelist write (B1).
 * NEVER writes CommittedSourceDesignation — designations live only in
 * ../designations (the S1 funnel discipline).
 *
 * Fix round (S2): the §3.1.1(c) same-hash refusal is backed by a
 * unique index on the batch hash — the findFirst below is the friendly
 * fast path, the index is the guarantee, and a unique violation is
 * translated back into the same refusal naming the batch that won the
 * race (the hunt landed 3 STAGED batches from 3 simultaneous stagings
 * of one file). The staging transaction also carries an explicit
 * timeout sized for the 5,000-row cap instead of Prisma's 5 s default.
 *
 * Rehearsal fix round (§7A.1): the operator may name the sheet to read
 * and the header row (real distributor workbooks open with cover
 * sheets and carry title rows above the header — the first-sheet /
 * row-1 defaults read every real file as unmappable). Both pass
 * straight to the parser; the choices are recorded on the report and
 * in the batch's audit row, since the batch record has no columns
 * for them.
 *
 * Panel fix round on the rehearsal round: the §3.1.1(c) guard stays
 * FILE-level on purpose — a workbook is staged once, whatever sheet
 * or header row a second attempt names. Scoping the guard to
 * file+selection would change a settled data-path rule and is a
 * plan-level decision, not this slice's; what this round adds is
 * honesty at the refusal: it names the selection the first staging
 * used (from its create audit) and the working route for another
 * sheet — save that sheet as its own file and import that.
 *
 * Follow-up round (note rows): the parser hands over the note rows it
 * skipped — single-cell disclaimer / footnote blocks too long to be
 * section headers, which refused the Canon laser list outright at
 * rehearsal. The report carries them with their row numbers, so an
 * operator sees exactly what was left out and why. Note rows are
 * never staged: the batch record and its rows are unchanged by them.
 */
import { createHash } from "node:crypto";
import { Prisma, type PricelistImportBatch } from "@prisma/client";
import { writeAudit } from "../../audit";
import { db } from "../../db";
import { can, type PermissionUser } from "../../permissions";
import { PricelistRuleError } from "../errors";
import { resolveImportLimits, type PricelistImportLimits } from "../import-limits";
import { parsePricelistFile, type ColumnMapping } from "./parse";
import type { SheetSelection } from "./xlsx";
import { classifyRows, type ClassifiedRow, type ExistingRecord, type RowClassification } from "./match";

export type PricelistActor = PermissionUser & { id: string };

export interface StageImportInput {
  supplierCode: string;
  vendorBrand: string;
  listDate: Date;
  validUntil?: Date | null;
  sourceFileName: string;
  bytes: Uint8Array;
  mapping?: ColumnMapping;
  /** XLSX: which sheet to read (name or 1-based position). Default:
   * the workbook's first sheet. */
  sheet?: SheetSelection;
  /** The 1-based row number of the header row. Default 1. */
  headerRow?: number;
  /** §3.1.1(a)(6): section text → governed category slug suggestions. */
  categoryBySection?: Record<string, string>;
  limits?: Partial<PricelistImportLimits>;
  dryRun?: boolean;
  /** Injectable clock for the §3.1.1(d) future-date rule (tests). */
  today?: Date;
}

export interface ImportReportEntry {
  rowNumber: number | null;
  classification: RowClassification;
  name: string | null;
  partCode: string | null;
  detail: string;
}

export interface ImportReport {
  batchId: string | null;
  dryRun: boolean;
  supplierCode: string;
  vendorBrand: string;
  sourceFileName: string;
  sourceFileHash: string;
  /** XLSX: the sheet that was read (its workbook name). CSV: null. */
  sheetName: string | null;
  /** The header row the parse used (1-based). */
  headerRow: number;
  /** Single-cell rows the parser skipped as notes (disclaimer /
   * footnote blocks too long to be section headers). Never staged. */
  noteRows: { rowNumber: number; chars: number }[];
  /** Batch counters (§3.1's six), as stored on the batch record. */
  batchCounts: {
    newCount: number;
    changedCount: number;
    datesOnlyCount: number;
    removedCount: number;
    conflictCount: number;
    nearMatchCount: number;
  };
  counts: Record<RowClassification, number>;
  entries: ImportReportEntry[];
}

const ALL_CLASSES: readonly RowClassification[] = [
  "MATCHED_UNCHANGED",
  "MATCHED_CHANGED",
  "DATES_ONLY",
  "SUGGESTED_MATCH",
  "NEAR_MATCH",
  "CANDIDATE",
  "CONFLICT",
  "REJECTED",
  "REMOVED",
];

function requireAdmin(actor: PricelistActor): void {
  if (!can(actor, "manage_settings")) {
    throw new PricelistRuleError("Only an admin can stage a pricelist import.");
  }
}

function toExisting(rec: {
  id: string;
  itemId: string;
  supplierCode: string;
  batchId: string;
  normalizedMpn: string;
  dp: Prisma.Decimal;
  vatIncluded: boolean;
  vatUnsure: boolean;
  stockRemark: string | null;
  orderBasis: boolean;
  leadTimeDays: number | null;
  quoteDate: Date | null;
  validUntil: Date | null;
  item: { name: string; brand: string | null };
}): ExistingRecord {
  return {
    id: rec.id,
    itemId: rec.itemId,
    itemName: rec.item.name,
    itemBrand: rec.item.brand,
    batchId: rec.batchId,
    supplierCode: rec.supplierCode,
    normalizedMpn: rec.normalizedMpn,
    dp: rec.dp.toFixed(2),
    vatIncluded: rec.vatIncluded,
    vatUnsure: rec.vatUnsure,
    stockRemark: rec.stockRemark,
    orderBasis: rec.orderBasis,
    leadTimeDays: rec.leadTimeDays,
    quoteDate: rec.quoteDate,
    validUntil: rec.validUntil,
  };
}

function entryDetail(row: ClassifiedRow, itemNames: Map<string, string>, itemActive: Map<string, boolean>): string {
  const matchedName = row.matchedItemId ? (itemNames.get(row.matchedItemId) ?? row.matchedItemId) : null;
  // §3.1.1(a)(4) matches against ALL Items; an inactive match must say
  // so, or the report reads it as a live match (hunt Minor 4).
  const inactiveNote =
    row.matchedItemId && itemActive.get(row.matchedItemId) === false ? " (the matched product is inactive)" : "";
  switch (row.classification) {
    case "MATCHED_UNCHANGED":
      return `matches ${matchedName}${inactiveNote} — nothing changed`;
    case "MATCHED_CHANGED":
      return `matches ${matchedName}${inactiveNote} — changed: ${row.changeKinds.join(", ")}`;
    case "DATES_ONLY":
      return `matches ${matchedName}${inactiveNote} — dates only, nothing else moved`;
    case "SUGGESTED_MATCH":
      return `possible match — suggestion: ${row.suggestions.map((s) => s.name).join("; ")} (a person confirms; nothing is attached automatically)`;
    case "NEAR_MATCH":
      return `near-match: ${row.nearMatches.map((n) => n.name).join("; ")} — listed only, nothing attached`;
    case "CANDIDATE":
      return "new product candidate — no Item matches";
    case "CONFLICT":
      return row.conflict?.kind === "in-batch"
        ? `conflict: this part number already appears at row ${row.conflict.firstRowNumber} of this file`
        : `conflict: the same part number is on ${row.conflict?.supplierCode}'s active list at DP ${row.conflict?.dp} — a person picks, never the lower cost silently`;
    case "REJECTED":
      return `rejected: ${row.rejected}`;
    case "REMOVED":
      return `removed from the list — was on ${matchedName}${inactiveNote}`;
    default:
      return row.classification;
  }
}

/** The §3.1.1(c) refusal, naming the batch that holds the file and —
 * when its create audit can be read — the sheet/header selection that
 * first staging used, so the operator can see exactly what is already
 * in and what to do for another sheet of the same workbook. */
async function duplicateRefusal(dupe: { id: string; sourceFileName: string }): Promise<PricelistRuleError> {
  let detail = "";
  const audit = await db.auditLog
    .findFirst({
      where: { entityType: "PricelistImportBatch", entityId: dupe.id, action: "create" },
      orderBy: { at: "asc" },
      select: { after: true },
    })
    .catch(() => null);
  const after = (audit?.after ?? null) as { sheetName?: unknown; headerRow?: unknown } | null;
  if (after) {
    const parts: string[] = [];
    if (typeof after.sheetName === "string" && after.sheetName) parts.push(`sheet "${after.sheetName}"`);
    if (typeof after.headerRow === "number" && after.headerRow > 1) parts.push(`header row ${after.headerRow}`);
    if (parts.length) detail = ` (first staged from ${parts.join(", ")})`;
  }
  return new PricelistRuleError(
    `That file is a duplicate of batch ${dupe.id} (${dupe.sourceFileName}) — the same file was already imported${detail}. ` +
      `A file is staged once: to import another sheet of it, save that sheet as its own file and import that.`,
  );
}

export class PricelistImportStagingService {
  async stage(input: StageImportInput, actor: PricelistActor): Promise<ImportReport> {
    requireAdmin(actor);
    const supplierCode = input.supplierCode.trim();
    const vendorBrand = input.vendorBrand.trim();
    if (!supplierCode) throw new PricelistRuleError("Name the supplier (internal code) this list came from.", "supplierCode");
    if (!vendorBrand) throw new PricelistRuleError("Name the vendor/brand this list covers.", "vendorBrand");
    // The batch record's columns are VarChar(120) / VarChar(60): refuse
    // an over-long value here, in plain words, instead of letting the
    // staging write die on a raw database error (hunt Minor 2).
    if (vendorBrand.length > 120) {
      throw new PricelistRuleError("That vendor/brand name is too long to store (over 120 characters).", "vendorBrand");
    }
    if (supplierCode.length > 60) {
      throw new PricelistRuleError("That supplier code is too long to store (over 60 characters).", "supplierCode");
    }
    if (!input.sourceFileName.trim()) throw new PricelistRuleError("Name the source file.", "sourceFileName");

    const limits = resolveImportLimits(input.limits);
    const sourceFileHash = createHash("sha256").update(input.bytes).digest("hex");

    // §3.1.1(c): a same-hash re-import is refused, naming the first batch.
    const dupe = await db.pricelistImportBatch.findFirst({
      where: { sourceFileHash },
      select: { id: true, sourceFileName: true },
    });
    if (dupe) {
      throw await duplicateRefusal(dupe);
    }

    const parsed = parsePricelistFile({
      fileName: input.sourceFileName,
      bytes: input.bytes,
      limits,
      mapping: input.mapping,
      sheet: input.sheet,
      headerRow: input.headerRow,
      fallbackQuoteDate: input.listDate,
      fallbackValidUntil: input.validUntil ?? null,
      today: input.today ?? new Date(),
    });

    const items = await db.item.findMany({
      select: { id: true, name: true, brand: true, sku: true, kind: true, unit: true, active: true, createdAt: true },
    });
    const itemNames = new Map(items.map((i) => [i.id, i.name]));
    const itemActive = new Map(items.map((i) => [i.id, i.active]));

    const prevBatch = await db.pricelistImportBatch.findFirst({
      where: { supplierCode, vendorBrand, status: "APPLIED" },
      orderBy: [{ listDate: "desc" }, { createdAt: "desc" }],
      select: { id: true },
    });
    const recordInclude = {
      item: { select: { name: true, brand: true } },
    } as const;
    const previousRecords: ExistingRecord[] = prevBatch
      ? (
          await db.itemCostRecord.findMany({
            where: { batchId: prevBatch.id, status: "ACTIVE" },
            include: recordInclude,
          })
        ).map(toExisting)
      : [];
    const otherRecords: ExistingRecord[] = (
      await db.itemCostRecord.findMany({
        where: { status: "ACTIVE", supplierCode: { not: supplierCode } },
        include: recordInclude,
      })
    ).map(toExisting);

    const classified = classifyRows({
      rows: parsed.rows,
      items,
      brand: vendorBrand,
      supplierCode,
      previousRecords,
      otherRecords,
    });

    const counts = Object.fromEntries(ALL_CLASSES.map((c) => [c, 0])) as Record<RowClassification, number>;
    for (const row of classified) counts[row.classification] += 1;
    const batchCounts = {
      newCount: counts.CANDIDATE + counts.NEAR_MATCH,
      changedCount: counts.MATCHED_CHANGED,
      datesOnlyCount: counts.DATES_ONLY,
      removedCount: counts.REMOVED,
      conflictCount: counts.CONFLICT,
      nearMatchCount: classified.filter((r) => r.nearMatches.length > 0).length,
    };
    const entries: ImportReportEntry[] = classified.map((row) => ({
      rowNumber: row.rowNumber,
      classification: row.classification,
      name: row.name,
      partCode: row.distributorPartCode,
      detail: entryDetail(row, itemNames, itemActive),
    }));
    const report: ImportReport = {
      batchId: null,
      dryRun: input.dryRun ?? false,
      supplierCode,
      vendorBrand,
      sourceFileName: input.sourceFileName,
      sourceFileHash,
      sheetName: parsed.sheetName,
      headerRow: parsed.headerRow,
      noteRows: parsed.noteRows,
      batchCounts,
      counts,
      entries,
    };
    if (input.dryRun) return report;

    const categoryBySection = new Map(
      Object.entries(input.categoryBySection ?? {}).map(([k, v]) => [k.trim().toLowerCase(), v]),
    );
    // Explicit timeout: the transaction carries a createMany of up to
    // the 5,000-row cap (§3.1.1(d)); Prisma's 5 s default timed out a
    // 926-row staging under load (hunt observation).
    const batch = await db.$transaction(async (tx) => {
      const created = await tx.pricelistImportBatch.create({
        data: {
          supplierCode,
          vendorBrand,
          sourceFileName: input.sourceFileName,
          sourceFileHash,
          listDate: input.listDate,
          validUntil: input.validUntil ?? null,
          ...batchCounts,
          status: "STAGED",
          createdById: actor.id,
        },
      });
      await tx.pricelistImportRow.createMany({
        data: classified.map((row) => ({
          batchId: created.id,
          rowNumber: row.rowNumber,
          section: row.section,
          name: row.name,
          distributorPartCode: row.distributorPartCode,
          normalizedMpn: row.normalizedMpn,
          dp: row.dp,
          dpRaw: row.dpRaw,
          checkPrice: row.checkPrice,
          vatIncluded: row.vatIncluded,
          vatUnsure: row.vatUnsure,
          stockRemark: row.stockRemark,
          orderBasis: row.orderBasis,
          leadTimeDays: row.leadTimeDays,
          quoteDate: row.quoteDate,
          validUntil: row.validUntil,
          unpriced: row.unpriced,
          classification: row.classification,
          changeKinds: row.changeKinds.length ? row.changeKinds : undefined,
          flags: row.flags.length ? row.flags : undefined,
          matchedItemId: row.matchedItemId,
          matchedItemActive: row.matchedItemActive,
          matchedCostRecordId: row.matchedCostRecordId,
          suggestions: row.suggestions.length ? row.suggestions : undefined,
          nearMatches: row.nearMatches.length ? row.nearMatches : undefined,
          conflict: row.conflict ?? undefined,
          rejectReason: row.rejected,
          suggestedCategory: row.section ? (categoryBySection.get(row.section.trim().toLowerCase()) ?? null) : null,
        })),
      });
      await writeAudit(tx, {
        userId: actor.id,
        entityType: "PricelistImportBatch",
        entityId: created.id,
        action: "create",
        before: null,
        after: {
          supplierCode,
          vendorBrand,
          sourceFileName: input.sourceFileName,
          sourceFileHash,
          // Which sheet + header row produced this batch — the batch
          // record has no columns for them, so the audit carries the
          // provenance (a wrong-sheet import must be reconstructable).
          sheet: input.sheet ?? null,
          sheetName: parsed.sheetName,
          headerRow: parsed.headerRow,
          listDate: input.listDate,
          ...batchCounts,
          status: "STAGED",
        },
      });
      return created;
    }, { timeout: 120_000, maxWait: 10_000 }).catch(async (err: unknown) => {
      // §3.1.1(c) backstop: the unique index on sourceFileHash fired —
      // a simultaneous staging of the same file won the race. Refuse
      // with the same message the sequential guard gives, naming the
      // batch that is actually there.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        const winner = await db.pricelistImportBatch.findFirst({
          where: { sourceFileHash },
          select: { id: true, sourceFileName: true },
        });
        if (winner) {
          throw await duplicateRefusal(winner);
        }
      }
      throw err;
    });
    return { ...report, batchId: batch.id };
  }
}

export const pricelistImportStaging = new PricelistImportStagingService();

/**
 * Neutralise file-derived text for the report surface (AT-I2): HTML
 * metacharacters are entity-escaped, and a leading spreadsheet-formula
 * character (= + - @ | %) is quote-prefixed so a report pasted into a
 * spreadsheet can never execute as a formula. Storage stays verbatim.
 */
export function escapeReportText(text: string): string {
  const escaped = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return /^[=+\-@|%]/.test(escaped) ? `'${escaped}` : escaped;
}

const CLASS_LABEL: Record<RowClassification, string> = {
  MATCHED_UNCHANGED: "matched (unchanged)",
  MATCHED_CHANGED: "matched (changed)",
  DATES_ONLY: "dates-only change",
  SUGGESTED_MATCH: "suggested match",
  NEAR_MATCH: "near-match",
  CANDIDATE: "new candidate",
  CONFLICT: "conflict",
  REJECTED: "rejected",
  REMOVED: "removed",
};

export function formatImportReport(report: ImportReport): string {
  const lines: string[] = [];
  lines.push(
    `Pricelist import — ${escapeReportText(report.vendorBrand)} (${escapeReportText(report.supplierCode)}) from ${escapeReportText(report.sourceFileName)}`,
  );
  if (report.dryRun) lines.push("DRY RUN — nothing was written.");
  else lines.push(`Batch: ${report.batchId} (STAGED — nothing is applied by staging)`);
  lines.push(`File SHA-256: ${report.sourceFileHash}`);
  if (report.sheetName !== null) {
    lines.push(`Sheet: ${escapeReportText(report.sheetName)} — header row ${report.headerRow}`);
  } else if (report.headerRow !== 1) {
    lines.push(`Header row: ${report.headerRow}`);
  }
  lines.push("Counts by class:");
  for (const cls of ALL_CLASSES) {
    lines.push(`  ${CLASS_LABEL[cls]}: ${report.counts[cls]}`);
  }
  if (report.noteRows.length) {
    lines.push(
      `Note rows skipped: ${report.noteRows.length} (a single line of text too long to be a section header — e.g. a disclaimer; not staged)`,
    );
    for (const n of report.noteRows) {
      lines.push(`  row ${n.rowNumber} — ${n.chars} characters`);
    }
  }
  lines.push("Entries:");
  for (const e of report.entries) {
    const where = e.rowNumber === null ? "—" : `row ${e.rowNumber}`;
    const name = e.name ? escapeReportText(e.name) : "(no name)";
    const part = e.partCode ? ` (part ${escapeReportText(e.partCode)})` : "";
    lines.push(`  [${CLASS_LABEL[e.classification]}] ${where} ${name}${part} — ${escapeReportText(e.detail)}`);
  }
  return lines.join("\n");
}
