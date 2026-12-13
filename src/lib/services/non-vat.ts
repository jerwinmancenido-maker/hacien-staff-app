// ₱3M non-VAT threshold meter: gross sales so far this tax year vs the limit in
// Settings → Tax year, with warnings at the two configured percentages.
//
// Gross sales = sum of non-voided Part 5 billing `amount` values (booklet totals),
// dated by `invoiceDate` in the tax year [Jan 1 00:00 PHT, Jan 1 next year).
// Withholding (2307) does not reduce gross; collections are not counted again.

import type { Settings } from "../settings/schema";
import { db } from "../db";
import { money } from "../documents/common";
import { addDays, manilaToday, manilaYearStart } from "../format";
import { fromScaled, toScaled } from "../quotes/calc";

export interface GrossSalesSource {
  /** Gross sales (₱, booklet billing totals, not voided) dated in [from, to). */
  grossSalesBetween(from: Date, to: Date): Promise<number>;
}

/**
 * Sum billing amount strings with exact cent math. Convert to number only here
 * (once) for the meter — never float-accumulate.
 */
export function sumGrossSalesAmounts(amounts: readonly string[]): number {
  let cents = 0n;
  for (const a of amounts) {
    cents += toScaled(a, 2);
  }
  if (cents <= 0n) return 0;
  return Number(fromScaled(cents, 2));
}

/** Live source: non-voided Billing.amount rows whose invoiceDate is in [from, to). */
export const billingsGrossSales: GrossSalesSource = {
  async grossSalesBetween(from, to) {
    const rows = await db.billing.findMany({
      where: {
        status: { not: "VOID" },
        invoiceDate: { gte: from, lt: to },
      },
      select: { amount: true },
    });
    return sumGrossSalesAmounts(rows.map((r) => money(r.amount)));
  },
};

/**
 * Start of Jan 1 of `year` in Manila, as a UTC instant. Delegates to
 * format.ts (the one timezone config point, census F15). Asia/Manila
 * is UTC+8 year-round in the tz database for every year this meter
 * can see, so the result equals the old fixed-offset math exactly —
 * the unit tests pin the equality across 2015–2040.
 */
export function taxYearStart(year: number): Date {
  return manilaYearStart(year);
}

/**
 * Upper bound for YTD queries against `@db.Date` invoiceDate values (stored as
 * 00:00 UTC of the calendar day). Caps at the start of the next Asia/Manila
 * calendar day so a billing dated "today" still counts before 08:00 PHT, when
 * `now` is still on the previous UTC calendar day.
 */
export function grossSalesYtdEnd(now: Date, taxYearEnd: Date): Date {
  const endOfCurrentPhtDay = addDays(manilaToday(now), 1);
  return endOfCurrentPhtDay < taxYearEnd ? endOfCurrentPhtDay : taxYearEnd;
}

/** Gross sales from Jan 1 of the tax year through the current PHT day (or the year's end). */
export async function getGrossSalesYtd(
  year: number,
  now: Date = new Date(),
  source: GrossSalesSource = billingsGrossSales,
): Promise<number> {
  const from = taxYearStart(year);
  const end = taxYearStart(year + 1);
  if (now <= from) return 0;
  const to = grossSalesYtdEnd(now, end);
  const total = await source.grossSalesBetween(from, to);
  return Number.isFinite(total) && total > 0 ? total : 0;
}

export type NonVatLevel = "ok" | "first" | "second" | "over";

export type NonVatMeter = {
  year: number;
  used: number;
  limit: number;
  /** Exact share of the limit used, in percent (may exceed 100). */
  pct: number;
  /** For display: one decimal, rounded down so it never shows a warning % early. */
  pctLabel: string;
  /** Bar width, 0–100. */
  barPct: number;
  level: NonVatLevel;
  warnFirstPct: number;
  warnSecondPct: number;
};

/**
 * One-decimal percent label, floored (not rounded) so 69.95% → "69.9%" and never
 * shows a warning threshold early (e.g. "70.0%" on a still-green bar).
 * Shared by the sidebar meter and the billing home card.
 */
export function formatNonVatPctLabel(pct: number): string {
  return `${(Math.floor(pct * 10) / 10).toFixed(1)}%`;
}

/**
 * Fields the meter needs from Settings → Tax year (ignores
 * method/holidays/books). isVatRegistered gates the meter itself:
 * the ₱3M ceiling exists only under the non-VAT category.
 */
export type NonVatTaxYear = Pick<
  Settings["taxYear"],
  "year" | "nonVatLimit" | "warnFirstPct" | "warnSecondPct" | "isVatRegistered"
>;

/** Pure: turns gross sales and the tax-year settings into the meter shown in the sidebar. */
export function nonVatMeter(used: number, taxYear: NonVatTaxYear): NonVatMeter {
  const { year, nonVatLimit: limit, warnFirstPct, warnSecondPct } = taxYear;
  const pct = limit > 0 ? (used / limit) * 100 : 0;
  const level: NonVatLevel = pct >= 100 ? "over" : pct >= warnSecondPct ? "second" : pct >= warnFirstPct ? "first" : "ok";
  return {
    year,
    used,
    limit,
    pct,
    pctLabel: formatNonVatPctLabel(pct),
    barPct: Math.min(100, Math.max(0, pct)),
    level,
    warnFirstPct,
    warnSecondPct,
  };
}

export async function getNonVatMeter(
  taxYear: NonVatTaxYear,
  now: Date = new Date(),
  source: GrossSalesSource = billingsGrossSales,
): Promise<NonVatMeter | null> {
  // VAT-registered => no meter (plan section 4.8): the ceiling's
  // premise no longer exists, and the sales source is never read.
  if (taxYear.isVatRegistered) return null;
  return nonVatMeter(await getGrossSalesYtd(taxYear.year, now, source), taxYear);
}

/**
 * Sales milestone messages (Q13 S-46, owner wording, Nov 4 2026).
 * Congratulations only — never a warning, never blocking sales.
 * The 70% / 90% / 100% wording assumes the ₱3,000,000 limit in
 * Settings → Tax year; if that limit changes, these strings need
 * updating too. `ok` (below the first milestone) shows no message.
 */
export const NON_VAT_MESSAGES: Record<NonVatLevel, string | null> = {
  ok: null,
  first: "Great progress! You've reached 70% of ₱3M in sales this year.",
  second: "Almost there! You're at 90% of ₱3M in sales this year. Time to plan for VAT registration.",
  over: "Congratulations! You've reached ₱3M in sales this year. Please check VAT registration with your accountant.",
};
