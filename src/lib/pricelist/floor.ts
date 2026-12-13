// Pricelist plan S4 (build item B4) — the §4.7 store floor.
//
// ONE rule, stated once in the plan (§4.7) and enforced here:
//
//   floor DP    = the highest DP among the Item's governing cost
//                 records (§5.1 governing set: ACTIVE records — the
//                 "latest list per vendor/brand" limb is enforced
//                 structurally by B3's supersede, so within a vendor
//                 lineage only the latest applied list's record can
//                 be ACTIVE — passing the record-level date screen:
//                 both dates present, not past valid_until, quote
//                 no older than 45 days, not future-dated).
//   floor price = floor DP ÷ divisor.
//   a public price clears the floor iff price × divisor ≥ floor DP
//                 (exact Decimal arithmetic — no float, no rounding
//                 at the boundary; the DISPLAYED floor is the exact
//                 quotient rounded UP to the centavo, the smallest
//                 2dp price that clears).
//
// The divisor is a single ERP setting (Settings → storeCatalogue →
// floorDivisor). INTERIM value 0.95 = the 2% withholding (BIR 2307)
// buffer + the 3% non-VAT percentage tax, enforced for every public
// line until the accountant/RDO answer lands (§4.7/§6.6 item 4);
// afterwards the setting follows the answer (÷0.98 if no percentage
// tax applies). The fail-safe is the stricter floor, never no floor,
// in two layers: a stored value the settings schema rejects (not a
// decimal string, or out of range read as a float) fails CLOSED at
// the settings loader — the snapshot parse throws, so the catalogue
// save or publish that needed the floor does not proceed at all; and
// a value that passes the schema but is out of the floor's exact
// Decimal range (0, 1] falls back to the interim divisor in
// parseFloorDivisor below.
//
// Enforcement points (this module is the only mechanism):
//   - catalogue SAVE (store-catalogue/service writeRecord): a save
//     that sets the price or the price state, creates the record, or
//     relinks the record to a different Item, may not land a
//     FIRM/INDICATIVE price under the floor — for any actor,
//     Approvers included. There is NO override (AT-F1/F2/F4).
//   - catalogue PUBLISH (service computeIssues): a stored price under
//     the CURRENT floor is a blocking issue, so no publish path —
//     publish, explicit publish, unhide, the website toggle — can
//     carry a below-floor price live (AT-F3). The floor can rise
//     under a stored price (a pricier list lands; the divisor drops);
//     the remedy for a live price is the apply/sweep demotion, never
//     a publish over the floor.
//   - pricelist APPLY (apply.ts): the G-2 attach re-checks the floor
//     against the post-apply governing set before writing; a formula
//     price under the floor is not attached — the ingestionPriceNote
//     carries the data instead (AT-F7).
// Custom ERP customer quotes never come here (N2, §4.7): they are
// negotiated documents, not public lines, and they never write the
// catalogue price (AT-F8).
//
// An Item whose governing set is empty has NO floor (§4.7: it shows
// no price and "has no floor to apply") — itemFloor returns null and
// every check passes. Classifying such an Item (ON_QUOTATION) is
// B5's job, not the floor's.

import { Prisma, type CostRecordStatus } from "@prisma/client";
import { prismaSettingsStore } from "../settings";
import { getSettingsSnapshot } from "../settings/service";
import type { Tx } from "../db";

/** The interim divisor (§4.7): 2% withholding buffer + 3% percentage tax. */
export const INTERIM_FLOOR_DIVISOR = "0.95";

const DAY_MS = 86_400_000;
/** §5.1 record rule 3: a quote older than 45 days is Stale. */
const MAX_QUOTE_AGE_DAYS = 45;

function dayMs(d: Date | null): number | null {
  return d === null ? null : Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/**
 * The stored divisor setting, parsed exactly. Anything unreadable or
 * outside (0, 1] falls back to the interim 0.95 — a corrupt setting
 * must tighten the floor to the plan's fail-safe, never loosen it.
 * (A value the settings schema itself rejects never reaches this
 * function: the loader's snapshot parse throws first — fail-closed
 * at the loader, per the header note.)
 */
export function parseFloorDivisor(raw: unknown): Prisma.Decimal {
  if (typeof raw === "string" || typeof raw === "number") {
    const text = String(raw).trim();
    if (/^\d+(\.\d+)?$/.test(text)) {
      const value = new Prisma.Decimal(text);
      if (value.greaterThan(0) && value.lessThanOrEqualTo(1)) return value;
    }
  }
  return new Prisma.Decimal(INTERIM_FLOOR_DIVISOR);
}

/** The minimal cost-record shape the governing screen reads. */
export type GoverningCostRecord = {
  status: CostRecordStatus | string;
  dp: Prisma.Decimal;
  quoteDate: Date | null;
  validUntil: Date | null;
};

/**
 * The §5.1 governing screen at record level: ACTIVE, both dates
 * present (rule 1), not past valid_until (rule 2 — Stale), quote
 * 0–45 days old (rule 3 — Stale; a future-dated quote cannot govern).
 * This is the same screen B3's §3.1.2 snapshot uses — one mechanism,
 * shared so the floor's governing DP and the affected computation's
 * governing DP can never drift apart.
 */
export function governingCostRecords<T extends GoverningCostRecord>(records: readonly T[], today: Date): T[] {
  const todayMs = dayMs(today)!;
  return records.filter((r) => {
    if (r.status !== "ACTIVE") return false;
    if (!r.quoteDate || !r.validUntil) return false;
    if (dayMs(r.validUntil)! < todayMs) return false;
    const age = todayMs - dayMs(r.quoteDate)!;
    return age >= 0 && age <= MAX_QUOTE_AGE_DAYS * DAY_MS;
  });
}

/** Floor DP (§4.7's one rule): the highest DP in the governing set. */
export function highestGoverningDp(records: readonly GoverningCostRecord[], today: Date): Prisma.Decimal | null {
  let governing: Prisma.Decimal | null = null;
  for (const r of governingCostRecords(records, today)) {
    if (!governing || r.dp.greaterThan(governing)) governing = r.dp;
  }
  return governing;
}

/**
 * The floor price as staff see it: the exact quotient DP ÷ divisor
 * rounded UP to the centavo — the smallest 2dp price that clears.
 * (The binding check is priceClearsFloor's exact comparison; this
 * value is for messages and display, and never understates the floor.)
 */
export function floorPriceFor(governingDp: Prisma.Decimal, divisor: Prisma.Decimal): Prisma.Decimal {
  return governingDp.div(divisor).mul(100).ceil().div(100);
}

/** The exact floor test: price ≥ DP ÷ divisor ⟺ price × divisor ≥ DP. */
export function priceClearsFloor(price: Prisma.Decimal, governingDp: Prisma.Decimal, divisor: Prisma.Decimal): boolean {
  return price.mul(divisor).greaterThanOrEqualTo(governingDp);
}

export type ItemFloor = {
  governingDp: Prisma.Decimal;
  divisor: Prisma.Decimal;
  /** floorPriceFor(governingDp, divisor) — the displayed minimum. */
  floorPrice: Prisma.Decimal;
};

/** The live divisor setting, read inside the caller's transaction. */
export async function readFloorDivisor(tx: Tx): Promise<Prisma.Decimal> {
  const snap = await getSettingsSnapshot(prismaSettingsStore(tx));
  return parseFloorDivisor(snap.settings.storeCatalogue.floorDivisor);
}

/**
 * The Item's floor inside the caller's transaction, or null when the
 * governing set is empty (no floor applies, §4.7). Pass `divisor` to
 * reuse a setting already read in this transaction.
 */
export async function itemFloor(
  tx: Tx,
  itemId: string,
  opts?: { today?: Date; divisor?: Prisma.Decimal },
): Promise<ItemFloor | null> {
  const records = await tx.itemCostRecord.findMany({ where: { itemId, status: "ACTIVE" } });
  const governingDp = highestGoverningDp(records, opts?.today ?? new Date());
  if (!governingDp) return null;
  const divisor = opts?.divisor ?? (await readFloorDivisor(tx));
  return { governingDp, divisor, floorPrice: floorPriceFor(governingDp, divisor) };
}

export type FloorCheck = { ok: true; floor: ItemFloor | null } | { ok: false; floor: ItemFloor };

/** Check one proposed public price against the Item's floor. */
export async function checkItemPriceFloor(
  tx: Tx,
  itemId: string,
  price: Prisma.Decimal,
  opts?: { today?: Date; divisor?: Prisma.Decimal },
): Promise<FloorCheck> {
  const floor = await itemFloor(tx, itemId, opts);
  if (!floor) return { ok: true, floor: null };
  return priceClearsFloor(price, floor.governingDp, floor.divisor)
    ? { ok: true, floor }
    : { ok: false, floor };
}

/** ₱ formatting for floor messages (₱2,105.27). */
export function formatPesos(value: Prisma.Decimal): string {
  const text = value.toFixed(2);
  const [whole, frac] = text.split(".");
  const grouped = (whole ?? text).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return frac ? `₱${grouped}.${frac}` : `₱${grouped}`;
}
