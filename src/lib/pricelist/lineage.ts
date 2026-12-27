// Pricelist — the selection lineage (hash-guard amendment, SETTLED
// rev 15, §4/§5). One PR implements the amendment; this module is
// its home:
//
//   - label discipline: normalised equality (trim / collapse /
//     case-fold — the codebase's catalogue normalisation), the
//     system-reserved blank (the legacy pool), the pick-list /
//     new-lineage formation the staging act resolves through;
//   - the five pins' reads: the lineage's latest applied batch under
//     the one ordering (listDate desc → appliedAt desc → createdAt
//     desc → id desc);
//   - classification validity: the persisted snapshot (predecessor +
//     per-record baseline) and its three limbs — (i) predecessor
//     standing, (ii) touched records standing as classified against
//     the persisted baseline, (iii) untouched record-writing rows
//     facing no ACTIVE pair record outside the batch's effect-scoped
//     decided-apply touch set — verified at apply time under the
//     pair lock, mirrored by the stale marking every state-changing
//     act of the pair runs;
//   - re-classification (with the limb-(iii) re-basing that makes
//     cross-lineage staleness converge in one pass);
//   - the correction ladder's acts: re-label, lineage-merge (with
//     its redirect record and lifecycle), retire-lineage (tombstone,
//     digest-bound preview), un-retire;
//   - the designation-coverage display's read model (two groupings).
//
// Every lineage-sensitive act takes the ONE pair lock
// (./pair-lock). Designations are never written here — the §3.3
// funnel stands; this module only READS designation state (for the
// preview digests and the coverage display).

import { createHash } from "node:crypto";
import { Prisma, type Item, type PricelistImportBatch, type PricelistImportRow } from "@prisma/client";
import { writeAudit } from "../audit";
import { db, type Tx } from "../db";
import { can } from "../permissions";
import { catalogMatchKey, normalizeCatalogText } from "../quotes/catalog-resolution";
import type { RowDecision } from "./apply";
import { PricelistRuleError } from "./errors";
import type { RowClass } from "./import/profiles";
import {
  classifyRows,
  coListedCodesByCode,
  foldedCodesForClassification,
  nearMatchRebaseAllowed,
  normalizeMpn,
  provablyDifferentModel,
  rebaseRowOntoRecord,
  type ClassifiedRow,
  type ExistingRecord,
} from "./import/match";
import type { ParsedRow } from "./import/parse";
import { loadFoldedExtraComponents } from "./import/folded-universe";
import { composeItemName, finalKeyOf, foldScopeKeyOf, identityComponentsFor, modelKeyScopedIn } from "./import/identity";
import { lockPairBatchRows } from "./pair-lock";
import { brandInScope, composeApplyIdentities, type ApplyIdentityContext } from "./identity-context";
import type { PricelistActor } from "./designations";
import { setReviewFlag } from "./review-flag";
import { lockCatalogueEntry, stampCatalogueChange } from "../store-catalogue/stamp";

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

/** Label equality is normalised equality: trim, whitespace-collapse,
 * case-fold (the normalisation the codebase already applies to
 * catalogue text). The stored label keeps its first-seen display
 * form. */
export function normalizeLineageLabel(label: string): string {
  return normalizeCatalogText(label);
}

/** How the legacy pool renders wherever a label is displayed. */
export function lineageDisplayLabel(label: string): string {
  return label === "" ? "(legacy / pre-selection batches)" : label;
}

export interface LineageInfo {
  /** First-seen display form. */
  label: string;
  normalised: string;
  retiredAt: Date | null;
  retiredById: string | null;
  lineageRowId: string | null;
  batchCount: number;
  /** Distinct source file names the lineage's batches arrived under. */
  fileNames: string[];
}

/** Every lineage of one pair, from the lineage rows and the batches
 * themselves (a backfilled lineage may have batches and no row). */
export async function listPairLineages(
  tx: Tx,
  supplierCode: string,
  vendorBrand: string,
): Promise<LineageInfo[]> {
  const rows = await tx.pricelistLineage.findMany({ where: { supplierCode, vendorBrand } });
  const batches = await tx.pricelistImportBatch.findMany({
    where: { supplierCode, vendorBrand },
    select: { lineageLabel: true, sourceFileName: true },
  });
  const byNorm = new Map<string, LineageInfo>();
  for (const r of rows) {
    // A merged-away lineage no longer exists for any read (its row
    // stays only because the codebase bans hard deletes).
    if (r.mergedAwayAt) continue;
    byNorm.set(normalizeLineageLabel(r.label), {
      label: r.label,
      normalised: normalizeLineageLabel(r.label),
      retiredAt: r.retiredAt,
      retiredById: r.retiredById,
      lineageRowId: r.id,
      batchCount: 0,
      fileNames: [],
    });
  }
  for (const b of batches) {
    const key = normalizeLineageLabel(b.lineageLabel);
    let info = byNorm.get(key);
    if (!info) {
      info = {
        label: b.lineageLabel,
        normalised: key,
        retiredAt: null,
        retiredById: null,
        lineageRowId: null,
        batchCount: 0,
        fileNames: [],
      };
      byNorm.set(key, info);
    }
    info.batchCount += 1;
    if (!info.fileNames.includes(b.sourceFileName)) info.fileNames.push(b.sourceFileName);
  }
  return [...byNorm.values()];
}

export function findLineage(lineages: readonly LineageInfo[], label: string): LineageInfo | null {
  const key = normalizeLineageLabel(label);
  return lineages.find((l) => l.normalised === key) ?? null;
}

/** Create the lineage row when none exists for the label (normalised)
 * — the row carries the tombstone, so acts need it to exist. A
 * merged-away row for the label is resurrected (the label exists as
 * a lineage again). */
export async function ensureLineageRow(
  tx: Tx,
  supplierCode: string,
  vendorBrand: string,
  label: string,
): Promise<{ id: string; label: string; retiredAt: Date | null; retiredById: string | null }> {
  const lineages = await listPairLineages(tx, supplierCode, vendorBrand);
  const existing = findLineage(lineages, label);
  if (existing?.lineageRowId) {
    return {
      id: existing.lineageRowId,
      label: existing.label,
      retiredAt: existing.retiredAt,
      retiredById: existing.retiredById,
    };
  }
  const key = normalizeLineageLabel(label);
  const allRows = await tx.pricelistLineage.findMany({ where: { supplierCode, vendorBrand } });
  const mergedAway = allRows.find((r) => r.mergedAwayAt && normalizeLineageLabel(r.label) === key);
  if (mergedAway) {
    const revived = await tx.pricelistLineage.update({
      where: { id: mergedAway.id },
      data: { mergedAwayAt: null },
    });
    return { id: revived.id, label: revived.label, retiredAt: revived.retiredAt, retiredById: revived.retiredById };
  }
  const created = await tx.pricelistLineage.create({
    data: { supplierCode, vendorBrand, label: existing?.label ?? label },
  });
  return { id: created.id, label: created.label, retiredAt: null, retiredById: null };
}

/** The pair's LIVE redirects (voided rows are the amendment's
 * "deleted" — filtered out of every read). */
async function liveRedirects(tx: Tx, supplierCode: string, vendorBrand: string) {
  return tx.pricelistLineageRedirect.findMany({ where: { supplierCode, vendorBrand, voidedAt: null } });
}

// ---------------------------------------------------------------------------
// The one ordering + the lineage's latest applied batch (pins 1/2/4)
// ---------------------------------------------------------------------------

/** The amendment's single ordering for "latest/previous of the
 * lineage": listDate desc → appliedAt desc → createdAt desc → id
 * desc (the ordering freshness.ts already uses). Returns < 0 when
 * `a` is the later batch. */
export function compareBatchRecency(
  a: { listDate: Date; appliedAt: Date | null; createdAt: Date; id: string },
  b: { listDate: Date; appliedAt: Date | null; createdAt: Date; id: string },
): number {
  const listA = a.listDate.getTime();
  const listB = b.listDate.getTime();
  if (listA !== listB) return listB - listA;
  const appliedA = (a.appliedAt ?? a.createdAt).getTime();
  const appliedB = (b.appliedAt ?? b.createdAt).getTime();
  if (appliedA !== appliedB) return appliedB - appliedA;
  const createdA = a.createdAt.getTime();
  const createdB = b.createdAt.getTime();
  if (createdA !== createdB) return createdB - createdA;
  return b.id.localeCompare(a.id);
}

export function sortByRecency<T extends { listDate: Date; appliedAt: Date | null; createdAt: Date; id: string }>(
  batches: readonly T[],
): T[] {
  return [...batches].sort(compareBatchRecency);
}

/** The latest APPLIED batch of one lineage of one pair (the pin
 * ordering), or null when the lineage has none applied. */
export async function latestAppliedBatchOfLineage(
  tx: Tx,
  supplierCode: string,
  vendorBrand: string,
  lineageLabel: string,
): Promise<PricelistImportBatch | null> {
  const key = normalizeLineageLabel(lineageLabel);
  const applied = await tx.pricelistImportBatch.findMany({
    where: { supplierCode, vendorBrand, status: "APPLIED" },
  });
  const ofLineage = applied.filter((b) => normalizeLineageLabel(b.lineageLabel) === key);
  return sortByRecency(ofLineage)[0] ?? null;
}

// ---------------------------------------------------------------------------
// The classification snapshot: baseline build + the three limbs
// ---------------------------------------------------------------------------

/** Per touched record, the baseline the record limb checks against:
 * the record's id, its status, and every field the classification
 * compares (DP, dates, stock fields, VAT flags). */
export interface ClassificationBaselineEntry {
  recordId: string;
  status: string;
  dp: string;
  vatIncluded: boolean;
  vatUnsure: boolean;
  stockRemark: string | null;
  orderBasis: boolean;
  leadTimeDays: number | null;
  quoteDate: string | null;
  validUntil: string | null;
}

/** The classes whose rows TOUCH a predecessor record: matched-changed
 * (record-present), dates-only, removed, and a cross-source conflict
 * row that retained its matched record. MATCHED_UNCHANGED is a
 * no-effect row and is expressly outside the record limb; a
 * record-added matched-changed row touched nothing (its
 * matchedCostRecordId is null). */
const TOUCHED_CLASSES = new Set(["MATCHED_CHANGED", "DATES_ONLY", "REMOVED", "CONFLICT"]);

/** The classes whose rows touch a snapshot record (the baseline
 * build above reads the same set). Exported for slice P2-O: the
 * Phase B apply scopes its limb (ii) to the baseline records its
 * own rows touched, computed from this set so the two can never
 * drift apart. */
export const TOUCHED_ROW_CLASSES: ReadonlySet<string> = TOUCHED_CLASSES;

export function buildBaseline(
  classified: readonly ClassifiedRow[],
  recordsById: ReadonlyMap<string, ExistingRecord>,
): ClassificationBaselineEntry[] {
  const out: ClassificationBaselineEntry[] = [];
  const seen = new Set<string>();
  for (const row of classified) {
    if (!row.matchedCostRecordId || !TOUCHED_CLASSES.has(row.classification)) continue;
    if (seen.has(row.matchedCostRecordId)) continue;
    const rec = recordsById.get(row.matchedCostRecordId);
    if (!rec) continue;
    seen.add(rec.id);
    out.push({
      recordId: rec.id,
      status: "ACTIVE",
      dp: rec.dp,
      vatIncluded: rec.vatIncluded,
      vatUnsure: rec.vatUnsure,
      stockRemark: rec.stockRemark,
      orderBasis: rec.orderBasis,
      leadTimeDays: rec.leadTimeDays,
      quoteDate: rec.quoteDate?.toISOString() ?? null,
      validUntil: rec.validUntil?.toISOString() ?? null,
    });
  }
  return out;
}

function dayMs(d: Date | null): number | null {
  return d === null ? null : Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

export type LimbResult = { ok: true } | { ok: false; limb: "i" | "ii" | "iii"; reason: string };

/** Limbs (i) and (ii) — decision-independent, so the review act and
 * the stale marking can run them before any decision set exists:
 * (i) the batch's snapshot predecessor is still the lineage's
 * latest-applied batch; (ii) every baseline record still stands as
 * classified (a STATE check against the persisted baseline — a
 * rollback whose journal restores a record to exactly its snapshot
 * values passes). */
export interface SnapshotLimbOptions {
  /** Phase B of the split apply (slice P2-O): the batch's own
   * Phase A apply is the lineage's latest applied — accept the
   * batch itself standing where its snapshot predecessor stood.
   * Any OTHER batch at the lineage's head still fails limb (i):
   * a different list applied after the classification is exactly
   * the staleness limb (i) exists to catch. */
  allowSelfAsPredecessor?: boolean;
  /** Phase B of the split apply (slice P2-O): verify limb (ii)
   * against only these baseline records — the ones the Phase B
   * rows themselves touched. The batch's own Phase A apply moved
   * the OTHER baseline records by design (it superseded and
   * retired them under its own verified limbs); that committed
   * movement is not staleness, and re-checking it would refuse
   * every Phase B apply unconditionally. */
  baselineScope?: ReadonlySet<string>;
}

export async function verifySnapshotLimbs(
  tx: Tx,
  batch: PricelistImportBatch,
  opts: SnapshotLimbOptions = {},
): Promise<LimbResult> {
  const predecessor = await latestAppliedBatchOfLineage(tx, batch.supplierCode, batch.vendorBrand, batch.lineageLabel);
  const predecessorId = predecessor?.id ?? null;
  if (
    (batch.classificationPredecessorId ?? null) !== predecessorId &&
    !(opts.allowSelfAsPredecessor && predecessorId === batch.id)
  ) {
    return {
      ok: false,
      limb: "i",
      reason: "the lineage's latest applied list changed after this batch was staged",
    };
  }
  const baseline = ((batch.classificationBaseline as ClassificationBaselineEntry[] | null) ?? []).filter(
    (entry) => !opts.baselineScope || opts.baselineScope.has(entry.recordId),
  );
  for (const entry of baseline) {
    const rec = await tx.itemCostRecord.findUnique({ where: { id: entry.recordId } });
    if (!rec) return { ok: false, limb: "ii", reason: "a record this batch's diff was computed against no longer exists" };
    if (rec.status !== entry.status) {
      return { ok: false, limb: "ii", reason: "a record this batch's diff was computed against no longer stands as classified" };
    }
    if (
      rec.dp.toFixed(2) !== entry.dp ||
      rec.vatIncluded !== entry.vatIncluded ||
      rec.vatUnsure !== entry.vatUnsure ||
      (rec.stockRemark ?? null) !== (entry.stockRemark ?? null) ||
      rec.orderBasis !== entry.orderBasis ||
      (rec.leadTimeDays ?? null) !== (entry.leadTimeDays ?? null) ||
      dayMs(rec.quoteDate) !== dayMs(entry.quoteDate ? new Date(entry.quoteDate) : null) ||
      dayMs(rec.validUntil) !== dayMs(entry.validUntil ? new Date(entry.validUntil) : null)
    ) {
      return { ok: false, limb: "ii", reason: "a record this batch's diff was computed against has changed since staging" };
    }
  }
  return { ok: true };
}

/** R4-S1 — the folded-set justification re-check. A model-less row's
 * MATCHED_* / DATES_ONLY classification is justified only by the
 * folded set's state at classification time: the code was NOT
 * folded, so the row could only be the sole ACTIVE sibling's
 * product. If a second model for that code has since appeared
 * anywhere in the current universe (this batch's rows + ACTIVE
 * records + other batches' staged rows, via the N-H2 extras
 * loader), the code is folded NOW and the stored match is a guess
 * — the same defect class as N-H1/N-H2, reached through timing
 * instead of staging order. Returns true exactly when the batch
 * carries a model-less UNIT row classified MATCHED_CHANGED,
 * MATCHED_UNCHANGED or DATES_ONLY whose fold-scope key moved
 * unfolded -> folded between the stored snapshot and a recompute
 * over the current universe. Model-carrying rows (the H-M1 pin's
 * shape), folded -> unfolded movement, and divergence on codes the
 * batch carries no such row for never trip it. A null snapshot
 * (legacy batch) keeps the existing fallback: no refusal. */
const MODEL_LESS_MATCHED_CLASSES = new Set(["MATCHED_CHANGED", "MATCHED_UNCHANGED", "DATES_ONLY"]);

export async function foldedSnapshotDivergenceMatters(
  tx: Tx,
  batch: PricelistImportBatch,
): Promise<boolean> {
  const snapshot = Array.isArray(batch.foldedCodeKeys) ? new Set(batch.foldedCodeKeys as string[]) : null;
  if (!snapshot) return false;
  const rows = await tx.pricelistImportRow.findMany({ where: { batchId: batch.id } });
  const atRiskKeys: string[] = [];
  for (const row of rows) {
    if (!MODEL_LESS_MATCHED_CLASSES.has(row.classification)) continue;
    const components = identityComponentsFor(
      {
        distributorPartCode: row.distributorPartCode,
        normalizedMpn: row.normalizedMpn,
        model: row.model,
        configuration: row.configuration,
        name: row.name,
        section: row.section,
        rowClass: (row.rowClass as RowClass | null) ?? null,
        configKey: row.configKey,
      },
      { supplierCode: batch.supplierCode, brand: batch.vendorBrand, profile: null },
    );
    if (components.modelKey || components.rowClass !== "unit") continue;
    const key = foldScopeKeyOf(components);
    if (!snapshot.has(key)) atRiskKeys.push(key);
  }
  if (atRiskKeys.length === 0) return false;
  const parsedRows: ParsedRow[] = rows
    .filter((r) => r.rowNumber !== null)
    .map((r) => ({
      rowNumber: r.rowNumber!,
      section: r.section,
      name: r.name,
      model: r.model,
      configuration: r.configuration,
      distributorPartCode: r.distributorPartCode,
      dp: r.dp,
      dpRaw: r.dpRaw,
      srp: r.srp,
      checkPrice: r.checkPrice,
      vatIncluded: r.vatIncluded,
      vatUnsure: r.vatUnsure,
      stockRemark: r.stockRemark,
      orderBasis: r.orderBasis,
      leadTimeDays: r.leadTimeDays,
      quoteDate: r.quoteDate,
      validUntil: r.validUntil,
      rejected: r.rejectReason,
      flags: (r.flags as string[] | null) ?? [],
      unpriced: r.unpriced,
      rowClass: (r.rowClass as RowClass | null) ?? null,
      configKey: r.configKey,
      optionAttach: r.optionAttach,
      hiddenRow: ((r.flags as string[] | null) ?? []).includes("row-hidden"),
    }));
  const allRecords: ExistingRecord[] = (
    await tx.itemCostRecord.findMany({ where: { status: "ACTIVE" }, include: RECORD_INCLUDE })
  ).map(toExistingRecord);
  const foldedExtraComponents = await loadFoldedExtraComponents(tx, batch.vendorBrand, batch.id);
  const recomputed = foldedCodesForClassification({
    rows: parsedRows,
    items: [],
    brand: batch.vendorBrand,
    supplierCode: batch.supplierCode,
    previousRecords: [],
    otherRecords: [],
    allRecords,
    foldedExtraComponents,
  });
  return atRiskKeys.some((key) => recomputed.has(key));
}

/** The record-writing classes that touched no snapshot record sit
 * under limb (iii). REJECTED rows write nothing and sit outside both
 * limbs; MATCHED_UNCHANGED is a no-op; DATES_ONLY / REMOVED always
 * carry their record. */
function isUntouchedRecordWriting(row: PricelistImportRow): boolean {
  if (row.matchedCostRecordId) return false;
  return (
    row.classification === "MATCHED_CHANGED" ||
    row.classification === "SUGGESTED_MATCH" ||
    row.classification === "NEAR_MATCH" ||
    row.classification === "CANDIDATE" ||
    row.classification === "CONFLICT"
  );
}

/** The effect-scoped decided-apply touch set: records a decided-apply
 * row's own effect SUPERSEDES or RETIRES (a matched-changed row that
 * touched that record, a removed row that touched that record, a
 * cross-source conflict winner that retained that record). A record
 * touched only by record-preserving touches (dates-only, skipped,
 * unchanged) confers NO cover. Computed from the digest-verified
 * decision set — never from a caller-presented set beyond it. */
export function decidedApplyTouchSet(
  rows: readonly PricelistImportRow[],
  decisionByRow: ReadonlyMap<string, RowDecision>,
): Set<string> {
  const touch = new Set<string>();
  for (const row of rows) {
    const decision = decisionByRow.get(row.id);
    if (!decision || decision.action !== "apply") continue;
    if (!row.matchedCostRecordId) continue;
    if (
      row.classification === "MATCHED_CHANGED" ||
      row.classification === "REMOVED" ||
      row.classification === "CONFLICT"
    ) {
      touch.add(row.matchedCostRecordId);
    }
  }
  return touch;
}

/** The limb-(iii) target resolver: resolves a row to the Item
 * APPLY will resolve it to, through the SAME composed-identity
 * rules apply uses — the shared context from ./identity-context
 * (composeApplyIdentities), never a standalone mirror. Two paths
 * once drifted from apply and are now composed here:
 *  - an in-batch CONFLICT winner resolves by composed final
 *    identity (finalKeyOf over the row's and each Item's composed
 *    identities), so the winner is checked against ITS OWN
 *    variant's product, never a sibling sharing its part code;
 *  - a CANDIDATE / create decision's G-2 target is keyed by the
 *    COMPOSED Item name (row name plus the model/configuration
 *    discriminator — composeItemName with the row's effective
 *    configuration), not the raw row name, and a discriminated
 *    row attaches only to a hit carrying the SAME discriminator,
 *    exactly as apply's resolveOrCreateItem guards it. */
class LimbTargetResolver {
  constructor(
    private readonly items: readonly Item[],
    private readonly batch: PricelistImportBatch,
    private readonly ctx: ApplyIdentityContext,
  ) {}

  private byCreation(a: Item, b: Item): number {
    return a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);
  }

  /** G-2's pre-create exact match, as apply performs it: the Item
   * a create decision resolves to (ACTIVE, non-option Items, the
   * §1 name+kind+unit key over the COMPOSED name), or null when it
   * creates a fresh Item on recordless ground. */
  private g2Resolution(row: PricelistImportRow, decision: RowDecision): Item | null {
    const create = decision.createItem;
    if (!create) return null;
    const identity = this.ctx.identityOfRow(row);
    const name = create.name
      ? create.name.trim()
      : composeItemName(identity, this.ctx.foldedCodes, row.name, this.ctx.effectiveConfigurationOf(row));
    if (!name) return null;
    const key = catalogMatchKey(name, create.kind ?? "GOODS", create.unit.trim());
    const hits = this.items
      .filter((it) => it.active && !it.isOption && catalogMatchKey(it.name, it.kind, it.unit) === key)
      .sort((a, b) => this.byCreation(a, b));
    const rowDiscriminated = identity.configKey !== "" || modelKeyScopedIn(identity, this.ctx.foldedCodes);
    const attachable = hits.filter((hit) => {
      if (!rowDiscriminated) return true;
      const hitIdentity = this.ctx.itemIdentityById.get(hit.id);
      if (!hitIdentity) return true;
      return hitIdentity.configKey === identity.configKey && hitIdentity.modelKey === identity.modelKey;
    });
    return attachable[0] ?? null;
  }

  /** Apply's in-batch CONFLICT resolution: the composed
   * final-identity match over ALL Items in the batch's brand
   * scope, so the winner lands on its own variant's product. */
  private conflictResolution(row: PricelistImportRow): Item | null {
    const fKey = finalKeyOf(this.ctx.identityOfRow(row), this.ctx.foldedCodes);
    const hits = this.items
      .filter(
        (it) =>
          !it.isOption &&
          brandInScope(it.brand, this.batch.vendorBrand) &&
          this.ctx.itemIdentityById.get(it.id) !== undefined &&
          finalKeyOf(this.ctx.itemIdentityById.get(it.id)!, this.ctx.foldedCodes) === fKey,
      )
      .sort((a, b) => this.byCreation(a, b));
    return hits[0] ?? null;
  }

  /** The Item an untouched record-writing row resolves to at apply
   * time, through apply's own resolution — or null when it
   * resolves to fresh, recordless ground (the blessed create
   * path). */
  resolve(
    row: PricelistImportRow,
    decision: RowDecision,
    optionResolver?: ((row: PricelistImportRow, decision: RowDecision) => string | null) | null,
  ): string | null {
    // Phase B (slice P2-O): an option row's create paths resolve by
    // composed identity among option Items — supplied by the caller,
    // which owns the identity machinery. The G-2 name-key and
    // composed-identity mirrors below are standalone resolution and
    // the §8 fence forbids them for options. Matched and
    // explicit-attach targets are phase-independent and fall
    // through to the shared switch.
    if (row.optionAttach && optionResolver) {
      if (row.classification === "NEAR_MATCH" && decision.attachToItemId) return decision.attachToItemId;
      if (row.classification === "CONFLICT" && row.matchedItemId) return row.matchedItemId;
      if (row.classification === "CANDIDATE" || row.classification === "NEAR_MATCH" || row.classification === "CONFLICT") {
        return optionResolver(row, decision);
      }
    }
    switch (row.classification) {
      case "MATCHED_CHANGED":
        return row.matchedItemId;
      case "SUGGESTED_MATCH":
        return decision.attachToItemId ?? null;
      case "NEAR_MATCH":
        if (decision.attachToItemId) return decision.attachToItemId;
        return this.g2Resolution(row, decision)?.id ?? null;
      case "CANDIDATE":
        return this.g2Resolution(row, decision)?.id ?? null;
      case "CONFLICT": {
        if (row.matchedItemId) return row.matchedItemId;
        const byIdentity = this.conflictResolution(row);
        if (byIdentity) return byIdentity.id;
        return this.g2Resolution(row, decision)?.id ?? null;
      }
      default:
        return null;
    }
  }
}

/** All three limbs, verified ONCE per batch before any effect,
 * against the committed state at that moment (the batch's own
 * in-transaction writes are never checked against themselves).
 * Intra-batch same-Item sequences are governed, not checked — they
 * execute in row order under the shipped mechanics, the one stated
 * exception to limb (iii)'s recordless reading. */
export interface ApplyLimbOptions extends SnapshotLimbOptions {
  /** Phase B (slice P2-O): how an option row's create-path target
   * resolves for limb (iii) — by composed identity among
   * option-flagged Items. Supplied by the Phase B apply, which
   * builds the identity maps; without it, option rows resolve
   * through the standalone mirrors (never used — every Phase B
   * verification passes a resolver). */
  optionTargetResolver?: (row: PricelistImportRow, decision: RowDecision) => string | null;
}

export async function verifyApplyLimbs(
  tx: Tx,
  batch: PricelistImportBatch,
  decisions: readonly RowDecision[],
  opts: ApplyLimbOptions = {},
): Promise<LimbResult> {
  const snapshot = await verifySnapshotLimbs(tx, batch, opts);
  if (!snapshot.ok) return snapshot;
  const rows = await tx.pricelistImportRow.findMany({ where: { batchId: batch.id } });
  const decisionByRow = new Map(decisions.map((d) => [d.rowId, d]));
  const touchSet = decidedApplyTouchSet(rows, decisionByRow);
  const untouched = rows.filter((row) => {
    const decision = decisionByRow.get(row.id);
    return decision?.action === "apply" && isUntouchedRecordWriting(row);
  });
  if (untouched.length === 0) return { ok: true };
  // R6-S1: an EXPLICIT attach decision confers limb-(iii) cover for
  // the target record it names. A gated row (SUGGESTED_MATCH /
  // NEAR_MATCH with matchedCostRecordId null — the R4-S1/R5-S1 heal
  // shape) can never enter decidedApplyTouchSet, which keys cover
  // off a matched record the row does not carry; yet the fence
  // family exists precisely to route this row's decision to a
  // person, and the person's attach decision IS the seen decision
  // for the named Item's pair record — the apply will supersede
  // exactly that record. Cover is conferred ONLY by that decision:
  // the attach target must be one of the row's own listed
  // suggestions / near-matches (the same membership
  // validateDecisions enforces), and it extends ONLY to that
  // Item's ACTIVE pair records. No decision, no cover.
  for (const row of untouched) {
    if (row.classification !== "SUGGESTED_MATCH" && row.classification !== "NEAR_MATCH") continue;
    const decision = decisionByRow.get(row.id)!;
    const attachId = decision.attachToItemId;
    if (!attachId) continue;
    const listed = (
      (row.classification === "SUGGESTED_MATCH" ? row.suggestions : row.nearMatches) as
        | { itemId: string }[]
        | null
    ) ?? [];
    if (!listed.some((s) => s.itemId === attachId)) continue;
    const pairRecords = await tx.itemCostRecord.findMany({
      where: {
        itemId: attachId,
        status: "ACTIVE",
        batch: { supplierCode: batch.supplierCode, vendorBrand: batch.vendorBrand },
      },
      select: { id: true },
    });
    for (const r of pairRecords) touchSet.add(r.id);
  }
  const items = await tx.item.findMany();
  const targetResolver = new LimbTargetResolver(items, batch, await composeApplyIdentities(tx, batch, items));
  for (const row of untouched) {
    const decision = decisionByRow.get(row.id)!;
    const targetId = targetResolver.resolve(row, decision, opts.optionTargetResolver);
    if (!targetId) continue; // fresh, recordless ground — the blessed path
    const pairRecords = await tx.itemCostRecord.findMany({
      where: {
        itemId: targetId,
        status: "ACTIVE",
        batch: { supplierCode: batch.supplierCode, vendorBrand: batch.vendorBrand },
      },
      select: { id: true },
    });
    const uncovered = pairRecords.find((r) => !touchSet.has(r.id));
    if (uncovered) {
      return {
        ok: false,
        limb: "iii",
        reason:
          "a product this batch writes a price for has gained a cost record the staged diff never saw — the batch must be re-classified before it can apply",
      };
    }
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Stale marking (the mirror of the limbs) + the stale act itself
// ---------------------------------------------------------------------------

/** Mark one batch classification-stale; a REVIEWED batch returns to
 * STAGED (its review was spent on a dead diff). The mark clears by
 * re-classification, or by the marking pass itself when the state
 * that stranded the batch is restored exactly (see
 * refreshStaleMarkings). */
export async function markBatchStale(tx: Tx, batchId: string): Promise<void> {
  const batch = await tx.pricelistImportBatch.findUnique({
    where: { id: batchId },
    select: { id: true, status: true, classificationStale: true },
  });
  if (!batch || batch.classificationStale) {
    if (batch?.status === "REVIEWED") {
      await tx.pricelistImportBatch.update({ where: { id: batchId }, data: { status: "STAGED" } });
    }
    return;
  }
  await tx.pricelistImportBatch.update({
    where: { id: batchId },
    data: {
      classificationStale: true,
      ...(batch.status === "REVIEWED" ? { status: "STAGED" as const } : {}),
    },
  });
}

/** The marking pass every state-changing act of a pair runs (apply,
 * rollback, retire): re-evaluate every OTHER pending (STAGED /
 * REVIEWED) batch of the pair against the limbs as they now stand.
 * REVIEWED batches are judged with their journal decision set (the
 * full three limbs); STAGED batches — no decisions yet — on limbs
 * (i)/(ii) plus the marking form of (iii): an untouched
 * record-writing row whose determinable target Item (its match, or
 * any of its listed suggestions / near-matches) now holds an ACTIVE
 * pair record.
 *
 * The pass is SYMMETRIC, because the limbs are state checks: a batch
 * whose snapshot state was disturbed and then restored exactly —
 * the rollback-restore case, a successor's re-date reversed by its
 * rollback — passes again, and a stale mark left over from the
 * disturbance is spurious, so the pass clears it. Clearing touches
 * only the flag: a batch the mark demoted from REVIEWED stays
 * STAGED and is re-reviewed (its rows and journal are intact, the
 * state they were reviewed against is back). A batch stranded by
 * state that still stands keeps its mark — only re-classification
 * proceeds from there. A batch stranded only by its own reviewed
 * decision set carries no mark and is caught by limb (iii) at its
 * own apply. */
export async function refreshStaleMarkings(
  tx: Tx,
  supplierCode: string,
  vendorBrand: string,
  actingBatchId: string | null,
): Promise<void> {
  const pending = await tx.pricelistImportBatch.findMany({
    where: { supplierCode, vendorBrand, status: { in: ["STAGED", "REVIEWED"] }, id: actingBatchId ? { not: actingBatchId } : undefined },
  });
  for (const batch of pending) {
    let stale: boolean;
    const snapshot = await verifySnapshotLimbs(tx, batch);
    if (!snapshot.ok) {
      stale = true;
    } else if (batch.status === "REVIEWED") {
      const journal = (batch.applyJournal as { review?: { decisions?: RowDecision[] } } | null) ?? {};
      const decisions = journal.review?.decisions ?? [];
      const full = await verifyApplyLimbs(tx, batch, decisions);
      stale = !full.ok;
    } else {
      // STAGED: the marking form of limb (iii).
      stale = false;
      const rows = await tx.pricelistImportRow.findMany({ where: { batchId: batch.id } });
      const untouched = rows.filter(isUntouchedRecordWriting);
      for (const row of untouched) {
        const targetIds = new Set<string>();
        if (row.matchedItemId) targetIds.add(row.matchedItemId);
        for (const s of ((row.suggestions as { itemId: string }[] | null) ?? [])) targetIds.add(s.itemId);
        for (const n of ((row.nearMatches as { itemId: string }[] | null) ?? [])) targetIds.add(n.itemId);
        for (const itemId of targetIds) {
          const found = await tx.itemCostRecord.findFirst({
            where: {
              itemId,
              status: "ACTIVE",
              batch: { supplierCode, vendorBrand },
            },
            select: { id: true },
          });
          if (found) {
            stale = true;
            break;
          }
        }
        if (stale) break;
      }
    }
    if (stale) {
      await markBatchStale(tx, batch.id);
    } else if (batch.classificationStale) {
      // The disturbance was reversed — the mark is spurious now.
      await tx.pricelistImportBatch.update({
        where: { id: batch.id },
        data: { classificationStale: false },
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Re-classification (with limb-(iii) re-basing)
// ---------------------------------------------------------------------------

function toExistingRecord(rec: {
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

const RECORD_INCLUDE = { item: { select: { name: true, brand: true, isOption: true } } } as const;

export interface ReclassificationResult {
  batchId: string;
  predecessorId: string | null;
  rebasedRowCount: number;
  counts: Record<string, number>;
}

/** Recompute a STAGED/REVIEWED batch's classification against its
 * lineage's current predecessor, re-basing any limb-(iii)-stranded
 * row on the pair's current record for its target Item, and persist
 * the fresh snapshot (predecessor + baseline). The batch returns to
 * STAGED with its review journal cleared — the rows are rewritten,
 * so the old row ids (and the decisions made on them) are dead.
 * Runs inside the caller's pair-lock transaction. */
export async function reclassifyBatchInTx(
  tx: Tx,
  batch: PricelistImportBatch,
  actor: PricelistActor,
): Promise<ReclassificationResult> {
  const oldRows = await tx.pricelistImportRow.findMany({ where: { batchId: batch.id } });
  const categoryByRowNumber = new Map<number, string | null>();
  for (const r of oldRows) {
    if (r.rowNumber !== null) categoryByRowNumber.set(r.rowNumber, r.suggestedCategory);
  }
  // The parse-level rows are the staged rows minus the synthetic
  // REMOVED entries (rowNumber null) — REMOVED is regenerated by the
  // classification against the new predecessor.
  const parsedRows: ParsedRow[] = oldRows
    .filter((r) => r.rowNumber !== null)
    .map((r) => ({
      rowNumber: r.rowNumber!,
      section: r.section,
      name: r.name,
      model: r.model,
      configuration: r.configuration,
      distributorPartCode: r.distributorPartCode,
      dp: r.dp,
      dpRaw: r.dpRaw,
      srp: r.srp,
      checkPrice: r.checkPrice,
      vatIncluded: r.vatIncluded,
      vatUnsure: r.vatUnsure,
      stockRemark: r.stockRemark,
      orderBasis: r.orderBasis,
      leadTimeDays: r.leadTimeDays,
      quoteDate: r.quoteDate,
      validUntil: r.validUntil,
      rejected: r.rejectReason,
      flags: (r.flags as string[] | null) ?? [],
      unpriced: r.unpriced,
      rowClass: (r.rowClass as RowClass | null) ?? null,
      configKey: r.configKey,
      optionAttach: r.optionAttach,
      hiddenRow: ((r.flags as string[] | null) ?? []).includes("row-hidden"),
    }));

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
  const itemActive = new Map(items.map((i) => [i.id, i.active]));
  const predecessor = await latestAppliedBatchOfLineage(tx, batch.supplierCode, batch.vendorBrand, batch.lineageLabel);
  const previousRecords: ExistingRecord[] = predecessor
    ? (await tx.itemCostRecord.findMany({ where: { batchId: predecessor.id, status: "ACTIVE" }, include: RECORD_INCLUDE })).map(toExistingRecord)
    : [];
  const otherRecords: ExistingRecord[] = (
    await tx.itemCostRecord.findMany({
      where: { status: "ACTIVE", supplierCode: { not: batch.supplierCode } },
      include: RECORD_INCLUDE,
    })
  ).map(toExistingRecord);

  // The pair's records (all lineages of this supplier+brand) —
  // loaded before classification: the identity derivation reads
  // them, and the re-basing below reuses the same set.
  const pairRecords: ExistingRecord[] = (
    await tx.itemCostRecord.findMany({
      where: { status: "ACTIVE", batch: { supplierCode: batch.supplierCode, vendorBrand: batch.vendorBrand } },
      include: RECORD_INCLUDE,
    })
  ).map(toExistingRecord);

  // N-H2: staged rows of OTHER batches of this brand (not
  // REJECTED / not ROLLED_BACK / not RETIRED) feed the folded-set
  // computation only, exactly as at staging — this batch's own
  // rows are excluded (they already enter as the input rows above).
  const foldedExtraComponents = await loadFoldedExtraComponents(tx, batch.vendorBrand, batch.id);
  const reclassifyInput = {
    rows: parsedRows,
    items,
    brand: batch.vendorBrand,
    supplierCode: batch.supplierCode,
    previousRecords,
    otherRecords,
    allRecords: [...previousRecords, ...otherRecords, ...pairRecords],
    foldedExtraComponents,
  };
  let classified = classifyRows(reclassifyInput);
  const foldedCodeKeys = [...foldedCodesForClassification(reclassifyInput)].sort();

  // Re-basing: an untouched record-writing row whose determinable
  // target Item holds the pair's current ACTIVE record re-bases on
  // that record — it becomes a touched effect row with a fresh
  // baseline, and proceeds through review on a seen diff. Row-scoped:
  // the batch's REMOVED universe stays lineage-scoped (classifyRows
  // computed it against the predecessor alone).
  const pairRecordByItem = new Map<string, ExistingRecord>();
  for (const rec of pairRecords) {
    if (!pairRecordByItem.has(rec.itemId)) pairRecordByItem.set(rec.itemId, rec);
  }
  // Co-listing deny data (adjudication delta, 2026-12-22): the
  // codes of this batch's near-match / suggested alias candidates
  // and of their target records form a small candidate set; ONE
  // bounded query loads the staged rows carrying those codes
  // (brand-wide, batches not REJECTED / ROLLED_BACK / RETIRED —
  // the folded-universe boundary), grouped by batch in memory.
  // A code pair that any one staged batch lists as separate line
  // items is co-listed. This batch's own rows are added explicitly
  // so its population counts whatever its status. No per-row query.
  const candidateCodes = new Set<string>();
  const codeOfRow = (r: ClassifiedRow): string | null =>
    r.normalizedMpn ?? (r.distributorPartCode ? normalizeMpn(r.distributorPartCode) : null);
  const codeOfRecord = (r: ExistingRecord): string | null =>
    r.normalizedMpn ?? (r.distributorPartCode ? normalizeMpn(r.distributorPartCode) : null);
  for (const row of classified) {
    if (row.classification !== "NEAR_MATCH" && row.classification !== "SUGGESTED_MATCH") continue;
    const rc = codeOfRow(row);
    if (rc) candidateCodes.add(rc);
    const targetIds =
      row.classification === "NEAR_MATCH" ? row.nearMatches.map((n) => n.itemId) : row.suggestions.map((sg) => sg.itemId);
    for (const id of targetIds) {
      const rec = pairRecordByItem.get(id);
      const code = rec ? codeOfRecord(rec) : null;
      if (code) candidateCodes.add(code);
    }
  }
  let coListedByCode = new Map<string, Set<string>>();
  if (candidateCodes.size > 0) {
    const staged = await tx.pricelistImportRow.findMany({
      where: {
        batch: { vendorBrand: batch.vendorBrand, status: { notIn: ["REJECTED", "ROLLED_BACK", "RETIRED"] } },
        normalizedMpn: { in: [...candidateCodes] },
        // Only genuine line items count as co-listing: synthetic
        // REMOVED rows (rowNumber null) carry the removed record
        // code inside the removing batch and would falsely
        // co-list every alias pair with its own target.
        rowNumber: { not: null },
      },
      select: { batchId: true, normalizedMpn: true, distributorPartCode: true },
    });
    const grouping: { batchId: string; code: string | null }[] = staged.map((r) => ({
      batchId: r.batchId,
      code: r.normalizedMpn ?? (r.distributorPartCode ? normalizeMpn(r.distributorPartCode) : null),
    }));
    for (const r of parsedRows) {
      grouping.push({ batchId: batch.id, code: r.distributorPartCode ? normalizeMpn(r.distributorPartCode) : null });
    }
    coListedByCode = coListedCodesByCode(grouping);
  }

  let rebasedRowCount = 0;
  const foldedSet = new Set(foldedCodeKeys);
  classified = classified.map((row) => {
    if (row.matchedCostRecordId) return row;
    // R5-S1 (generalising R4-S1): a model-less unit row on a folded
    // code is never re-based onto any record, whatever its fresh
    // classification. The classification pass's verdict for such a
    // row is honest — the row cannot be told apart from the folded
    // sibling, so re-basing it onto the sole pair record would
    // re-create the silent match the folded guard exists to
    // prevent. R4-S1 exempted only the NEAR_MATCH limb, but the
    // same row can instead classify SUGGESTED_MATCH when its
    // composed name (name + config suffix, no model scoped in)
    // exactly hits the sibling Item's name, and the SUGGESTED_MATCH
    // limb would then re-base it onto that sibling's record. The
    // gate therefore sits on the whole map entry, before the
    // per-classification limb dispatch: the row keeps its fresh
    // classification (and its null matched ids) for a person's
    // attach decision at review.
    const components = identityComponentsFor(row, {
      supplierCode: batch.supplierCode,
      brand: batch.vendorBrand,
      profile: null,
    });
    if (!components.modelKey && components.rowClass === "unit" && foldedSet.has(foldScopeKeyOf(components))) {
      return row;
    }
    const rowFolded = foldedSet.has(foldScopeKeyOf(components));
    let targetItemIds: (string | null)[] = [];
    if (row.classification === "MATCHED_CHANGED" || row.classification === "CONFLICT") {
      targetItemIds = [row.matchedItemId];
    } else if (row.classification === "SUGGESTED_MATCH") {
      targetItemIds = row.suggestions.map((s) => s.itemId);
    } else if (row.classification === "NEAR_MATCH") {
      targetItemIds = row.nearMatches.map((n) => n.itemId);
    } else {
      return row; // CANDIDATE: no determinable target — its fate is the G-2 resolution at apply
    }
    for (const itemId of targetItemIds) {
      if (!itemId) continue;
      const record = pairRecordByItem.get(itemId);
      // The folded-code model deny (P4 follow-up, 2026-12-22): a
      // target record that is the row's folded SIBLING (same code,
      // provably different unit model — 7230C008AA at 4135 against
      // the 4125 record) is never a re-base target on ANY limb: the
      // row keeps its fresh classification for a person's decision
      // instead of writing its price onto the sibling's record.
      if (record && provablyDifferentModel(row, record, rowFolded)) continue;
      // P4 adjudication gate: a NEAR_MATCH row re-bases only onto a
      // record that is its own product (same code, or the
      // adjudicated alias shape — nearMatchRebaseAllowed). A
      // different-code near-match is a DISTINCT product: the row
      // keeps its NEAR_MATCH class (and its null matched ids) and
      // flows to create/match its own Item at apply, instead of
      // writing its price onto the near-match Item's record.
      const coListedForRow = codeOfRow(row) ? coListedByCode.get(codeOfRow(row)!) : undefined;
      let gateOk = true;
      if (record && row.classification === "NEAR_MATCH") {
        gateOk = nearMatchRebaseAllowed(row, record, coListedForRow, rowFolded);
      } else if (record && row.classification === "SUGGESTED_MATCH") {
        // Narrow co-listing extension: an identical-name suggestion
        // that is exactly an alias-shape pair (it would pass the
        // alias limb on shape alone) loses the AUTOMATIC re-base
        // when co-listing flips the alias verdict — the NPG pairs
        // carry identical names, so without this the suggested limb
        // would re-base them around the near-match gate. Every
        // other suggested re-base is unchanged.
        gateOk = !(nearMatchRebaseAllowed(row, record, undefined, rowFolded) && !nearMatchRebaseAllowed(row, record, coListedForRow, rowFolded));
      }
      if (record && gateOk) {
        rebasedRowCount += 1;
        const rebased = rebaseRowOntoRecord(row, record);
        return { ...rebased, matchedItemActive: itemActive.get(record.itemId) ?? rebased.matchedItemActive };
      }
    }
    return row;
  });

  const counts: Record<string, number> = {};
  for (const row of classified) counts[row.classification] = (counts[row.classification] ?? 0) + 1;
  const batchCounts = {
    newCount: (counts.CANDIDATE ?? 0) + (counts.NEAR_MATCH ?? 0),
    changedCount: counts.MATCHED_CHANGED ?? 0,
    datesOnlyCount: counts.DATES_ONLY ?? 0,
    removedCount: counts.REMOVED ?? 0,
    conflictCount: counts.CONFLICT ?? 0,
    nearMatchCount: classified.filter((r) => r.nearMatches.length > 0).length,
  };
  const recordsById = new Map<string, ExistingRecord>();
  for (const rec of [...previousRecords, ...pairRecords]) recordsById.set(rec.id, rec);
  const baseline = buildBaseline(classified, recordsById);

  // The rows are rewritten IN PLACE (the codebase bans hard
  // deletes): parsed rows keep their ids — the parsed set is fixed,
  // one classified row per parsed row, matched by row number;
  // REMOVED rows are matched by the record they remove; a REMOVED
  // row whose record left the predecessor set becomes an inert
  // REJECTED row carrying the reason (it can only ever be skipped),
  // and genuinely new REMOVED rows are created.
  const rowData = (row: ClassifiedRow) => ({
    batchId: batch.id,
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
    // An update must CLEAR a Json field the new classification no
    // longer carries (undefined would leave the old value standing).
    changeKinds: row.changeKinds.length ? row.changeKinds : Prisma.JsonNull,
    flags: row.flags.length ? row.flags : Prisma.JsonNull,
    matchedItemId: row.matchedItemId,
    matchedItemActive: row.matchedItemActive,
    matchedCostRecordId: row.matchedCostRecordId,
    suggestions: row.suggestions.length ? row.suggestions : Prisma.JsonNull,
    nearMatches: row.nearMatches.length ? row.nearMatches : Prisma.JsonNull,
    conflict: row.conflict ?? Prisma.JsonNull,
    rejectReason: row.rejected,
    suggestedCategory: row.rowNumber !== null ? (categoryByRowNumber.get(row.rowNumber) ?? null) : null,
  });
  const oldParsedByNumber = new Map<number, string>();
  const oldRemovedByRecord = new Map<string, string>();
  for (const r of oldRows) {
    if (r.rowNumber !== null) oldParsedByNumber.set(r.rowNumber, r.id);
    else if (r.classification === "REMOVED" && r.matchedCostRecordId) oldRemovedByRecord.set(r.matchedCostRecordId, r.id);
  }
  const usedOldIds = new Set<string>();
  for (const row of classified) {
    const data = rowData(row);
    const oldId =
      row.rowNumber !== null
        ? oldParsedByNumber.get(row.rowNumber)
        : row.matchedCostRecordId
          ? oldRemovedByRecord.get(row.matchedCostRecordId)
          : undefined;
    if (oldId) {
      usedOldIds.add(oldId);
      await tx.pricelistImportRow.update({ where: { id: oldId }, data });
    } else {
      await tx.pricelistImportRow.create({ data });
    }
  }
  for (const oldId of oldRemovedByRecord.values()) {
    if (usedOldIds.has(oldId)) continue;
    await tx.pricelistImportRow.update({
      where: { id: oldId },
      data: {
        classification: "REJECTED",
        rejectReason:
          "No longer a removal — the record this row removed no longer stands in the lineage's latest applied list (re-classification).",
        matchedItemId: null,
        matchedItemActive: null,
        matchedCostRecordId: null,
        changeKinds: Prisma.JsonNull,
        suggestions: Prisma.JsonNull,
        nearMatches: Prisma.JsonNull,
        conflict: Prisma.JsonNull,
      },
    });
  }
  await tx.pricelistImportBatch.update({
    where: { id: batch.id },
    data: {
      ...batchCounts,
      status: "STAGED",
      applyJournal: Prisma.JsonNull,
      classificationPredecessorId: predecessor?.id ?? null,
      classificationBaseline: baseline as unknown as Prisma.InputJsonValue,
      classificationStale: false,
      foldedCodeKeys,
    },
  });
  await writeAudit(tx, {
    userId: actor.id,
    entityType: "PricelistImportBatch",
    entityId: batch.id,
    action: "update",
    before: { classificationStale: batch.classificationStale, status: batch.status },
    after: {
      reclassified: true,
      predecessorBatchId: predecessor?.id ?? null,
      rebasedRowCount,
      status: "STAGED",
    },
  });
  return { batchId: batch.id, predecessorId: predecessor?.id ?? null, rebasedRowCount, counts };
}

// ---------------------------------------------------------------------------
// Staging's lineage resolution (§4 label formation)
// ---------------------------------------------------------------------------

export type LineageChoice =
  | { mode: "default" }
  | { mode: "pick"; label: string }
  | { mode: "new"; label: string };

export interface ResolvedLineage {
  /** The display-form label the batch joins. */
  label: string;
  how: "default" | "continuation" | "new";
  /** True when the label founds a lineage the pair has not carried. */
  isNew: boolean;
  joinsExisting: boolean;
  retired: boolean;
  /** A merge redirect offering this label's lineage a continuation
   * elsewhere — an offer, never automatic. */
  redirectOffer: { fromLabel: string; toLabel: string; targetRetired: boolean } | null;
  /** The pair has ANY prior lineage history (the new-lineage
   * surfacing condition). */
  pairHasHistory: boolean;
  priorFileNames: string[];
}

/** Resolve the lineage a staging joins, under §4's label discipline.
 * Read-only — the caller (staging) runs it under the pair lock and
 * acts on the result (refusals, the collision confirmation, the
 * lineage-row creation). */
export async function resolveStagingLineage(
  tx: Tx,
  input: {
    supplierCode: string;
    vendorBrand: string;
    sheetIdentity: string;
    choice: LineageChoice;
  },
): Promise<ResolvedLineage> {
  const { supplierCode, vendorBrand } = input;
  const lineages = await listPairLineages(tx, supplierCode, vendorBrand);
  const pairHasHistory = lineages.some((l) => l.batchCount > 0);
  const redirects = await liveRedirects(tx, supplierCode, vendorBrand);

  const offerFor = (label: string): ResolvedLineage["redirectOffer"] => {
    const key = normalizeLineageLabel(label);
    const redirect = redirects.find((r) => normalizeLineageLabel(r.sourceLabel) === key);
    if (!redirect) return null;
    const target = findLineage(lineages, redirect.targetLabel);
    return {
      fromLabel: redirect.sourceLabel,
      toLabel: redirect.targetLabel,
      targetRetired: target?.retiredAt != null,
    };
  };

  if (input.choice.mode === "pick") {
    const wanted = input.choice.label;
    if (normalizeLineageLabel(wanted) === "") {
      throw new PricelistRuleError(
        "The legacy pool is a system identity — it cannot be picked as a lineage. Pick one of the pair's named lineages, or confirm a new one.",
        "lineage",
      );
    }
    const existing = findLineage(lineages, wanted);
    if (!existing || (existing.batchCount === 0 && !existing.lineageRowId)) {
      throw new PricelistRuleError(
        `There is no lineage "${wanted.trim()}" for this supplier and brand to continue — pick an existing lineage, or confirm a new one.`,
        "lineage",
      );
    }
    return {
      label: existing.label,
      how: "continuation",
      isNew: false,
      joinsExisting: existing.batchCount > 0,
      retired: existing.retiredAt != null,
      redirectOffer: null,
      pairHasHistory,
      priorFileNames: existing.fileNames,
    };
  }

  if (input.choice.mode === "new") {
    const wanted = input.choice.label.trim().replace(/\s+/g, " ");
    if (normalizeLineageLabel(wanted) === "") {
      throw new PricelistRuleError("A lineage label cannot be blank — the blank label is the system-reserved legacy pool.", "lineage");
    }
    const existing = findLineage(lineages, wanted);
    if (existing && (existing.batchCount > 0 || existing.lineageRowId)) {
      throw new PricelistRuleError(
        `The lineage "${existing.label}" already exists for this supplier and brand — continue it with a pick instead of confirming it as new.`,
        "lineage",
      );
    }
    return {
      label: wanted,
      how: "new",
      isNew: true,
      joinsExisting: false,
      retired: false,
      redirectOffer: null,
      pairHasHistory,
      priorFileNames: [],
    };
  }

  // Default: the resolved sheet name is the label.
  const label = input.sheetIdentity;
  const existing = findLineage(lineages, label);
  const joinsExisting = !!existing && existing.batchCount > 0;
  return {
    label: existing?.label ?? label,
    how: "default",
    isNew: !joinsExisting && !(existing && existing.lineageRowId),
    joinsExisting,
    retired: existing?.retiredAt != null,
    redirectOffer: offerFor(label),
    pairHasHistory,
    priorFileNames: existing?.fileNames ?? [],
  };
}

// ---------------------------------------------------------------------------
// Digest helpers (preview-bound consent, §5 item 5)
// ---------------------------------------------------------------------------

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

export function stateDigest(value: unknown): string {
  return createHash("sha256").update(stableStringify(value)).digest("hex");
}

interface BatchStackEntry {
  id: string;
  status: string;
  listDate: string;
}

async function batchStack(
  tx: Tx,
  supplierCode: string,
  vendorBrand: string,
  normalisedLabel: string,
): Promise<{ stack: BatchStackEntry[]; batches: PricelistImportBatch[] }> {
  const all = await tx.pricelistImportBatch.findMany({ where: { supplierCode, vendorBrand } });
  const ofLineage = sortByRecency(all.filter((b) => normalizeLineageLabel(b.lineageLabel) === normalisedLabel));
  return {
    stack: ofLineage.map((b) => ({ id: b.id, status: b.status, listDate: b.listDate.toISOString() })),
    batches: ofLineage,
  };
}

async function designationStates(
  tx: Tx,
  batchIds: readonly string[],
): Promise<{ batchId: string; activeDesignationId: string | null }[]> {
  const out: { batchId: string; activeDesignationId: string | null }[] = [];
  for (const batchId of [...batchIds].sort()) {
    const active = await tx.committedSourceDesignation.findFirst({
      where: { batchId, revokedAt: null },
      orderBy: { designatedAt: "desc" },
      select: { id: true },
    });
    out.push({ batchId, activeDesignationId: active?.id ?? null });
  }
  return out;
}

// ---------------------------------------------------------------------------
// The acts
// ---------------------------------------------------------------------------

function requireAdmin(actor: PricelistActor): void {
  if (!can(actor, "manage_settings")) {
    throw new PricelistRuleError("Only an admin can run a pricelist lineage act.");
  }
}

const TX_OPTS = { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 120_000, maxWait: 10_000 } as const;

export class PricelistLineageService {
  /** Re-classify a pending batch against its lineage's current
   * state (the stale mark's remedy; also the explicit act). */
  async reclassify(batchId: string, actor: PricelistActor): Promise<ReclassificationResult> {
    requireAdmin(actor);
    const probe = await db.pricelistImportBatch.findUnique({ where: { id: batchId } });
    if (!probe) throw new PricelistRuleError("That import batch does not exist.", "batchId");
    return db.$transaction(async (tx) => {
      await lockPairBatchRows(tx, probe.supplierCode, probe.vendorBrand);
      const batch = await tx.pricelistImportBatch.findUniqueOrThrow({ where: { id: batchId } });
      if (batch.status !== "STAGED" && batch.status !== "REVIEWED") {
        throw new PricelistRuleError("Only a staged or reviewed batch can be re-classified.", "batchId");
      }
      return reclassifyBatchInTx(tx, batch, actor);
    }, TX_OPTS);
  }

  /** The correction ladder's pre-apply rung: change a STAGED or
   * REVIEWED batch's lineage label. Always re-classifies against
   * the new lineage's predecessor; a REVIEWED batch returns to
   * STAGED (its review was spent on a diff under the wrong
   * lineage). The target is formed under §4's label discipline: a
   * pick from the pair's existing labels, or a new label confirmed
   * by this act — blank refused, a retired lineage never a target. */
  async relabel(
    batchId: string,
    target: { label: string; isNew: boolean },
    actor: PricelistActor,
  ): Promise<ReclassificationResult> {
    requireAdmin(actor);
    const probe = await db.pricelistImportBatch.findUnique({ where: { id: batchId } });
    if (!probe) throw new PricelistRuleError("That import batch does not exist.", "batchId");
    return db.$transaction(async (tx) => {
      await lockPairBatchRows(tx, probe.supplierCode, probe.vendorBrand);
      const batch = await tx.pricelistImportBatch.findUniqueOrThrow({ where: { id: batchId } });
      if (batch.status !== "STAGED" && batch.status !== "REVIEWED") {
        throw new PricelistRuleError("Only a staged or reviewed batch can be re-labelled — an applied batch's lineage is corrected by a lineage merge.", "batchId");
      }
      const resolved = await resolveStagingLineage(tx, {
        supplierCode: batch.supplierCode,
        vendorBrand: batch.vendorBrand,
        sheetIdentity: batch.sheetIdentity,
        choice: target.isNew ? { mode: "new", label: target.label } : { mode: "pick", label: target.label },
      });
      if (resolved.retired) {
        throw new PricelistRuleError(
          `The lineage "${lineageDisplayLabel(resolved.label)}" is retired — a retired lineage is never a re-label target. Un-retire it first if it should receive batches again.`,
          "lineage",
        );
      }
      if (normalizeLineageLabel(resolved.label) === normalizeLineageLabel(batch.lineageLabel)) {
        throw new PricelistRuleError("That batch already belongs to that lineage.", "lineage");
      }
      await tx.pricelistImportBatch.update({ where: { id: batchId }, data: { lineageLabel: resolved.label } });
      await ensureLineageRow(tx, batch.supplierCode, batch.vendorBrand, resolved.label);
      // A re-label that CREATES a redirected source label deletes the
      // redirect (the label exists as a lineage again).
      if (resolved.how === "new") {
        await voidRedirectForLabel(tx, batch.supplierCode, batch.vendorBrand, resolved.label);
      }
      await writeAudit(tx, {
        userId: actor.id,
        entityType: "PricelistImportBatch",
        entityId: batchId,
        action: "update",
        before: { lineageLabel: batch.lineageLabel },
        after: { lineageLabel: resolved.label, relabelled: true },
      });
      const fresh = await tx.pricelistImportBatch.findUniqueOrThrow({ where: { id: batchId } });
      return reclassifyBatchInTx(tx, fresh, actor);
    }, TX_OPTS);
  }

  /** The merge preview: what actually changes (records never move) —
   * the batches moved and the rollback-order consequence — plus the
   * digest the confirmation binds to. */
  async previewMerge(input: {
    supplierCode: string;
    vendorBrand: string;
    sourceLabel: string;
    targetLabel: string;
  }): Promise<MergePreview> {
    return db.$transaction(async (tx) => this.mergePreviewInTx(tx, input));
  }

  private async mergePreviewInTx(
    tx: Tx,
    input: { supplierCode: string; vendorBrand: string; sourceLabel: string; targetLabel: string },
  ): Promise<MergePreview> {
    const { supplierCode, vendorBrand } = input;
    const lineages = await listPairLineages(tx, supplierCode, vendorBrand);
    const source = findLineage(lineages, input.sourceLabel);
    const target = findLineage(lineages, input.targetLabel);
    if (!source || (source.batchCount === 0 && !source.lineageRowId)) {
      throw new PricelistRuleError("The source lineage does not exist for this supplier and brand.", "lineage");
    }
    if (!target || (target.batchCount === 0 && !target.lineageRowId)) {
      throw new PricelistRuleError("The target must be an existing lineage of this supplier and brand — a merge never creates a label.", "lineage");
    }
    if (source.normalised === target.normalised) {
      throw new PricelistRuleError("A lineage cannot be merged into itself.", "lineage");
    }
    const inputs = await this.mergeInputs(tx, supplierCode, vendorBrand, source, target);
    const sourceStack = await batchStack(tx, supplierCode, vendorBrand, source.normalised);
    return {
      digest: stateDigest(inputs),
      sourceLabel: source.label,
      targetLabel: target.label,
      batchesMoved: sourceStack.batches.map((b) => ({ id: b.id, status: b.status, listDate: b.listDate.toISOString() })),
      rollbackNote:
        "The moved batches enter the target lineage's rollback order in their own order: after the merge, recovering a target-lineage batch may first require rolling back a moved-in batch above it. No product's governing record, price state or firm eligibility changes — records never move, only labels do.",
    };
  }

  private async mergeInputs(
    tx: Tx,
    supplierCode: string,
    vendorBrand: string,
    source: LineageInfo,
    target: LineageInfo,
  ): Promise<unknown> {
    const sourceStack = await batchStack(tx, supplierCode, vendorBrand, source.normalised);
    const targetStack = await batchStack(tx, supplierCode, vendorBrand, target.normalised);
    const redirects = await liveRedirects(tx, supplierCode, vendorBrand);
    return {
      source: {
        label: source.normalised,
        tombstone: { retiredAt: source.retiredAt?.toISOString() ?? null, retiredById: source.retiredById },
        stack: sourceStack.stack,
      },
      target: {
        label: target.normalised,
        tombstone: { retiredAt: target.retiredAt?.toISOString() ?? null, retiredById: target.retiredById },
        stack: targetStack.stack,
      },
      redirects: redirects
        .map((r) => ({ source: normalizeLineageLabel(r.sourceLabel), target: normalizeLineageLabel(r.targetLabel) }))
        .sort((a, b) => a.source.localeCompare(b.source)),
      designations: await designationStates(tx, [
        ...sourceStack.batches.map((b) => b.id),
        ...targetStack.batches.map((b) => b.id),
      ]),
    };
  }

  /** Merge one lineage into another (the post-apply split rung).
   * Digest-bound: execution re-computes the enumerated inputs under
   * the pair lock and refuses on any mismatch. Fences: no STAGED or
   * REVIEWED batch in either lineage; neither lineage retired; the
   * target an existing lineage; the legacy "" lineage may be a
   * source, never a target. */
  async merge(
    input: { supplierCode: string; vendorBrand: string; sourceLabel: string; targetLabel: string; digest: string },
    actor: PricelistActor,
  ): Promise<{ sourceLabel: string; targetLabel: string; batchesMoved: number }> {
    requireAdmin(actor);
    const { supplierCode, vendorBrand } = input;
    return db.$transaction(async (tx) => {
      await lockPairBatchRows(tx, supplierCode, vendorBrand);
      const lineages = await listPairLineages(tx, supplierCode, vendorBrand);
      const source = findLineage(lineages, input.sourceLabel);
      const target = findLineage(lineages, input.targetLabel);
      if (!source || (source.batchCount === 0 && !source.lineageRowId)) {
        throw new PricelistRuleError("The source lineage does not exist for this supplier and brand.", "lineage");
      }
      if (normalizeLineageLabel(input.targetLabel) === "") {
        throw new PricelistRuleError("The legacy pool can be merged away, but it is never a merge target — blank is not an operator-chosen label.", "lineage");
      }
      if (!target || (target.batchCount === 0 && !target.lineageRowId)) {
        throw new PricelistRuleError("The target must be an existing lineage of this supplier and brand — a merge never creates a label.", "lineage");
      }
      if (source.normalised === target.normalised) {
        throw new PricelistRuleError("A lineage cannot be merged into itself.", "lineage");
      }
      if (source.retiredAt || target.retiredAt) {
        throw new PricelistRuleError(
          "A retired lineage cannot be merged or merged into — a tombstone is never silently discarded. Un-retire it first.",
          "lineage",
        );
      }
      const inputs = await this.mergeInputs(tx, supplierCode, vendorBrand, source, target);
      if (stateDigest(inputs) !== input.digest) {
        throw new PricelistRuleError(
          "This merge was previewed against a different state of the two lineages — preview it again before confirming.",
          "digest",
        );
      }
      const sourceStack = await batchStack(tx, supplierCode, vendorBrand, source.normalised);
      const targetStack = await batchStack(tx, supplierCode, vendorBrand, target.normalised);
      const pending = [...sourceStack.batches, ...targetStack.batches].filter(
        (b) => b.status === "STAGED" || b.status === "REVIEWED",
      );
      if (pending.length) {
        throw new PricelistRuleError(
          "A batch of one of these lineages is still staged or reviewed — its diff was computed against its old lineage. Apply, reject or re-label it first.",
          "lineage",
        );
      }
      // The act: every source batch takes the target label. Records
      // never move; designations follow their batch unchanged.
      for (const batch of sourceStack.batches) {
        await tx.pricelistImportBatch.update({ where: { id: batch.id }, data: { lineageLabel: target.label } });
      }
      // The redirect, with its lifecycle: record source→target;
      // rewrite every redirect whose target was the source to point
      // at the target (transitivity); a redirect that becomes
      // self-referential is voided (the amendment's "deleted" — the
      // codebase bans hard deletes, so the void marker carries it).
      const redirects = await liveRedirects(tx, supplierCode, vendorBrand);
      for (const redirect of redirects) {
        const rSource = normalizeLineageLabel(redirect.sourceLabel);
        const rTarget = normalizeLineageLabel(redirect.targetLabel);
        if (rSource === source.normalised) continue; // replaced below
        if (rTarget === source.normalised) {
          if (rSource === target.normalised) {
            await tx.pricelistLineageRedirect.update({
              where: { id: redirect.id },
              data: { voidedAt: new Date() },
            });
          } else {
            await tx.pricelistLineageRedirect.update({
              where: { id: redirect.id },
              data: { targetLabel: target.label },
            });
          }
        }
      }
      const stale = redirects.find((r) => normalizeLineageLabel(r.sourceLabel) === source.normalised);
      if (stale) {
        await tx.pricelistLineageRedirect.update({
          where: { id: stale.id },
          data: { targetLabel: target.label, sourceLabel: source.label },
        });
      } else {
        await upsertRedirect(tx, {
          supplierCode,
          vendorBrand,
          sourceLabel: source.label,
          targetLabel: target.label,
          createdById: actor.id,
        });
      }
      // The source lineage row is marked merged-away (never deleted;
      // it was never retired — the fence above — so no tombstone is
      // discarded). listPairLineages skips it from here on.
      if (source.lineageRowId) {
        await tx.pricelistLineage.update({
          where: { id: source.lineageRowId },
          data: { mergedAwayAt: new Date() },
        });
      }
      const targetRow = await ensureLineageRow(tx, supplierCode, vendorBrand, target.label);
      await writeAudit(tx, {
        userId: actor.id,
        entityType: "PricelistLineage",
        entityId: targetRow.id,
        action: "update",
        before: { mergedFrom: source.label, batches: sourceStack.batches.map((b) => b.id) },
        after: { mergedInto: target.label, batchesMoved: sourceStack.batches.length },
      });
      return { sourceLabel: source.label, targetLabel: target.label, batchesMoved: sourceStack.batches.length };
    }, TX_OPTS);
  }

  /** The retire preview: the ACTIVE records and affected Items the
   * act will touch, plus the digest the confirmation binds to. */
  async previewRetire(input: {
    supplierCode: string;
    vendorBrand: string;
    label: string;
  }): Promise<RetirePreview> {
    return db.$transaction(async (tx) => this.retirePreviewInTx(tx, input));
  }

  private async retirePreviewInTx(
    tx: Tx,
    input: { supplierCode: string; vendorBrand: string; label: string },
  ): Promise<RetirePreview> {
    const { supplierCode, vendorBrand } = input;
    const lineages = await listPairLineages(tx, supplierCode, vendorBrand);
    const lineage = findLineage(lineages, input.label);
    if (!lineage || (lineage.batchCount === 0 && !lineage.lineageRowId)) {
      throw new PricelistRuleError("That lineage does not exist for this supplier and brand.", "lineage");
    }
    const computed = await this.retireInputs(tx, supplierCode, vendorBrand, lineage);
    return {
      digest: stateDigest(computed.inputs),
      label: lineage.label,
      alreadyRetired: lineage.retiredAt != null,
      activeRecordCount: computed.activeRecords.length,
      affectedItemIds: computed.affectedItemIds,
    };
  }

  private async retireInputs(
    tx: Tx,
    supplierCode: string,
    vendorBrand: string,
    lineage: LineageInfo,
  ): Promise<{
    inputs: unknown;
    activeRecords: { id: string; itemId: string; batchId: string }[];
    affectedItemIds: string[];
  }> {
    const stack = await batchStack(tx, supplierCode, vendorBrand, lineage.normalised);
    const batchIds = new Set(stack.batches.map((b) => b.id));
    const activeRecords = await tx.itemCostRecord.findMany({
      where: { batchId: { in: [...batchIds] }, status: "ACTIVE" },
      select: { id: true, itemId: true, batchId: true, dp: true, quoteDate: true, validUntil: true },
    });
    const affectedItemIds = [...new Set(activeRecords.map((r) => r.itemId))].sort();
    // The affected Items' governing sets in the digest's stated
    // representation: Stale-blind membership (the ACTIVE records of
    // the per-Item latest batches, whether or not any is date-Stale)
    // hashed over the records' stored field tuples — a stored edit
    // changes the digest; the mere passage of time does not.
    const governingByItem: Record<string, { id: string; batchId: string; dp: string; quoteDate: string | null; validUntil: string | null }[]> = {};
    const governingBatchIds = new Set<string>();
    for (const itemId of affectedItemIds) {
      const records = await tx.itemCostRecord.findMany({ where: { itemId } });
      const batches = await tx.pricelistImportBatch.findMany({
        where: { id: { in: [...new Set(records.map((r) => r.batchId))] } },
      });
      const governing = staleBlindGoverning(records, batches);
      governingByItem[itemId] = governing
        .map((r) => ({
          id: r.id,
          batchId: r.batchId,
          dp: r.dp.toFixed(2),
          quoteDate: r.quoteDate?.toISOString() ?? null,
          validUntil: r.validUntil?.toISOString() ?? null,
        }))
        .sort((a, b) => a.id.localeCompare(b.id));
      for (const r of governing) governingBatchIds.add(r.batchId);
    }
    const catalogueByItem: Record<string, { exists: boolean; published: boolean; priceState: string | null }> = {};
    for (const itemId of affectedItemIds) {
      const catalogue = await tx.storeCatalogueItem.findUnique({ where: { itemId } });
      catalogueByItem[itemId] = {
        exists: !!catalogue,
        published: !!catalogue?.publishedAt,
        priceState: catalogue?.priceState ?? null,
      };
    }
    const inputs = {
      tombstone: { retiredAt: lineage.retiredAt?.toISOString() ?? null, retiredById: lineage.retiredById },
      stack: stack.stack,
      activeRecords: activeRecords
        .map((r) => ({
          id: r.id,
          itemId: r.itemId,
          batchId: r.batchId,
          dp: r.dp.toFixed(2),
          quoteDate: r.quoteDate?.toISOString() ?? null,
          validUntil: r.validUntil?.toISOString() ?? null,
        }))
        .sort((a, b) => a.id.localeCompare(b.id)),
      governingByItem,
      designations: await designationStates(tx, [...governingBatchIds]),
      catalogueByItem,
    };
    return {
      inputs,
      activeRecords: activeRecords.map((r) => ({ id: r.id, itemId: r.itemId, batchId: r.batchId })),
      affectedItemIds,
    };
  }

  /** Retire a lineage: its ACTIVE cost records retire (the Items
   * re-classify and demote exactly as a removed-rows apply would
   * leave them), and the tombstone stands — a later staging under
   * the label is refused while it stands. Digest-bound, fenced
   * (no pending batch of the lineage; never twice). */
  async retire(
    input: { supplierCode: string; vendorBrand: string; label: string; digest: string },
    actor: PricelistActor,
  ): Promise<{ label: string; recordsRetired: number; affectedItemIds: string[] }> {
    requireAdmin(actor);
    const { supplierCode, vendorBrand } = input;
    return db.$transaction(async (tx) => {
      await lockPairBatchRows(tx, supplierCode, vendorBrand);
      const lineages = await listPairLineages(tx, supplierCode, vendorBrand);
      const lineage = findLineage(lineages, input.label);
      if (!lineage || (lineage.batchCount === 0 && !lineage.lineageRowId)) {
        throw new PricelistRuleError("That lineage does not exist for this supplier and brand.", "lineage");
      }
      if (lineage.retiredAt) {
        throw new PricelistRuleError(
          `The lineage "${lineageDisplayLabel(lineage.label)}" already stands retired — a second retirement has nothing to do.`,
          "lineage",
        );
      }
      const computed = await this.retireInputs(tx, supplierCode, vendorBrand, lineage);
      if (stateDigest(computed.inputs) !== input.digest) {
        throw new PricelistRuleError(
          "This retirement was previewed against a different state of the lineage — preview it again before confirming.",
          "digest",
        );
      }
      const stack = await batchStack(tx, supplierCode, vendorBrand, lineage.normalised);
      const pending = stack.batches.filter((b) => b.status === "STAGED" || b.status === "REVIEWED");
      if (pending.length) {
        throw new PricelistRuleError(
          "A batch of this lineage is still staged or reviewed — apply, reject or re-label it before retiring the lineage.",
          "lineage",
        );
      }
      const row = await ensureLineageRow(tx, supplierCode, vendorBrand, lineage.label);
      const retiredAt = new Date();
      // The records retire first, then the §3.1.2 consequence per
      // affected Item (flag + demote published priced Items, in this
      // transaction), then the tombstone.
      const firstBatchByItem = new Map<string, string>();
      for (const rec of computed.activeRecords) {
        await tx.itemCostRecord.update({ where: { id: rec.id }, data: { status: "RETIRED" } });
        if (!firstBatchByItem.has(rec.itemId)) firstBatchByItem.set(rec.itemId, rec.batchId);
      }
      const stampIds: string[] = [];
      for (const itemId of computed.affectedItemIds) {
        const item = await tx.item.findUnique({ where: { id: itemId }, select: { active: true } });
        if (!item) continue;
        const record = await tx.storeCatalogueItem.findUnique({ where: { itemId } });
        if (!record) continue;
        await lockCatalogueEntry(tx, record.id);
        await setReviewFlag(tx, record.id, firstBatchByItem.get(itemId)!);
        if (record.publishedAt && record.priceState !== "ON_QUOTATION") {
          const updated = await tx.storeCatalogueItem.update({
            where: { id: record.id },
            data: { priceState: "ON_QUOTATION", sellingPrice: null },
          });
          await writeAudit(tx, {
            userId: actor.id,
            entityType: "StoreCatalogueItem",
            entityId: record.id,
            action: "update",
            before: { sellingPrice: record.sellingPrice?.toFixed(2) ?? null, priceState: record.priceState },
            after: { sellingPrice: updated.sellingPrice?.toFixed(2) ?? null, priceState: updated.priceState, reason: "lineage retired" },
          });
        }
        stampIds.push(record.id);
      }
      for (const id of stampIds) await stampCatalogueChange(tx, id);
      await tx.pricelistLineage.update({
        where: { id: row.id },
        data: { retiredAt, retiredById: actor.id },
      });
      await writeAudit(tx, {
        userId: actor.id,
        entityType: "PricelistLineage",
        entityId: row.id,
        action: "update",
        before: { retiredAt: null },
        after: {
          retiredAt: retiredAt.toISOString(),
          retiredById: actor.id,
          label: lineage.label,
          recordsRetired: computed.activeRecords.length,
          affectedItems: computed.affectedItemIds.length,
        },
      });
      // The pair's other pending batches may have snapshotted these
      // records — the marking mirrors the limbs.
      await refreshStaleMarkings(tx, supplierCode, vendorBrand, null);
      return { label: lineage.label, recordsRetired: computed.activeRecords.length, affectedItemIds: computed.affectedItemIds };
    }, TX_OPTS);
  }

  /** Lift a lineage's tombstone. The lineage can receive batches
   * again; the retired records STAY retired. Its pre-retirement
   * latest applied batch remains the classification predecessor. */
  async unretire(
    input: { supplierCode: string; vendorBrand: string; label: string },
    actor: PricelistActor,
  ): Promise<{ label: string }> {
    requireAdmin(actor);
    const { supplierCode, vendorBrand } = input;
    return db.$transaction(async (tx) => {
      await lockPairBatchRows(tx, supplierCode, vendorBrand);
      const lineages = await listPairLineages(tx, supplierCode, vendorBrand);
      const lineage = findLineage(lineages, input.label);
      if (!lineage || !lineage.retiredAt) {
        throw new PricelistRuleError("That lineage does not stand retired — there is no tombstone to lift.", "lineage");
      }
      const row = await ensureLineageRow(tx, supplierCode, vendorBrand, lineage.label);
      await tx.pricelistLineage.update({ where: { id: row.id }, data: { retiredAt: null, retiredById: null } });
      await writeAudit(tx, {
        userId: actor.id,
        entityType: "PricelistLineage",
        entityId: row.id,
        action: "update",
        before: { retiredAt: lineage.retiredAt.toISOString(), retiredById: lineage.retiredById },
        after: { retiredAt: null, label: lineage.label },
      });
      return { label: lineage.label };
    }, TX_OPTS);
  }

  /** The designation-coverage display's read model (§4/§5 item 7):
   * two groupings — by (supplier, brand, source file name), the
   * workbook as delivered (each batch shows its file hash, so two
   * different workbooks under one name stay distinguishable), and
   * by lineage, which survives the routine monthly file rename.
   * Both views show every batch with its designation state, so
   * partial coverage is visible at designation time. */
  async designationCoverage(filter: { supplierCode?: string; vendorBrand?: string } = {}): Promise<CoverageReport> {
    const batches = await db.pricelistImportBatch.findMany({
      where: {
        ...(filter.supplierCode ? { supplierCode: filter.supplierCode } : {}),
        ...(filter.vendorBrand ? { vendorBrand: filter.vendorBrand } : {}),
      },
      orderBy: [{ supplierCode: "asc" }, { vendorBrand: "asc" }, { createdAt: "asc" }],
    });
    const designations = batches.length
      ? await db.committedSourceDesignation.findMany({
          where: { batchId: { in: batches.map((b) => b.id) }, revokedAt: null },
          select: { batchId: true },
        })
      : [];
    const designated = new Set(designations.map((d) => d.batchId));
    const lineagesByPair = new Map<string, LineageInfo[]>();
    const pairs = new Map<string, { supplierCode: string; vendorBrand: string }>();
    for (const b of batches) pairs.set(`${b.supplierCode}\n${b.vendorBrand}`, { supplierCode: b.supplierCode, vendorBrand: b.vendorBrand });
    for (const pair of pairs.values()) {
      lineagesByPair.set(
        `${pair.supplierCode}\n${pair.vendorBrand}`,
        await db.$transaction(async (tx) => listPairLineages(tx, pair.supplierCode, pair.vendorBrand)),
      );
    }
    const entry = (b: PricelistImportBatch): CoverageBatch => ({
      batchId: b.id,
      supplierCode: b.supplierCode,
      vendorBrand: b.vendorBrand,
      sourceFileName: b.sourceFileName,
      sourceFileHash: b.sourceFileHash,
      sheetIdentity: b.sheetIdentity,
      headerRow: b.headerRow,
      lineageLabel: b.lineageLabel,
      lineageDisplay: lineageDisplayLabel(b.lineageLabel),
      listDate: b.listDate.toISOString(),
      status: b.status,
      designated: designated.has(b.id),
    });
    const byFile = new Map<string, CoverageGroup>();
    const byLineage = new Map<string, CoverageGroup>();
    for (const b of batches) {
      const e = entry(b);
      const fileKey = `${b.supplierCode}\n${b.vendorBrand}\n${b.sourceFileName}`;
      const fileGroup = byFile.get(fileKey) ?? {
        supplierCode: b.supplierCode,
        vendorBrand: b.vendorBrand,
        groupLabel: b.sourceFileName,
        batches: [],
        designatedCount: 0,
      };
      fileGroup.batches.push(e);
      if (e.designated) fileGroup.designatedCount += 1;
      byFile.set(fileKey, fileGroup);
      const lineageKey = `${b.supplierCode}\n${b.vendorBrand}\n${normalizeLineageLabel(b.lineageLabel)}`;
      const pairLineages = lineagesByPair.get(`${b.supplierCode}\n${b.vendorBrand}`) ?? [];
      const info = findLineage(pairLineages, b.lineageLabel);
      const lineageGroup = byLineage.get(lineageKey) ?? {
        supplierCode: b.supplierCode,
        vendorBrand: b.vendorBrand,
        groupLabel: lineageDisplayLabel(b.lineageLabel),
        retired: info?.retiredAt != null,
        batches: [],
        designatedCount: 0,
      };
      lineageGroup.batches.push(e);
      if (e.designated) lineageGroup.designatedCount += 1;
      byLineage.set(lineageKey, lineageGroup);
    }
    return { byFile: [...byFile.values()], byLineage: [...byLineage.values()] };
  }
}

export const pricelistLineage = new PricelistLineageService();

export interface MergePreview {
  digest: string;
  sourceLabel: string;
  targetLabel: string;
  batchesMoved: { id: string; status: string; listDate: string }[];
  rollbackNote: string;
}

export interface RetirePreview {
  digest: string;
  label: string;
  alreadyRetired: boolean;
  activeRecordCount: number;
  affectedItemIds: string[];
}

export interface CoverageBatch {
  batchId: string;
  supplierCode: string;
  vendorBrand: string;
  sourceFileName: string;
  sourceFileHash: string;
  sheetIdentity: string;
  headerRow: number;
  lineageLabel: string;
  lineageDisplay: string;
  listDate: string;
  status: string;
  designated: boolean;
}

export interface CoverageGroup {
  supplierCode: string;
  vendorBrand: string;
  groupLabel: string;
  retired?: boolean;
  batches: CoverageBatch[];
  designatedCount: number;
}

export interface CoverageReport {
  byFile: CoverageGroup[];
  byLineage: CoverageGroup[];
}

/** Void the redirect whose source is this label (normalised) —
 * the label exists as a lineage again (re-founding, by staging or
 * by re-label). Voiding is the amendment's "deletes the redirect"
 * under the codebase's no-hard-delete rule. */
async function voidRedirectForLabel(tx: Tx, supplierCode: string, vendorBrand: string, label: string): Promise<void> {
  const key = normalizeLineageLabel(label);
  const redirects = await liveRedirects(tx, supplierCode, vendorBrand);
  for (const redirect of redirects) {
    if (normalizeLineageLabel(redirect.sourceLabel) === key) {
      await tx.pricelistLineageRedirect.update({ where: { id: redirect.id }, data: { voidedAt: new Date() } });
    }
  }
}

export { voidRedirectForLabel };

/** Create a redirect, resurrecting a voided row with the same exact
 * source label when one holds the unique key. */
async function upsertRedirect(
  tx: Tx,
  input: { supplierCode: string; vendorBrand: string; sourceLabel: string; targetLabel: string; createdById: string },
): Promise<void> {
  try {
    await tx.pricelistLineageRedirect.create({
      data: {
        supplierCode: input.supplierCode,
        vendorBrand: input.vendorBrand,
        sourceLabel: input.sourceLabel,
        targetLabel: input.targetLabel,
        createdById: input.createdById,
      },
    });
  } catch (err) {
    if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
    const key = normalizeLineageLabel(input.sourceLabel);
    const rows = await tx.pricelistLineageRedirect.findMany({
      where: { supplierCode: input.supplierCode, vendorBrand: input.vendorBrand },
    });
    const held = rows.find((r) => normalizeLineageLabel(r.sourceLabel) === key);
    if (!held) throw err;
    await tx.pricelistLineageRedirect.update({
      where: { id: held.id },
      data: { voidedAt: null, targetLabel: input.targetLabel, sourceLabel: input.sourceLabel, createdById: input.createdById },
    });
  }
}

/** The digest representation of a governing set: Stale-blind
 * membership — the ACTIVE records of the per-(pair, lineage)
 * latest carrying batches — over the records' stored fields. This
 * mirrors freshness.ts's selection WITHOUT its date-Stale filter:
 * the digest is computed over stored state only, so a record
 * crossing its valid_until on the calendar does not move it. */
function staleBlindGoverning<
  R extends { id: string; batchId: string; status: string },
  B extends { id: string; supplierCode: string; vendorBrand: string; lineageLabel?: string; status: string; appliedAt: Date | null; listDate: Date; createdAt: Date },
>(records: readonly R[], batches: readonly B[]): R[] {
  const batchById = new Map(batches.map((b) => [b.id, b]));
  const carrying = new Set<string>();
  for (const r of records) if (r.status === "ACTIVE") carrying.add(r.batchId);
  const latestByGroup = new Map<string, B>();
  for (const b of batches) {
    if (b.appliedAt == null || b.status !== "APPLIED" || !carrying.has(b.id)) continue;
    const key = `${b.supplierCode}\n${b.vendorBrand}\n${b.lineageLabel ?? ""}`;
    const current = latestByGroup.get(key);
    if (!current || compareBatchRecency(b, current) < 0) latestByGroup.set(key, b);
  }
  return records.filter((r) => {
    if (r.status !== "ACTIVE") return false;
    const batch = batchById.get(r.batchId);
    if (!batch) return true;
    const latest = latestByGroup.get(`${batch.supplierCode}\n${batch.vendorBrand}\n${batch.lineageLabel ?? ""}`);
    return !latest || latest.id === batch.id;
  });
}
