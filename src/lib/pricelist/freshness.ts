// Pricelist plan §5.1 — the freshness classifier (build item B5).
//
// §5.1 is a three-layer rule, and this module is its one home:
//
//   RECORD layer — every cost record classifies by a precedence list,
//   first match wins:
//     1 Unpriced    — no usable price: valid_until or quote_date
//                     missing (either one), a check_price row, VAT
//                     unsure, or the row was refused at import. (A
//                     check_price row never becomes a cost record —
//                     B3 supersedes it without replacement — so at
//                     this layer the limb is the missing dates and
//                     the VAT-unsure flag the record does carry.)
//     2 Stale       — today is past the supplier valid_until.
//     3 Stale       — the quote_date is older than 45 days.
//     4 Order-basis — quote-only stock (lead time shown, never Mode A).
//     5 Aging       — within 7 days of valid_until, or the quote is
//                     31–45 days old.
//     6 Fresh       — quote ≤ 30 days old AND valid_until more than
//                     7 days away.
//
//   ITEM layer — the GOVERNING SET is the ACTIVE records from the
//   latest applied list per vendor/brand that are not Stale. The Item
//   takes the most conservative state across that set (Unpriced >
//   Order-basis > Aging > Fresh); an empty governing set leaves the
//   Item Stale when it has any records at all, Unpriced when it has
//   none. The governing DP is the set's highest DP. FIRM eligibility
//   (§5.1's mapping, AT-S2): EVERY governing record must sit on a
//   committed list (§3.3 designation in force).
//
//   VALIDITY layer (K5/K6) — price_valid_until is the earliest of
//   (the date the current public price was set or re-confirmed + 15
//   days), the next scheduled monthly refresh, and the governing
//   supplier valid_until. Mode A Fresh requires the supplier state
//   Fresh AND today ≤ price_valid_until − 2 business days, business
//   days counted on the ERP holiday-calendar setting (the taxYear
//   holidays — §6.3a item 10's one shared calendar; AT-S3 names the
//   setting as the K6 calendar). Past price_valid_until the Item's
//   price maps to ON_QUOTATION until a person re-confirms it.
//
// The mapping to priceState (the §5.1 table) is reported as a CEILING
// — the highest state the Item's public price may show:
//   review-flagged (§5.3 step 1) or past price_valid_until → ON_QUOTATION
//   Fresh + every governing record committed → FIRM (a person sets it;
//     inside the K6 stop it stays FIRM on display, Mode A off)
//   Fresh, not all committed → INDICATIVE (Mode B only)
//   Aging / Order-basis / Stale / Unpriced → ON_QUOTATION
// The classifier never writes; demotion acts (apply, rollback,
// revoke, the B6 sweep) and the restore act read it.
//
// GOVERNING-SET RE-PIN (the S4 carried observation, decided here):
// the classifier's governing set follows §5.1's letter — a record
// whose dates are missing is Unpriced, not Stale, so it governs and
// drags its Item to Unpriced. The §4.7 floor screen in floor.ts
// keeps B4's pinned rule (a record with no usable dates cannot
// govern a PRICE, so it never sets the floor DP). The two sets
// answer two questions — "what state is this Item in" vs "what DP
// floors its price" — and wherever they diverge the classifier's
// state is the stricter output (an Unpriced Item shows no price at
// all), so no public price can ride on the difference. The unit
// suite pins both halves of this decision.
//
// "Next scheduled monthly refresh" is not day-pinned in the plan;
// the reading taken here is the first day of the calendar month
// after the price-set month (lists arrive monthly), in one pure
// helper so the day can move in one place if the plan ever pins it.

import { Prisma, type ItemCostRecord, type PricelistImportBatch, type StoreCatalogueItem } from "@prisma/client";
import { db, type Tx } from "../db";
import { prismaSettingsStore } from "../settings";
import { getSettingsSnapshot } from "../settings/service";
import { holidayYmdSet } from "../tax/holidays";

export type FreshnessState = "UNPRICED" | "STALE" | "ORDER_BASIS" | "AGING" | "FRESH";
export type MappedPriceState = "FIRM" | "INDICATIVE" | "ON_QUOTATION";

const DAY_MS = 86_400_000;

function dayStart(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

function ymd(d: Date): string {
  return dayStart(d).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Record layer
// ---------------------------------------------------------------------------

export interface FreshnessRecordInput {
  id: string;
  batchId: string;
  supplierCode: string;
  dp: Prisma.Decimal | string | number | null;
  vatUnsure: boolean;
  orderBasis: boolean;
  quoteDate: Date | null;
  validUntil: Date | null;
  status: string;
}

export interface FreshnessBatchInput {
  id: string;
  supplierCode: string;
  vendorBrand: string;
  listDate: Date;
  appliedAt: Date | null;
  createdAt: Date;
  /** The batch lifecycle status (PricelistBatchStatus). A batch that
   * was applied and later ROLLED_BACK keeps its appliedAt stamp — the
   * apply journal reads it — so the stamp alone cannot say "this list
   * is in force": only status APPLIED governs (fix round, PR #570
   * Major 2). This matches the codebase convention: B3's guards read
   * only APPLIED batches. */
  status: string;
  /** The batch's selection lineage (hash-guard amendment §4 pin 3).
   * Absent on pre-amendment callers' literals — read as the legacy
   * pool "" — because the governing groups are per lineage. */
  lineageLabel?: string;
}

/** §5.1's record-level precedence — first match wins. Status-blind:
 * the governing-set selection applies the ACTIVE filter itself. */
export function classifyCostRecord(record: FreshnessRecordInput, today: Date): FreshnessState {
  if (record.quoteDate == null || record.validUntil == null || record.vatUnsure) return "UNPRICED";
  const t = dayStart(today).getTime();
  const validUntil = dayStart(record.validUntil).getTime();
  if (validUntil < t) return "STALE";
  const ageDays = (t - dayStart(record.quoteDate).getTime()) / DAY_MS;
  if (ageDays > 45) return "STALE";
  if (record.orderBasis) return "ORDER_BASIS";
  const validInDays = (validUntil - t) / DAY_MS;
  if (validInDays <= 7 || ageDays >= 31) return "AGING";
  return "FRESH";
}

// ---------------------------------------------------------------------------
// Item layer
// ---------------------------------------------------------------------------

function batchGroupKey(supplierCode: string, vendorBrand: string, lineageLabel?: string): string {
  return `${supplierCode}\n${vendorBrand}\n${lineageLabel ?? ""}`;
}

/** Latest-list ordering: list date, then apply time, then creation
 * time, then id — a total order, so the "latest applied list" of a
 * group is always well-defined. */
function isLaterBatch(a: FreshnessBatchInput, b: FreshnessBatchInput): boolean {
  const listA = a.listDate.getTime();
  const listB = b.listDate.getTime();
  if (listA !== listB) return listA > listB;
  const appliedA = (a.appliedAt ?? a.createdAt).getTime();
  const appliedB = (b.appliedAt ?? b.createdAt).getTime();
  if (appliedA !== appliedB) return appliedA > appliedB;
  const createdA = a.createdAt.getTime();
  const createdB = b.createdAt.getTime();
  if (createdA !== createdB) return createdA > createdB;
  return a.id > b.id;
}

/** The §5.1 governing set: ACTIVE records from the latest applied
 * list per (supplier, vendor/brand) whose record state is not Stale.
 *
 * Hash-guard amendment §4 pin 3 restates "latest applied list" PER
 * LINEAGE, PER ITEM: the governing groups are (supplier, brand,
 * lineage), and a group contributes the records of its latest
 * applied batch THAT CARRIES AN ACTIVE RECORD in the input set —
 * every caller feeds exactly one Item's records, so "carries an
 * ACTIVE record" here is "carries one for this Item". The per-Item
 * reading is load-bearing in ordinary flow: a successor batch's
 * dates-only carry updates the existing record IN PLACE in its
 * original batch, an unchanged row is a no-op, and a skipped REMOVED
 * row leaves its record ACTIVE in the older batch — so the
 * surviving ACTIVE record routinely sits in an older batch than the
 * group's latest applied one, and a plain latest-batch reading
 * would eject it. The Item's governing set is the union across
 * lineages (and across suppliers, as before). */
export function selectGoverningRecords(
  records: readonly FreshnessRecordInput[],
  batches: readonly FreshnessBatchInput[],
  today: Date,
): FreshnessRecordInput[] {
  const batchById = new Map(batches.map((b) => [b.id, b]));
  // Only a list IN FORCE can be a group's latest: applied (appliedAt
  // set) and not since rolled back (status APPLIED). A rolled-back
  // batch keeps its appliedAt, so without the status limb it would
  // win its group forever and the restored previous list would
  // never govern again (PR #570 Major 2).
  const carryingBatchIds = new Set<string>();
  for (const r of records) {
    if (r.status === "ACTIVE") carryingBatchIds.add(r.batchId);
  }
  const latestByGroup = new Map<string, FreshnessBatchInput>();
  for (const b of batches) {
    if (b.appliedAt == null || b.status !== "APPLIED") continue;
    if (!carryingBatchIds.has(b.id)) continue;
    const key = batchGroupKey(b.supplierCode, b.vendorBrand, b.lineageLabel);
    const current = latestByGroup.get(key);
    if (!current) {
      latestByGroup.set(key, b);
      continue;
    }
    if (isLaterBatch(b, current)) {
      latestByGroup.set(key, b);
    }
  }
  return records.filter((r) => {
    if (r.status !== "ACTIVE") return false;
    const batch = batchById.get(r.batchId);
    if (batch) {
      const latest = latestByGroup.get(batchGroupKey(batch.supplierCode, batch.vendorBrand, batch.lineageLabel));
      // A record whose batch never applied (no applied list in its
      // group) cannot occur through the apply pipeline; if one is
      // handed in, its own batch is treated as its list.
      if (latest && latest.id !== batch.id) return false;
    }
    return classifyCostRecord(r, today) !== "STALE";
  });
}

const CONSERVATISM: Record<FreshnessState, number> = {
  FRESH: 0,
  AGING: 1,
  ORDER_BASIS: 2,
  UNPRICED: 3,
  STALE: 4,
};

/** The Item-level §5.1 state from its records alone (the validity
 * layer and the review flag are classifyItemFreshness's concern). */
export function itemStateFor(
  records: readonly FreshnessRecordInput[],
  batches: readonly FreshnessBatchInput[],
  today: Date,
): FreshnessState {
  const governing = selectGoverningRecords(records, batches, today);
  if (governing.length === 0) return records.length > 0 ? "STALE" : "UNPRICED";
  let state: FreshnessState = "FRESH";
  for (const r of governing) {
    const s = classifyCostRecord(r, today);
    if (CONSERVATISM[s] > CONSERVATISM[state]) state = s;
  }
  return state;
}

// ---------------------------------------------------------------------------
// Validity layer — business days, the K6 stop, price_valid_until
// ---------------------------------------------------------------------------

/** A business day: Monday–Friday and not a day on the holiday
 * calendar (the setting's regular and special days both close the
 * banks, so both count). */
export function isBusinessDay(date: Date, holidayYmds: ReadonlySet<string>): boolean {
  const dow = dayStart(date).getUTCDay();
  if (dow === 0 || dow === 6) return false;
  return !holidayYmds.has(ymd(date));
}

/** The date `count` business days before `date` (the date itself is
 * not counted; count 0 returns the date). */
export function subtractBusinessDays(date: Date, count: number, holidayYmds: ReadonlySet<string>): Date {
  let cursor = dayStart(date);
  let remaining = count;
  while (remaining > 0) {
    cursor = new Date(cursor.getTime() - DAY_MS);
    if (isBusinessDay(cursor, holidayYmds)) remaining -= 1;
  }
  return cursor;
}

/** The K6 deadline: the last day Mode A may run on a price whose
 * validity ends at price_valid_until. */
export function k6Deadline(priceValidUntil: Date, holidayYmds: ReadonlySet<string>): Date {
  return subtractBusinessDays(priceValidUntil, 2, holidayYmds);
}

/** The next scheduled monthly refresh after a price is set: the
 * first day of the following calendar month (see the header note). */
export function nextMonthlyRefreshDate(priceSetAt: Date): Date {
  const d = dayStart(priceSetAt);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
}

/** K5: price_valid_until = earliest of (set/re-confirmed + 15 days),
 * the next monthly refresh, and the governing supplier valid_until. */
export function computePriceValidUntil(priceSetAt: Date, governingValidUntils: readonly (Date | null)[]): Date {
  const set = dayStart(priceSetAt);
  let best = Math.min(set.getTime() + 15 * DAY_MS, nextMonthlyRefreshDate(set).getTime());
  for (const vu of governingValidUntils) {
    if (vu) best = Math.min(best, dayStart(vu).getTime());
  }
  return new Date(best);
}

// ---------------------------------------------------------------------------
// The full classification
// ---------------------------------------------------------------------------

export interface ItemFreshnessInput {
  records: readonly FreshnessRecordInput[];
  batches: readonly FreshnessBatchInput[];
  committedBatchIds: ReadonlySet<string>;
  priceValidUntil: Date | null;
  reviewFlag: boolean;
  today: Date;
  holidayYmds: ReadonlySet<string>;
}

export interface ItemFreshness {
  recordStates: ReadonlyMap<string, FreshnessState>;
  governingRecordIds: string[];
  governingDp: Prisma.Decimal | null;
  itemState: FreshnessState;
  /** AT-S2: true only when the governing set is non-empty AND every
   * governing record's batch carries a designation in force. */
  firmEligible: boolean;
  pastPriceValidUntil: boolean;
  /** False when no horizon is recorded — Mode A Fresh cannot be
   * certified without one (fail-safe). */
  withinK6Window: boolean;
  modeAFresh: boolean;
  mappedPriceState: MappedPriceState;
}

export function classifyItemFreshness(input: ItemFreshnessInput): ItemFreshness {
  const recordStates = new Map<string, FreshnessState>();
  for (const r of input.records) recordStates.set(r.id, classifyCostRecord(r, input.today));
  const governing = selectGoverningRecords(input.records, input.batches, input.today);
  const itemState = itemStateFor(input.records, input.batches, input.today);

  let governingDp: Prisma.Decimal | null = null;
  for (const r of governing) {
    if (r.dp == null) continue;
    const dp = new Prisma.Decimal(r.dp.toString());
    if (governingDp === null || dp.greaterThan(governingDp)) governingDp = dp;
  }
  const firmEligible = governing.length > 0 && governing.every((r) => input.committedBatchIds.has(r.batchId));

  const today = dayStart(input.today);
  const pastPriceValidUntil =
    input.priceValidUntil != null && today.getTime() > dayStart(input.priceValidUntil).getTime();
  const withinK6Window =
    input.priceValidUntil != null &&
    today.getTime() <= k6Deadline(input.priceValidUntil, input.holidayYmds).getTime();
  const modeAFresh = itemState === "FRESH" && withinK6Window;

  let mappedPriceState: MappedPriceState = "ON_QUOTATION";
  if (!input.reviewFlag && !pastPriceValidUntil && itemState === "FRESH") {
    mappedPriceState = firmEligible ? "FIRM" : "INDICATIVE";
  }

  return {
    recordStates,
    governingRecordIds: governing.map((r) => r.id),
    governingDp,
    itemState,
    firmEligible,
    pastPriceValidUntil,
    withinK6Window,
    modeAFresh,
    mappedPriceState,
  };
}

// ---------------------------------------------------------------------------
// DB loader — one Item's classification from its stored rows
// ---------------------------------------------------------------------------

export interface LoadedItemFreshness {
  freshness: ItemFreshness;
  records: ItemCostRecord[];
  batches: PricelistImportBatch[];
  catalogue: StoreCatalogueItem | null;
  holidayYmds: ReadonlySet<string>;
}

/** The holiday calendar for K6/K7: the ERP's one holiday setting
 * (taxYear holidays), read live from the settings snapshot. */
export async function readHolidayYmds(tx: Tx): Promise<Set<string>> {
  const snap = await getSettingsSnapshot(prismaSettingsStore(tx));
  return holidayYmdSet(snap.settings.taxYear.holidays);
}

export async function loadItemFreshness(
  tx: Tx,
  itemId: string,
  opts?: { today?: Date },
): Promise<LoadedItemFreshness> {
  const today = opts?.today ?? new Date();
  const records = await tx.itemCostRecord.findMany({ where: { itemId } });
  const batchIds = [...new Set(records.map((r) => r.batchId))];
  const batches =
    batchIds.length > 0 ? await tx.pricelistImportBatch.findMany({ where: { id: { in: batchIds } } }) : [];
  const designations =
    batchIds.length > 0
      ? await tx.committedSourceDesignation.findMany({
          where: { batchId: { in: batchIds }, revokedAt: null },
          select: { batchId: true },
        })
      : [];
  const catalogue = await tx.storeCatalogueItem.findUnique({ where: { itemId } });
  const holidayYmds = await readHolidayYmds(tx);
  const freshness = classifyItemFreshness({
    records,
    batches,
    committedBatchIds: new Set(designations.map((d) => d.batchId)),
    priceValidUntil: catalogue?.priceValidUntil ?? null,
    reviewFlag: catalogue?.reviewFlag ?? false,
    today,
    holidayYmds,
  });
  return { freshness, records, batches, catalogue, holidayYmds };
}

export const pricelistFreshness = {
  /** Classify one Item from the live tables (read-only). */
  async classifyItem(itemId: string, opts?: { today?: Date }): Promise<ItemFreshness> {
    return db.$transaction(async (tx) => (await loadItemFreshness(tx, itemId, opts)).freshness);
  },
};
