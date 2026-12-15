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
 * Fix round (S2): the §3.1.1(c) same-hash refusal was backed by a
 * unique index on the batch hash — the findFirst below is the friendly
 * fast path, the index is the guarantee, and a unique violation is
 * translated back into the same refusal naming the batch that won the
 * race (the hunt landed 3 STAGED batches from 3 simultaneous stagings
 * of one file). The staging transaction also carries an explicit
 * timeout sized for the 5,000-row cap instead of Prisma's 5 s default.
 * (The amendment round below re-keys that index to the composite
 * selection key; the two-layer enforcement shape is unchanged.)
 *
 * Rehearsal fix round (§7A.1): the operator may name the sheet to read
 * and the header row (real distributor workbooks open with cover
 * sheets and carry title rows above the header — the first-sheet /
 * row-1 defaults read every real file as unmappable). Both pass
 * straight to the parser; the choices are recorded on the report and
 * in the batch's audit row, since the batch record has no columns
 * for them.
 *
 * Hash-guard amendment round (SETTLED rev 15, §4/§5): the
 * §3.1.1(c) guard is re-keyed from the file hash alone to the
 * SELECTION — (sourceFileHash, resolved sheet identity, header row)
 * — so a second sheet of an already-staged workbook, or the same
 * sheet under a different header row, stages as its own import,
 * while the same bytes under the same selection still refuse (no
 * status carve-out), naming the prior staging and its selection.
 * The selection and the batch's LINEAGE are now stored columns
 * (migration 20261214120000 backfills them from the create audits).
 * Staging also resolves the batch's lineage (§4 label discipline:
 * default = the resolved sheet name; continuation is a pick from
 * the pair's existing labels, never free-typed; a new label needs
 * the explicit new-lineage confirmation; a retired lineage refuses;
 * a different-file-name join needs its own confirmation, the prior
 * names listed in the refusal) and classifies against the LINEAGE's
 * latest applied batch, persisting the classification snapshot
 * (predecessor id + per-record baseline) the validity limbs check
 * later. The duplicate check, the lineage decision and the
 * classification all run inside ONE transaction under the pair
 * lock, so two stagings of one pair serialise: the second sees the
 * first's batch (same selection → the refusal; a different
 * selection → both land). A merge redirect surfaces in the report
 * as an offer — never an automatic continuation.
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
import {
  buildBaseline,
  voidRedirectForLabel,
  ensureLineageRow,
  latestAppliedBatchOfLineage,
  lineageDisplayLabel,
  resolveStagingLineage,
  type LineageChoice,
} from "../lineage";
import { lockPairBatchRows } from "../pair-lock";
import { parsePricelistFile, type ColumnMapping } from "./parse";
import type { LayoutProfileId } from "./profiles";
import type { SheetSelection } from "./xlsx";
import { classifyRows, foldedCodesForClassification, type ClassifiedRow, type ExistingRecord, type RowClassification } from "./match";
import { loadFoldedExtraComponents } from "./folded-universe";
import type { RowClass } from "./profiles";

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
  /** The sheet's layout profile (full-scope plan §3.8), where the
   * staging programme's manifest declares one. */
  profile?: LayoutProfileId;
  /** §3.5: the explicit confirmation to stage a HIDDEN sheet. */
  includeHidden?: boolean;
  /** §3.1.1(a)(6): section text → governed category slug suggestions. */
  categoryBySection?: Record<string, string>;
  /** The lineage choice (amendment §4). Omitted = the default: the
   * label is the resolved sheet name. "pick" continues an existing
   * lineage of the pair by label (never a free-typed new label);
   * "new" is the explicit new-lineage confirmation for its label. */
  lineage?: LineageChoice;
  /** The explicit confirmation that this staging — arriving under a
   * source file name the lineage has not carried — joins that
   * existing lineage anyway (the rename-continuation path). */
  confirmDifferentFileName?: boolean;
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
  /** The stored selection identity: the resolved sheet name, or the
   * concrete "" for a CSV read (never null). */
  sheetIdentity: string;
  /** The lineage the batch joins (first-seen display form; "" is
   * the system legacy pool) and how the label was chosen. */
  lineageLabel: string;
  lineageHow: "default" | "continuation" | "new";
  lineageIsNew: boolean;
  /** The lineage's previous applied batch — the classification
   * predecessor this diff was computed against — named in every
   * case one exists. */
  previousApplied: { batchId: string; sourceFileName: string; sheetName: string } | null;
  /** A merge redirect offering this label's lineage a continuation
   * elsewhere — surfaced for the operator, never taken. */
  redirectOffer: { fromLabel: string; toLabel: string; targetRetired: boolean } | null;
  /** Non-blocking warnings (e.g. a list date older than the
   * predecessor's — the lineage ordering guard refuses at apply). */
  warnings: string[];
  /** Single-cell rows the parser skipped as notes (disclaimer /
   * footnote blocks too long to be section headers). Never staged. */
  noteRows: { rowNumber: number; chars: number }[];
  /** XLSX: the sheet's declared visibility ("visible" | "hidden" |
   * "veryHidden"), so a sheet staged under the §3.5 confirmation
   * is named as hidden in the report. CSV: null. */
  sheetState: string | null;
  /** Repeated header bands the parser re-resolved mid-sheet (§3.3):
   * counted here, never staged as rows. */
  headerBandRows: number[];
  /** Total / subtotal footer rows (§3.4): counted, never staged. */
  totalRows: number[];
  /** Staged rows that came from rows hidden in the sheet (§3.5). */
  hiddenRowCount: number;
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
  model: string | null;
  configuration: string | null;
  rowClass: string | null;
  distributorPartCode: string | null;
  createdAt: Date;
  dp: Prisma.Decimal;
  vatIncluded: boolean;
  vatUnsure: boolean;
  stockRemark: string | null;
  orderBasis: boolean;
  leadTimeDays: number | null;
  quoteDate: Date | null;
  validUntil: Date | null;
  item: { name: string; brand: string | null; isOption: boolean };
}): ExistingRecord {
  return {
    id: rec.id,
    itemId: rec.itemId,
    itemName: rec.item.name,
    itemBrand: rec.item.brand,
    itemIsOption: rec.item.isOption,
    batchId: rec.batchId,
    supplierCode: rec.supplierCode,
    normalizedMpn: rec.normalizedMpn,
    model: rec.model,
    configuration: rec.configuration,
    rowClass: (rec.rowClass as RowClass | null) ?? null,
    distributorPartCode: rec.distributorPartCode,
    createdAt: rec.createdAt,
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

/** The §3.1.1(c) refusal under the amendment's selection key: it
 * names the prior staging and ITS stored selection (sheet identity
 * + header row, now columns on the batch), and states the
 * per-selection rule in the same message. A REJECTED or ROLLED_BACK
 * staging holds its selection exactly as a live one does; the one
 * carve-out is RETIRED (slice P2-R, full-scope plan §6.2) — the
 * retire act releases the selection, so a retired batch is never
 * the dupe this refusal names (the guard lookups filter it, and
 * its stored selectionKey stands NULL). */
function duplicateRefusal(dupe: {
  id: string;
  sourceFileName: string;
  sheetIdentity: string;
  headerRow: number;
}): PricelistRuleError {
  const selection = dupe.sheetIdentity
    ? `sheet "${dupe.sheetIdentity}", header row ${dupe.headerRow}`
    : `header row ${dupe.headerRow}`;
  return new PricelistRuleError(
    `That file is a duplicate of batch ${dupe.id} (${dupe.sourceFileName}) — the same selection was already imported from it (${selection}). ` +
      `The same file under the same sheet and header row is staged once; a different sheet of the same file, or the same sheet under a different header row, can be staged as its own import.`,
  );
}

/** The selection-guard key for one selection (slice P2-R): the
 * database's generated selectionKey column computes exactly this
 * value from the row's triple for every non-RETIRED batch (NULL
 * for a RETIRED one — the release). Exported for the AT-P4c pins,
 * which prove the database-level guarantee directly. */
export function selectionKeyFor(sourceFileHash: string, sheetIdentity: string, headerRow: number): string {
  return `${sourceFileHash}|${sheetIdentity}|${headerRow}`;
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

    // Parse first: the selection (resolved sheet + header row) is
    // part of the duplicate key under the amendment, so the guard
    // runs after the parse. A parse failure stages nothing.
    const parsed = parsePricelistFile({
      fileName: input.sourceFileName,
      bytes: input.bytes,
      limits,
      mapping: input.mapping,
      sheet: input.sheet,
      headerRow: input.headerRow,
      profile: input.profile,
      includeHidden: input.includeHidden,
      fallbackQuoteDate: input.listDate,
      fallbackValidUntil: input.validUntil ?? null,
      today: input.today ?? new Date(),
    });
    const sheetIdentity = parsed.sheetName ?? "";
    const headerRow = parsed.headerRow;

    const categoryBySection = new Map(
      Object.entries(input.categoryBySection ?? {}).map(([k, v]) => [k.trim().toLowerCase(), v]),
    );
    const recordInclude = {
      item: { select: { name: true, brand: true, isOption: true } },
    } as const;

    // ONE transaction under the pair lock: the duplicate check,
    // the lineage decision and the classification all read state
    // the lock serialises, so two stagings of this pair can never
    // interleave — the second sees the first's batch and lineage.
    // Explicit timeout: the transaction carries a createMany of
    // up to the 5,000-row cap (§3.1.1(d)); Prisma's 5 s default
    // timed out a 926-row staging under load (hunt observation).
    //
    // The pair lock's FOR UPDATE scan gap-locks the pair's index
    // range, so two simultaneous stagings of one pair can deadlock
    // on the batch insert (each holds a gap lock the other's insert
    // needs). A deadlock is transient by definition — the winner's
    // commit is exactly the state the loser must re-read (the
    // duplicate check then refuses a same-selection loser, and a
    // different-selection loser proceeds on the now-committed row)
    // — so the transaction retries a bounded number of times on
    // P2034 rather than surfacing a raw database error for a race
    // the amendment's concurrency pin says must land.
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await db.$transaction(async (tx) => {
        await lockPairBatchRows(tx, supplierCode, vendorBrand);

        // §3.1.1(c) as amended: the same bytes under the same
        // selection refuse — any status, no carve-out, with ONE
        // settled exception (slice P2-R, full-scope plan §6.2): a
        // RETIRED batch has released its selection and never blocks.
        const dupe = await tx.pricelistImportBatch.findFirst({
          where: { sourceFileHash, sheetIdentity, headerRow, status: { not: "RETIRED" } },
          select: { id: true, sourceFileName: true, sheetIdentity: true, headerRow: true },
        });
        if (dupe) throw duplicateRefusal(dupe);

        const lineage = await resolveStagingLineage(tx, {
          supplierCode,
          vendorBrand,
          sheetIdentity,
          choice: input.lineage ?? { mode: "default" },
        });
        if (lineage.retired) {
          throw new PricelistRuleError(
            `The lineage "${lineageDisplayLabel(lineage.label)}" is retired — a staging under its label is refused while the retirement stands. Un-retire the lineage, or stage the sheet under a different lineage.`,
            "lineage",
          );
        }
        if (
          lineage.joinsExisting &&
          !lineage.priorFileNames.includes(input.sourceFileName) &&
          !input.confirmDifferentFileName
        ) {
          throw new PricelistRuleError(
            `This file arrives under a name the lineage "${lineageDisplayLabel(lineage.label)}" has not carried — it previously arrived as ${lineage.priorFileNames.map((n) => `"${n}"`).join(", ")}. If this is the same list renamed, confirm the different file name to join the lineage; otherwise pick or confirm the lineage it belongs to.`,
            "lineage",
          );
        }

        const items = await tx.item.findMany({
          select: {
            id: true,
            name: true,
            brand: true,
            sku: true,
            kind: true,
            unit: true,
            active: true,
            createdAt: true,
            isOption: true,
            pricelistIdentity: true,
          },
        });
        const itemNames = new Map(items.map((i) => [i.id, i.name]));
        const itemActive = new Map(items.map((i) => [i.id, i.active]));

        // The classification predecessor is the LINEAGE's latest
        // applied batch (amendment pin 2: REMOVED is computed
        // against that predecessor alone — never against another
        // lineage's records).
        const prevBatch = await latestAppliedBatchOfLineage(tx, supplierCode, vendorBrand, lineage.label);
        const previousRecords: ExistingRecord[] = prevBatch
          ? (
              await tx.itemCostRecord.findMany({
                where: { batchId: prevBatch.id, status: "ACTIVE" },
                include: recordInclude,
              })
            ).map(toExisting)
          : [];
        const otherRecords: ExistingRecord[] = (
          await tx.itemCostRecord.findMany({
            where: { status: "ACTIVE", supplierCode: { not: supplierCode } },
            include: recordInclude,
          })
        ).map(toExisting);
        // Identity composition (P2): every ACTIVE record, any
        // supplier or lineage — used ONLY to derive each Item's
        // composed identity for matching (an Item may hold records
        // under several lineages; its identity is its latest one's).
        // The scan is universe-wide by design (matching is
        // brand-scoped at the Item, not at the record); the two
        // narrower sets above exist for diff/REMOVED semantics.
        const allRecords: ExistingRecord[] = (
          await tx.itemCostRecord.findMany({
            where: { status: "ACTIVE" },
            include: recordInclude,
          })
        ).map(toExisting);

        // N-H2: staged rows of OTHER batches of this brand (not
        // REJECTED / not ROLLED_BACK / not RETIRED) feed the
        // folded-set computation only — a second model staged
        // elsewhere still folds the code here, so a model-less row
        // never silently matches the sole ACTIVE sibling. This
        // batch does not exist yet, so there is no own batch to
        // exclude.
        const foldedExtraComponents = await loadFoldedExtraComponents(tx, vendorBrand);
        const classifyInput = {
          rows: parsed.rows,
          items,
          brand: vendorBrand,
          supplierCode,
          previousRecords,
          otherRecords,
          profile: input.profile,
          allRecords,
          foldedExtraComponents,
        };
        const classified = classifyRows(classifyInput);
        // H-M1: snapshot the folded set this classification used;
        // apply composes from the snapshot, not from live state.
        const foldedCodeKeys = [...foldedCodesForClassification(classifyInput)].sort();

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
        const warnings: string[] = [];
        if (prevBatch && input.listDate.getTime() < prevBatch.listDate.getTime()) {
          warnings.push(
            `This list's date (${input.listDate.toISOString().slice(0, 10)}) is older than the lineage's latest applied list (${prevBatch.listDate.toISOString().slice(0, 10)}) — the apply ordering guard will refuse it. Check the list date.`,
          );
        }
        const report: ImportReport = {
          batchId: null,
          dryRun: input.dryRun ?? false,
          supplierCode,
          vendorBrand,
          sourceFileName: input.sourceFileName,
          sourceFileHash,
          sheetName: parsed.sheetName,
          headerRow,
          sheetIdentity,
          lineageLabel: lineage.label,
          lineageHow: lineage.how,
          lineageIsNew: lineage.isNew,
          previousApplied: prevBatch
            ? { batchId: prevBatch.id, sourceFileName: prevBatch.sourceFileName, sheetName: prevBatch.sheetIdentity }
            : null,
          redirectOffer: lineage.redirectOffer,
          warnings,
          noteRows: parsed.noteRows,
          sheetState: parsed.sheetState,
          headerBandRows: parsed.headerBandRows,
          totalRows: parsed.totalRows,
          hiddenRowCount: parsed.hiddenRowCount,
          batchCounts,
          counts,
          entries,
        };
        if (input.dryRun) return report;

        const previousById = new Map(previousRecords.map((r) => [r.id, r]));
        const baseline = buildBaseline(classified, previousById);
        const created = await tx.pricelistImportBatch.create({
          data: {
            supplierCode,
            vendorBrand,
            sourceFileName: input.sourceFileName,
            sourceFileHash,
            sheetIdentity,
            headerRow,
            lineageLabel: lineage.label,
            listDate: input.listDate,
            validUntil: input.validUntil ?? null,
            ...batchCounts,
            status: "STAGED",
            createdById: actor.id,
            classificationPredecessorId: prevBatch?.id ?? null,
            classificationBaseline: baseline as unknown as Prisma.InputJsonValue,
            classificationStale: false,
            foldedCodeKeys,
          },
        });
        await tx.pricelistImportRow.createMany({
          data: classified.map((row) => ({
            batchId: created.id,
            rowNumber: row.rowNumber,
            section: row.section,
            name: row.name,
            model: row.model,
            configuration: row.configuration,
            distributorPartCode: row.distributorPartCode,
            normalizedMpn: row.normalizedMpn,
            dp: row.dp,
            dpRaw: row.dpRaw,
            srp: row.srp,
            checkPrice: row.checkPrice,
            vatIncluded: row.vatIncluded,
            vatUnsure: row.vatUnsure,
            stockRemark: row.stockRemark,
            orderBasis: row.orderBasis,
            leadTimeDays: row.leadTimeDays,
            quoteDate: row.quoteDate,
            validUntil: row.validUntil,
            unpriced: row.unpriced,
            rowClass: row.rowClass,
            configKey: row.configKey,
            optionAttach: row.optionAttach,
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
        await ensureLineageRow(tx, supplierCode, vendorBrand, lineage.label);
        // Re-founding a redirected label deletes the redirect (the
        // label exists as a lineage again). The deletion binds to
        // ANY staging that creates the label — the explicit
        // new-lineage confirmation, and equally a default staging
        // whose sheet name founds it (the routine re-issue path:
        // declining the redirect's offer takes no act, so the
        // founding itself must clear it). A pick never re-founds —
        // that lineage never went away.
        if (lineage.isNew) {
          await voidRedirectForLabel(tx, supplierCode, vendorBrand, lineage.label);
        }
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
            // Which sheet + header row produced this batch — also
            // stored columns now; the audit keeps the raw selector
            // and the column mapping beside them (the amendment's
            // audit consequence).
            sheet: input.sheet ?? null,
            sheetName: parsed.sheetName,
            sheetState: parsed.sheetState,
            profile: input.profile ?? null,
            includeHidden: input.includeHidden ?? false,
            headerRow: parsed.headerRow,
            mapping: input.mapping ?? null,
            lineageLabel: lineage.label,
            lineageHow: lineage.how,
            listDate: input.listDate,
            ...batchCounts,
            status: "STAGED",
          },
        });
        return { ...report, batchId: created.id };
      }, { timeout: 120_000, maxWait: 10_000 });
      } catch (err) {
        // Deadlock (see above): retry against the winner's
        // committed state.
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2034") {
          if (attempt < 4) continue;
          throw new PricelistRuleError(
            "Another staging of this supplier and brand kept winning the race to write — wait a moment and stage the file again.",
            "sourceFileName",
          );
        }
        // §3.1.1(c) backstop: the composite unique index on the
        // selection fired — a simultaneous staging of the same
        // selection won the race. Refuse with the same message the
        // sequential guard gives, naming the batch that is there.
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
          const winner = await db.pricelistImportBatch.findFirst({
            where: { sourceFileHash, sheetIdentity, headerRow, status: { not: "RETIRED" } },
            select: { id: true, sourceFileName: true, sheetIdentity: true, headerRow: true },
          });
          if (winner) {
            throw duplicateRefusal(winner);
          }
          // No selection winner: the unique that fired is the
          // lineage row's — two first stagings of this pair founded
          // the same label at the same moment, and the pair lock
          // (which locks batch rows) had nothing to serialise on
          // yet. Retry: the re-read joins the now-existing lineage,
          // so the joins resolve sequentially.
          if (attempt < 4) continue;
          throw new PricelistRuleError(
            "Another staging founded the same lineage at the same moment — stage the file again and it will join that lineage.",
            "lineage",
          );
        }
        throw err;
      }
    }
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
    if (report.sheetState !== null && report.sheetState !== "visible") {
      lines.push(
        `This sheet is ${report.sheetState} in the workbook — staged under the explicit hidden-sheet confirmation (§3.5).`,
      );
    }
  } else if (report.headerRow !== 1) {
    lines.push(`Header row: ${report.headerRow}`);
  }
  lines.push(
    `Lineage: ${report.lineageLabel === "" ? "(legacy / pre-selection batches)" : escapeReportText(report.lineageLabel)} (${report.lineageHow}${report.lineageIsNew ? ", new" : ""})`,
  );
  if (report.previousApplied) {
    lines.push(
      `Previous applied list in this lineage: batch ${report.previousApplied.batchId} — ${escapeReportText(report.previousApplied.sourceFileName)}${report.previousApplied.sheetName ? `, sheet "${escapeReportText(report.previousApplied.sheetName)}"` : ""}`,
    );
  }
  if (report.redirectOffer) {
    lines.push(
      `Note: this lineage was merged into "${escapeReportText(report.redirectOffer.toLabel)}"${report.redirectOffer.targetRetired ? " (that lineage is retired)" : ""} — the merge is an offer only; this staging did not follow it.`,
    );
  }
  for (const warning of report.warnings) {
    lines.push(`Warning: ${escapeReportText(warning)}`);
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
  if (report.headerBandRows.length) {
    lines.push(
      `Header bands skipped: ${report.headerBandRows.length} (a repeated header row opening a new sub-table — the mapping re-resolved under it; not staged)`,
    );
    for (const n of report.headerBandRows) {
      lines.push(`  row ${n}`);
    }
  }
  if (report.totalRows.length) {
    lines.push(`Total rows skipped: ${report.totalRows.length} (a total / subtotal footer — counted, never staged as a product)`);
    for (const n of report.totalRows) {
      lines.push(`  row ${n}`);
    }
  }
  if (report.hiddenRowCount) {
    lines.push(
      `Hidden rows staged: ${report.hiddenRowCount} (rows hidden in the sheet — staged, and flagged "row-hidden" on the row)`,
    );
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
