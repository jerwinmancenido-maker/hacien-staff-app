// Pure helpers for the Home Sales section (month windows, change %, axis
// labels, top customers). No DB — unit-tested. "Sales" counts confirmed
// sales orders (OPEN or CLOSED, HACIEN own-company only) by SO date at the
// order's gross contract price. The Billed figures keep the Non-VAT meter
// definition: non-voided billings by invoiceDate (see
// src/lib/services/non-vat.ts). The app has no credit-note documents; customer
// credit from unapplied collections does not reduce billed sales.

import { formatCompactPesoLimit } from "./nonVatCopy";
import { formatPesoWhole, isoDate, manilaToday } from "../format";
import { fromScaled, toScaled } from "../quotes/calc";
import { can, type PermissionUser } from "../permissions";

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** Admin / Approver (`manage_billing`) — Staff and Viewer do not see Sales. */
export function canShowHomeSales(user: PermissionUser): boolean {
  return can(user, "manage_billing");
}

export type MonthKey = string; // YYYY-MM

/** Manila calendar YYYY-MM for `now`. */
export function manilaMonthKey(now: Date = new Date()): MonthKey {
  return isoDate(manilaToday(now)).slice(0, 7);
}

/** Shift a YYYY-MM key by `delta` months (negative = earlier). */
export function shiftMonthKey(key: MonthKey, delta: number): MonthKey {
  const [ys, ms] = key.split("-");
  const y = Number(ys);
  const m = Number(ms);
  const idx = y * 12 + (m - 1) + delta;
  const yy = Math.floor(idx / 12);
  const mm = (idx % 12) + 1;
  return `${yy}-${String(mm).padStart(2, "0")}`;
}

/** Last `n` Manila calendar months ending at the month containing `now` (inclusive). */
export function lastNMonthKeys(now: Date, n: number): MonthKey[] {
  const end = manilaMonthKey(now);
  const keys: MonthKey[] = [];
  for (let i = n - 1; i >= 0; i--) keys.push(shiftMonthKey(end, -i));
  return keys;
}

export function monthKeyBounds(key: MonthKey): { fromYmd: string; toYmd: string } {
  const [ys, ms] = key.split("-");
  const y = Number(ys);
  const m = Number(ms);
  const fromYmd = `${key}-01`;
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const toYmd = `${key}-${String(lastDay).padStart(2, "0")}`;
  return { fromYmd, toYmd };
}

/** Short month label; include the year when the year changes vs the previous bar. */
export function salesMonthLabel(key: MonthKey, prevKey: MonthKey | null): { short: string; showYear: boolean; year: number } {
  const [ys, ms] = key.split("-");
  const year = Number(ys);
  const month = Number(ms);
  const short = SHORT_MONTHS[month - 1] ?? key;
  const prevYear = prevKey ? Number(prevKey.slice(0, 4)) : null;
  return { short, showYear: prevYear !== null && prevYear !== year, year };
}

/** Phase 1b B25: the percent cap for the small-prior chip — a single
 * constant so the wording can change in one place. */
export const PCT_CAP = 999;

/**
 * Change vs a prior period (plain wording, no colour / arrows).
 * - prior is 0 or missing → "—" (caller may hide the chip entirely when both are 0)
 * - prior under ₱10,000 (B25, Jerwin: "can both?") → BOTH the peso change
 *   and the percent: "+₱26,224 · Up 262%"; the percent is capped at
 *   PCT_CAP with a "+" ("Up 999%+") instead of a huge number
 * - prior ₱10,000 or more and |%| over 999 → "—" (hide the noisy chip)
 * - equal → "Same"
 * - otherwise "Up N%" / "Down N%" (integer %, floored toward zero)
 */
export function salesChangeVsLastMonth(
  thisMonth: number | string,
  lastMonth: number | string,
): { label: string; tone: "up" | "down" | "flat" | "none" } {
  const cur = typeof thisMonth === "number" ? thisMonth : Number(thisMonth);
  const prev = typeof lastMonth === "number" ? lastMonth : Number(lastMonth);
  if (!Number.isFinite(prev) || prev === 0) return { label: "—", tone: "none" };
  if (!Number.isFinite(cur)) return { label: "—", tone: "none" };
  if (prev < 0) return { label: "—", tone: "none" };
  // B25: a tiny prior baseline used to hide the chip (the "Up 13111%"
  // problem). Jerwin asked for both figures instead: the peso change in
  // full, and the percent capped at PCT_CAP.
  if (Math.abs(prev) < 10_000) {
    const diff = cur - prev;
    if (diff === 0) return { label: "Same", tone: "flat" };
    const pctSmall = (diff / prev) * 100;
    const roundedSmall = pctSmall > 0 ? Math.floor(pctSmall) : Math.ceil(pctSmall);
    const pesoPart = diff > 0 ? "+" + formatPesoWhole(diff) : formatPesoWhole(diff);
    if (Math.abs(roundedSmall) > PCT_CAP) {
      return { label: pesoPart + " · " + (diff > 0 ? "Up " : "Down ") + PCT_CAP + "%+", tone: diff > 0 ? "up" : "down" };
    }
    if (roundedSmall === 0) {
      return {
        label: pesoPart + " · " + (diff > 0 ? "Up under 1%" : "Down under 1%"),
        tone: diff > 0 ? "up" : "down",
      };
    }
    return {
      label: pesoPart + " · " + (roundedSmall > 0 ? "Up " + roundedSmall + "%" : "Down " + Math.abs(roundedSmall) + "%"),
      tone: roundedSmall > 0 ? "up" : "down",
    };
  }
  const pct = ((cur - prev) / prev) * 100;
  if (pct === 0) return { label: "Same", tone: "flat" };
  const rounded = pct > 0 ? Math.floor(pct) : Math.ceil(pct);
  if (Math.abs(rounded) > 999) return { label: "—", tone: "none" };
  if (rounded > 0) return { label: `Up ${rounded}%`, tone: "up" };
  if (rounded < 0) return { label: `Down ${Math.abs(rounded)}%`, tone: "down" };
  // Non-zero but rounds to 0 (e.g. 0.4%) — treat as flat.
  return { label: "Same", tone: "flat" };
}

/** Manila calendar day-of-month (1–31) for `now`. */
export function manilaDayOfMonth(now: Date = new Date()): number {
  return Number(isoDate(manilaToday(now)).slice(8, 10));
}

/** Last calendar day of a YYYY-MM month key. */
export function monthKeyLastDay(key: MonthKey): number {
  const [ys, ms] = key.split("-");
  return new Date(Date.UTC(Number(ys), Number(ms), 0)).getUTCDate();
}

/**
 * Inclusive end YYYY-MM-DD for “same days” in `monthKey`, capped to that
 * month’s last day (e.g. day 31 in February → Feb 28/29).
 */
export function sameDaysEndYmd(monthKey: MonthKey, dayOfMonth: number): string {
  const day = Math.max(1, Math.trunc(dayOfMonth));
  const capped = Math.min(day, monthKeyLastDay(monthKey));
  return `${monthKey}-${String(capped).padStart(2, "0")}`;
}

/**
 * MTD vs same-days-of-prior-month chip for Billed / Collected KPIs.
 * - both ₱0 → null (no chip; never “Down 100%”)
 * - prior > 0 → Up/Down/Same, plus a caption naming its basis (findings 140, 230)
 * - prior is 0 with a current amount → honest no-comparison caption, never a vs-zero fact
 */
export function mtdVsSameDaysChip(
  thisMtd: number | string,
  priorSameDays: number | string,
  priorMonthKey: MonthKey,
  dayOfMonth: number,
): { change: { label: string; tone: "up" | "down" | "flat" | "none" }; vsCaption: string } | null {
  const cur = typeof thisMtd === "number" ? thisMtd : Number(thisMtd);
  const prev = typeof priorSameDays === "number" ? priorSameDays : Number(priorSameDays);
  const curN = Number.isFinite(cur) ? cur : 0;
  const prevN = Number.isFinite(prev) ? prev : 0;
  if (curN === 0 && prevN === 0) return null;

  const endYmd = sameDaysEndYmd(priorMonthKey, dayOfMonth);
  const [ys, ms, ds] = endYmd.split("-");
  const short = SHORT_MONTHS[Number(ms) - 1] ?? priorMonthKey;
  const dayNum = Number(ds);
  void ys;
  const vsCaption =
    prevN === 0
      ? `no amount in the same days last month, by ${short} ${dayNum}`
      : `vs ${formatCompactPesoWhole(prevN)} in the same days last month, by ${short} ${dayNum}`;
  return { change: salesChangeVsLastMonth(curN, prevN), vsCaption };
}

/** Axis / bar short labels like ₱500K / ₱1.0M / ₱274K (compact, always with ₱). */
export function formatSalesAxisPeso(amount: number): string {
  const n = Math.abs(Number(amount));
  if (!Number.isFinite(n) || n <= 0) return "₱0";
  // Prefer one decimal on whole millions so 1_000_000 → ₱1.0M (brief example).
  if (n >= 1_000_000 && Number.isInteger(n / 1_000_000)) {
    return `₱${(n / 1_000_000).toFixed(1)}M`;
  }
  if (n >= 1_000 && n < 1_000_000 && Number.isInteger(n / 1_000)) {
    return `₱${n / 1_000}K`;
  }
  // Near-thousand amounts (e.g. 274_400) → round to whole ₱K for bar labels.
  if (n >= 1_000 && n < 1_000_000) {
    const k = Math.round(n / 1_000);
    if (k >= 1000) return `₱${(k / 1000).toFixed(1)}M`;
    return `₱${k}K`;
  }
  return formatCompactPesoLimit(n);
}

/** Default Y max when every month is 0 / empty (keeps 2 clean gridlines, no NaN). */
export const SALES_AXIS_EMPTY_MAX = 1_000;

/**
 * Clean round ceiling just above `maxAmount` for the Sales chart Y scale.
 * e.g. 274_000 → 300_000. Zero / non-finite → {@link SALES_AXIS_EMPTY_MAX}.
 */
export function niceSalesMax(maxAmount: number): number {
  const n = Number(maxAmount);
  if (!Number.isFinite(n) || n <= 0) return SALES_AXIS_EMPTY_MAX;
  const exp = Math.floor(Math.log10(n));
  const base = 10 ** exp;
  const frac = n / base;
  // Steps dense enough that 274K → 300K (not 500K).
  const steps = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
  const niceFrac = steps.find((s) => s >= frac - 1e-12) ?? 10;
  const nice = niceFrac * base;
  return Number.isFinite(nice) && nice > 0 ? nice : SALES_AXIS_EMPTY_MAX;
}

/**
 * Y gridlines for the Sales line chart: ⅓, ⅔, and the nice max
 * (zero is drawn separately). e.g. 300K → [100K, 200K, 300K].
 */
export function salesAxisTicks(maxAmount: number): number[] {
  const nice = niceSalesMax(maxAmount);
  // Prefer exact thirds when the nice max divides cleanly (300K → 100/200/300).
  if (nice % 3 === 0) {
    const third = nice / 3;
    return [third, third * 2, nice];
  }
  const third = nice / 3;
  const twoThirds = (2 * nice) / 3;
  if (third > 0 && twoThirds < nice) return [third, twoThirds, nice];
  return [nice];
}

/** @deprecated Prefer {@link mtdVsSameDaysChip}; kept for older call sites/tests. */
export function salesVsLastMonthCaption(lastMonthAmount: number | string, lastMonthKey: MonthKey): string {
  const [ys, ms] = lastMonthKey.split("-");
  const month = Number(ms);
  const short = SHORT_MONTHS[month - 1] ?? lastMonthKey;
  const year = Number(ys);
  void year;
  const n = typeof lastMonthAmount === "number" ? lastMonthAmount : Number(lastMonthAmount);
  const amount = Number.isFinite(n) ? formatCompactPesoWhole(n) : "₱0";
  return `vs ${amount} in ${short}`;
}

/** Whole-peso ₱ for KPI captions (₱145,000). */
export function formatWholePeso(amount: number | string): string {
  const n = typeof amount === "number" ? amount : Number(amount);
  return formatCompactPesoWhole(Number.isFinite(n) ? n : 0);
}

function formatCompactPesoWhole(amount: number): string {
  const n = Math.abs(Number(amount));
  if (!Number.isFinite(n)) return "₱0";
  return `₱${new Intl.NumberFormat("en-PH", { maximumFractionDigits: 0 }).format(Math.round(n))}`;
}

/**
 * Red overdue chip for the "Owed by customers" KPI.
 * - all open billings past due → "All overdue"
 * - some past due → "N overdue"
 * - none → null (no chip)
 */
export function owedOverdueChip(
  overdueCount: number,
  openCount: number,
): { label: string; tone: "overdue" } | null {
  const overdue = Math.max(0, Math.trunc(Number(overdueCount) || 0));
  const open = Math.max(0, Math.trunc(Number(openCount) || 0));
  if (overdue <= 0) return null;
  if (open > 0 && overdue >= open) return { label: "All overdue", tone: "overdue" };
  return { label: `${overdue} overdue`, tone: "overdue" };
}

/** "Nov 2025 – Oct 2026" range under the Sales section. */
export function salesMonthsRangeLabel(months: readonly { key: MonthKey; shortLabel: string }[]): string {
  if (months.length === 0) return "";
  const first = months[0]!;
  const last = months[months.length - 1]!;
  const firstYear = first.key.slice(0, 4);
  const lastYear = last.key.slice(0, 4);
  return `${first.shortLabel} ${firstYear} – ${last.shortLabel} ${lastYear}`;
}

/** Empty Sales chart: no ₱ axis labels / gridlines (month labels + zero bars only). */
export function salesChartAxisTicks(empty: boolean, ticks: readonly number[]): number[] {
  return empty ? [] : [...ticks];
}

export type SalesCustomerTotal = {
  customerId: string;
  name: string;
  amount: string; // ₱ string with cents
};

/**
 * Top `limit` customers by billed amount (desc). Ties break by name (asc) then
 * id so the list is stable. Returns fewer than `limit` when there aren't enough.
 */
export function topSalesCustomers(
  rows: readonly SalesCustomerTotal[],
  limit = 3,
): SalesCustomerTotal[] {
  const sorted = [...rows].sort((a, b) => {
    const ac = toScaled(a.amount, 2);
    const bc = toScaled(b.amount, 2);
    if (ac !== bc) return ac > bc ? -1 : 1;
    const byName = a.name.localeCompare(b.name, "en");
    if (byName !== 0) return byName;
    return a.customerId.localeCompare(b.customerId);
  });
  return sorted.slice(0, limit).filter((r) => toScaled(r.amount, 2) > 0n);
}

export function sumSalesAmounts(amounts: readonly string[]): string {
  let cents = 0n;
  for (const a of amounts) cents += toScaled(a, 2);
  return fromScaled(cents, 2);
}

/** A confirmed sale: the order stands (OPEN or CLOSED). VOID never counts. */
export function isConfirmedSalesOrderStatus(status: string): boolean {
  return status === "OPEN" || status === "CLOSED";
}

/** One confirmed-SO row, already filtered (status + own-company) by the loader. */
export type ConfirmedSalesRow = {
  /** Manila calendar day of the SO date, YYYY-MM-DD. */
  ymd: string;
  /** Gross contract price (₱ string with cents). */
  amount: string;
  customerId: string;
  customerName: string;
};

export type ConfirmedSalesSummary = {
  /** Total per month key (only the requested keys are present). */
  byMonth: Map<MonthKey, string>;
  /** Same calendar days of the prior month as MTD so far. */
  lastMonthSameDays: string;
  /** Tax-year totals per customer (rows outside the year window ignored). */
  byCustomer: SalesCustomerTotal[];
  /** Tax-year total of the rows (₱ string with cents). */
  thisYear: string;
};

/**
 * Bucket confirmed-SO rows into month totals, the prior-month same-days
 * slice, and tax-year customer totals. Pure — the loader supplies rows that
 * already passed the confirmed-status + own-company filter.
 */
export function summarizeConfirmedSales(
  rows: readonly ConfirmedSalesRow[],
  opts: {
    monthKeys: readonly MonthKey[];
    lastMonthKey: MonthKey;
    priorSameDaysEnd: string;
    yearStartYmd: string;
    yearEndYmd: string; // exclusive
  },
): ConfirmedSalesSummary {
  const byMonthCents = new Map<MonthKey, bigint>();
  for (const k of opts.monthKeys) byMonthCents.set(k, 0n);
  let lastMonthSameDaysCents = 0n;
  const byCustomerCents = new Map<string, { name: string; cents: bigint }>();
  let yearCents = 0n;

  for (const r of rows) {
    const key = r.ymd.slice(0, 7) as MonthKey;
    const cents = toScaled(r.amount, 2);
    if (byMonthCents.has(key)) byMonthCents.set(key, (byMonthCents.get(key) ?? 0n) + cents);
    if (key === opts.lastMonthKey && r.ymd <= opts.priorSameDaysEnd) {
      lastMonthSameDaysCents += cents;
    }
    if (r.ymd >= opts.yearStartYmd && r.ymd < opts.yearEndYmd) {
      yearCents += cents;
      const cur = byCustomerCents.get(r.customerId) ?? { name: r.customerName, cents: 0n };
      cur.cents += cents;
      byCustomerCents.set(r.customerId, cur);
    }
  }

  const byMonth = new Map<MonthKey, string>();
  for (const [k, cents] of byMonthCents) byMonth.set(k, fromScaled(cents, 2));
  return {
    byMonth,
    lastMonthSameDays: fromScaled(lastMonthSameDaysCents, 2),
    byCustomer: [...byCustomerCents.entries()].map(([customerId, v]) => ({
      customerId,
      name: v.name,
      amount: fromScaled(v.cents, 2),
    })),
    thisYear: fromScaled(yearCents, 2),
  };
}

/**
 * Confirmed-but-not-yet-billed total: per order, the gross contract price
 * minus its non-VOID billings, floored at ₱0 per order (an over-billed order
 * never drags the total down). Orders count once, whatever their billing
 * state — this is a remainder, not a second counting of sales.
 */
export function unbilledConfirmedTotal(
  orders: readonly { contractPrice: string; billedAmounts: readonly string[] }[],
): string {
  let total = 0n;
  for (const o of orders) {
    let remaining = toScaled(o.contractPrice, 2);
    for (const b of o.billedAmounts) remaining -= toScaled(b, 2);
    if (remaining > 0n) total += remaining;
  }
  return fromScaled(total, 2);
}

/**
 * Confirmed-SO gross total inside one YMD window [startYmd, endYmd).
 * Pure — the loader supplies rows that already passed the confirmed-status
 * + own-company filter. Used for the tax-year Sales total that the Billed
 * (Year) percent compares against.
 */
export function confirmedSalesTotalInWindow(
  rows: readonly { ymd: string; amount: string }[],
  startYmd: string,
  endYmd: string,
): string {
  let cents = 0n;
  for (const r of rows) {
    if (r.ymd >= startYmd && r.ymd < endYmd) cents += toScaled(r.amount, 2);
  }
  return fromScaled(cents, 2);
}

/** "N orders" / "1 order" sub-line for the Sales KPI. */
export function salesOrderCountLabel(count: number): string {
  const n = Math.max(0, Math.trunc(Number(count) || 0));
  return n === 1 ? "1 order" : `${n.toLocaleString("en-US")} orders`;
}

/** Sales card YTD sub-line from confirmed SO gross (calendar year). */
export function salesYtdCaption(amount: string | number): string {
  return `${formatWholePeso(amount)} this year`;
}

/**
 * Billed (Year) vs confirmed-SO sales: "₱X of ₱Y billed (Z%)".
 * X = non-void billings in the SETTINGS TAX year (the Non-VAT meter figure);
 * Y = confirmed SO value in the SAME tax-year window — the two sides always
 * describe one period, even when the tax-year setting lags the calendar
 * year. Never divides by zero (Y ≤ 0 → 0%). Billings and SOs are summed
 * separately — no double count.
 */
export function billedOfConfirmedSalesLabel(
  billedYtd: string | number,
  salesYtd: string | number,
): string {
  const billed = typeof billedYtd === "number" ? billedYtd : Number(billedYtd);
  const sales = typeof salesYtd === "number" ? salesYtd : Number(salesYtd);
  const x = Number.isFinite(billed) && billed > 0 ? billed : 0;
  const y = Number.isFinite(sales) && sales > 0 ? sales : 0;
  const pct = y <= 0 ? 0 : Math.floor((x / y) * 100);
  return `${formatWholePeso(x)} of ${formatWholePeso(y)} billed (${pct}%)`;
}

/**
 * Sum peso amounts into Manila month buckets (only requested keys).
 * Used for the chart's billed series (invoiceDate → YYYY-MM).
 */
export function sumAmountsByMonthKey(
  rows: readonly { ymd: string; amount: string }[],
  monthKeys: readonly MonthKey[],
): Map<MonthKey, string> {
  const cents = new Map<MonthKey, bigint>();
  for (const k of monthKeys) cents.set(k, 0n);
  for (const r of rows) {
    const key = r.ymd.slice(0, 7) as MonthKey;
    if (!cents.has(key)) continue;
    cents.set(key, (cents.get(key) ?? 0n) + toScaled(r.amount, 2));
  }
  const out = new Map<MonthKey, string>();
  for (const [k, c] of cents) out.set(k, fromScaled(c, 2));
  return out;
}

/** Chart Y max considers both Sales and Billed series. */
export function salesChartSeriesMax(
  months: readonly { amount: string; billedAmount?: string }[],
): number {
  let max = 0;
  for (const m of months) {
    const a = Number(m.amount);
    const b = Number(m.billedAmount ?? 0);
    if (Number.isFinite(a) && a > max) max = a;
    if (Number.isFinite(b) && b > max) max = b;
  }
  return max;
}

export function isSalesEmpty(
  months: readonly { amount: string; billedAmount?: string }[],
): boolean {
  return months.every(
    (m) =>
      toScaled(m.amount, 2) <= 0n && toScaled(m.billedAmount ?? "0.00", 2) <= 0n,
  );
}

export type HomeSalesMonth = {
  key: MonthKey;
  shortLabel: string;
  /** Year shown under/beside the short label when the year changes. */
  yearLabel: string | null;
  /** Confirmed SO gross for the Manila month. */
  amount: string;
  /** Non-void billings by invoiceDate for the same Manila month. */
  billedAmount: string;
  isCurrent: boolean;
  /** True for the in-progress Manila month (hollow point / dashed segment). */
  isPartial: boolean;
};

export type HomeSalesCustomer = {
  customerId: string;
  name: string;
  amount: string;
  href: string;
};

export type HomeSales = {
  href: string;
  months: HomeSalesMonth[];
  /** Last 6 months (narrow view); same objects as a slice of `months`. */
  monthsNarrow: HomeSalesMonth[];
  thisMonth: string;
  /** Prior calendar month total (full month; chart / legacy). */
  lastMonth: string;
  /** Same calendar days of prior month as MTD so far (KPI compare). */
  lastMonthSameDays: string;
  /** Manila day-of-month used for same-days compare. */
  mtdDay: number;
  change: { label: string; tone: "up" | "down" | "flat" | "none" };
  /** null when both MTD and same-days prior are ₱0 (no chip). */
  mtdChip: { change: { label: string; tone: "up" | "down" | "flat" | "none" }; vsCaption: string } | null;
  /** Confirmed-SO total for the CALENDAR year (same window as top customers). */
  thisYear: string;
  /**
   * Confirmed-SO total for the SETTINGS TAX year — the denominator of the
   * Billed (Year) "of ₱Y billed" compare, whose numerator is the tax-year
   * Non-VAT meter figure. Kept apart from `thisYear` so the percent never
   * mixes the calendar and tax windows.
   */
  salesYtdTaxYear: string;
  topCustomers: HomeSalesCustomer[];
  empty: boolean;
  axisTicks: number[];
  /** e.g. "Nov 2025 – Oct 2026" under the Sales card. */
  rangeLabel?: string;
  /**
   * Billing-based figures for the Billed KPI cards. These keep the Non-VAT
   * source (non-VOID billings by invoiceDate); the YTD total reuses
   * getGrossSalesYtd, so the Non-VAT lockstep applies ONLY to Billed (Year).
   */
  billedThisMonth: string;
  billedMtdChip: { change: { label: string; tone: "up" | "down" | "flat" | "none" }; vsCaption: string } | null;
  billedThisYear: string;
  /** Confirmed own-company orders not yet billed (per-order remainder, ≥ 0). */
  unbilledConfirmed: string;
  /** Confirmed SO count dated this Manila month (Sales KPI sub-line). */
  orderCount: number;
};
