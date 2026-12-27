// Pricelist plan S3 (build item B3) — apply + rollback of a staged batch.
//
// B2 stages a distributor list (parse / classify / diff only). B3 is the
// write half, and it is person-confirmed end to end (§2, §3.1.1(b)):
//
//   reviewBatch   — an admin records the per-row decisions for a STAGED
//                   batch. The decisions are stored in the batch's apply
//                   journal under a sha256 digest; §3.1.1(c): two batches
//                   for the same supplier + brand cannot be REVIEWED at
//                   once. Review writes no Items, no cost records, no
//                   catalogue fields.
//   applyBatch    — runs EXACTLY the reviewed decision set (the digest
//                   must match) in ONE transaction per batch: Item
//                   creation for confirmed candidates, ItemCostRecord
//                   writes with supersede/retire per §3.1.1, the G-2
//                   catalogue attach under its fences (typed-product
//                   plan §11), and the §3.1.2 affected computation with
//                   same-transaction flag + demotion of affected
//                   published Items (AT-A6). Guards: ordering (AT-A3),
//                   same-hash / double-apply (AT-A4), designation-read
//                   for FIRM (§3.3 — READ ONLY: designations are written
//                   only through ./designations, the S1 funnel).
//   rollbackBatch — a data-preserving status act (§3.1.1(b)): reverses
//                   the journal's effects in reverse order — created
//                   records retire, superseded/retired records return to
//                   ACTIVE, dates restore, a fresh-record attach reverses
//                   only if nobody has touched the price since — then
//                   re-runs the affected computation (rollback-affected
//                   Items flag, published ones demote). Items a person
//                   created are NOT deleted; notes stand (audit history).
//                   LIFO: a newer applied batch for the same list must
//                   be rolled back first.
//
// Service + CLI only (scripts/apply-pricelist.mts). The bulk-confirm
// screen and the §3.1.2 review-and-restore screen are later UI work;
// the decision API + the affected-Items report are the surface they
// will use. The carried B3 confirm-surface duty (the suggested Item's
// kind/unit stays visible to the confirming person) is carried by the
// staged rows themselves: `suggestions` already stores
// {itemId, name, brand, kind, unit} per row (B2), and the decisions a
// person files are validated against exactly those suggestions.
//
// B5 completed the §3.1.2 definition here: the affected computation
// now also compares the §5.1 Item state (the classifier lives in
// ./freshness, AT-S1), a pure DATES_ONLY effect is never affected —
// §3.1.2's fast path, reconciling the boundary the S3/S4 rounds
// carried (a forward date move that crosses the governing screen
// still leaves the published state untouched) — the apply/rollback
// journals carry per-Item affectedDetail for the review-and-restore
// screen, and the G-2 attach stamps price_valid_until (K5).
// The §4.7 floor mechanism is B4 (lib/pricelist/floor.ts); the
// attach below re-checks it before writing (AT-F7). The daily sweep
// is B6 and does not live here.
//
// Fix round (panel Majors A + B, hunt P3b):
//   A — the §3.1.1(c) one-REVIEWED-per-list invariant is scoped to the
//       (supplierCode, vendorBrand) PAIR, so reviewBatch serialises on
//       the pair: it locks every batch row of the pair, in id order,
//       before the rival check. Locking only the batch's own row let
//       two concurrent reviews of different batches of one pair both
//       land REVIEWED (probe: 8/8 rounds).
//   B — the review journal also fingerprints the staged ROWS
//       (rowsDigest over each row's operative fields), and apply
//       re-verifies it before any write: a person approved specific
//       prices for specific products, so the binding covers the row
//       contents, not only the decisions made about them.
//   P3b — the rollback's preserved-edit warning is worded after the
//       affected computation runs: when the rollback also demotes the
//       Item, the person's price was set aside by that demotion, and
//       the warning says so instead of claiming it was left live.
//
// Split apply (full-scope plan §7.4 + §8 step 5 + §8.1, slice P2-O):
//   a batch carrying option rows (the stored `optionAttach` fact —
//   server-block compatibility rows) is decided in TWO digest-bound
//   decision sets and applied in two phases. reviewBatch /
//   applyBatch are Phase A (the standalone rows); reviewBatchPhaseB
//   records the Phase B set while the batch is STAGED (the batch's
//   status stays Phase A's lifecycle), and applyBatchPhaseB runs it
//   after Phase A has applied: each distinct option product becomes
//   an Item flagged `isOption` (never catalogue-listed, never
//   published) carrying its own ACTIVE cost record at its governing
//   DP, plus an ItemOptionLink to each compatible unit Item. Every
//   Phase B record is journaled in the batch's Phase B journal
//   segment; rollbackBatch reverses the Phase B segment's effects
//   BEFORE the Phase A segment's, and link reversal VOIDS the link
//   (never deletes it) — so rolling back a unit batch never touches
//   links, and a rollback of every batch leaves every link voided
//   (§8.1). The §8 matching fence's apply-side half lives here too:
//   Phase B resolves targets only among option-flagged Items, and
//   Phase A never sees an option row (validateDecisions partitions
//   the two sets by the stored fact and refuses cross-set rows).
//
// Hash-guard amendment round (SETTLED rev 15, §4/§5):
//   - apply and rollback adopt the ONE pair lock (./pair-lock) in
//     place of their single-row lock, joining staging, review,
//     re-classification, re-label, merge, retire and un-retire on
//     the same serialisation point.
//   - the ordering guard (AT-A3) and the rollback LIFO are re-pinned
//     to the batch's LINEAGE; the same-hash pin (AT-A4) is re-pinned
//     to the SELECTION key (hash + sheet identity + header row).
//     The pair-wide shared-MPN supersede and the one-REVIEWED-per-
//     pair invariant are unchanged.
//   - classification validity: before any effect, apply verifies
//     the three limbs against the batch's persisted snapshot
//     (predecessor + per-record baseline + the decided-apply touch
//     set); on failure nothing applies, the batch is marked
//     classification-stale in a separate transaction, and the
//     refusal says it must be re-classified. Review refuses a stale
//     batch and re-verifies the snapshot limbs. Apply refuses a
//     batch whose lineage stands retired, and rollback refuses
//     while the batch's lineage is retired. Apply and rollback end
//     with the stale-marking pass over the pair's other pending
//     batches.

import { createHash } from "node:crypto";
import {
  Prisma,
  type Item,
  type PricelistImportBatch,
  type PricelistImportRow,
  type StoreCatalogueItem,
  type StorePriceState,
} from "@prisma/client";
import { writeAudit } from "../audit";
import { db, type Tx } from "../db";
import { findDuplicateNames } from "../duplicates";
import { can } from "../permissions";
import { catalogMatchKey, normalizeCatalogText } from "../quotes/catalog-resolution";
import { duplicatePairKey, loadReviewedDuplicatePairs } from "../services/item-duplicates";
import { lockCatalogueEntry, stampCatalogueChange } from "../store-catalogue/stamp";
import type { PricelistActor } from "./designations";
import { checkItemPriceFloor, highestGoverningDp } from "./floor";
import { computePriceValidUntil, itemStateFor, selectGoverningRecords } from "./freshness";
import { PricelistRuleError } from "./errors";
import { writeIngestionNote } from "./ingestion-notes";
import {
  compareBatchRecency,
  findLineage,
  latestAppliedBatchOfLineage,
  listPairLineages,
  markBatchStale,
  normalizeLineageLabel,
  refreshStaleMarkings,
  verifyApplyLimbs,
  foldedSnapshotDivergenceMatters,
  verifySnapshotLimbs,
  TOUCHED_ROW_CLASSES,
  type LimbResult,
} from "./lineage";
import { lockPairBatchRows } from "./pair-lock";
import { normalizeMpn } from "./import/match";
import {
  composeItemName,
  composeItemSku,
  computeFoldedCodes,
  finalKeyOf,
  identityComponentsFor,
  identityComponentsForRecord,
  identityComponentsForStoredItem,
  storedItemIdentityOf,
  foldScopeKeyOf,
  modelKeyScopedIn,
  normalizeIdentityText,
  type IdentityComponents,
} from "./import/identity";
import { setReviewFlag } from "./review-flag";

/** One row's person decision. Every actionable staged row needs exactly
 * one; the set is reviewed as a whole and applied as a whole. */
export type RowDecision = {
  rowId: string;
  action: "apply" | "skip";
  /** SUGGESTED_MATCH (and NEAR_MATCH, alternatively to createItem): the
   * suggested Item to attach to — must be one of the row's suggestions. */
  attachToItemId?: string;
  /** CANDIDATE (and NEAR_MATCH / unresolved-conflict winners): create
   * the Item with these facts. `unit` is required; name defaults to the
   * row's name, kind to GOODS, brand to the batch's vendor brand. */
  createItem?: { name?: string; unit: string; kind?: "GOODS" | "SERVICES"; brand?: string };
  /** A person's explicit firm decision for this row's Item (§3.3):
   * lands only when the batch carries an ACTIVE committed-source
   * designation at apply time and the applier holds `approve`. */
  firm?: boolean;
};

export type ApplyDecisions = { rows: RowDecision[] };

export type ReviewReport = {
  batchId: string;
  status: "REVIEWED" | "DRY_RUN";
  digest: string;
  decidedRows: number;
};

export type ApplyReport = {
  batchId: string;
  status: "APPLIED" | "DRY_RUN";
  recordsCreated: number;
  recordsSuperseded: number;
  recordsRetired: number;
  itemsCreated: number;
  affectedItemIds: string[];
  demotedItemIds: string[];
  attachedItemIds: string[];
  notedItemIds: string[];
};

export type RollbackReport = {
  batchId: string;
  status: "ROLLED_BACK";
  affectedItemIds: string[];
  warnings: string[];
};

/** The Phase B review act's report (slice P2-O): the batch's status
 * is Phase A's lifecycle and does not move — the Phase B set is
 * recorded in the journal's Phase B segment beside it. */
export type PhaseBReviewReport = {
  batchId: string;
  status: "PHASE_B_REVIEWED" | "DRY_RUN";
  digest: string;
  decidedRows: number;
};

/** A unit a Phase B link derivation could not resolve to an Item
 * (its batch's Phase A never landed it, or its identity is
 * ambiguous): named in the report, never guessed (§11 MAKE-SURE). */
export type UnresolvedLink = {
  optionItemId: string;
  unitRowId: string;
  unitName: string | null;
  unitCode: string | null;
};

export type PhaseBApplyReport = {
  batchId: string;
  status: "PHASE_B_APPLIED" | "DRY_RUN";
  recordsCreated: number;
  recordsSuperseded: number;
  recordsRetired: number;
  itemsCreated: number;
  linksCreated: number;
  unresolvedLinks: UnresolvedLink[];
};

export type ApplyOptions = {
  /** The §5.1 date screen's "today" (date-only). Injectable for tests. */
  today?: Date;
  /** Run the whole apply inside the transaction, then roll it back:
   * the report is real, nothing persists. */
  dryRun?: boolean;
  /** AT-A1 fault-injection seam (tests only): throw after this many
   * processed apply-rows, mid-transaction. */
  failAfterEffects?: number;
};

type PriceTriple = { sellingPrice: string | null; priceState: string; specSource: string | null };

type JournalEffect =
  | { type: "item-created"; itemId: string }
  | { type: "record-created"; recordId: string; itemId: string }
  | { type: "record-superseded"; recordId: string; itemId: string; priorStatus: string }
  | { type: "record-retired"; recordId: string; itemId: string; priorStatus: string }
  | { type: "record-dates"; recordId: string; itemId: string; priorQuoteDate: string | null; priorValidUntil: string | null }
  | {
      type: "attach";
      recordId: string;
      itemId: string;
      before: PriceTriple;
      after: PriceTriple;
      /** B5: the price_valid_until the attach replaced / wrote
       * (ISO, null = none). Absent on pre-B5 journals — the
       * rollback then leaves the field as it stands. */
      beforePvu?: string | null;
      afterPvu?: string | null;
    }
  | { type: "note"; itemId: string }
  /** Slice P2-O: a Phase B option → unit link. Journaled in the
   * Phase B segment of the option's own source batch (§8.1);
   * reversal VOIDS the link (voidedAt/voidedById), never deletes
   * it. Carries no `itemId` on purpose: a link changes no Item's
   * governing set, so it stays out of the affected computation. */
  | { type: "option-link-created"; linkId: string; optionItemId: string; unitItemId: string };

/** One affected Item's before/after figures, journaled by apply and
 * rollback (B5) for the §3.1.2 review-and-restore screen: the old/new
 * governing DP and proposed formula price, and the public price that
 * was set aside / landed. Absent on pre-B5 journals. */
export type AffectedDetailEntry = {
  itemId: string;
  beforeGoverningDp: string | null;
  afterGoverningDp: string | null;
  beforeFormulaPrice: string | null;
  afterFormulaPrice: string | null;
  beforePrice: string | null;
  afterPrice: string | null;
};

type JournalReview = {
  digest: string;
  /** Fingerprint of the staged rows' operative fields at review
   * time (Major B) — apply re-verifies it before writing. Absent on
   * journals written before the fix round; apply refuses those. */
  rowsDigest?: string;
  /** The batch's folded-code snapshot as it stood at review
   * (H-M1) — apply refuses if the batch's snapshot moved after
   * review, and composes identities from the snapshot itself. */
  foldedCodeKeys?: string[] | null;
  decisions: RowDecision[];
  reviewedById: string;
  reviewedAt: string;
};

type ApplyJournal = {
  review?: JournalReview;
  apply?: {
    appliedById: string;
    appliedAt: string;
    effects: JournalEffect[];
    affectedItemIds: string[];
    demotedItemIds: string[];
    affectedDetail?: AffectedDetailEntry[];
  };
  /** Slice P2-O (§7.4/§8.1): the split apply's Phase B segment —
   * the option rows' own reviewed decision set and its own apply
   * record, on the SAME batch journal. Rollback reverses this
   * segment's effects before the Phase A segment's. */
  phaseB?: {
    review?: JournalReview;
    apply?: {
      appliedById: string;
      appliedAt: string;
      effects: JournalEffect[];
      linksCreated: number;
      unresolvedLinks: UnresolvedLink[];
    };
  };
  rollback?: {
    rolledBackById: string;
    rolledBackAt: string;
    affectedItemIds: string[];
    warnings: string[];
    affectedDetail?: AffectedDetailEntry[];
  };
};

function requireAdmin(actor: PricelistActor): void {
  if (!can(actor, "manage_settings")) {
    throw new PricelistRuleError("Only an admin can review, apply or roll back a pricelist batch.");
  }
}

/** Thrown inside the apply transaction when the classification-
 * validity verification (amendment §4) fails: the transaction rolls
 * back with NOTHING applied, and applyBatch then marks the batch
 * classification-stale in a separate transaction before surfacing
 * the refusal. A dry run surfaces the refusal without the mark. */
class ClassificationStaleError extends Error {
  constructor(public limb: LimbResult & { ok: false }) {
    super(limb.reason);
    this.name = "ClassificationStaleError";
  }
}
function dayMs(d: Date | null): number | null {
  return d === null ? null : Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/** §4.1: selling price = DP ÷ 0.78, rounded UP to the next ₱10. */
export function proposeFormulaPrice(dp: Prisma.Decimal | null): Prisma.Decimal | null {
  if (dp === null) return null;
  return dp.div("0.78").div(10).ceil().mul(10);
}

/** The canonical form of a decision set: fixed key order, rows sorted
 * by row id — so the digest binds the CONTENT of the reviewed set,
 * never its presentation. */
export function canonicalDecisions(decisions: ApplyDecisions): string {
  const rows = decisions.rows
    .map((d) => ({
      rowId: d.rowId,
      action: d.action,
      attachToItemId: d.attachToItemId ?? null,
      createItem: d.createItem
        ? {
            name: d.createItem.name ?? null,
            unit: d.createItem.unit,
            kind: d.createItem.kind ?? null,
            brand: d.createItem.brand ?? null,
          }
        : null,
      firm: d.firm === true,
    }))
    .sort((a, b) => a.rowId.localeCompare(b.rowId));
  return JSON.stringify(rows);
}

export function decisionsDigest(decisions: ApplyDecisions): string {
  return createHash("sha256").update(canonicalDecisions(decisions)).digest("hex");
}

/** The canonical fingerprint of the staged rows themselves: every
 * field applyInTx reads from a row when it writes — classification,
 * the price (DP), the product match, the dates, and the staging facts
 * a cost record is written from — fixed key order, rows sorted by id.
 * The review journal carries this digest (Major B): apply runs on the
 * rows the reviewer actually saw, so a post-review rewrite of a row's
 * DP or matched Item cannot slip different data under a reviewed
 * decision set. */
export function canonicalRows(rows: PricelistImportRow[]): string {
  const canon = rows
    .map((r) => ({
      id: r.id,
      rowNumber: r.rowNumber,
      classification: r.classification,
      name: r.name,
      model: r.model,
      configuration: r.configuration,
      rowClass: r.rowClass,
      configKey: r.configKey,
      optionAttach: r.optionAttach,
      distributorPartCode: r.distributorPartCode,
      normalizedMpn: r.normalizedMpn,
      dp: r.dp?.toFixed(2) ?? null,
      vatIncluded: r.vatIncluded,
      vatUnsure: r.vatUnsure,
      stockRemark: r.stockRemark,
      orderBasis: r.orderBasis,
      leadTimeDays: r.leadTimeDays,
      quoteDate: r.quoteDate?.toISOString() ?? null,
      validUntil: r.validUntil?.toISOString() ?? null,
      matchedItemId: r.matchedItemId,
      suggestions: r.suggestions ?? null,
      nearMatches: r.nearMatches ?? null,
      conflict: r.conflict ?? null,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return JSON.stringify(canon);
}

export function rowsDigest(rows: PricelistImportRow[]): string {
  return createHash("sha256").update(canonicalRows(rows)).digest("hex");
}

function tripleOf(record: StoreCatalogueItem): PriceTriple {
  return {
    sellingPrice: record.sellingPrice?.toFixed(2) ?? null,
    priceState: record.priceState,
    specSource: record.specSource,
  };
}

/** The G-2 fresh-attach predicate (typed-product plan §11): a catalogue
 * record is fresh exactly when all three price fields are untouched. */
function isFreshRecord(record: StoreCatalogueItem): boolean {
  return record.sellingPrice === null && record.priceState === "ON_QUOTATION" && record.specSource === null;
}

/** match.ts's brand scope, mirrored (it is not exported there): an Item
 * with no brand is in scope for every list; otherwise the normalised
 * brands must agree. */
function brandInScope(itemBrand: string | null, batchBrand: string): boolean {
  if (!itemBrand || !batchBrand) return true;
  return normalizeCatalogText(itemBrand) === normalizeCatalogText(batchBrand);
}

function byCreation(a: Item, b: Item): number {
  return a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);
}

type ItemSnapshot = {
  recordIds: string[];
  governingDp: string | null;
  formulaPrice: string | null;
  flagsKey: string;
  /** The Item's §5.1 state (B5, ./freshness) — the §3.1.2 affected
   * definition's fifth term. */
  freshnessState: string;
};

/** The §3.1.2 governing view of one Item: its ACTIVE cost records, the
 * governing DP (the highest DP among records passing the §5.1
 * record-level date screen — both dates present, not past valid-until,
 * quote no older than 45 days), the §4.1 formula price on it, and the
 * VAT-unsure / order-basis flag set. */
async function snapshotItem(tx: Tx, itemId: string, today: Date): Promise<ItemSnapshot> {
  const allRecords = await tx.itemCostRecord.findMany({ where: { itemId } });
  const records = allRecords.filter((r) => r.status === "ACTIVE");
  // The governing screen is the shared §5.1 record screen in
  // floor.ts (B4) — the same one the §4.7 floor reads — so the
  // affected computation and the floor can never drift apart.
  const governing = highestGoverningDp(records, today);
  const flags = [...new Set(records.map((r) => `${r.vatUnsure ? 1 : 0}/${r.orderBasis ? 1 : 0}`))].sort().join(",");
  // The §5.1 state term reads ALL records (the classifier's empty-set
  // rule counts retired history); the other terms read ACTIVE only.
  const batchIds = [...new Set(allRecords.map((r) => r.batchId))];
  const batches =
    batchIds.length > 0 ? await tx.pricelistImportBatch.findMany({ where: { id: { in: batchIds } } }) : [];
  return {
    recordIds: records.map((r) => r.id).sort(),
    governingDp: governing?.toFixed(2) ?? null,
    formulaPrice: governing ? proposeFormulaPrice(governing)!.toFixed(2) : null,
    flagsKey: flags,
    freshnessState: itemStateFor(allRecords, batches, today),
  };
}

function snapshotsDiffer(a: ItemSnapshot, b: ItemSnapshot): boolean {
  return (
    a.recordIds.join(",") !== b.recordIds.join(",") ||
    a.governingDp !== b.governingDp ||
    a.formulaPrice !== b.formulaPrice ||
    a.flagsKey !== b.flagsKey ||
    a.freshnessState !== b.freshnessState
  );
}

function validateCreateItem(decision: RowDecision, row: PricelistImportRow): void {
  const create = decision.createItem;
  if (!create) {
    throw new PricelistRuleError(
      `Row ${row.rowNumber ?? "?"} (${row.name ?? row.distributorPartCode ?? "unnamed"}) creates a product — the decision must say how (createItem with a unit).`,
      "decisions",
    );
  }
  if (!create.unit?.trim()) {
    throw new PricelistRuleError("A created product needs a unit (pc, box, lot…).", "decisions");
  }
  if (create.unit.trim().length > 30) {
    throw new PricelistRuleError("That unit is too long to store (over 30 characters).", "decisions");
  }
  const name = (create.name ?? row.name ?? "").trim();
  if (!name) {
    throw new PricelistRuleError("A created product needs a name — the row has none and the decision gives none.", "decisions");
  }
  if (name.length > 191) {
    throw new PricelistRuleError(
      `The product name "${name.slice(0, 40)}…" is over 191 characters — give a shorter name in the decision.`,
      "decisions",
    );
  }
}

/** Validate a decision set against the staged rows. Returns the
 * decisions by row id. Conflicts are NEVER auto-picked (§2): an
 * in-batch conflict pair may not both be applied — the person's winner
 * declaration is the apply on the conflict row itself.
 *
 * The split apply (slice P2-O, §7.4) validates each phase's set
 * against ITS OWN rows: `phase` selects the partition by the stored
 * option fact. A decision naming a row of the other phase is refused
 * (the sets are disjoint by construction — a row decided in the
 * wrong set is a generator error, never something to silently
 * re-route), rows of the other phase need no decision in this set,
 * and a Phase B decision can never carry `firm` (an option never
 * publishes a price, so firm is meaningless there — §3.3's path is
 * a Phase A path). */
function validateDecisions(
  rows: PricelistImportRow[],
  decisions: ApplyDecisions,
  phase: "A" | "B" = "A",
): Map<string, RowDecision> {
  const rowById = new Map(rows.map((r) => [r.id, r]));
  const byRow = new Map<string, RowDecision>();
  for (const d of decisions.rows) {
    const named = rowById.get(d.rowId);
    if (!named) {
      throw new PricelistRuleError("A decision names a row that is not in this batch — reload the staged list.", "decisions");
    }
    if (byRow.has(d.rowId)) {
      throw new PricelistRuleError("One row carries two decisions — give each row exactly one.", "decisions");
    }
    if (named.optionAttach !== (phase === "B")) {
      throw new PricelistRuleError(
        phase === "A"
          ? `Row ${named.rowNumber ?? "?"} (${named.name ?? named.distributorPartCode ?? "unnamed"}) is an option row — it is decided in this list's Phase B (options) decision set, not in the Phase A set.`
          : `Row ${named.rowNumber ?? "?"} (${named.name ?? named.distributorPartCode ?? "unnamed"}) is not an option row — it is decided in this list's Phase A decision set, not in the Phase B (options) set.`,
        "decisions",
      );
    }
    if (phase === "B" && d.firm === true) {
      throw new PricelistRuleError(
        `Row ${named.rowNumber ?? "?"} (${named.name ?? named.distributorPartCode ?? "unnamed"}) carries a firm decision — an option never publishes a price, so there is nothing for a firm decision to set. Apply it without the firm decision.`,
        "decisions",
      );
    }
    byRow.set(d.rowId, d);
  }
  for (const row of rows) {
    if (row.optionAttach !== (phase === "B")) continue; // the other phase's row: not this set's business
    const decision = byRow.get(row.id);
    if (row.classification === "MATCHED_UNCHANGED") continue; // nothing to decide; apply is a no-op
    if (!decision) {
      throw new PricelistRuleError(
        `Row ${row.rowNumber ?? "?"} (${row.name ?? row.distributorPartCode ?? "unnamed"}) has no decision — every row must be decided before review.`,
        "decisions",
      );
    }
    if (row.classification === "REJECTED") {
      if (decision.action !== "skip") {
        throw new PricelistRuleError(
          `Row ${row.rowNumber ?? "?"} was rejected at staging (${row.rejectReason ?? "not usable"}) — it can only be skipped.`,
          "decisions",
        );
      }
      continue;
    }
    if (decision.action !== "apply") continue;
    switch (row.classification) {
      case "CANDIDATE":
        validateCreateItem(decision, row);
        break;
      case "SUGGESTED_MATCH": {
        const allowed = ((row.suggestions as { itemId: string }[] | null) ?? []).map((s) => s.itemId);
        if (!decision.attachToItemId || !allowed.includes(decision.attachToItemId)) {
          throw new PricelistRuleError(
            `Row ${row.rowNumber ?? "?"} is a suggested match — the decision must attach it to one of the suggested products.`,
            "decisions",
          );
        }
        break;
      }
      case "NEAR_MATCH": {
        const allowed = ((row.nearMatches as { itemId: string }[] | null) ?? []).map((s) => s.itemId);
        if (decision.attachToItemId) {
          if (!allowed.includes(decision.attachToItemId)) {
            throw new PricelistRuleError(
              `Row ${row.rowNumber ?? "?"} is a near-match — the decision must attach it to one of the listed near-matches, or create the product.`,
              "decisions",
            );
          }
        } else {
          validateCreateItem(decision, row);
        }
        break;
      }
      default:
        break;
    }
  }
  // In-batch conflict groups: the first row and its conflict row may
  // not both apply — one winner, declared by the person (§2). The
  // groups are side-scoped at staging (§8 fence), so a phase checks
  // only its own rows' groups.
  for (const row of rows) {
    if (row.optionAttach !== (phase === "B")) continue;
    if (row.classification !== "CONFLICT") continue;
    const conflict = row.conflict as { kind?: string; firstRowNumber?: number } | null;
    if (conflict?.kind !== "in-batch" || conflict.firstRowNumber === undefined) continue;
    const first = rows.find((r) => r.rowNumber === conflict.firstRowNumber);
    if (!first) {
      throw new PricelistRuleError("A conflict row names a first row that is not in this batch — re-stage the list.", "decisions");
    }
    const firstDecision = byRow.get(first.id);
    const conflictDecision = byRow.get(row.id);
    if (firstDecision?.action === "apply" && conflictDecision?.action === "apply") {
      throw new PricelistRuleError(
        `Rows ${first.rowNumber} and ${row.rowNumber} carry the same part number at different prices — apply only the winning row; the other must be skipped. A conflict is never auto-picked.`,
        "decisions",
      );
    }
    // A winning conflict row with no staged match resolves like a
    // candidate at apply; when it creates, the decision must say how.
    if (conflictDecision?.action === "apply" && conflictDecision.createItem) {
      validateCreateItem(conflictDecision, row);
    }
  }
  return byRow;
}

class DryRunSentinel extends Error {
  constructor(public report: ApplyReport) {
    super("dry run");
    this.name = "DryRunSentinel";
  }
}

class PhaseBDryRunSentinel extends Error {
  constructor(public report: PhaseBApplyReport) {
    super("dry run");
    this.name = "PhaseBDryRunSentinel";
  }
}

/** The identity context an apply phase composes from (§4, slice
 * P2): each row's FINAL identity — the folded-code set derived from
 * the brand's whole staged universe plus its ACTIVE cost records,
 * recomputed here from the same stored components — and each
 * existing Item's identity, from its latest ACTIVE record (or its
 * SKU for a record-less Item). Extracted by slice P2-O so Phase A
 * and Phase B compose identities through ONE implementation and
 * can never drift apart. */
async function composeApplyIdentities(
  tx: Tx,
  batch: PricelistImportBatch,
  allItems: Item[],
): Promise<{
  identityOfRow: (row: PricelistImportRow) => IdentityComponents;
  foldedCodes: Set<string>;
  itemIdentityById: Map<string, IdentityComponents>;
  brandSkuKeys: Set<string>;
  effectiveConfigurationOf: (row: PricelistImportRow) => string | null;
}> {
  // Identity composition (full-scope plan §4, slice P2): apply
  // composes each row's FINAL identity — the folded-code set is
  // derived from the brand's whole staged universe plus its
  // ACTIVE cost records (the classification pass's set, recomputed
  // here from the same stored components), and each existing
  // Item's identity is its latest ACTIVE record's. The staged
  // row's STORED configKey is authoritative (staging derived it
  // with the sheet's profile; apply does not re-derive it).
  const identityOfRow = (row: PricelistImportRow): IdentityComponents => {
    const c = identityComponentsFor(
      {
        distributorPartCode: row.distributorPartCode,
        normalizedMpn: row.normalizedMpn,
        model: row.model,
        configuration: row.configuration,
        name: row.name,
        section: row.section,
        rowClass: (row.rowClass as IdentityComponents["rowClass"] | null) ?? null,
      },
      { supplierCode: batch.supplierCode, brand: batch.vendorBrand, profile: null },
    );
    return row.configKey !== null ? { ...c, configKey: row.configKey } : c;
  };
  const stagedUniverse = await tx.pricelistImportRow.findMany({
    where: { batch: { vendorBrand: batch.vendorBrand, status: { notIn: ["REJECTED", "ROLLED_BACK", "RETIRED"] } } },
    select: {
      distributorPartCode: true,
      normalizedMpn: true,
      model: true,
      configuration: true,
      name: true,
      section: true,
      rowClass: true,
      configKey: true,
      batch: { select: { supplierCode: true } },
    },
  });
  const activeRecords = await tx.itemCostRecord.findMany({
    where: { status: "ACTIVE" },
    include: { item: { select: { brand: true, name: true } } },
  });
  const foldedCodes: Set<string> = Array.isArray(batch.foldedCodeKeys)
    ? new Set(batch.foldedCodeKeys as string[])
    : computeFoldedCodes([
    ...stagedUniverse.map((r) =>
      identityComponentsFor(
        {
          distributorPartCode: r.distributorPartCode,
          normalizedMpn: r.normalizedMpn,
          model: r.model,
          configuration: r.configuration,
          name: r.name,
          section: r.section,
          rowClass: (r.rowClass as IdentityComponents["rowClass"] | null) ?? null,
          configKey: r.configKey,
        },
        { supplierCode: r.batch.supplierCode, brand: batch.vendorBrand, profile: null },
      ),
    ),
    ...activeRecords
      .filter((r) => brandInScope(r.item.brand, batch.vendorBrand))
      .map((r) => identityComponentsForRecord(r, batch.vendorBrand)),
    ]);
  const itemIdentityById = new Map<string, IdentityComponents>();
  {
    const latestByItem = new Map<string, (typeof activeRecords)[number]>();
    for (const rec of activeRecords) {
      const cur = latestByItem.get(rec.itemId);
      if (!cur || rec.createdAt.getTime() > cur.createdAt.getTime() || (rec.createdAt.getTime() === cur.createdAt.getTime() && rec.id > cur.id)) {
        latestByItem.set(rec.itemId, rec);
      }
    }
    for (const [itemId, rec] of latestByItem) {
      itemIdentityById.set(
        itemId,
        identityComponentsForRecord({ ...rec, itemName: rec.item.name }, batch.vendorBrand),
      );
    }
  }
  // A record-less Item's identity is its SKU, exactly as in
  // classification — the CONFLICT winner resolution (and the
  // G-2 guard) must reach Items a person created by hand, not
  // only Items carrying cost records.
  for (const item of allItems) {
    if (itemIdentityById.has(item.id)) continue;
    // A record-less Item that carries its creation identity
    // (panel M3): the snapshot is exact, where the SKU is not.
    const stored = identityComponentsForStoredItem(item.pricelistIdentity, {
      supplierCode: batch.supplierCode,
      brand: batch.vendorBrand,
    });
    if (stored) {
      itemIdentityById.set(item.id, stored);
      continue;
    }
    if (!item.sku) continue;
    itemIdentityById.set(
      item.id,
      identityComponentsFor(
        { distributorPartCode: item.sku, model: null, configuration: null, name: item.name, section: null },
        { supplierCode: batch.supplierCode, brand: batch.vendorBrand, profile: null },
      ),
    );
  }
  const brandSkuKeys = new Set<string>();
  for (const item of allItems) {
    if (item.sku && brandInScope(item.brand, batch.vendorBrand)) brandSkuKeys.add(normalizeMpn(item.sku));
  }
  /** The configuration text a cost record carries (§4.2: the full
   * identity stays on the record): the captured field, or the
   * section that supplied the row's stored configuration key. */
  const effectiveConfigurationOf = (row: PricelistImportRow): string | null => {
    if (row.configuration) return row.configuration;
    if (row.configKey && row.section && normalizeIdentityText(row.section) === row.configKey) return row.section;
    return null;
  };
  return { identityOfRow, foldedCodes, itemIdentityById, brandSkuKeys, effectiveConfigurationOf };
}

export class PricelistApplyService {
  /** Record the person's decisions for a STAGED batch (§3.1.1(b),(c)).
   * The batch becomes REVIEWED under the decisions digest; apply later
   * runs exactly this set. */
  async reviewBatch(
    batchId: string,
    decisions: ApplyDecisions,
    actor: PricelistActor,
    opts: {
      dryRun?: boolean;
      /** Extra writes that belong to the review act itself, run
       * inside the review transaction (after the journal + review
       * audit): they commit or roll back WITH the review, never
       * after it. Bulk-confirm's per-match audit rows ride here
       * (fix round, PR #570 Minor (c)) — written in a second
       * transaction, a crash between the two would have left a
       * REVIEWED batch whose per-match audits were unprovable. */
      withinReviewTx?: (tx: Tx) => Promise<void>;
    } = {},
  ): Promise<ReviewReport> {
    requireAdmin(actor);
    const batch = await db.pricelistImportBatch.findUnique({ where: { id: batchId } });
    if (!batch) throw new PricelistRuleError("That import batch does not exist.", "batchId");
    if (batch.status !== "STAGED") {
      throw new PricelistRuleError("Only a staged list can be reviewed — this one has already moved on.", "batchId");
    }
    if (batch.classificationStale) {
      throw new PricelistRuleError(
        "This list's classification no longer matches the state it was staged against — re-classify it before reviewing.",
        "batchId",
      );
    }
    const rows = await db.pricelistImportRow.findMany({
      where: { batchId },
      orderBy: [{ rowNumber: "asc" }, { createdAt: "asc" }],
    });
    validateDecisions(rows, decisions);
    const digest = decisionsDigest(decisions);
    if (opts.dryRun) return { batchId, status: "DRY_RUN", digest, decidedRows: decisions.rows.length };
    await db.$transaction(
      async (tx) => {
        // The pair (supplierCode, vendorBrand) is fixed at staging and
        // never edited, so it can be learned from an unlocked read;
        // the pair lock then serialises this review against every
        // other act on the pair's batches (Major A).
        const pre = await tx.pricelistImportBatch.findUnique({ where: { id: batchId } });
        if (!pre) throw new PricelistRuleError("That import batch does not exist.", "batchId");
        await lockPairBatchRows(tx, pre.supplierCode, pre.vendorBrand);
        const fresh = await tx.pricelistImportBatch.findUnique({ where: { id: batchId } });
        if (!fresh || fresh.status !== "STAGED") {
          throw new PricelistRuleError("This list changed while it was being reviewed — reload and review again.", "batchId");
        }
        if (fresh.classificationStale) {
          throw new PricelistRuleError(
            "This list's classification no longer matches the state it was staged against — re-classify it before reviewing.",
            "batchId",
          );
        }
        // The snapshot limbs (amendment §4): the batch's diff must
        // still stand against its lineage's predecessor and its
        // touched records before a review can be recorded on it.
        const limbs = await verifySnapshotLimbs(tx, fresh);
        if (!limbs.ok) {
          throw new PricelistRuleError(
            "This list's classification no longer matches the state it was staged against — re-classify it before reviewing.",
            "batchId",
          );
        }
        // R4-S1: a sibling staged after this batch was classified
        // can fold a code this batch matched a model-less row on —
        // the match's justification is gone, so the review refuses
        // and re-classification (which re-snapshots) is the heal.
        if (await foldedSnapshotDivergenceMatters(tx, fresh)) {
          throw new PricelistRuleError(
            "This list's products changed since it was classified — a product code that had one model now has more than one, and this list carries a row with no model that was matched on the old state, so the match can no longer be trusted. Re-classify the batch so the row is judged against the products as they now stand, then review it again.",
            "batchId",
          );
        }
        // §3.1.1(c): two batches for the same supplier + brand cannot be
        // in "reviewed" at once — re-checked under the pair lock.
        const rival = await tx.pricelistImportBatch.findFirst({
          where: { supplierCode: fresh.supplierCode, vendorBrand: fresh.vendorBrand, status: "REVIEWED", id: { not: batchId } },
        });
        if (rival) {
          throw new PricelistRuleError(
            "Another list for this supplier and brand is already reviewed and waiting to apply — apply it or roll it back first.",
            "batchId",
          );
        }
        // Fingerprint the rows as they stand under the pair lock, so
        // the journal binds the exact row contents this review saw
        // (Major B) — apply re-verifies before writing anything.
        const txRows = await tx.pricelistImportRow.findMany({ where: { batchId } });
        const rowDigest = rowsDigest(txRows);
        // The journal is the batch's whole record: a Phase B review
        // recorded earlier (slice P2-O — the two sets are reviewed
        // independently while the batch is STAGED) must survive this
        // Phase A review, so the existing journal is spread, never
        // replaced wholesale.
        const existingJournal = (fresh.applyJournal as ApplyJournal | null) ?? {};
        const journal: ApplyJournal = {
          ...existingJournal,
          review: {
            digest,
            rowsDigest: rowDigest,
            foldedCodeKeys: Array.isArray(fresh.foldedCodeKeys) ? [...(fresh.foldedCodeKeys as string[])].sort() : null,
            decisions: decisions.rows,
            reviewedById: actor.id,
            reviewedAt: new Date().toISOString(),
          },
        };
        await tx.pricelistImportBatch.update({
          where: { id: batchId },
          data: { status: "REVIEWED", applyJournal: journal as Prisma.InputJsonValue },
        });
        await writeAudit(tx, {
          userId: actor.id,
          entityType: "PricelistImportBatch",
          entityId: batchId,
          action: "update",
          before: { status: "STAGED" },
          after: { status: "REVIEWED", decisionsDigest: digest, rowsDigest: rowDigest },
        });
        if (opts.withinReviewTx) await opts.withinReviewTx(tx);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
    return { batchId, status: "REVIEWED", digest, decidedRows: decisions.rows.length };
  }

  /** Record the person's Phase B decisions for a STAGED batch
   * (slice P2-O, §7.4): the batch's option rows, decided as their
   * own digest-bound set. The batch's status is Phase A's lifecycle
   * and does NOT move — the set is stored in the journal's Phase B
   * segment, and either set may be reviewed first. A batch with no
   * option rows has no Phase B set and is refused plainly. The same
   * classification-validity checks as the Phase A review bind this
   * one: the set is a decision set over the same staged diff. */
  async reviewBatchPhaseB(
    batchId: string,
    decisions: ApplyDecisions,
    actor: PricelistActor,
    opts: { dryRun?: boolean } = {},
  ): Promise<PhaseBReviewReport> {
    requireAdmin(actor);
    const batch = await db.pricelistImportBatch.findUnique({ where: { id: batchId } });
    if (!batch) throw new PricelistRuleError("That import batch does not exist.", "batchId");
    if (batch.status !== "STAGED" && batch.status !== "REVIEWED") {
      throw new PricelistRuleError(
        "Phase B decisions are reviewed while the list is staged or under review, before either phase applies — this one has already moved on.",
        "batchId",
      );
    }
    if (batch.classificationStale) {
      throw new PricelistRuleError(
        "This list's classification no longer matches the state it was staged against — re-classify it before reviewing.",
        "batchId",
      );
    }
    const rows = await db.pricelistImportRow.findMany({
      where: { batchId },
      orderBy: [{ rowNumber: "asc" }, { createdAt: "asc" }],
    });
    if (!rows.some((r) => r.optionAttach)) {
      throw new PricelistRuleError(
        "This list carries no option rows — there is no Phase B (options) decision set for it.",
        "batchId",
      );
    }
    validateDecisions(rows, decisions, "B");
    const digest = decisionsDigest(decisions);
    if (opts.dryRun) return { batchId, status: "DRY_RUN", digest, decidedRows: decisions.rows.length };
    await db.$transaction(
      async (tx) => {
        const pre = await tx.pricelistImportBatch.findUnique({ where: { id: batchId } });
        if (!pre) throw new PricelistRuleError("That import batch does not exist.", "batchId");
        await lockPairBatchRows(tx, pre.supplierCode, pre.vendorBrand);
        const fresh = await tx.pricelistImportBatch.findUnique({ where: { id: batchId } });
        if (!fresh || (fresh.status !== "STAGED" && fresh.status !== "REVIEWED")) {
          throw new PricelistRuleError("This list changed while it was being reviewed — reload and review again.", "batchId");
        }
        if (fresh.classificationStale) {
          throw new PricelistRuleError(
            "This list's classification no longer matches the state it was staged against — re-classify it before reviewing.",
            "batchId",
          );
        }
        const limbs = await verifySnapshotLimbs(tx, fresh);
        if (!limbs.ok) {
          throw new PricelistRuleError(
            "This list's classification no longer matches the state it was staged against — re-classify it before reviewing.",
            "batchId",
          );
        }
        if (await foldedSnapshotDivergenceMatters(tx, fresh)) {
          throw new PricelistRuleError(
            "This list's products changed since it was classified — a product code that had one model now has more than one, and this list carries a row with no model that was matched on the old state, so the match can no longer be trusted. Re-classify the batch so the row is judged against the products as they now stand, then review it again.",
            "batchId",
          );
        }
        const txRows = await tx.pricelistImportRow.findMany({ where: { batchId } });
        const rowDigest = rowsDigest(txRows);
        const existingJournal = (fresh.applyJournal as ApplyJournal | null) ?? {};
        const journal: ApplyJournal = {
          ...existingJournal,
          phaseB: {
            ...(existingJournal.phaseB ?? {}),
            review: {
              digest,
              rowsDigest: rowDigest,
              foldedCodeKeys: Array.isArray(fresh.foldedCodeKeys) ? [...(fresh.foldedCodeKeys as string[])].sort() : null,
              decisions: decisions.rows,
              reviewedById: actor.id,
              reviewedAt: new Date().toISOString(),
            },
          },
        };
        await tx.pricelistImportBatch.update({
          where: { id: batchId },
          data: { applyJournal: journal as Prisma.InputJsonValue },
        });
        await writeAudit(tx, {
          userId: actor.id,
          entityType: "PricelistImportBatch",
          entityId: batchId,
          action: "update",
          before: { status: fresh.status },
          after: { status: fresh.status, phaseBDecisionsDigest: digest, rowsDigest: rowDigest },
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
    return { batchId, status: "PHASE_B_REVIEWED", digest, decidedRows: decisions.rows.length };
  }

  /** Apply the reviewed decision set — one transaction per batch
   * (§3.1.1(b)). See the file header for the full act. */
  async applyBatch(
    batchId: string,
    decisions: ApplyDecisions,
    actor: PricelistActor,
    opts: ApplyOptions = {},
  ): Promise<ApplyReport> {
    requireAdmin(actor);
    const today = opts.today ?? new Date();
    try {
      return await db.$transaction(
        async (tx) => {
          const report = await this.applyInTx(tx, batchId, decisions, actor, today, opts);
          // A dry run throws its own report out of the transaction so
          // the rollback discards every write it made.
          if (opts.dryRun) throw new DryRunSentinel(report);
          return report;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 120_000, maxWait: 10_000 },
      );
    } catch (err) {
      if (err instanceof DryRunSentinel) return { ...err.report, status: "DRY_RUN" };
      if (err instanceof ClassificationStaleError) {
        // The apply transaction rolled back with nothing applied.
        // Mark the batch classification-stale in a SEPARATE
        // transaction (the mark must survive the rollback), then
        // surface the refusal. A dry run never marks.
        if (!opts.dryRun) {
          const probe = await db.pricelistImportBatch.findUnique({
            where: { id: batchId },
            select: { supplierCode: true, vendorBrand: true },
          });
          if (probe) {
            await db.$transaction(async (tx) => {
              await lockPairBatchRows(tx, probe.supplierCode, probe.vendorBrand);
              await markBatchStale(tx, batchId);
            });
          }
        }
        throw new PricelistRuleError(
          `This list's classification is stale — ${err.limb.reason}. Nothing was applied; re-classify the batch and review it again.`,
          "batchId",
        );
      }
      throw err;
    }
  }

  private async applyInTx(
    tx: Tx,
    batchId: string,
    decisions: ApplyDecisions,
    actor: PricelistActor,
    today: Date,
    opts: ApplyOptions,
  ): Promise<ApplyReport> {
    // The pair is learned from an unlocked read, then the ONE pair
    // lock serialises this apply against every other act on the
    // pair's batches (amendment §5 item 5 — apply adopts the pair
    // lock in place of its shipped single-row lock).
    const probe = await tx.pricelistImportBatch.findUnique({
      where: { id: batchId },
      select: { supplierCode: true, vendorBrand: true },
    });
    if (!probe) throw new PricelistRuleError("That import batch does not exist.", "batchId");
    await lockPairBatchRows(tx, probe.supplierCode, probe.vendorBrand);
    const batch = await tx.pricelistImportBatch.findUniqueOrThrow({ where: { id: batchId } });
    if (batch.status === "APPLIED") {
      throw new PricelistRuleError(
        "This list is already applied — the same file cannot be applied twice. Roll it back before applying anything over it.",
        "batchId",
      );
    }
    if (batch.status !== "REVIEWED") {
      throw new PricelistRuleError("Review this list before applying it — apply only runs the decisions a person reviewed.", "batchId");
    }
    // A batch whose lineage stands retired cannot apply: retirement
    // retired the lineage's records, and an apply over the tombstone
    // would resurrect the lineage's prices around it.
    const ownLineage = findLineage(
      await listPairLineages(tx, batch.supplierCode, batch.vendorBrand),
      batch.lineageLabel,
    );
    if (ownLineage?.retiredAt) {
      throw new PricelistRuleError(
        "This list's lineage is retired — it cannot be applied while the retirement stands. Un-retire the lineage first.",
        "batchId",
      );
    }
    const journal = (batch.applyJournal as ApplyJournal | null) ?? {};
    if (!journal.review) throw new PricelistRuleError("This list has no recorded review — review it first.", "batchId");
    if (decisionsDigest(decisions) !== journal.review.digest) {
      throw new PricelistRuleError(
        "These decisions are not the reviewed set — apply runs exactly what was reviewed. Review the changed decisions first.",
        "decisions",
      );
    }
    // Ordering guard (§3.1.1(c), AT-A3 — re-pinned to the batch's
    // LINEAGE by the amendment, pin 1): an older list is refused over
    // a newer applied one OF THE SAME LINEAGE. Another lineage's
    // applied lists do not block this apply.
    const latestApplied = await latestAppliedBatchOfLineage(tx, batch.supplierCode, batch.vendorBrand, batch.lineageLabel);
    if (latestApplied && latestApplied.id !== batchId && dayMs(latestApplied.listDate)! > dayMs(batch.listDate)!) {
      throw new PricelistRuleError(
        `A newer list in this lineage (${latestApplied.sourceFileName}) is already applied — roll it back before applying this older one.`,
        "batchId",
      );
    }
    // Selection pin (AT-A4, re-pinned by the amendment, pin 5): no
    // other APPLIED batch may carry this batch's SELECTION (file
    // hash + sheet identity + header row). The same workbook applied
    // under a different sheet or header row is a different selection
    // and does not trip this pin.
    const hashTwin = await tx.pricelistImportBatch.findFirst({
      where: {
        sourceFileHash: batch.sourceFileHash,
        sheetIdentity: batch.sheetIdentity,
        headerRow: batch.headerRow,
        status: "APPLIED",
        id: { not: batchId },
      },
    });
    if (hashTwin) {
      throw new PricelistRuleError(`This file is a duplicate of batch ${hashTwin.id}, which is already applied.`, "batchId");
    }

    const rows = await tx.pricelistImportRow.findMany({ where: { batchId } });
    // Major B: the review bound the ROWS as well as the decisions —
    // re-verify the fingerprint before any write. A person approved
    // specific prices for specific products; if a staged row's price,
    // match or dates moved after review, apply refuses whole. A
    // journal with no fingerprint predates the binding and is refused
    // the same way: its rows were never bound to the review.
    if (rowsDigest(rows) !== journal.review.rowsDigest) {
      throw new PricelistRuleError(
        "This list changed after it was reviewed — a staged row's price, product match or dates no longer match what the reviewer saw, so nothing was applied. The staged rows must match the reviewed copy before this list can apply.",
        "batchId",
      );
    }
    // H-M1: the folded-code landscape the reviewer saw is bound
    // the same way — if the batch's snapshot moved after review
    // (a re-classification re-derived it), apply refuses whole.
    if (journal.review.foldedCodeKeys != null) {
      const currentSnapshot = Array.isArray(batch.foldedCodeKeys) ? [...(batch.foldedCodeKeys as string[])].sort() : null;
      if (JSON.stringify(currentSnapshot) !== JSON.stringify(journal.review.foldedCodeKeys)) {
        throw new PricelistRuleError(
          "This list's product identities changed after it was reviewed — the folded-code set it was classified under no longer stands, so nothing was applied. Re-review the list before applying.",
          "batchId",
        );
      }
    }
    // R4-S1: the H-M1 settlement above binds the batch's OWN
    // snapshot — it does not re-check the snapshot against the
    // world. A sibling staged after review can fold a code this
    // batch matched a model-less row on; that match was justified
    // only by the code being unfolded, so apply refuses whole and
    // re-classification (which re-snapshots) is the heal.
    // Model-carrying rows (the H-M1 pin) never trip this.
    if (await foldedSnapshotDivergenceMatters(tx, batch)) {
      throw new PricelistRuleError(
        "This list's products changed since it was reviewed — a product code that had one model now has more than one, and this list carries a row with no model that was matched on the old state, so the match can no longer be trusted and nothing was applied. Re-classify the batch so the row is judged against the products as they now stand, then review it again.",
        "batchId",
      );
    }
    const orderedRows = [...rows].sort(
      (a, b) => (a.rowNumber ?? Number.MAX_SAFE_INTEGER) - (b.rowNumber ?? Number.MAX_SAFE_INTEGER) || a.createdAt.getTime() - b.createdAt.getTime(),
    );
    const decisionByRow = validateDecisions(orderedRows, decisions);

    // Classification validity (amendment §4): the three limbs,
    // verified ONCE, before any effect, against the committed state
    // at this moment — the snapshot predecessor still stands, the
    // touched records still stand as classified (the persisted
    // baseline), and no untouched record-writing row's target Item
    // has gained an ACTIVE pair record outside this batch's
    // decided-apply touch set. On failure the transaction rolls
    // back and applyBatch marks the batch stale.
    const limbs = await verifyApplyLimbs(tx, batch, decisions.rows);
    if (!limbs.ok) throw new ClassificationStaleError(limbs);

    // Designation state is READ here, under the apply transaction, with
    // the designation service's own discipline (the batch's live,
    // unrevoked designation). It is never written from this module —
    // the S1 funnel: designations are written only via ./designations.
    const designation = await tx.committedSourceDesignation.findFirst({
      where: { batchId, revokedAt: null },
      orderBy: { designatedAt: "desc" },
    });
    const anyFirm = orderedRows.some((r) => {
      const d = decisionByRow.get(r.id);
      return d?.action === "apply" && d.firm === true;
    });
    if (anyFirm && !designation) {
      throw new PricelistRuleError(
        "A firm price needs this list to be a designated committed source first (§3.3) — record the designation, or apply without the firm decision.",
        "firm",
      );
    }
    if (anyFirm && !can(actor, "approve")) {
      throw new PricelistRuleError("Only an Approver can set a firm price (§3.3).", "firm");
    }

    const specSource = `pricelist:${batch.supplierCode}:${batchId}`;
    const allItems = await tx.item.findMany();
    const activeByKey = new Map<string, Item[]>();
    for (const item of allItems) {
      if (!item.active) continue;
      // §8 fence (panel N1): Phase A never attaches to an option
      // Item — a standalone row with an option's code creates its
      // own listing. Option Items live on Phase B's side of the
      // fence, so they never enter the G-2 pre-create index.
      if (item.isOption) continue;
      const key = catalogMatchKey(item.name, item.kind, item.unit);
      const list = activeByKey.get(key) ?? [];
      list.push(item);
      activeByKey.set(key, list);
    }
    for (const list of activeByKey.values()) list.sort(byCreation);
    const reviewedPairs = await loadReviewedDuplicatePairs(tx);

    // Identity composition (full-scope plan §4, slice P2): the
    // shared context both apply phases compose from.
    const { identityOfRow, foldedCodes, itemIdentityById, brandSkuKeys, effectiveConfigurationOf } =
      await composeApplyIdentities(tx, batch, allItems);

    const effects: JournalEffect[] = [];
    const snapshots = new Map<string, ItemSnapshot>();
    const touchedOrder: string[] = [];
    const receivedNewRecord = new Set<string>();
    const firmByItem = new Map<string, boolean>();
    let recordsCreated = 0;
    let recordsSuperseded = 0;
    let recordsRetired = 0;
    let itemsCreated = 0;

    const ensureSnapshot = async (itemId: string): Promise<void> => {
      if (!snapshots.has(itemId)) {
        snapshots.set(itemId, await snapshotItem(tx, itemId, today));
        touchedOrder.push(itemId);
      }
    };

    const currentLineageRecord = async (itemId: string) =>
      tx.itemCostRecord.findFirst({
        where: { itemId, status: "ACTIVE", batch: { supplierCode: batch.supplierCode, vendorBrand: batch.vendorBrand } },
        orderBy: { createdAt: "desc" },
      });

    /** The candidate path: G-2's pre-create exact match first (ACTIVE
     * Items only, the §1 key) — a hit attaches, never duplicates. */
    const resolveOrCreateItem = async (row: PricelistImportRow, decision: RowDecision): Promise<Item> => {
      const create = decision.createItem;
      if (!create) {
        throw new PricelistRuleError(
          `Row ${row.rowNumber ?? "?"} (${row.name ?? row.distributorPartCode ?? "unnamed"}) needs a product — the decision must say how to create it.`,
          "decisions",
        );
      }
      const identity = identityOfRow(row);
      const rowFinalKey = finalKeyOf(identity, foldedCodes);
      // Identity convention (§4.1.1 + the typed-product plan): a
      // defaulted name carries the identity's discriminator, so two
      // variants of one code are distinct products with distinct
      // names. A person's explicit name stands exactly as given.
      const name = create.name
        ? create.name.trim()
        : composeItemName(identity, foldedCodes, row.name, effectiveConfigurationOf(row));
      const kind = create.kind ?? "GOODS";
      const unit = create.unit.trim();
      const key = catalogMatchKey(name, kind, unit);
      const hits = activeByKey.get(key) ?? [];
      // The G-2 pre-create match attaches only where the hit is
      // the SAME product. An undiscriminated row (no configuration,
      // no scoped model) attaches on the name key exactly as
      // designed — G-2 exists to merge one product listed under
      // two codes onto one Item. A DISCRIMINATED row (a
      // configuration, or a model scoped in on a folded code)
      // attaches only to a hit whose registered identity carries
      // the SAME discriminator — record-backed, SKU-derived, or
      // created earlier in this same apply; anything else is a
      // sibling variant and the row creates its own product
      // (§4.2's fence).
      const rowDiscriminated = identity.configKey !== "" || modelKeyScopedIn(identity, foldedCodes);
      const attachable = hits.filter((hit) => {
        if (hit.isOption) return false; // §8 fence (panel N1), belt-and-braces with the index build above
        if (!rowDiscriminated) return true;
        const hitIdentity = itemIdentityById.get(hit.id);
        if (!hitIdentity) return true;
        return hitIdentity.configKey === identity.configKey && hitIdentity.modelKey === identity.modelKey;
      });
      if (attachable.length) {
        const target = attachable[0]!;
        const others = attachable.slice(1).filter((m) => !reviewedPairs.has(duplicatePairKey(target.id, m.id)));
        if (others.length) {
          await writeAudit(tx, {
            userId: actor.id,
            entityType: "Item",
            entityId: target.id,
            action: "update",
            after: {
              possibleDuplicateOf: others.map((m) => ({ id: m.id, name: m.name })),
              possibleDuplicateSource: { ingestionBatchId: batchId },
            },
          });
        }
        return target;
      }
      // H-M6: a unit row carrying NO model on a folded code
      // cannot be told apart from its sibling variants — creating
      // here would mint a guessed product. The person's routes
      // are an explicit attach (suggestion / near-match decision)
      // or correcting the list; a silent create is neither.
      if (identity.rowClass === "unit" && !identity.codeLess && !identity.modelKey && foldedCodes.has(foldScopeKeyOf(identity))) {
        throw new PricelistRuleError(
          `Row ${row.rowNumber ?? "?"} (${row.name ?? row.distributorPartCode ?? "unnamed"}) carries no model, but its part code is shared by several models — attach it to the right product or correct the list; a guessed product is never created.`,
          "decisions",
        );
      }
      // §4.2: the SKU is composed from the identity (bare code, or
      // the distinguishing slug with the deterministic hash tail on
      // a within-brand collision).
      const sku = composeItemSku(identity, foldedCodes, brandSkuKeys);
      const created = await tx.item.create({
        data: {
          name,
          brand: create.brand ?? batch.vendorBrand,
          kind,
          unit,
          sku,
          details: null,
          // G-2: never Item.defaultUnitPrice — a cost is not a price.
          defaultUnitPrice: null,
          active: true,
          // Panel M3: the Item carries its composed identity, so a
          // record-less state (check-price creation, or a rollback
          // retiring its records) never loses it.
          pricelistIdentity: storedItemIdentityOf(identity),
        },
      });
      if (sku) brandSkuKeys.add(normalizeMpn(sku));
      itemIdentityById.set(created.id, identity);
      itemsCreated += 1;
      effects.push({ type: "item-created", itemId: created.id });
      allItems.push(created);
      const list = activeByKey.get(key) ?? [];
      list.push(created);
      list.sort(byCreation);
      activeByKey.set(key, list);
      // G-3: flag near-name duplicates on the create audit, with this
      // batch as the marker's source (mirrors the quote path's shape).
      const near = await findDuplicateNames(tx, "item", created.name, created.id);
      const flagged = near.filter((m) => !reviewedPairs.has(duplicatePairKey(created.id, m.id)));
      await writeAudit(tx, {
        userId: actor.id,
        entityType: "Item",
        entityId: created.id,
        action: "create",
        after: {
          ...created,
          ...(flagged.length
            ? {
                possibleDuplicateOf: flagged.map((m) => ({ id: m.id, name: m.name })),
                possibleDuplicateSource: { ingestionBatchId: batchId },
              }
            : {}),
        },
      });
      return created;
    };

    const resolveTargetItem = async (row: PricelistImportRow, decision: RowDecision): Promise<Item> => {
      const byId = async (itemId: string | null | undefined): Promise<Item> => {
        const item = itemId ? await tx.item.findUnique({ where: { id: itemId } }) : null;
        if (!item) {
          throw new PricelistRuleError(
            `Row ${row.rowNumber ?? "?"} points at a product that no longer exists — re-stage the list.`,
            "decisions",
          );
        }
        return item;
      };
      switch (row.classification) {
        case "MATCHED_CHANGED":
        case "DATES_ONLY":
        case "REMOVED":
          return byId(row.matchedItemId);
        case "SUGGESTED_MATCH":
          return byId(decision.attachToItemId);
        case "NEAR_MATCH":
          return decision.attachToItemId ? byId(decision.attachToItemId) : resolveOrCreateItem(row, decision);
        case "CANDIDATE":
          return resolveOrCreateItem(row, decision);
        case "CONFLICT": {
          if (row.matchedItemId) return byId(row.matchedItemId); // cross-source winner
          // In-batch winner: resolve the way staging would have for
          // the first row — the composed-identity match (§4), so the
          // winner lands on ITS OWN variant's product, never on a
          // sibling sharing its part code.
          {
            const fKey = finalKeyOf(identityOfRow(row), foldedCodes);
            const candidates = allItems
              .filter(
                (it) =>
                  !it.isOption && // §8 fence (panel N1): an option Item is never an in-batch winner for a standalone row
                  brandInScope(it.brand, batch.vendorBrand) &&
                  itemIdentityById.get(it.id) !== undefined &&
                  finalKeyOf(itemIdentityById.get(it.id)!, foldedCodes) === fKey,
              )
              .sort(byCreation);
            if (candidates.length) return candidates[0]!;
          }
          return resolveOrCreateItem(row, decision);
        }
        default:
          throw new PricelistRuleError(`Row ${row.rowNumber ?? "?"} cannot be applied (class ${row.classification}).`, "decisions");
      }
    };

    let processed = 0;
    for (const row of orderedRows) {
      const decision = decisionByRow.get(row.id);
      if (!decision || decision.action !== "apply") continue;
      if (row.classification === "MATCHED_UNCHANGED" || row.classification === "REJECTED") {
        processed += 1;
        continue;
      }
      const item = await resolveTargetItem(row, decision);
      await ensureSnapshot(item.id);
      if (row.classification === "DATES_ONLY") {
        let current = await currentLineageRecord(item.id);
        if (row.matchedCostRecordId) {
          // H-M7: a dates-only row re-dates ITS OWN matched
          // record — never the pair's latest by substitution.
          const matched = await tx.itemCostRecord.findUnique({ where: { id: row.matchedCostRecordId } });
          if (matched && matched.status === "ACTIVE") {
            current = matched;
          } else if (matched) {
            // Superseded inside this same apply by a newer record
            // for the same product: that record carries its own
            // dates from its own row, so the dates move is moot —
            // no-op with an audit trail, never a retarget.
            const inBatch = await tx.itemCostRecord.findFirst({ where: { itemId: item.id, batchId } });
            if (inBatch) {
              await writeAudit(tx, {
                userId: actor.id,
                entityType: "PricelistImportRow",
                entityId: row.id,
                action: "update",
                before: { recordId: matched.id, status: matched.status },
                after: { recordId: inBatch.id, note: "matched record superseded inside this apply; dates-only no-op" },
              });
              processed += 1;
              continue;
            }
            throw new PricelistRuleError(
              "A dates-only row's cost record is no longer the active one — the list changed since staging. Re-stage before applying.",
              "batchId",
            );
          }
        }
        if (!current) {
          throw new PricelistRuleError(
            "A dates-only row's cost record is no longer the active one — the list changed since staging. Re-stage before applying.",
            "batchId",
          );
        }
        effects.push({
          type: "record-dates",
          recordId: current.id,
          itemId: item.id,
          priorQuoteDate: current.quoteDate?.toISOString() ?? null,
          priorValidUntil: current.validUntil?.toISOString() ?? null,
        });
        await tx.itemCostRecord.update({
          where: { id: current.id },
          data: { quoteDate: row.quoteDate, validUntil: row.validUntil },
        });
      } else if (row.classification === "REMOVED") {
        if (row.matchedCostRecordId) {
          // H-M7: a REMOVED row retires ITS OWN matched record. If
          // that record already fell inside this same apply (a
          // sibling row superseded it with the product's new
          // record), the removal has in effect already happened —
          // never substitute the pair's latest record, which may
          // be the new record this apply just created.
          const matched = await tx.itemCostRecord.findUnique({ where: { id: row.matchedCostRecordId } });
          if (matched && matched.status === "ACTIVE") {
            await tx.itemCostRecord.update({ where: { id: matched.id }, data: { status: "RETIRED" } });
            effects.push({ type: "record-retired", recordId: matched.id, itemId: item.id, priorStatus: "ACTIVE" });
            recordsRetired += 1;
          }
        } else {
          const current = await currentLineageRecord(item.id);
          if (current) {
            await tx.itemCostRecord.update({ where: { id: current.id }, data: { status: "RETIRED" } });
            effects.push({ type: "record-retired", recordId: current.id, itemId: item.id, priorStatus: "ACTIVE" });
            recordsRetired += 1;
          }
        }
      } else {
        // Record-writing classes: MATCHED_CHANGED, SUGGESTED_MATCH,
        // NEAR_MATCH, CANDIDATE, CONFLICT.
        const current = await currentLineageRecord(item.id);
        if (current) {
          await tx.itemCostRecord.update({ where: { id: current.id }, data: { status: "SUPERSEDED" } });
          effects.push({ type: "record-superseded", recordId: current.id, itemId: item.id, priorStatus: "ACTIVE" });
          recordsSuperseded += 1;
        }
        if (row.dp !== null) {
          const created = await tx.itemCostRecord.create({
            data: {
              itemId: item.id,
              batchId,
              supplierCode: batch.supplierCode,
              distributorPartCode: row.distributorPartCode,
              normalizedMpn: row.normalizedMpn ?? "",
              // §4.2: the full composed identity stays on the record.
              model: row.model,
              configuration: effectiveConfigurationOf(row),
              rowClass: row.rowClass,
              dp: row.dp,
              vatIncluded: row.vatIncluded,
              vatUnsure: row.vatUnsure,
              stockRemark: row.stockRemark,
              orderBasis: row.orderBasis,
              leadTimeDays: row.leadTimeDays,
              quoteDate: row.quoteDate,
              validUntil: row.validUntil,
              status: "ACTIVE",
              createdById: actor.id,
            },
          });
          effects.push({ type: "record-created", recordId: created.id, itemId: item.id });
          recordsCreated += 1;
          receivedNewRecord.add(item.id);
        }
        // An unpriced row supersedes without replacement (dp is
        // non-nullable on the record): the Item loses its priced record.
        if (decision.firm === true) firmByItem.set(item.id, true);
      }
      processed += 1;
      if (opts.failAfterEffects !== undefined && processed >= opts.failAfterEffects) {
        throw new Error(`Fault injected after ${processed} row effect(s) (AT-A1 test seam).`);
      }
    }

    // §3.1.2 affected computation + the catalogue phase, per touched
    // Item, still inside the one transaction.
    const affectedItemIds: string[] = [];
    const demotedItemIds: string[] = [];
    const attachedItemIds: string[] = [];
    const notedItemIds: string[] = [];
    const affectedDetail: AffectedDetailEntry[] = [];
    const stampIds: string[] = [];
    // §3.1.2's dates-only fast path (B5 reconciliation): an Item whose
    // only effects in this batch are in-place date moves (DATES_ONLY
    // rows — DP and flags unchanged, dates forward only) is NOT
    // affected, even when the move crosses the governing screen or a
    // §5.1 state boundary: the dates update in place, the published
    // state is untouched, and the act is logged. Any other effect on
    // the Item restores the full computation for it.
    const effectTypesByItem = new Map<string, Set<string>>();
    for (const e of effects) {
      // Option-link effects (Phase B journals only) name no single
      // Item for the affected computation — an option Item is never
      // catalogue-listed, so it has no §3.1.2 outcome to compute.
      if (!("itemId" in e)) continue;
      const set = effectTypesByItem.get(e.itemId) ?? new Set<string>();
      set.add(e.type);
      effectTypesByItem.set(e.itemId, set);
    }
    const recordDatesEffectsByItem = new Map<string, Extract<JournalEffect, { type: "record-dates" }>[]>();
    for (const e of effects) {
      if (e.type !== "record-dates") continue;
      const list = recordDatesEffectsByItem.get(e.itemId) ?? [];
      list.push(e);
      recordDatesEffectsByItem.set(e.itemId, list);
    }
    for (const itemId of touchedOrder) {
      const before = snapshots.get(itemId)!;
      const after = await snapshotItem(tx, itemId, today);
      const types = effectTypesByItem.get(itemId);
      let datesOnly = !!types && types.size === 1 && types.has("record-dates");
      if (datesOnly) {
        // The exemption's own precondition (fix round, PR #570 Major 1):
        // a "dates-only" move means dates that EXIST moving forward.
        // match.ts's strict datesForward already guarantees it for
        // rows classified DATES_ONLY; the exemption re-checks it here
        // so a date that disappeared — null before OR after — can
        // never ride the fast path, whatever produced the effect.
        const dateEffects = recordDatesEffectsByItem.get(itemId) ?? [];
        if (dateEffects.some((e) => e.priorQuoteDate === null || e.priorValidUntil === null)) {
          datesOnly = false;
        } else {
          const moved = await tx.itemCostRecord.findMany({
            where: { id: { in: dateEffects.map((e) => e.recordId) } },
            select: { quoteDate: true, validUntil: true },
          });
          if (moved.some((r) => r.quoteDate === null || r.validUntil === null)) datesOnly = false;
        }
      }
      const affected = snapshotsDiffer(before, after) && !datesOnly;
      if (affected) affectedItemIds.push(itemId);
      const item = await tx.item.findUnique({ where: { id: itemId } });
      if (!item || !item.active) continue; // G-2: catalogue acts are active-only
      const record = await tx.storeCatalogueItem.findUnique({ where: { itemId } });
      let demoted = false;
      let afterPrice: string | null = record?.sellingPrice?.toFixed(2) ?? null;
      if (record && affected) {
        await lockCatalogueEntry(tx, record.id);
        await setReviewFlag(tx, record.id, batchId);
        stampIds.push(record.id);
        if (record.publishedAt && record.priceState !== "ON_QUOTATION") {
          // AT-A6: demote in the same transaction — while the review is
          // pending the Item shows ON_QUOTATION, never a stale price.
          const updated = await tx.storeCatalogueItem.update({
            where: { id: record.id },
            data: { priceState: "ON_QUOTATION", sellingPrice: null },
          });
          await writeAudit(tx, {
            userId: actor.id,
            entityType: "StoreCatalogueItem",
            entityId: record.id,
            action: "update",
            before: tripleOf(record),
            after: tripleOf(updated),
          });
          demotedItemIds.push(itemId);
          demoted = true;
          afterPrice = null;
        }
      }
      if (!demoted && receivedNewRecord.has(itemId)) {
        const figure = after.formulaPrice;
        const state: StorePriceState =
          figure === null ? "ON_QUOTATION" : firmByItem.get(itemId) === true ? "FIRM" : "INDICATIVE";
        // AT-F7 (§4.7, B4): the floor is re-checked HERE, against the
        // post-apply governing set, before the attach writes. The
        // formula price (DP ÷ 0.78) clears the interim ÷0.95 floor by
        // construction; a divisor setting under 0.78 — or any future
        // formula change — makes this the binding check. A figure
        // under the floor is NOT attached: the ingestion note below
        // carries the data, exactly as for a non-fresh record.
        const floorCheck =
          figure !== null
            ? await checkItemPriceFloor(tx, itemId, new Prisma.Decimal(figure), { today })
            : null;
        if (record && isFreshRecord(record) && (floorCheck === null || floorCheck.ok)) {
          // G-2 attach: exactly the three price fields, under the lock,
          // on a fresh record only. Never Item.defaultUnitPrice.
          // B5 adds the K5 horizon beside them: price_valid_until for
          // the price being set (null when no price lands), computed
          // from the post-apply governing set.
          await lockCatalogueEntry(tx, record.id);
          const allRecords = await tx.itemCostRecord.findMany({ where: { itemId } });
          const allBatchIds = [...new Set(allRecords.map((r) => r.batchId))];
          const allBatches =
            allBatchIds.length > 0
              ? await tx.pricelistImportBatch.findMany({ where: { id: { in: allBatchIds } } })
              : [];
          const governingNow = selectGoverningRecords(allRecords, allBatches, today);
          const attachPvu =
            figure === null ? null : computePriceValidUntil(today, governingNow.map((r) => r.validUntil));
          const updated = await tx.storeCatalogueItem.update({
            where: { id: record.id },
            data: {
              sellingPrice: figure === null ? null : new Prisma.Decimal(figure),
              priceState: state,
              specSource,
              priceValidUntil: attachPvu,
            },
          });
          await writeAudit(tx, {
            userId: actor.id,
            entityType: "StoreCatalogueItem",
            entityId: record.id,
            action: "update",
            before: tripleOf(record),
            after: tripleOf(updated),
          });
          effects.push({
            type: "attach",
            recordId: record.id,
            itemId,
            before: tripleOf(record),
            after: tripleOf(updated),
            beforePvu: record.priceValidUntil?.toISOString() ?? null,
            afterPvu: attachPvu?.toISOString() ?? null,
          });
          afterPrice = updated.sellingPrice?.toFixed(2) ?? null;
          attachedItemIds.push(itemId);
          if (!stampIds.includes(record.id)) stampIds.push(record.id);
        } else {
          // Not fresh, no record at all, or the figure is under the
          // §4.7 floor (AT-F7): the data is carried by the
          // ingestionPriceNote marker instead of being dropped (G-2).
          await writeIngestionNote(tx, {
            itemId,
            actorId: actor.id,
            note: { figure, priceState: state, specSource, batchId, supplierCode: batch.supplierCode, vendorBrand: batch.vendorBrand },
          });
          effects.push({ type: "note", itemId });
          notedItemIds.push(itemId);
        }
      }
      if (affected && record) {
        affectedDetail.push({
          itemId,
          beforeGoverningDp: before.governingDp,
          afterGoverningDp: after.governingDp,
          beforeFormulaPrice: before.formulaPrice,
          afterFormulaPrice: after.formulaPrice,
          beforePrice: record.sellingPrice?.toFixed(2) ?? null,
          afterPrice,
        });
      }
    }
    // Stamps last — the counter lock closes the catalogue phase.
    for (const id of stampIds) await stampCatalogueChange(tx, id);

    const appliedAt = new Date();
    const nextJournal: ApplyJournal = {
      ...journal,
      apply: {
        appliedById: actor.id,
        appliedAt: appliedAt.toISOString(),
        effects,
        affectedItemIds,
        demotedItemIds,
        affectedDetail,
      },
    };
    await tx.pricelistImportBatch.update({
      where: { id: batchId },
      data: { status: "APPLIED", appliedById: actor.id, appliedAt, applyJournal: nextJournal as Prisma.InputJsonValue },
    });
    await writeAudit(tx, {
      userId: actor.id,
      entityType: "PricelistImportBatch",
      entityId: batchId,
      action: "update",
      before: { status: "REVIEWED" },
      after: { status: "APPLIED", recordsCreated, recordsSuperseded, recordsRetired, itemsCreated },
    });
    // The stale-marking pass (amendment §4): this apply changed the
    // pair's state — every other pending batch of the pair is
    // re-evaluated against the limbs as they now stand. The acting
    // batch never marks itself.
    await refreshStaleMarkings(tx, batch.supplierCode, batch.vendorBrand, batchId);
    return {
      batchId,
      status: "APPLIED",
      recordsCreated,
      recordsSuperseded,
      recordsRetired,
      itemsCreated,
      affectedItemIds,
      demotedItemIds,
      attachedItemIds,
      notedItemIds,
    };
  }

  /** Apply the reviewed Phase B decision set — one transaction,
   * after the batch's Phase A apply (slice P2-O, §8 step 5). See
   * the file header for the full act. */
  async applyBatchPhaseB(
    batchId: string,
    decisions: ApplyDecisions,
    actor: PricelistActor,
    opts: ApplyOptions = {},
  ): Promise<PhaseBApplyReport> {
    requireAdmin(actor);
    const today = opts.today ?? new Date();
    try {
      return await db.$transaction(
        async (tx) => {
          const report = await this.applyPhaseBInTx(tx, batchId, decisions, actor, today, opts);
          if (opts.dryRun) throw new PhaseBDryRunSentinel(report);
          return report;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 120_000, maxWait: 10_000 },
      );
    } catch (err) {
      if (err instanceof PhaseBDryRunSentinel) return { ...err.report, status: "DRY_RUN" };
      if (err instanceof ClassificationStaleError) {
        // As at Phase A: the transaction rolled back with nothing
        // applied; mark the batch stale in a separate transaction.
        // The batch stays APPLIED (Phase A stands) — the remedy is
        // named in the refusal: roll back, re-classify, re-run.
        if (!opts.dryRun) {
          const probe = await db.pricelistImportBatch.findUnique({
            where: { id: batchId },
            select: { supplierCode: true, vendorBrand: true },
          });
          if (probe) {
            await db.$transaction(async (tx) => {
              await lockPairBatchRows(tx, probe.supplierCode, probe.vendorBrand);
              await markBatchStale(tx, batchId);
            });
          }
        }
        throw new PricelistRuleError(
          `This list's classification is stale — ${err.limb.reason}. Nothing was applied in Phase B; the batch's Phase A apply stands. Roll the batch back, re-classify it, and run both phases again.`,
          "batchId",
        );
      }
      throw err;
    }
  }

  private async applyPhaseBInTx(
    tx: Tx,
    batchId: string,
    decisions: ApplyDecisions,
    actor: PricelistActor,
    today: Date,
    opts: ApplyOptions,
  ): Promise<PhaseBApplyReport> {
    const probe = await tx.pricelistImportBatch.findUnique({
      where: { id: batchId },
      select: { supplierCode: true, vendorBrand: true },
    });
    if (!probe) throw new PricelistRuleError("That import batch does not exist.", "batchId");
    await lockPairBatchRows(tx, probe.supplierCode, probe.vendorBrand);
    const batch = await tx.pricelistImportBatch.findUniqueOrThrow({ where: { id: batchId } });
    if (batch.status !== "APPLIED") {
      throw new PricelistRuleError(
        "Phase B runs after this list's Phase A apply — apply the list first, then its options.",
        "batchId",
      );
    }
    // A batch whose lineage stands retired cannot land its options
    // either (Phase A's refusal, mirrored).
    const ownLineage = findLineage(
      await listPairLineages(tx, batch.supplierCode, batch.vendorBrand),
      batch.lineageLabel,
    );
    if (ownLineage?.retiredAt) {
      throw new PricelistRuleError(
        "This list's lineage is retired — its options cannot be applied while the retirement stands. Un-retire the lineage first.",
        "batchId",
      );
    }
    const journal = (batch.applyJournal as ApplyJournal | null) ?? {};
    if (!journal.phaseB?.review) {
      throw new PricelistRuleError("This list has no recorded Phase B review — review its options first.", "batchId");
    }
    if (journal.phaseB.apply) {
      throw new PricelistRuleError(
        "Phase B is already applied for this list — roll the batch back before applying its options again.",
        "batchId",
      );
    }
    const phaseBReview = journal.phaseB.review;
    if (decisionsDigest(decisions) !== phaseBReview.digest) {
      throw new PricelistRuleError(
        "These decisions are not the reviewed Phase B set — apply runs exactly what was reviewed. Review the changed decisions first.",
        "decisions",
      );
    }
    // Ordering guard, as at Phase A: a NEWER batch of this lineage
    // applied after this batch's Phase A makes this batch's Phase B
    // diff the stale one. In the normal run the lineage's latest
    // applied IS this batch (its Phase A), and the guard passes.
    const latestApplied = await latestAppliedBatchOfLineage(tx, batch.supplierCode, batch.vendorBrand, batch.lineageLabel);
    if (latestApplied && latestApplied.id !== batchId && dayMs(latestApplied.listDate)! > dayMs(batch.listDate)!) {
      throw new PricelistRuleError(
        `A newer list in this lineage (${latestApplied.sourceFileName}) is already applied — roll it back before applying this older list's options.`,
        "batchId",
      );
    }
    const rows = await tx.pricelistImportRow.findMany({ where: { batchId } });
    // Major B, Phase B form: the Phase B review bound the ROWS as
    // well as its decisions — re-verify the fingerprint (recorded
    // at the Phase B review) before any write.
    if (rowsDigest(rows) !== phaseBReview.rowsDigest) {
      throw new PricelistRuleError(
        "This list changed after its Phase B review — a staged row's price, product match or dates no longer match what the reviewer saw, so no options were applied. The staged rows must match the reviewed copy before Phase B can apply.",
        "batchId",
      );
    }
    if (phaseBReview.foldedCodeKeys != null) {
      const currentSnapshot = Array.isArray(batch.foldedCodeKeys) ? [...(batch.foldedCodeKeys as string[])].sort() : null;
      if (JSON.stringify(currentSnapshot) !== JSON.stringify(phaseBReview.foldedCodeKeys)) {
        throw new PricelistRuleError(
          "This list's product identities changed after its Phase B review — the folded-code set it was classified under no longer stands, so no options were applied. Re-review the list's options before applying.",
          "batchId",
        );
      }
    }
    if (await foldedSnapshotDivergenceMatters(tx, batch)) {
      throw new PricelistRuleError(
        "This list's products changed since it was reviewed — a product code that had one model now has more than one, and this list carries a row with no model that was matched on the old state, so the match can no longer be trusted and no options were applied. Re-classify the batch so the row is judged against the products as they now stand, then review it again.",
        "batchId",
      );
    }
    const orderedRows = [...rows].sort(
      (a, b) => (a.rowNumber ?? Number.MAX_SAFE_INTEGER) - (b.rowNumber ?? Number.MAX_SAFE_INTEGER) || a.createdAt.getTime() - b.createdAt.getTime(),
    );
    const decisionByRow = validateDecisions(orderedRows, decisions, "B");

    const allItems = await tx.item.findMany();
    const reviewedPairs = await loadReviewedDuplicatePairs(tx);
    const { identityOfRow, foldedCodes, itemIdentityById, brandSkuKeys, effectiveConfigurationOf } =
      await composeApplyIdentities(tx, batch, allItems);

    // The option universe: option-flagged Items by final identity —
    // the ONLY targets a Phase B row may resolve to (§8 fence).
    // ACTIVE Items only (slice P2-X, §8.1): an option Item the
    // rollback-completion act inactivated is not a refresh target —
    // a later list's option row creates a fresh option product
    // instead of silently reviving the dispositioned one, exactly
    // as Phase A's G-2 index treats an inactive twin as no match.
    const optionItemsByFinalKey = new Map<string, Item[]>();
    for (const item of allItems) {
      if (!item.isOption) continue;
      if (!item.active) continue;
      const c = itemIdentityById.get(item.id);
      if (!c) continue;
      const key = finalKeyOf(c, foldedCodes);
      const list = optionItemsByFinalKey.get(key) ?? [];
      list.push(item);
      optionItemsByFinalKey.set(key, list);
    }
    const resolveOptionItemByIdentity = (row: PricelistImportRow): Item | null => {
      const key = finalKeyOf(identityOfRow(row), foldedCodes);
      const hits = (optionItemsByFinalKey.get(key) ?? []).filter((it) => brandInScope(it.brand, batch.vendorBrand));
      if (hits.length > 1) {
        throw new PricelistRuleError(
          `Row ${row.rowNumber ?? "?"} (${row.name ?? row.distributorPartCode ?? "unnamed"}) matches more than one option product with the same identity — the duplicate option products must be resolved before this list's options can apply.`,
          "decisions",
        );
      }
      return hits[0] ?? null;
    };

    // Classification validity, the Phase B form: the three limbs
    // scoped to this segment (see lineage.ts's SnapshotLimbOptions)
    // — limb (i) accepts the batch's own Phase A at the lineage
    // head, limb (ii) checks only the baseline records the Phase B
    // rows touched (Phase A's own writes to the other baseline
    // records are its committed business), and limb (iii) resolves
    // option targets by composed identity, never by the G-2 name
    // key or the raw MPN.
    const baselineScope = new Set<string>(
      rows
        .filter((r) => r.optionAttach && r.matchedCostRecordId && TOUCHED_ROW_CLASSES.has(r.classification))
        .map((r) => r.matchedCostRecordId!),
    );
    const limbs = await verifyApplyLimbs(tx, batch, decisions.rows, {
      allowSelfAsPredecessor: true,
      baselineScope,
      optionTargetResolver: (row) => resolveOptionItemByIdentity(row)?.id ?? null,
    });
    if (!limbs.ok) throw new ClassificationStaleError(limbs);

    const effects: JournalEffect[] = [];
    const createdOptionItemIds: string[] = [];
    let recordsCreated = 0;
    let recordsSuperseded = 0;
    let recordsRetired = 0;
    let itemsCreated = 0;

    const currentLineageRecord = async (itemId: string) =>
      tx.itemCostRecord.findFirst({
        where: { itemId, status: "ACTIVE", batch: { supplierCode: batch.supplierCode, vendorBrand: batch.vendorBrand } },
        orderBy: { createdAt: "desc" },
      });

    /** A staged target of a Phase B row must be an option product:
     * anything else means the staged classification crossed the §8
     * fence (only possible on pre-P2-O state) — refuse, never write
     * an option's cost onto a standalone product. */
    const assertOptionItem = async (itemId: string | null | undefined, row: PricelistImportRow): Promise<Item> => {
      const item = itemId ? await tx.item.findUnique({ where: { id: itemId } }) : null;
      if (!item) {
        throw new PricelistRuleError(
          `Row ${row.rowNumber ?? "?"} points at a product that no longer exists — re-stage the list.`,
          "decisions",
        );
      }
      if (!item.isOption) {
        throw new PricelistRuleError(
          `Row ${row.rowNumber ?? "?"} (${row.name ?? row.distributorPartCode ?? "unnamed"}) was classified against a product that is not an option product — its staged classification crossed the option fence. Re-stage the list.`,
          "decisions",
        );
      }
      return item;
    };

    /** Find-or-create by composed identity among option Items: a
     * hit is the refresh path (a later list's option row writing
     * its new record on the standing option product); a miss
     * creates the option Item — flagged, with NO catalogue record
     * (an option is never listed and never published). The G-2
     * name-key pre-create match is deliberately NOT consulted:
     * the fence forbids an option row attaching to a standalone
     * product that merely shares its name key. */
    const findOrCreateOptionItem = async (row: PricelistImportRow, decision: RowDecision): Promise<Item> => {
      const existing = resolveOptionItemByIdentity(row);
      if (existing) return existing;
      const create = decision.createItem;
      if (!create) {
        throw new PricelistRuleError(
          `Row ${row.rowNumber ?? "?"} (${row.name ?? row.distributorPartCode ?? "unnamed"}) needs an option product — the decision must say how to create it.`,
          "decisions",
        );
      }
      const identity = identityOfRow(row);
      const name = create.name
        ? create.name.trim()
        : composeItemName(identity, foldedCodes, row.name, effectiveConfigurationOf(row));
      const kind = create.kind ?? "GOODS";
      const unit = create.unit.trim();
      const sku = composeItemSku(identity, foldedCodes, brandSkuKeys);
      const created = await tx.item.create({
        data: {
          name,
          brand: create.brand ?? batch.vendorBrand,
          kind,
          unit,
          sku,
          details: null,
          // Never Item.defaultUnitPrice — a cost is not a price.
          defaultUnitPrice: null,
          active: true,
          isOption: true,
          // Panel M3: as at Phase A, the Item carries its composed
          // identity — check-price options are record-less by
          // design, so the snapshot is their only durable identity.
          pricelistIdentity: storedItemIdentityOf(identity),
        },
      });
      if (sku) brandSkuKeys.add(normalizeMpn(sku));
      itemIdentityById.set(created.id, identity);
      const key = finalKeyOf(identity, foldedCodes);
      const list = optionItemsByFinalKey.get(key) ?? [];
      list.push(created);
      optionItemsByFinalKey.set(key, list);
      allItems.push(created);
      itemsCreated += 1;
      createdOptionItemIds.push(created.id);
      effects.push({ type: "item-created", itemId: created.id });
      // G-3: flag near-name duplicates on the create audit, as at
      // Phase A (mirrors resolveOrCreateItem's shape).
      const near = await findDuplicateNames(tx, "item", created.name, created.id);
      const flagged = near.filter((m) => !reviewedPairs.has(duplicatePairKey(created.id, m.id)));
      await writeAudit(tx, {
        userId: actor.id,
        entityType: "Item",
        entityId: created.id,
        action: "create",
        after: {
          ...created,
          ...(flagged.length
            ? {
                possibleDuplicateOf: flagged.map((m) => ({ id: m.id, name: m.name })),
                possibleDuplicateSource: { ingestionBatchId: batchId },
              }
            : {}),
        },
      });
      return created;
    };

    const resolveTargetItem = async (row: PricelistImportRow, decision: RowDecision): Promise<Item> => {
      switch (row.classification) {
        case "MATCHED_CHANGED":
        case "DATES_ONLY":
        case "REMOVED":
          return assertOptionItem(row.matchedItemId, row);
        case "SUGGESTED_MATCH":
          return assertOptionItem(decision.attachToItemId, row);
        case "NEAR_MATCH":
          return decision.attachToItemId
            ? assertOptionItem(decision.attachToItemId, row)
            : findOrCreateOptionItem(row, decision);
        case "CANDIDATE":
          return findOrCreateOptionItem(row, decision);
        case "CONFLICT": {
          // Cross-source winner: the staged match. In-batch winner:
          // find-or-create resolves by the row's own composed
          // identity among option Items, exactly as staging would
          // have matched it — never a sibling sharing its code.
          if (row.matchedItemId) return assertOptionItem(row.matchedItemId, row);
          return findOrCreateOptionItem(row, decision);
        }
        default:
          throw new PricelistRuleError(`Row ${row.rowNumber ?? "?"} cannot be applied (class ${row.classification}).`, "decisions");
      }
    };

    let processed = 0;
    for (const row of orderedRows) {
      if (!row.optionAttach) continue;
      const decision = decisionByRow.get(row.id);
      if (!decision || decision.action !== "apply") continue;
      if (row.classification === "MATCHED_UNCHANGED" || row.classification === "REJECTED") {
        processed += 1;
        continue;
      }
      const item = await resolveTargetItem(row, decision);
      if (row.classification === "DATES_ONLY") {
        // H-M7, mirrored: a dates-only row re-dates ITS OWN matched
        // record — never the pair's latest by substitution.
        let current = await currentLineageRecord(item.id);
        if (row.matchedCostRecordId) {
          const matched = await tx.itemCostRecord.findUnique({ where: { id: row.matchedCostRecordId } });
          if (matched && matched.status === "ACTIVE") {
            current = matched;
          } else if (matched) {
            const inBatch = await tx.itemCostRecord.findFirst({ where: { itemId: item.id, batchId } });
            if (inBatch) {
              await writeAudit(tx, {
                userId: actor.id,
                entityType: "PricelistImportRow",
                entityId: row.id,
                action: "update",
                before: { recordId: matched.id, status: matched.status },
                after: { recordId: inBatch.id, note: "matched record superseded inside this apply; dates-only no-op" },
              });
              processed += 1;
              continue;
            }
            throw new PricelistRuleError(
              "A dates-only row's cost record is no longer the active one — the list changed since staging. Re-stage before applying.",
              "batchId",
            );
          }
        }
        if (!current) {
          throw new PricelistRuleError(
            "A dates-only row's cost record is no longer the active one — the list changed since staging. Re-stage before applying.",
            "batchId",
          );
        }
        effects.push({
          type: "record-dates",
          recordId: current.id,
          itemId: item.id,
          priorQuoteDate: current.quoteDate?.toISOString() ?? null,
          priorValidUntil: current.validUntil?.toISOString() ?? null,
        });
        await tx.itemCostRecord.update({
          where: { id: current.id },
          data: { quoteDate: row.quoteDate, validUntil: row.validUntil },
        });
      } else if (row.classification === "REMOVED") {
        // H-M7, mirrored: a REMOVED row retires ITS OWN matched
        // record; a record already superseded inside this same
        // apply means the removal has in effect already happened.
        if (row.matchedCostRecordId) {
          const matched = await tx.itemCostRecord.findUnique({ where: { id: row.matchedCostRecordId } });
          if (matched && matched.status === "ACTIVE") {
            await tx.itemCostRecord.update({ where: { id: matched.id }, data: { status: "RETIRED" } });
            effects.push({ type: "record-retired", recordId: matched.id, itemId: item.id, priorStatus: "ACTIVE" });
            recordsRetired += 1;
          }
        } else {
          const current = await currentLineageRecord(item.id);
          if (current) {
            await tx.itemCostRecord.update({ where: { id: current.id }, data: { status: "RETIRED" } });
            effects.push({ type: "record-retired", recordId: current.id, itemId: item.id, priorStatus: "ACTIVE" });
            recordsRetired += 1;
          }
        }
      } else {
        // Record-writing classes: MATCHED_CHANGED, SUGGESTED_MATCH,
        // NEAR_MATCH, CANDIDATE, CONFLICT — the Phase A shape minus
        // the catalogue phase (an option has no catalogue record to
        // attach, flag or demote) and minus firm (Phase B decisions
        // cannot carry it; validateDecisions refuses it).
        const current = await currentLineageRecord(item.id);
        if (current) {
          await tx.itemCostRecord.update({ where: { id: current.id }, data: { status: "SUPERSEDED" } });
          effects.push({ type: "record-superseded", recordId: current.id, itemId: item.id, priorStatus: "ACTIVE" });
          recordsSuperseded += 1;
        }
        if (row.dp !== null) {
          const created = await tx.itemCostRecord.create({
            data: {
              itemId: item.id,
              batchId,
              supplierCode: batch.supplierCode,
              distributorPartCode: row.distributorPartCode,
              normalizedMpn: row.normalizedMpn ?? "",
              // §4.2: the full composed identity stays on the record.
              model: row.model,
              configuration: effectiveConfigurationOf(row),
              rowClass: row.rowClass,
              dp: row.dp,
              vatIncluded: row.vatIncluded,
              vatUnsure: row.vatUnsure,
              stockRemark: row.stockRemark,
              orderBasis: row.orderBasis,
              leadTimeDays: row.leadTimeDays,
              quoteDate: row.quoteDate,
              validUntil: row.validUntil,
              status: "ACTIVE",
              createdById: actor.id,
            },
          });
          effects.push({ type: "record-created", recordId: created.id, itemId: item.id });
          recordsCreated += 1;
        }
        // An unpriced (check-price) option row creates its Item and
        // its links with no record — no priced record until priced
        // (§9.7's check-price reading).
      }
      processed += 1;
      if (opts.failAfterEffects !== undefined && processed >= opts.failAfterEffects) {
        throw new Error(`Fault injected after ${processed} row effect(s) (AT-A1 test seam).`);
      }
    }

    // Links (§8 step 5): created ONLY by the apply that CREATES the
    // option Item, so every link of an option lives in its creating
    // batch's Phase B segment (§8.1). Derivation reads the pair's
    // STAGED rows: every occurrence of the option's identity — in
    // whatever batch of the pair, applied or merely staged —
    // contributes its own sheet's unit rows, so one option product
    // carried on five sheets links to all five sheets' units from
    // the one creating apply, and a link points forward across
    // batches because Phase B runs after every Phase A. Only
    // APPLIED batches take part in the derivation: a batch whose
    // Phase A has not applied has no unit Items to link to (its
    // units do not exist yet), and a rolled-back batch's units are
    // retired — links derive from the units that actually stand.
    // (A unit applied after this Phase B simply never gains links
    // from an option created earlier — the §8 corollary.) A unit
    // whose Item cannot be resolved (its identity is ambiguous) is
    // named in the report as unresolved — never guessed
    // (§11 MAKE-SURE).
    const unresolvedLinks: UnresolvedLink[] = [];
    let linksCreated = 0;
    if (createdOptionItemIds.length) {
      const pairRows = await tx.pricelistImportRow.findMany({
        where: {
          batch: {
            supplierCode: batch.supplierCode,
            vendorBrand: batch.vendorBrand,
            status: "APPLIED",
          },
        },
        orderBy: [{ rowNumber: "asc" }, { createdAt: "asc" }],
      });
      const occurrencesByKey = new Map<string, PricelistImportRow[]>();
      const rowsByBatch = new Map<string, PricelistImportRow[]>();
      for (const r of pairRows) {
        const ofBatch = rowsByBatch.get(r.batchId) ?? [];
        ofBatch.push(r);
        rowsByBatch.set(r.batchId, ofBatch);
        if (!r.optionAttach) continue;
        const key = finalKeyOf(identityOfRow(r), foldedCodes);
        const list = occurrencesByKey.get(key) ?? [];
        list.push(r);
        occurrencesByKey.set(key, list);
      }
      const unitItemsByFinalKey = new Map<string, Item[]>();
      for (const item of allItems) {
        if (item.isOption) continue;
        const c = itemIdentityById.get(item.id);
        if (!c) continue;
        const key = finalKeyOf(c, foldedCodes);
        const list = unitItemsByFinalKey.get(key) ?? [];
        list.push(item);
        unitItemsByFinalKey.set(key, list);
      }
      const itemById = new Map(allItems.map((it) => [it.id, it]));
      const existingLinks = await tx.itemOptionLink.findMany({
        where: { optionItemId: { in: createdOptionItemIds }, voidedAt: null },
        select: { optionItemId: true, unitItemId: true },
      });
      const linkedPairs = new Set(existingLinks.map((l) => `${l.optionItemId}|${l.unitItemId}`));
      for (const optionItemId of createdOptionItemIds) {
        const key = finalKeyOf(itemIdentityById.get(optionItemId)!, foldedCodes);
        const occurrences = occurrencesByKey.get(key) ?? [];
        const seenUnits = new Set<string>();
        for (const occurrence of occurrences) {
          const sheetRows = rowsByBatch.get(occurrence.batchId) ?? [];
          const unitRows = sheetRows.filter(
            (r) =>
              r.rowClass === "unit" &&
              ((r.rowNumber !== null && r.classification !== "REJECTED") ||
                (r.rowNumber === null && r.classification === "REMOVED")),
          );
          for (const unitRow of unitRows) {
            let unitItem: Item | null = null;
            const hits = (unitItemsByFinalKey.get(finalKeyOf(identityOfRow(unitRow), foldedCodes)) ?? []).filter((it) =>
              brandInScope(it.brand, batch.vendorBrand),
            );
            if (hits.length === 1) {
              unitItem = hits[0]!;
            } else if (hits.length === 0 && unitRow.matchedItemId) {
              // The row's staged match names the unit directly —
              // the route for a unit whose record has since
              // retired (a REMOVED unit row) or which never carried
              // a record of this pair.
              const named = itemById.get(unitRow.matchedItemId) ?? null;
              if (named && !named.isOption) unitItem = named;
            }
            if (!unitItem) {
              unresolvedLinks.push({
                optionItemId,
                unitRowId: unitRow.id,
                unitName: unitRow.name,
                unitCode: unitRow.distributorPartCode,
              });
              continue;
            }
            if (seenUnits.has(unitItem.id)) continue;
            seenUnits.add(unitItem.id);
            const pairKey = `${optionItemId}|${unitItem.id}`;
            if (linkedPairs.has(pairKey)) continue;
            const link = await tx.itemOptionLink.create({
              data: {
                optionItemId,
                unitItemId: unitItem.id,
                batchId,
                note: occurrence.section,
                createdById: actor.id,
              },
            });
            linkedPairs.add(pairKey);
            effects.push({ type: "option-link-created", linkId: link.id, optionItemId, unitItemId: unitItem.id });
            linksCreated += 1;
          }
        }
      }
    }

    const appliedAt = new Date();
    const nextJournal: ApplyJournal = {
      ...journal,
      phaseB: {
        ...(journal.phaseB ?? {}),
        apply: {
          appliedById: actor.id,
          appliedAt: appliedAt.toISOString(),
          effects,
          linksCreated,
          unresolvedLinks,
        },
      },
    };
    await tx.pricelistImportBatch.update({
      where: { id: batchId },
      // A successful Phase B apply is the batch's last word: if an
      // earlier Phase B attempt's stale catch (or a neighbour's
      // apply) marked the batch classification-stale, the mark has
      // done its work once this apply's limbs have verified the
      // state — clear it, so a fully-applied batch does not report
      // stale forever (panel scenario 7).
      data: { applyJournal: nextJournal as Prisma.InputJsonValue, classificationStale: false },
    });
    await writeAudit(tx, {
      userId: actor.id,
      entityType: "PricelistImportBatch",
      entityId: batchId,
      action: "update",
      before: { status: "APPLIED" },
      after: {
        status: "APPLIED",
        phaseB: "APPLIED",
        recordsCreated,
        recordsSuperseded,
        recordsRetired,
        itemsCreated,
        linksCreated,
        unresolvedLinks: unresolvedLinks.length,
      },
    });
    // The stale-marking pass, as at Phase A: this apply changed the
    // pair's state (option records written), so the pair's other
    // pending batches are re-evaluated against the limbs.
    await refreshStaleMarkings(tx, batch.supplierCode, batch.vendorBrand, batchId);
    return {
      batchId,
      status: "PHASE_B_APPLIED",
      recordsCreated,
      recordsSuperseded,
      recordsRetired,
      itemsCreated,
      linksCreated,
      unresolvedLinks,
    };
  }

  /** Roll back an APPLIED batch (§3.1.1(b)): reverse the journal's
   * effects in reverse order, in one transaction. Data-preserving —
   * records change status, Items stay, notes stand. */
  async rollbackBatch(batchId: string, actor: PricelistActor): Promise<RollbackReport> {
    requireAdmin(actor);
    return db.$transaction(
      async (tx) => {
        // The pair lock, adopted like apply's (amendment §5 item 5):
        // the pair is learned from an unlocked read, then every act
        // on the pair's batches serialises on the same rows.
        const probe = await tx.pricelistImportBatch.findUnique({
          where: { id: batchId },
          select: { supplierCode: true, vendorBrand: true },
        });
        if (!probe) throw new PricelistRuleError("That import batch does not exist.", "batchId");
        await lockPairBatchRows(tx, probe.supplierCode, probe.vendorBrand);
        const batch = await tx.pricelistImportBatch.findUniqueOrThrow({ where: { id: batchId } });
        if (batch.status !== "APPLIED") {
          throw new PricelistRuleError("Only an applied list can be rolled back.", "batchId");
        }
        const journal = (batch.applyJournal as ApplyJournal | null) ?? {};
        if (!journal.apply) {
          throw new PricelistRuleError("This list has no apply record to reverse.", "batchId");
        }
        // Rollback while the batch's lineage stands retired is
        // refused: the retirement retired the lineage's records, and
        // a rollback would restore them around the tombstone.
        // Un-retire first; the pre-retirement stack then stands as
        // it was.
        const ownLineage = findLineage(
          await listPairLineages(tx, batch.supplierCode, batch.vendorBrand),
          batch.lineageLabel,
        );
        if (ownLineage?.retiredAt) {
          throw new PricelistRuleError(
            "This list's lineage is retired — roll it back only after un-retiring the lineage.",
            "batchId",
          );
        }
        // LIFO, re-pinned to the batch's LINEAGE (amendment pin 4):
        // a later batch OF THE SAME LINEAGE (the one ordering) must
        // be rolled back first. Another lineage's applied batches
        // never block this rollback.
        const lineageKey = normalizeLineageLabel(batch.lineageLabel);
        const appliedOfPair = await tx.pricelistImportBatch.findMany({
          where: { supplierCode: batch.supplierCode, vendorBrand: batch.vendorBrand, status: "APPLIED", id: { not: batchId } },
        });
        const newer = appliedOfPair.find(
          (other) =>
            normalizeLineageLabel(other.lineageLabel) === lineageKey && compareBatchRecency(other, batch) < 0,
        );
        if (newer) {
          throw new PricelistRuleError(
            "A newer list in this lineage is still applied — roll that one back first.",
            "batchId",
          );
        }

        const today = new Date();
        // §8.1 (slice P2-O): the batch's Phase B segment reverses
        // BEFORE its Phase A segment. The combined effect stream
        // is chronological (Phase A effects, then Phase B effects)
        // and the reversal below walks it in reverse, so the Phase
        // B effects unwind first. Links belong to the option's own
        // batch journal — this combined stream is the only place
        // they reverse, so rolling back a UNIT batch (whose journal
        // holds no link effects) never touches a link, and rolling
        // back every batch voids every link the pass created.
        const effects: JournalEffect[] = [...journal.apply.effects, ...(journal.phaseB?.apply?.effects ?? [])];
        // The journal-restore fence. Reversing this batch
        // re-activates the records it superseded or retired and
        // restores the dates it re-dated; under the pair-wide
        // supersede, a LATER batch of another lineage may since
        // have installed the Item's standing record (or re-dated
        // the same record again). Restoring over that state would
        // put two ACTIVE records on one Item — the invariant every
        // read in this pipeline assumes (freshness, the supersede
        // path, the limbs) — or silently undo the later batch's
        // live re-date while it stands applied. Refuse and name the
        // standing state: the operator unwinds the later batch
        // first, exactly as the shared-Item composition unwinds
        // (§4's reconciliation). Pin 4's LIFO stays per lineage;
        // this fence is per record state, the same shape as the
        // rollback-while-retired refusal above.
        //
        // Two exclusions, both because the reversal itself undoes
        // them: records this same rollback retires (its own created
        // records) never count as the standing record; and effects
        // over the batch's OWN created records never trigger the
        // fence — the pinned intra-batch compositions (create then
        // supersede, create then REMOVED-retire) journal exactly
        // those effects, and their restore is self-cancelling: the
        // reversed effect order restores the record, then the
        // record-created reversal retires it, so the committed
        // result can never hold it ACTIVE alongside anything.
        const ownCreatedIds = new Set(
          effects.filter((e) => e.type === "record-created").map((e) => e.recordId),
        );
        for (const effect of effects) {
          if (
            (effect.type === "record-superseded" || effect.type === "record-retired") &&
            effect.priorStatus === "ACTIVE" &&
            !ownCreatedIds.has(effect.recordId)
          ) {
            const standing = await tx.itemCostRecord.findFirst({
              where: {
                itemId: effect.itemId,
                status: "ACTIVE",
                id: { notIn: [effect.recordId, ...ownCreatedIds] },
                batch: { supplierCode: batch.supplierCode, vendorBrand: batch.vendorBrand },
              },
              select: { id: true, batchId: true },
            });
            if (standing) {
              throw new PricelistRuleError(
                "A newer list's price for one of this list's products is still in force — roll that list back before this one, so the record this rollback restores is the only live one for its product.",
                "batchId",
              );
            }
          }
          if (effect.type === "record-dates") {
            const record = await tx.itemCostRecord.findUnique({
              where: { id: effect.recordId },
              select: { status: true, quoteDate: true, validUntil: true },
            });
            if (record?.status === "ACTIVE") {
              // The DATES_ONLY row's dates are the values this
              // apply set; any other current value on the live
              // record is a later act's re-date. (One blind spot,
              // benign: a DATES_ONLY row that re-dated a record
              // this same batch created intra-batch carries the
              // PREDECESSOR record in matchedCostRecordId, so the
              // lookup finds no row and this arm passes — that
              // rollback retires the created record in the same
              // reversal, so its dates never govern again.)
              const row = await tx.pricelistImportRow.findFirst({
                where: { batchId, matchedCostRecordId: effect.recordId, classification: "DATES_ONLY" },
                orderBy: { rowNumber: "desc" },
                select: { quoteDate: true, validUntil: true },
              });
              if (
                row &&
                (dayMs(record.quoteDate) !== dayMs(row.quoteDate) || dayMs(record.validUntil) !== dayMs(row.validUntil))
              ) {
                throw new PricelistRuleError(
                  "One of this list's products was re-dated by a newer list that is still in force — roll that list back before this one, so the restored dates are the live ones.",
                  "batchId",
                );
              }
            }
          }
        }
        // The public prices as they stand BEFORE the reversal — the
        // review queue's "price that was set aside" for rollback-
        // flagged Items (B5 affectedDetail).
        const priceBeforeRollback = new Map<string, string | null>();
        for (const e of effects) {
          if (!("itemId" in e) || priceBeforeRollback.has(e.itemId)) continue;
          const rec = await tx.storeCatalogueItem.findUnique({
            where: { itemId: e.itemId },
            select: { sellingPrice: true },
          });
          priceBeforeRollback.set(e.itemId, rec?.sellingPrice?.toFixed(2) ?? null);
        }
        const itemIds = [...new Set(effects.map((e) => ("itemId" in e ? e.itemId : null)).filter((v): v is string => !!v))];
        const snapshots = new Map<string, ItemSnapshot>();
        for (const itemId of itemIds) snapshots.set(itemId, await snapshotItem(tx, itemId, today));

        const warnings: string[] = [];
        // Items whose attach reversal found a person's later edit.
        // Their warnings are worded AFTER the affected computation
        // below: if the rollback also demotes the Item, the person's
        // price was set aside by that demotion — the warning must not
        // claim it was left live (hunt P3b).
        const preservedEditItemIds = new Set<string>();
        for (const effect of [...effects].reverse()) {
          switch (effect.type) {
            case "attach": {
              const record = await tx.storeCatalogueItem.findUnique({ where: { id: effect.recordId } });
              if (!record) {
                warnings.push("A catalogue record an attach wrote to no longer exists — nothing to reverse there.");
                break;
              }
              const now = tripleOf(record);
              const untouched =
                now.sellingPrice === effect.after.sellingPrice &&
                now.priceState === effect.after.priceState &&
                now.specSource === effect.after.specSource;
              if (!untouched) {
                // A person's later edit is never stomped: leave the
                // price as they set it, and let the affected
                // computation below flag the Item for review (and
                // demote it if published — see the wording pass after
                // that computation).
                preservedEditItemIds.add(effect.itemId);
                break;
              }
              await lockCatalogueEntry(tx, record.id);
              const updated = await tx.storeCatalogueItem.update({
                where: { id: record.id },
                data: {
                  sellingPrice: effect.before.sellingPrice === null ? null : new Prisma.Decimal(effect.before.sellingPrice),
                  priceState: effect.before.priceState as StorePriceState,
                  specSource: effect.before.specSource,
                  // B5: the restored price carries its own horizon
                  // back with it, when the journal recorded one.
                  ...(effect.beforePvu !== undefined
                    ? { priceValidUntil: effect.beforePvu ? new Date(effect.beforePvu) : null }
                    : {}),
                },
              });
              await writeAudit(tx, {
                userId: actor.id,
                entityType: "StoreCatalogueItem",
                entityId: record.id,
                action: "update",
                before: tripleOf(record),
                after: tripleOf(updated),
              });
              break;
            }
            case "record-dates":
              await tx.itemCostRecord.update({
                where: { id: effect.recordId },
                data: {
                  quoteDate: effect.priorQuoteDate ? new Date(effect.priorQuoteDate) : null,
                  validUntil: effect.priorValidUntil ? new Date(effect.priorValidUntil) : null,
                },
              });
              break;
            case "record-created":
              await tx.itemCostRecord.update({ where: { id: effect.recordId }, data: { status: "RETIRED" } });
              break;
            case "record-superseded":
            case "record-retired": {
              let status = effect.priorStatus as "ACTIVE" | "SUPERSEDED" | "RETIRED";
              if (status === "ACTIVE") {
                // Order-independence guard (panel M1): restoring
                // this record to ACTIVE is right only while the
                // batch that wrote it still stands applied. If
                // that batch was itself rolled back first — a
                // cross-batch interleave the prescribed reverse
                // unwind order avoids, reachable through a person's
                // cross-lineage attach — restoring ACTIVE would
                // resurrect a dead batch's record: the Item would
                // carry a live price from a list that no longer
                // stands. The record retires instead.
                const prior = await tx.itemCostRecord.findUnique({
                  where: { id: effect.recordId },
                  select: { batchId: true },
                });
                if (prior) {
                  const owner = await tx.pricelistImportBatch.findUnique({
                    where: { id: prior.batchId },
                    select: { status: true },
                  });
                  if (owner && owner.status !== "APPLIED") status = "RETIRED";
                }
              }
              await tx.itemCostRecord.update({
                where: { id: effect.recordId },
                data: { status },
              });
              break;
            }
            case "option-link-created": {
              // §8.1: the link is VOIDED — marked void with this
              // rollback as its audit reference — never deleted, so
              // the record of what was linked survives the unwind.
              const link = await tx.itemOptionLink.findUnique({ where: { id: effect.linkId } });
              if (!link) {
                warnings.push("An option link this list created no longer exists — nothing to void there.");
                break;
              }
              if (!link.voidedAt) {
                const voidedAt = new Date();
                const updated = await tx.itemOptionLink.update({
                  where: { id: link.id },
                  data: { voidedAt, voidedById: actor.id },
                });
                await writeAudit(tx, {
                  userId: actor.id,
                  entityType: "ItemOptionLink",
                  entityId: link.id,
                  action: "update",
                  before: { voidedAt: null },
                  after: {
                    voidedAt: updated.voidedAt?.toISOString() ?? null,
                    voidedById: actor.id,
                    rollbackOfBatchId: batchId,
                  },
                });
              }
              break;
            }
            case "item-created":
            case "note":
              // Person-created Items are NOT deleted (§3.1.1(b)); they
              // lose the batch's record above and re-classify. Notes
              // stand — they are audit history.
              break;
          }
        }

        // The rollback's own affected computation (§3.1.1(b)): flag
        // every Item whose governing set changed; published ones
        // demote, in this same transaction.
        const affectedItemIds: string[] = [];
        const demotedItemIds = new Set<string>();
        const affectedDetail: AffectedDetailEntry[] = [];
        const stampIds: string[] = [];
        for (const itemId of itemIds) {
          const after = await snapshotItem(tx, itemId, today);
          if (!snapshotsDiffer(snapshots.get(itemId)!, after)) continue;
          affectedItemIds.push(itemId);
          const item = await tx.item.findUnique({ where: { id: itemId } });
          if (!item || !item.active) continue;
          const record = await tx.storeCatalogueItem.findUnique({ where: { itemId } });
          if (!record) continue;
          await lockCatalogueEntry(tx, record.id);
          await setReviewFlag(tx, record.id, batchId);
          let rollbackDemoted = false;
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
              before: tripleOf(record),
              after: tripleOf(updated),
            });
            demotedItemIds.add(itemId);
            rollbackDemoted = true;
          }
          affectedDetail.push({
            itemId,
            beforeGoverningDp: snapshots.get(itemId)!.governingDp,
            afterGoverningDp: after.governingDp,
            beforeFormulaPrice: snapshots.get(itemId)!.formulaPrice,
            afterFormulaPrice: after.formulaPrice,
            beforePrice: priceBeforeRollback.get(itemId) ?? null,
            afterPrice: rollbackDemoted ? null : (record.sellingPrice?.toFixed(2) ?? null),
          });
          stampIds.push(record.id);
        }
        for (const id of stampIds) await stampCatalogueChange(tx, id);

        // Word the preserved-edit warnings now that the demotion
        // outcome is known (hunt P3b): a demoted Item's hand-set price
        // was set aside for review — it is NOT still live; an
        // undemoted one was genuinely left as the person set it.
        for (const itemId of preservedEditItemIds) {
          warnings.push(
            demotedItemIds.has(itemId)
              ? "One product's website price was changed by a person after this list applied, and that product is published — the rollback set their price aside for review rather than restoring over it, so the product shows as on quotation until the price is reviewed."
              : "One product's website price was changed by a person after this list applied — rollback left it as they set it.",
          );
        }

        const rolledBackAt = new Date();
        const nextJournal: ApplyJournal = {
          ...journal,
          rollback: {
            rolledBackById: actor.id,
            rolledBackAt: rolledBackAt.toISOString(),
            affectedItemIds,
            warnings,
            affectedDetail,
          },
        };
        await tx.pricelistImportBatch.update({
          where: { id: batchId },
          data: {
            status: "ROLLED_BACK",
            rolledBackById: actor.id,
            rolledBackAt,
            applyJournal: nextJournal as Prisma.InputJsonValue,
          },
        });
        await writeAudit(tx, {
          userId: actor.id,
          entityType: "PricelistImportBatch",
          entityId: batchId,
          action: "update",
          before: { status: "APPLIED" },
          after: { status: "ROLLED_BACK", affectedItems: affectedItemIds.length },
        });
        // The stale-marking pass, as at apply: the rollback changed
        // the pair's state (records restored), so the pair's other
        // pending batches are re-evaluated. The limb-(ii) check is a
        // STATE check — a batch whose baseline this rollback restored
        // exactly is NOT marked.
        await refreshStaleMarkings(tx, batch.supplierCode, batch.vendorBrand, batchId);
        return { batchId, status: "ROLLED_BACK" as const, affectedItemIds, warnings };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 120_000, maxWait: 10_000 },
    );
  }
}

export const pricelistApply = new PricelistApplyService();
