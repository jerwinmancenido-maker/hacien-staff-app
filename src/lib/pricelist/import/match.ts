/**
 * Pricelist staging match + diff classification — plan §3.1.1(a),
 * §3.1 diff classes, §2 cross-source rule; build item B2.
 *
 * The fences, exactly as settled:
 * - PRIMARY match is the exact normalised MPN against Item.sku,
 *   brand-scoped (§3.1.1(a)(1)). It runs against ALL Items — including
 *   quote-born auto-draft Items (§3.1.1(a)(4), AT-I5) — because a cost
 *   record is private data; what may attach to the public catalogue
 *   record is G-2's business at apply time (B3), not staging's.
 * - The G-1 name key is a SUGGESTION a person confirms, never an
 *   automatic match (§3.1.1(a)(2)), over ACTIVE Items only (typed-
 *   product plan §11 G-2: an inactive twin is treated as no match).
 * - Near-matches (MPN stem, or the shared findDuplicateNames test,
 *   §3.1.1(a)(3) + G-3) are listed, never attached.
 * - Nothing here creates or writes anything: classification is a
 *   report over inputs (AT-I4's no-auto-create fence).
 *
 * Identity composition (full-scope plan §4.1/§4.1.1, slice P2):
 * matching and in-batch conflict detection key on the composed
 * PROVISIONAL identity (codeKey + configKey, identity.ts), not the
 * raw MPN. Two rows sharing a code but differing in configuration
 * or (for unit rows) model are different products and never
 * conflict; two rows sharing the full provisional identity do. An
 * Item's identity is derived from its latest ACTIVE cost record
 * (which carries the full composed identity since P2) or, for
 * record-less Items, from its SKU as before. Where several Items
 * share a row's provisional identity, a UNIT row disambiguates by
 * model — a folded sibling is never silently matched; the
 * candidates are listed as near-matches for a person instead. A
 * compatibility row's model is context (§4.1.1) and never
 * disambiguates. The FINAL identity (with modelKey scoping) is a
 * classification-pass computation (identity.ts) — staging consumes
 * provisional keys only, per §4.1's order of operations.
 *
 * The §8 matching fence (full-scope plan §8 step 5, slice P2-O):
 * an OPTION row (a compatibility row on a sheet whose profile
 * declares its compatibility rows are unit options — server-block
 * only) and a standalone row live on opposite sides of the fence.
 * An option-flagged Item is an INELIGIBLE attach target for
 * standalone rows: it never enters their identity index, their
 * name suggestions or their near-matches, so a later list's
 * standalone row with an option's code creates its own listing.
 * Symmetrically, a standalone Item is invisible to option rows.
 * Option rows keep matching option Items through the composed
 * identity exactly as standalone rows match theirs. The fence is
 * per-row and per-record side, carried on the row's stored
 * `optionAttach` fact and the Item's `isOption` flag — in-batch
 * conflict keys and REMOVED presence are side-scoped too, so the
 * two sides of one code never collide and never cover for each
 * other.
 */
import { Prisma, type PricelistRowClass } from "@prisma/client";
import { findNearNameMatches } from "../../duplicates";
import { normalizeCatalogText } from "../../quotes/catalog-resolution";
import {
  composeItemName,
  computeFoldedCodes,
  foldScopeKeyOf,
  identityComponentsFor,
  identityComponentsForRecord,
  identityComponentsForStoredItem,
  normalizeModelKey,
  normalizeMpn,
  provisionalKeyOf,
  type IdentityComponents,
} from "./identity";
import type { ParsedRow } from "./parse";
import { getLayoutProfile, type LayoutProfileId, type RowClass } from "./profiles";

export type RowClassification = PricelistRowClass;

/** §3.1.1(a)(1) — defined in identity.ts (the lower-level module)
 * and re-exported here, its historical home. */
export { normalizeMpn } from "./identity";

export interface MatchableItem {
  id: string;
  name: string;
  brand: string | null;
  sku: string | null;
  kind: string;
  unit: string;
  active: boolean;
  createdAt: Date;
  /** The §8 fence side of this Item (slice P2-O): an option-flagged
   * Item is matchable by option rows only, never by standalone
   * rows — and a non-option Item is matchable by standalone rows
   * only. */
  isOption: boolean;
  /** The composed identity snapshot the Item was created with
   * (slice P2-O, panel M3): a record-less Item's identity, used
   * before the SKU fallback. Null/absent for Items not created by
   * a pricelist apply. */
  pricelistIdentity?: unknown;
}

/** An ACTIVE cost record from an already-applied batch, with its Item's
 * brand/name riding along for brand-scoped comparisons. */
export interface ExistingRecord {
  id: string;
  itemId: string;
  itemName: string;
  itemBrand: string | null;
  /** The §8 fence side of the record's Item (slice P2-O): the
   * cross-source conflict check and the REMOVED synthesis read
   * records on their own side of the fence only. */
  itemIsOption: boolean;
  batchId: string;
  supplierCode: string;
  normalizedMpn: string;
  dp: string;
  vatIncluded: boolean;
  vatUnsure: boolean;
  stockRemark: string | null;
  orderBasis: boolean;
  leadTimeDays: number | null;
  quoteDate: Date | null;
  validUntil: Date | null;
  /** Identity composition (P2): the creating row's model and
   * EFFECTIVE configuration text (the field, or the configurator
   * section that supplied it), its row class, the distributor part
   * code as recorded, and when the record was written (the Item's
   * identity derives from its LATEST active record). Null on
   * records written before P2. */
  model: string | null;
  configuration: string | null;
  rowClass: RowClass | null;
  distributorPartCode: string | null;
  createdAt: Date;
}

export interface Suggestion {
  itemId: string;
  name: string;
  brand: string | null;
  kind: string;
  unit: string;
}

export interface NearMatch {
  itemId: string;
  name: string;
  reason: string;
}

export type ConflictInfo =
  | { kind: "in-batch"; firstRowNumber: number }
  | { kind: "cross-source"; supplierCode: string; batchId: string; dp: string };

export interface ClassifiedRow {
  rowNumber: number | null;
  section: string | null;
  name: string | null;
  /** Parser v2 §3.1 capture fields, carried through classification
   * untouched — identity composition (§4) reads them at P2. */
  model: string | null;
  configuration: string | null;
  distributorPartCode: string | null;
  normalizedMpn: string | null;
  dp: ParsedRow["dp"];
  dpRaw: string | null;
  srp: ParsedRow["srp"];
  checkPrice: boolean;
  vatIncluded: boolean;
  vatUnsure: boolean;
  stockRemark: string | null;
  orderBasis: boolean;
  leadTimeDays: number | null;
  quoteDate: Date | null;
  validUntil: Date | null;
  rejected: string | null;
  flags: string[];
  unpriced: boolean;
  classification: RowClassification;
  changeKinds: string[];
  /** Identity composition (P2): the row's class under its sheet's
   * layout profile, its derived configuration key, and its
   * provisional identity key (identity.ts) — persisted on the
   * staged row so apply and the classification pass compose from
   * stored components, never re-derived guesses. */
  rowClass: RowClass;
  configKey: string;
  identityKey: string;
  /** The §8 fence side of this row (slice P2-O): true when the row
   * is an option row — decided in the batch's Phase B decision set
   * and landed by the Phase B apply. Persisted on the staged row
   * beside rowClass/configKey. A synthesized REMOVED row carries
   * the side of the record it removes. */
  optionAttach: boolean;
  matchedItemId: string | null;
  /** The matched Item's active state at staging time (null when no
   * Item matched). §3.1.1(a)(4) matching runs against ALL Items, so an
   * inactive match is legitimate — but it must be VISIBLE as inactive,
   * not read as a live match (hunt Minor 4). */
  matchedItemActive: boolean | null;
  matchedCostRecordId: string | null;
  suggestions: Suggestion[];
  nearMatches: NearMatch[];
  conflict: ConflictInfo | null;
}

function brandInScope(itemBrand: string | null, batchBrand: string): boolean {
  if (!itemBrand || !batchBrand) return true;
  return normalizeCatalogText(itemBrand) === normalizeCatalogText(batchBrand);
}

function dayMs(d: Date | null): number | null {
  return d === null ? null : Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/** The fields of a row the record diff reads. */
export interface DiffableRow {
  dp: Prisma.Decimal | null;
  stockRemark: string | null;
  orderBasis: boolean;
  leadTimeDays: number | null;
  vatIncluded: boolean;
  vatUnsure: boolean;
  quoteDate: Date | null;
  validUntil: Date | null;
}

export interface DiffOutcome {
  classification: "MATCHED_CHANGED" | "DATES_ONLY" | "MATCHED_UNCHANGED";
  changeKinds: string[];
}

/** Diff one row against the previous record it matched: price /
 * stock / flags / dates change kinds, with the strict forward-dates
 * rule (fix round, PR #570 Major 1 — a date that DISAPPEARS is a
 * full change, never dates-only: a dateless record is Unpriced under
 * §5.1 rule 1). The one home of this logic: classifyRows uses it for
 * the primary match, and the lineage re-basing (hash-guard amendment
 * §4) uses it when a stranded row is re-based onto the pair's current
 * record for its Item. */
export function diffAgainstRecord(row: DiffableRow, prev: ExistingRecord): DiffOutcome {
  const kinds: string[] = [];
  const rowDp = row.dp?.toFixed(2) ?? null;
  if (rowDp !== prev.dp) kinds.push("price");
  if (
    (row.stockRemark ?? null) !== (prev.stockRemark ?? null) ||
    row.orderBasis !== prev.orderBasis ||
    row.leadTimeDays !== prev.leadTimeDays
  ) {
    kinds.push("stock");
  }
  if (row.vatIncluded !== prev.vatIncluded || row.vatUnsure !== prev.vatUnsure) kinds.push("flags");
  const q0 = dayMs(prev.quoteDate);
  const q1 = dayMs(row.quoteDate);
  const v0 = dayMs(prev.validUntil);
  const v1 = dayMs(row.validUntil);
  const datesDiffer = q0 !== q1 || v0 !== v1;
  // "Forward" is strict: BOTH dates present on both sides, neither
  // moving backward, at least one strictly later.
  const datesForward =
    datesDiffer &&
    q0 !== null &&
    q1 !== null &&
    v0 !== null &&
    v1 !== null &&
    q1 >= q0 &&
    v1 >= v0 &&
    (q1 > q0 || v1 > v0);
  if (datesDiffer && !datesForward) kinds.push("dates");
  if (kinds.length) {
    if (datesForward) kinds.push("dates");
    return { classification: "MATCHED_CHANGED", changeKinds: kinds };
  }
  if (datesForward) return { classification: "DATES_ONLY", changeKinds: ["dates"] };
  return { classification: "MATCHED_UNCHANGED", changeKinds: [] };
}

/** Re-base a classified row onto a record it did not diff against at
 * staging (hash-guard amendment §4, limb iii convergence): the row
 * becomes a TOUCHED effect row against that record — matchedItemId /
 * matchedCostRecordId point at it, and a diffable class re-diffs
 * against it. CONFLICT rows keep their class (the conflict stands;
 * only the touch is recorded). The caller decides which rows may
 * re-base (untouched record-writing rows with a determinable target
 * Item) and supplies the record — the pair's current ACTIVE record
 * for that Item. */
export function rebaseRowOntoRecord(row: ClassifiedRow, record: ExistingRecord): ClassifiedRow {
  if (row.classification === "CONFLICT") {
    return { ...row, matchedItemId: record.itemId, matchedCostRecordId: record.id };
  }
  const diff = diffAgainstRecord(row, record);
  return {
    ...row,
    matchedItemId: record.itemId,
    matchedCostRecordId: record.id,
    classification: diff.classification,
    changeKinds: diff.changeKinds,
  };
}

/** The variant-code stem: the normalised code with its trailing
 * letter run removed. Canon part codes carry their sheet-family
 * variant in the trailing letters (AA/AB, BA/AA) while the stem
 * identifies the product — a code differing in a DIGIT (Paper Deck
 * 6595C003AA vs 6595C006AA) is a different stem, not a variant. */
function codeStem(normalizedCode: string): string {
  return normalizedCode.replace(/[A-Z]+$/, "");
}

/** Whether a NEAR_MATCH row may re-base onto a near-match target's
 * record (P4 adjudication, 2026-12-22 — the 26 re-based governing
 * rows adjudicated per-row: 2 ALIAS / 24 DISTINCT). A near-match is
 * a suggestion, never an attach: the re-base writes the row's price
 * onto the target Item, so it is allowed only when row and record
 * are the same product:
 * - the codes are identical — the row's own product under its own
 *   code (the existing re-base path, unchanged); or
 * - the adjudicated ALIAS shape: identical normalised name,
 *   identical DP, and codes differing only in their trailing letter
 *   suffix — MC-30 1156C002AA -> 1156C002AB and Utility Tray-B1
 *   0165C001BA -> 0165C001AA, one product whose code varies by
 *   sheet family, at one price under one name.
 * The alias limb additionally requires a NON-EMPTY shared stem
 * and that the two codes are NOT co-listed as separate line items
 * in one staged batch/sheet population (see the co-listing deny
 * inside the function — the NPG-71/NPG-73 UNVERIFIABLE pairs of
 * the 2026-12-22 delta adjudication).
 * Every other different-code pair is a DISTINCT product (PF-10
 * 0861C001AA vs PF-06 2352C001AB; RU-23/RU-43 onto RU-44's
 * 2455C011AA; the PFI cross-series inks): the row keeps its
 * NEAR_MATCH class and flows to create/match its OWN Item under
 * its own code at apply.
 *
 * The folded-code model deny rides on top of every limb (P4
 * follow-up, 2026-12-22): when the caller establishes that the
 * code is folded and both sides are unit identities carrying
 * provably different models, the pair is DISTINCT even at
 * identical codes — see provablyDifferentModel. */
/** Whether two identities' models PROVABLY differ (the folded-code
 * model deny, P4 follow-up 2026-12-22): both sides unit-class,
 * both carrying a model, the code folded in the caller's universe,
 * and the normalised model keys unequal. Model separates products
 * only between two UNIT identities (§4.1.1 — a compatibility
 * identity's model is context; a record's uncaptured class reads
 * as unit, its convention), a missing model on either side proves
 * nothing, and on a code the universe does not fold a model-string
 * difference is capture variation, not evidence (v1's reach). One
 * evidence rule, three consumers: the re-base gate below, the
 * lineage re-base loop, and the G-1 name suggestions in
 * classifyRows. The inputs are structural — a staged row, a cost
 * record and an identity-components value all carry
 * { model, rowClass }. */
export function provablyDifferentModel(
  a: { model: string | null; rowClass: RowClass | null },
  b: { model: string | null; rowClass: RowClass | null },
  foldedCode: boolean,
): boolean {
  if (!foldedCode) return false;
  if (a.rowClass !== "unit" || b.rowClass === "compatibility") return false;
  if (!a.model || !b.model) return false;
  const aKey = normalizeModelKey(a.model);
  const bKey = normalizeModelKey(b.model);
  return aKey !== "" && bKey !== "" && aKey !== bKey;
}

export function nearMatchRebaseAllowed(
  row: ClassifiedRow,
  record: ExistingRecord,
  coListedCodesForRow?: ReadonlySet<string>,
  foldedCode?: boolean,
): boolean {
  const rowCode = row.normalizedMpn ?? (row.distributorPartCode ? normalizeMpn(row.distributorPartCode) : null);
  const recordCode = record.normalizedMpn ?? (record.distributorPartCode ? normalizeMpn(record.distributorPartCode) : null);
  if (!rowCode || !recordCode) return false;
  // The folded-code model deny: on a folded code the identical-code
  // limb below is NOT proof of the same product — 7230C008AA is the
  // imageFORCE 4100 base unit for the 4125, the 4135 AND the 4145,
  // and a 4135 row re-based onto the 4125 record writes its price
  // onto its folded sibling.
  if (provablyDifferentModel(row, record, foldedCode ?? false)) return false;
  if (rowCode === recordCode) return true;
  // The stem must be NON-EMPTY: two all-letter codes both stem to ""
  // and "" === "" proves nothing about identity.
  const stem = codeStem(rowCode);
  if (!stem || stem !== codeStem(recordCode)) return false;
  // Co-listing deny (adjudication delta, 2026-12-22): when the row
  // code and the record code both appear as separate line items in
  // one staged batch/sheet population, the sheet itself lists them
  // as separate products — NPG-71 DRUM UNIT 0488C001BA/0488C001BB
  // and NPG-73 DU 0475C001AA/0475C001AB are UNVERIFIABLE pairs in
  // exactly that shape, and an unverifiable pair is never guessed
  // into an alias. The adjudicated aliases (MC-30, Tray-B1, RU-23)
  // are never co-listed — their codes split by sheet family — so
  // they still pass. A person may still attach explicitly at
  // review (apply.ts attachToItemId); only the automatic limb is
  // denied.
  if (coListedCodesForRow?.has(recordCode)) return false;
  const rowDp = row.dp?.toFixed(2) ?? null;
  if (rowDp === null || rowDp !== record.dp) return false;
  if (!row.name || !record.itemName) return false;
  return normalizeCatalogText(row.name) === normalizeCatalogText(record.itemName);
}

/** Group staged-row codes by batch and return, per code, the set of
 * OTHER codes that share a batch with it (its co-listed codes).
 * Pure and bounded: the caller feeds it only rows whose code is a
 * candidate alias-pair code, never the whole staged population. */
export function coListedCodesByCode(
  rows: readonly { batchId: string; code: string | null }[],
): Map<string, Set<string>> {
  const byBatch = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!r.code) continue;
    const set = byBatch.get(r.batchId) ?? new Set<string>();
    set.add(r.code);
    byBatch.set(r.batchId, set);
  }
  const out = new Map<string, Set<string>>();
  for (const codes of byBatch.values()) {
    if (codes.size < 2) continue;
    for (const code of codes) {
      const set = out.get(code) ?? new Set<string>();
      for (const other of codes) if (other !== code) set.add(other);
      out.set(code, set);
    }
  }
  return out;
}

function byCreation(a: MatchableItem, b: MatchableItem): number {
  return a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);
}

export interface ClassifyInput {
  rows: readonly ParsedRow[];
  items: readonly MatchableItem[];
  /** The batch's vendor/brand — the MPN match scope. */
  brand: string;
  /** The batch's supplier code — records from OTHER suppliers are the cross-source set. */
  supplierCode: string;
  /** ACTIVE records of the latest APPLIED batch for this supplier+brand. */
  previousRecords: readonly ExistingRecord[];
  /** ACTIVE records from every other supplier's applied batches. */
  otherRecords: readonly ExistingRecord[];
  /** The sheet's layout profile, where the staging programme's
   * manifest declares one — the identity derivation's row-class
   * and configuration source (identity.ts). */
  profile?: LayoutProfileId;
  /** ALL ACTIVE cost records (any supplier, any lineage) — used
   * ONLY to derive each Item's composed identity for matching.
   * Defaults to previousRecords + otherRecords when not supplied. */
  allRecords?: readonly ExistingRecord[];
  /** N-H2: identity components of STAGED rows from OTHER batches
   * of the brand (batches not REJECTED / not ROLLED_BACK / not
   * RETIRED — the apply.ts legacy fallback's query shape, loaded
   * by folded-universe.ts). Used ONLY by the folded-set computation:
   * a second model that exists only as another batch's staged
   * rows still folds the code, so a model-less row for it can
   * never silently match the sole ACTIVE sibling. Never part of
   * the candidate/match universes, covers()/REMOVED presence, or
   * the in-batch conflict keys. */
  foldedExtraComponents?: readonly IdentityComponents[];
}

/** Whether two identities' models may be read as the same product:
 * model separates products only between two UNIT identities
 * (§4.1.1); a compatibility identity's model is context, and a
 * missing model on either side proves nothing. */
function modelsCompatible(a: IdentityComponents, b: IdentityComponents): boolean {
  if (a.rowClass !== "unit" || b.rowClass !== "unit") return true;
  if (!a.modelKey || !b.modelKey) return true;
  return a.modelKey === b.modelKey;
}

/** The folded-code set the classification pass computes over
 * its own universe (the batch's rows + the record universe) —
 * exported so staging can SNAPSHOT it on the batch (H-M1): apply
 * composes identities from the snapshot, never from a set
 * recomputed over state that moved after review. */
export function foldedCodesForClassification(input: ClassifyInput): Set<string> {
  const rowComponents = input.rows.map((row) =>
    identityComponentsFor(row, { supplierCode: input.supplierCode, brand: input.brand, profile: input.profile ?? null }),
  );
  const universe = input.allRecords ?? [...input.previousRecords, ...input.otherRecords];
  return computeFoldedCodes([
    ...rowComponents,
    ...universe.map((rec) => identityComponentsForRecord(rec, input.brand)),
    ...(input.foldedExtraComponents ?? []),
  ]);
}

export function classifyRows(input: ClassifyInput): ClassifiedRow[] {
  const { brand } = input;

  // Every row's provisional identity (§4.1: staging composes
  // provisional keys only; the final, model-scoped identity is the
  // classification pass's computation).
  const rowComponents = input.rows.map((row) =>
    identityComponentsFor(row, { supplierCode: input.supplierCode, brand, profile: input.profile ?? null }),
  );

  // Every row's fence side (§8, slice P2-O): a row carried through
  // from a stored staged row keeps its stored fact (the lineage
  // re-classification runs without the sheet's profile); a fresh
  // row derives it — a compatibility row on a sheet whose profile
  // declares its compatibility rows are unit options.
  const profileDeclaresOptions = input.profile ? getLayoutProfile(input.profile).compatibilityRowsAreOptions : false;
  const rowIsOption = input.rows.map(
    (row, idx) => row.optionAttach ?? (rowComponents[idx]!.rowClass === "compatibility" && profileDeclaresOptions),
  );
  const sideKey = (isOption: boolean, key: string): string => (isOption ? `opt|${key}` : key);

  // The folded-code set over this call's universe (§4.1.1, computed
  // — never an external list): a code is folded when UNIT-class
  // rows/records carry more than one distinct model for it. Model
  // separates products ONLY on a folded code; on any other code a
  // model-string difference is capture variation, and the match
  // proceeds on the provisional identity exactly as v1 matched on
  // the MPN.
  const universe = input.allRecords ?? [...input.previousRecords, ...input.otherRecords];
  const foldedCodes = foldedCodesForClassification(input);
  const isFolded = (c: IdentityComponents): boolean => foldedCodes.has(foldScopeKeyOf(c));
  /** Whether a staged row's identity COVERS a previous record's
   * (presence, for REMOVED): the provisional key already matched;
   * on a folded code between two unit identities, the models must
   * also agree — a sibling's row never covers this product. */
  const covers = (rowC: IdentityComponents, recC: IdentityComponents): boolean =>
    // A record whose configuration was never captured (pre-P2) is
    // covered by any row of its code whose model does not provably
    // differ — an unknown configuration is not a mismatch (H-M3).
    (recC.configUnknown && rowC.codeKey === recC.codeKey && (!isFolded(rowC) || modelsCompatible(rowC, recC))) ||
    !isFolded(rowC) ||
    rowC.rowClass !== "unit" ||
    recC.rowClass !== "unit" ||
    modelsCompatible(rowC, recC);

  // Item identities: an Item IS the product its latest ACTIVE cost
  // record describes (the record carries the full composed
  // identity); a record-less Item's identity is its SKU, as before.
  const recordsByItem = new Map<string, ExistingRecord[]>();
  for (const rec of universe) {
    const list = recordsByItem.get(rec.itemId) ?? [];
    list.push(rec);
    recordsByItem.set(rec.itemId, list);
  }
  const itemComponents = new Map<string, IdentityComponents>();
  for (const item of input.items) {
    const recs = recordsByItem.get(item.id);
    if (recs?.length) {
      const latest = recs
        .slice()
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id))[0]!;
      itemComponents.set(item.id, identityComponentsForRecord(latest, brand));
    } else if (identityComponentsForStoredItem(item.pricelistIdentity, { supplierCode: input.supplierCode, brand })) {
      // A record-less Item that carries its creation identity
      // (panel M3): the snapshot is exact, where the SKU below is
      // not (composeItemSku's suffixed forms do not reverse).
      itemComponents.set(
        item.id,
        identityComponentsForStoredItem(item.pricelistIdentity, { supplierCode: input.supplierCode, brand })!,
      );
    } else if (item.sku) {
      itemComponents.set(
        item.id,
        identityComponentsFor(
          { distributorPartCode: item.sku, model: null, configuration: null, name: item.name, section: null },
          { supplierCode: input.supplierCode, brand, profile: null },
        ),
      );
    }
  }
  // The identity indexes are built PER FENCE SIDE (§8, slice
  // P2-O): option Items are indexed for option rows only, and
  // standalone Items for standalone rows only — neither side's
  // primary match can ever land across the fence.
  const identityIndex = new Map<string, MatchableItem[]>();
  const optionIdentityIndex = new Map<string, MatchableItem[]>();
  for (const item of input.items) {
    if (!brandInScope(item.brand, brand)) continue;
    const c = itemComponents.get(item.id);
    if (!c || !c.codeKey) continue;
    const index = item.isOption ? optionIdentityIndex : identityIndex;
    const key = provisionalKeyOf(c);
    const list = index.get(key) ?? [];
    list.push(item);
    index.set(key, list);
  }
  for (const list of identityIndex.values()) list.sort(byCreation);
  for (const list of optionIdentityIndex.values()) list.sort(byCreation);

  // Pre-P2 Items whose records never captured a configuration
  // (configUnknown): indexed by code alone, consulted only when
  // the exact composed key finds nothing — a configured successor
  // still finds its product instead of duplicating it (H-M3).
  // Side-split like the primary index.
  const wildcardIndex = new Map<string, MatchableItem[]>();
  const optionWildcardIndex = new Map<string, MatchableItem[]>();
  for (const item of input.items) {
    if (!brandInScope(item.brand, brand)) continue;
    const c = itemComponents.get(item.id);
    if (!c || !c.codeKey || !c.configUnknown) continue;
    const index = item.isOption ? optionWildcardIndex : wildcardIndex;
    const list = index.get(c.codeKey) ?? [];
    list.push(item);
    index.set(c.codeKey, list);
  }
  for (const list of wildcardIndex.values()) list.sort(byCreation);
  for (const list of optionWildcardIndex.values()) list.sort(byCreation);

  const prevByItem = new Map<string, ExistingRecord>();
  for (const rec of input.previousRecords) {
    if (!prevByItem.has(rec.itemId)) prevByItem.set(rec.itemId, rec);
  }
  const itemActiveById = new Map(input.items.map((it) => [it.id, it.active]));
  const itemById = new Map(input.items.map((it) => [it.id, it]));

  // Cross-source records keyed by provisional identity (the
  // supplier is the scope difference, never part of the key).
  const otherComponents = new Map<string, IdentityComponents>();
  const otherByKey = new Map<string, ExistingRecord[]>();
  const otherWildcardByCode = new Map<string, ExistingRecord[]>();
  for (const rec of input.otherRecords) {
    if (!brandInScope(rec.itemBrand, brand)) continue;
    const c = identityComponentsForRecord(rec, brand);
    otherComponents.set(rec.id, c);
    const key = provisionalKeyOf(c);
    const list = otherByKey.get(key) ?? [];
    list.push(rec);
    otherByKey.set(key, list);
    if (c.configUnknown) {
      const wild = otherWildcardByCode.get(c.codeKey) ?? [];
      wild.push(rec);
      otherWildcardByCode.set(c.codeKey, wild);
    }
  }

  // Presence (for REMOVED) and in-batch conflict keys are scoped
  // by fence side as well as identity (§8, slice P2-O): an option
  // occurrence and a standalone occurrence of one code are two
  // products — they never conflict with each other, and neither
  // covers for the other's records.
  const presence = new Map<string, IdentityComponents[]>();
  const seenInBatch = new Map<string, number>();
  /** The in-batch identity of a row: its provisional key, scoped
   * by the modelKey for a unit row of a folded code (§4.1.1) —
   * folded siblings in one batch are different products and never
   * conflict with each other; every other repeat of an identity
   * is a true duplicate. */
  const batchKeyOf = (c: IdentityComponents, isOption: boolean): string =>
    sideKey(
      isOption,
      isFolded(c) && c.rowClass === "unit" && c.modelKey ? `${provisionalKeyOf(c)}|m:${c.modelKey}` : provisionalKeyOf(c),
    );
  const rowComponentsByCode = new Map<string, IdentityComponents[]>();
  rowComponents.forEach((rc, idx) => {
    const key = sideKey(rowIsOption[idx]!, rc.codeKey);
    const list = rowComponentsByCode.get(key) ?? [];
    list.push(rc);
    rowComponentsByCode.set(key, list);
  });
  const out: ClassifiedRow[] = [];

  input.rows.forEach((row, idx) => {
    const c = rowComponents[idx]!;
    const isOptionRow = rowIsOption[idx]!;
    const identityKey = provisionalKeyOf(c);
    const normalizedMpn = row.distributorPartCode ? normalizeMpn(row.distributorPartCode) || null : null;
    const presentList = presence.get(sideKey(isOptionRow, identityKey)) ?? [];
    presentList.push(c);
    presence.set(sideKey(isOptionRow, identityKey), presentList);

    const base: ClassifiedRow = {
      rowNumber: row.rowNumber,
      section: row.section,
      name: row.name,
      model: row.model,
      configuration: row.configuration,
      distributorPartCode: row.distributorPartCode,
      normalizedMpn,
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
      rejected: row.rejected,
      flags: [...row.flags],
      unpriced: row.unpriced,
      classification: "CANDIDATE",
      changeKinds: [],
      rowClass: c.rowClass,
      configKey: c.configKey,
      identityKey,
      optionAttach: isOptionRow,
      matchedItemId: null,
      matchedItemActive: null,
      matchedCostRecordId: null,
      suggestions: [],
      nearMatches: [],
      conflict: null,
    };

    if (row.rejected !== null) {
      base.classification = "REJECTED";
      out.push(base);
      return;
    }

    // In-batch conflict detection keys on the composed provisional
    // identity (§4.1): same identity inside one batch is a true
    // duplicate disagreement; same code with a different
    // configuration (or, at classification, a different scoped
    // model) is a different product and never lands here.
    const batchKey = batchKeyOf(c, isOptionRow);
    const first = seenInBatch.get(batchKey);
    if (first !== undefined) {
      base.classification = "CONFLICT";
      base.conflict = { kind: "in-batch", firstRowNumber: first };
      out.push(base);
      return;
    }
    seenInBatch.set(batchKey, row.rowNumber);

    // Primary: the composed provisional identity, brand-scoped —
    // read from the row's own side of the §8 fence (slice P2-O).
    let candidates = (isOptionRow ? optionIdentityIndex : identityIndex).get(identityKey) ?? [];
    if (candidates.length === 0) candidates = (isOptionRow ? optionWildcardIndex : wildcardIndex).get(c.codeKey) ?? [];
    let matched: MatchableItem | null = null;
    let ambiguous: MatchableItem[] = [];
    if (candidates.length === 1) {
      const only = candidates[0]!;
      const oc = itemComponents.get(only.id)!;
      // On a FOLDED code, a single candidate whose model provably
      // differs from a unit row's model is the row's folded
      // SIBLING, not the row's product: never silently match it
      // (§4.2's fence). The same fence guards a unit row carrying
      // NO model (N-H1): the candidate's identity is
      // model-discriminated, and a model-less row cannot be told
      // apart from the candidate's folded sibling — the row could
      // be the other model's product, so it surfaces as ambiguous
      // for a person's attach decision, symmetric with the
      // multi-candidate branch below. On any other code the model
      // is not identity — the candidate is the match (v1).
      if (isFolded(c) && c.rowClass === "unit" && oc.rowClass === "unit" && oc.modelKey && (!c.modelKey || c.modelKey !== oc.modelKey)) {
        ambiguous = [only];
      } else {
        matched = only;
      }
    } else if (candidates.length > 1) {
      if (isFolded(c) && c.rowClass === "unit" && c.modelKey) {
        const byModel = candidates.filter((it) => itemComponents.get(it.id)?.modelKey === c.modelKey);
        if (byModel.length === 1) {
          matched = byModel[0]!;
          ambiguous = candidates.filter((it) => it !== matched);
        } else {
          ambiguous = candidates;
        }
      } else if (isFolded(c) && c.rowClass === "unit") {
        // Folded, but this row carries no model to separate the
        // siblings by: a person decides.
        ambiguous = candidates;
      } else {
        // Not folded (or a compatibility row, whose model is
        // context): the first candidate by creation is the match,
        // the rest are listed as near-matches — v1's outcome.
        matched = candidates[0]!;
        ambiguous = candidates.slice(1);
      }
    }
    if (matched) {
      base.matchedItemId = matched.id;
      base.matchedItemActive = matched.active;
      for (const extra of ambiguous) {
        base.nearMatches.push({
          itemId: extra.id,
          name: extra.name,
          reason: "same part number and configuration on another product record",
        });
      }
      const prev = prevByItem.get(matched.id) ?? null;
      base.matchedCostRecordId = prev?.id ?? null;
      if (!prev) {
        base.classification = "MATCHED_CHANGED";
        base.changeKinds = ["record-added"];
      } else {
        const diff = diffAgainstRecord(base, prev);
        base.classification = diff.classification;
        base.changeKinds = diff.changeKinds;
      }
    } else {
      for (const extra of ambiguous) {
        base.nearMatches.push({
          itemId: extra.id,
          name: extra.name,
          reason: c.modelKey
            ? "same part number and configuration on another product record — a different model"
            : "same part number and configuration on another product record — this row carries no model to tell them apart",
        });
      }
    }

    // Cross-source: the same composed identity in another supplier's
    // active list at a different DP (§2 — never auto-pick silently).
    if (base.classification !== "CONFLICT") {
      // The cross-source check stays on the row's own side of the
      // fence: another supplier's record for the same code on the
      // OTHER side is a different product (§4.3 keeps both), never
      // this row's conflict.
      const others = [...(otherByKey.get(identityKey) ?? []), ...(otherWildcardByCode.get(c.codeKey) ?? [])].filter(
        (o) => o.itemIsOption === isOptionRow,
      );
      const rowDp = row.dp?.toFixed(2) ?? null;
      const clash =
        rowDp === null
          ? undefined
          : others.find((o) => o.dp !== rowDp && covers(c, otherComponents.get(o.id)!));
      if (clash) {
        base.classification = "CONFLICT";
        base.conflict = { kind: "cross-source", supplierCode: clash.supplierCode, batchId: clash.batchId, dp: clash.dp };
        out.push(base);
        return;
      }
    }
    if (matched) {
      out.push(base);
      return;
    }

    // Secondary: the G-1 name key as a suggestion (active Items
    // only). The identity-composed name is tried alongside the raw
    // name: an applied variant's Item carries the composed name
    // (apply.ts), so a later list's row suggests its own product —
    // a person still confirms, never an automatic attach.
    if (row.name) {
      const keys = new Set<string>([normalizeCatalogText(row.name)]);
      const composed = composeItemName(c, foldedCodes, row.name, row.configuration ?? row.section);
      if (composed) keys.add(normalizeCatalogText(composed));
      const named = input.items
        .filter((it) => it.active && it.isOption === isOptionRow && keys.has(normalizeCatalogText(it.name)))
        // Never suggest a provably different product: on a folded
        // code a unit row's name key can hit its folded SIBLING's
        // Item — the series name is shared, and the composed name
        // differs only by a model the series name already contains
        // as text (7230C008AA: the 4125 Item's composed name IS the
        // 4135 row's composed name). The sibling stays listed as a
        // near-match; the row flows to create its own Item.
        .filter((it) => {
          const ic = itemComponents.get(it.id);
          return !ic || !provablyDifferentModel(c, ic, isFolded(c));
        })
        .sort(byCreation);
      if (named.length) {
        base.classification = "SUGGESTED_MATCH";
        base.suggestions = named
          .slice(0, 5)
          .map((it) => ({ itemId: it.id, name: it.name, brand: it.brand, kind: it.kind, unit: it.unit }));
        out.push(base);
        return;
      }
    }

    // Near-matches: MPN stem siblings + the shared name test (G-3).
    if (normalizedMpn) {
      for (const item of input.items) {
        if (!item.sku || !brandInScope(item.brand, brand)) continue;
        if (item.isOption !== isOptionRow) continue;
        if (base.nearMatches.some((n) => n.itemId === item.id)) continue;
        const other = normalizeMpn(item.sku);
        if (!other || other === normalizedMpn) continue;
        const shorter = Math.min(other.length, normalizedMpn.length);
        const longer = Math.max(other.length, normalizedMpn.length);
        if (shorter >= 4 && longer - shorter <= 3 && (other.startsWith(normalizedMpn) || normalizedMpn.startsWith(other))) {
          base.nearMatches.push({ itemId: item.id, name: item.name, reason: "similar part number" });
        }
      }
    }
    if (row.name) {
      for (const m of findNearNameMatches(input.items, row.name)) {
        const candidate = itemById.get(m.id);
        if (candidate && candidate.isOption !== isOptionRow) continue;
        if (!base.nearMatches.some((n) => n.itemId === m.id)) {
          base.nearMatches.push({ itemId: m.id, name: m.name, reason: "similar name" });
        }
      }
    }
    base.nearMatches = base.nearMatches.slice(0, 5);
    base.classification = base.nearMatches.length ? "NEAR_MATCH" : "CANDIDATE";
    out.push(base);
  });

  // Removed: previous records whose composed identity never appears
  // in this file (model-aware for unit identities: a record whose
  // model was dropped from the list is removed even when a sibling
  // model of the same code is present).
  for (const rec of input.previousRecords) {
    const rc = identityComponentsForRecord(rec, brand);
    const key = provisionalKeyOf(rc);
    const present =
      (presence.get(sideKey(rec.itemIsOption, key)) ?? []).some((c) => covers(c, rc)) ||
      (rc.configUnknown &&
        (rowComponentsByCode.get(sideKey(rec.itemIsOption, rc.codeKey)) ?? []).some(
          (c) => !isFolded(c) || modelsCompatible(c, rc),
        ));
    if (present) continue;
    out.push({
      rowNumber: null,
      section: null,
      name: rec.itemName,
      model: rec.model,
      configuration: rec.configuration,
      distributorPartCode: rec.distributorPartCode,
      normalizedMpn: rec.normalizedMpn,
      dp: new Prisma.Decimal(rec.dp),
      dpRaw: rec.dp,
      srp: null,
      checkPrice: false,
      vatIncluded: rec.vatIncluded,
      vatUnsure: rec.vatUnsure,
      stockRemark: rec.stockRemark,
      orderBasis: rec.orderBasis,
      leadTimeDays: rec.leadTimeDays,
      quoteDate: rec.quoteDate,
      validUntil: rec.validUntil,
      rejected: null,
      flags: [],
      unpriced: false,
      classification: "REMOVED",
      changeKinds: [],
      rowClass: rc.rowClass,
      configKey: rc.configKey,
      identityKey: key,
      optionAttach: rec.itemIsOption,
      matchedItemId: rec.itemId,
      matchedItemActive: itemActiveById.get(rec.itemId) ?? null,
      matchedCostRecordId: rec.id,
      suggestions: [],
      nearMatches: [],
      conflict: null,
    });
  }
  return out;
}
