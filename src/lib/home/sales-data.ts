// Home Sales loaders. "Sales" = confirmed sales orders: OPEN or CLOSED
// (VOID excluded), HACIEN own-company only (businessId null — the entity
// wall), counted once per order at the gross contract price by SO date.
// The Billed KPI figures keep the Non-VAT billing source: non-voided
// Billing.amount by invoiceDate; the Billed (Year) total reuses
// getGrossSalesYtd, so the Non-VAT lockstep applies ONLY to that card.

import { money } from "../documents/common";
import { db } from "../db";
import { getGrossSalesYtd, grossSalesYtdEnd, taxYearStart } from "../services/non-vat";
import { getSettingsSnapshot } from "../settings";
import { ymdToDate } from "../tax/quarters";
import { dateYmd } from "../billing/dates";
import { fromScaled, toScaled } from "../quotes/calc";
import {
  canShowHomeSales,
  confirmedSalesTotalInWindow,
  isSalesEmpty,
  lastNMonthKeys,
  manilaDayOfMonth,
  manilaMonthKey,
  monthKeyBounds,
  mtdVsSameDaysChip,
  salesAxisTicks,
  salesChartSeriesMax,
  salesMonthLabel,
  salesMonthsRangeLabel,
  sameDaysEndYmd,
  shiftMonthKey,
  sumAmountsByMonthKey,
  summarizeConfirmedSales,
  topSalesCustomers,
  unbilledConfirmedTotal,
  type HomeSales,
  type HomeSalesMonth,
  type MonthKey,
} from "./sales";
import { salesOrdersHref } from "./hrefs";
import type { PermissionUser } from "../permissions";

function customerHref(id: string): string {
  return `/customers/${id}`;
}

/**
 * Load the Home Sales section for users with billing access. Returns null when
 * the viewer cannot manage billing (Staff / Viewer).
 */
export async function loadHomeSales(
  user: PermissionUser,
  opts: { now?: Date } = {},
): Promise<HomeSales | null> {
  if (!canShowHomeSales(user)) return null;
  const now = opts.now ?? new Date();
  const { settings } = await getSettingsSnapshot();
  const taxYear = settings.taxYear.year;

  const monthKeys = lastNMonthKeys(now, 12);
  const firstKey = monthKeys[0]!;
  const chartFrom = ymdToDate(monthKeyBounds(firstKey).fromYmd);
  const currentKey = manilaMonthKey(now);
  // "Sales this year" is the Manila CALENDAR year of `now` -- never the
  // settings tax year. The tax year drives only the Non-VAT meter (the
  // Billed (Year) figure via getGrossSalesYtd below); if the setting is
  // not rolled over in January, Sales must still show the current year.
  const salesYear = Number(currentKey.slice(0, 4));
  const yearFrom = taxYearStart(salesYear);
  const taxYearFrom = taxYearStart(taxYear);
  // One fetch window covering the 12-month chart, the calendar-year Sales
  // total and the tax-year Sales total (salesYtdTaxYear below): the earliest
  // of the three starts bounds the SO query, and each total then buckets
  // its own window by SO date.
  const from = [chartFrom, yearFrom, taxYearFrom].reduce((a, b) => (a < b ? a : b));
  const to = grossSalesYtdEnd(now, taxYearStart(Math.max(salesYear, taxYear) + 1));
  const lastMonthKey = shiftMonthKey(currentKey, -1);
  const mtdDay = manilaDayOfMonth(now);
  const priorSameDaysEnd = sameDaysEndYmd(lastMonthKey, mtdDay);

  // Billings window: last 12 Manila months (chart) through end of current
  // month. Same non-void / invoiceDate filter as Non-VAT; also feeds Billed
  // (Mon) + same-days chip from the current / prior month slices.
  const billedFrom = chartFrom;
  const billedTo = ymdToDate(monthKeyBounds(shiftMonthKey(currentKey, 1)).fromYmd);

  const [soRows, billingRows, billedThisYear, unbilledRows] = await Promise.all([
    // Confirmed orders only: OPEN or CLOSED (VOID excluded), own-company
    // (businessId null). Amount = contractPrice, the order's gross total.
    db.salesOrder.findMany({
      where: {
        status: { in: ["OPEN", "CLOSED"] },
        businessId: null,
        date: { gte: from, lt: to },
      },
      select: {
        contractPrice: true,
        date: true,
        customerId: true,
        customer: { select: { id: true, name: true } },
      },
    }),
    // Non-void billings by invoiceDate — chart billed series + Billed (Mon).
    db.billing.findMany({
      where: {
        status: { not: "VOID" },
        invoiceDate: { gte: billedFrom, lt: billedTo },
      },
      select: { amount: true, invoiceDate: true },
    }),
    // Same YTD total as the Non-VAT meter (identical helper + source).
    getGrossSalesYtd(taxYear, now),
    // Every confirmed own-company order with its non-VOID billings, for the
    // "confirmed orders not yet billed" remainder on the Billed (Year) card.
    db.salesOrder.findMany({
      where: { status: { in: ["OPEN", "CLOSED"] }, businessId: null },
      select: {
        contractPrice: true,
        billings: { where: { status: { not: "VOID" } }, select: { amount: true } },
      },
    }),
  ]);

  const soMapped = soRows.map((r) => ({
    ymd: dateYmd(r.date),
    amount: money(r.contractPrice),
    customerId: r.customerId,
    customerName: r.customer.name,
  }));

  const summary = summarizeConfirmedSales(soMapped, {
    monthKeys,
    lastMonthKey,
    priorSameDaysEnd,
    yearStartYmd: `${salesYear}-01-01`,
    yearEndYmd: `${salesYear + 1}-01-01`,
  });

  // Confirmed SO sales in the SETTINGS TAX-YEAR window — the denominator
  // of the Billed (Year) "of ₱Y billed" line. The numerator is the tax-year
  // meter figure (getGrossSalesYtd), so the percent compares sales of that
  // same period, never the calendar-year total the Sales card shows.
  const salesYtdTaxYear = confirmedSalesTotalInWindow(
    soMapped,
    `${taxYear}-01-01`,
    `${taxYear + 1}-01-01`,
  );

  const billingMapped = billingRows.map((r) => ({
    ymd: dateYmd(r.invoiceDate),
    amount: money(r.amount),
  }));
  const billedByMonth = sumAmountsByMonthKey(billingMapped, monthKeys);

  // Billed (Mon) + its same-days prior slice, from billings only.
  let billedThisMonthCents = 0n;
  let billedPriorSameDaysCents = 0n;
  for (const r of billingMapped) {
    const key = r.ymd.slice(0, 7) as MonthKey;
    const cents = toScaled(r.amount, 2);
    if (key === currentKey) billedThisMonthCents += cents;
    if (key === lastMonthKey && r.ymd <= priorSameDaysEnd) billedPriorSameDaysCents += cents;
  }
  const billedThisMonth = fromScaled(billedThisMonthCents, 2);
  const billedMtdChip = mtdVsSameDaysChip(
    billedThisMonth,
    fromScaled(billedPriorSameDaysCents, 2),
    lastMonthKey,
    mtdDay,
  );

  const orderCount = soMapped.reduce((n, r) => (r.ymd.slice(0, 7) === currentKey ? n + 1 : n), 0);

  const months: HomeSalesMonth[] = monthKeys.map((key, i) => {
    const prev = i > 0 ? monthKeys[i - 1]! : null;
    const label = salesMonthLabel(key, prev);
    const isCurrent = key === currentKey;
    return {
      key,
      shortLabel: label.short,
      yearLabel: label.showYear ? String(label.year) : null,
      amount: summary.byMonth.get(key) ?? "0.00",
      billedAmount: billedByMonth.get(key) ?? "0.00",
      isCurrent,
      isPartial: isCurrent,
    };
  });

  const thisMonth = months[months.length - 1]?.amount ?? "0.00";
  const lastMonth = summary.byMonth.get(lastMonthKey) ?? "0.00";
  const mtdChip = mtdVsSameDaysChip(thisMonth, summary.lastMonthSameDays, lastMonthKey, mtdDay);
  const change = mtdChip?.change ?? { label: "—", tone: "none" as const };

  const top = topSalesCustomers(summary.byCustomer, 3);
  const maxMonth = salesChartSeriesMax(months);

  return {
    href: salesOrdersHref(),
    months,
    monthsNarrow: months.slice(-6),
    thisMonth,
    lastMonth,
    lastMonthSameDays: summary.lastMonthSameDays,
    mtdDay,
    change,
    mtdChip,
    thisYear: summary.thisYear,
    salesYtdTaxYear,
    topCustomers: top.map((c) => ({
      customerId: c.customerId,
      name: c.name,
      amount: c.amount,
      href: customerHref(c.customerId),
    })),
    empty: isSalesEmpty(months),
    axisTicks: salesAxisTicks(maxMonth),
    rangeLabel: salesMonthsRangeLabel(months),
    billedThisMonth,
    billedMtdChip,
    billedThisYear:
      Number.isFinite(billedThisYear) && billedThisYear > 0 ? billedThisYear.toFixed(2) : "0.00",
    unbilledConfirmed: unbilledConfirmedTotal(
      unbilledRows.map((o) => ({
        contractPrice: money(o.contractPrice),
        billedAmounts: o.billings.map((b) => money(b.amount)),
      })),
    ),
    orderCount,
  };
}
