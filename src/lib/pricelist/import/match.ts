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
 */
import { Prisma, type PricelistRowClass } from "@prisma/client";
import { findNearNameMatches } from "../../duplicates";
import { normalizeCatalogText } from "../../quotes/catalog-resolution";
import type { ParsedRow } from "./parse";

export type RowClassification = PricelistRowClass;

/** §3.1.1(a)(1): trim, upper-case, remove spaces/hyphens/dots. */
export function normalizeMpn(value: string): string {
  return value.trim().toUpperCase().replace(/[\s\-.]+/g, "");
}

export interface MatchableItem {
  id: string;
  name: string;
  brand: string | null;
  sku: string | null;
  kind: string;
  unit: string;
  active: boolean;
  createdAt: Date;
}

/** An ACTIVE cost record from an already-applied batch, with its Item's
 * brand/name riding along for brand-scoped comparisons. */
export interface ExistingRecord {
  id: string;
  itemId: string;
  itemName: string;
  itemBrand: string | null;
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
}

export function classifyRows(input: ClassifyInput): ClassifiedRow[] {
  const { brand } = input;
  const mpnIndex = new Map<string, MatchableItem[]>();
  for (const item of input.items) {
    if (!item.sku) continue;
    if (!brandInScope(item.brand, brand)) continue;
    const key = normalizeMpn(item.sku);
    if (!key) continue;
    const list = mpnIndex.get(key) ?? [];
    list.push(item);
    mpnIndex.set(key, list);
  }
  for (const list of mpnIndex.values()) list.sort(byCreation);

  const prevByItem = new Map<string, ExistingRecord>();
  for (const rec of input.previousRecords) {
    if (!prevByItem.has(rec.itemId)) prevByItem.set(rec.itemId, rec);
  }
  const itemActiveById = new Map(input.items.map((it) => [it.id, it.active]));
  const otherByMpn = new Map<string, ExistingRecord[]>();
  for (const rec of input.otherRecords) {
    if (!brandInScope(rec.itemBrand, brand)) continue;
    const list = otherByMpn.get(rec.normalizedMpn) ?? [];
    list.push(rec);
    otherByMpn.set(rec.normalizedMpn, list);
  }

  const presence = new Set<string>();
  const seenInBatch = new Map<string, number>();
  const out: ClassifiedRow[] = [];

  for (const row of input.rows) {
    const normalizedMpn = row.distributorPartCode ? normalizeMpn(row.distributorPartCode) || null : null;
    if (normalizedMpn) presence.add(normalizedMpn);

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
      continue;
    }

    if (normalizedMpn) {
      const first = seenInBatch.get(normalizedMpn);
      if (first !== undefined) {
        base.classification = "CONFLICT";
        base.conflict = { kind: "in-batch", firstRowNumber: first };
        out.push(base);
        continue;
      }
      seenInBatch.set(normalizedMpn, row.rowNumber);
    }

    // Primary: exact normalised MPN, brand-scoped.
    const candidates = normalizedMpn ? (mpnIndex.get(normalizedMpn) ?? []) : [];
    const matched = candidates[0] ?? null;
    if (matched) {
      base.matchedItemId = matched.id;
      base.matchedItemActive = matched.active;
      for (const extra of candidates.slice(1)) {
        base.nearMatches.push({ itemId: extra.id, name: extra.name, reason: "same part number on another product record" });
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
    }

    // Cross-source: the same MPN in another supplier's active list at a
    // different DP (§2 — never auto-pick silently).
    if (normalizedMpn && base.classification !== "CONFLICT") {
      const others = otherByMpn.get(normalizedMpn) ?? [];
      const rowDp = row.dp?.toFixed(2) ?? null;
      const clash = rowDp === null ? undefined : others.find((o) => o.dp !== rowDp);
      if (clash) {
        base.classification = "CONFLICT";
        base.conflict = { kind: "cross-source", supplierCode: clash.supplierCode, batchId: clash.batchId, dp: clash.dp };
        out.push(base);
        continue;
      }
    }
    if (matched) {
      out.push(base);
      continue;
    }

    // Secondary: the G-1 name key as a suggestion (active Items only).
    if (row.name) {
      const key = normalizeCatalogText(row.name);
      const named = input.items
        .filter((it) => it.active && normalizeCatalogText(it.name) === key)
        .sort(byCreation);
      if (named.length) {
        base.classification = "SUGGESTED_MATCH";
        base.suggestions = named
          .slice(0, 5)
          .map((it) => ({ itemId: it.id, name: it.name, brand: it.brand, kind: it.kind, unit: it.unit }));
        out.push(base);
        continue;
      }
    }

    // Near-matches: MPN stem siblings + the shared name test (G-3).
    if (normalizedMpn) {
      for (const item of input.items) {
        if (!item.sku || !brandInScope(item.brand, brand)) continue;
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
        if (!base.nearMatches.some((n) => n.itemId === m.id)) {
          base.nearMatches.push({ itemId: m.id, name: m.name, reason: "similar name" });
        }
      }
    }
    base.nearMatches = base.nearMatches.slice(0, 5);
    base.classification = base.nearMatches.length ? "NEAR_MATCH" : "CANDIDATE";
    out.push(base);
  }

  // Removed: previous records whose MPN never appears in this file.
  for (const rec of input.previousRecords) {
    if (presence.has(rec.normalizedMpn)) continue;
    out.push({
      rowNumber: null,
      section: null,
      name: rec.itemName,
      model: null,
      configuration: null,
      distributorPartCode: null,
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
