// Home dashboard read model. Action counts match filtered list lengths; money
// totals use uncapped DB aggregates with the same filters as the list pages
// (lists themselves stay take:200 for paging).

import { arAgingSummary, countPending2307Certificates, getAllBookletWarnings, listBillings, sumCollectionsReceived, sumWithholdingCredited } from "../billing/views";
import { currentMonthPeriod } from "../books/period";
import { isBooksEnabled } from "../books/features";
import { isCashEnabled } from "../cash/features";
import { CASH_ACCOUNT_TYPE_LABELS } from "../cash/labels";
import { db } from "../db";
import { addDays, formatDate, isoDate, manilaToday } from "../format";
import { isPayablesEnabled } from "../payables/features";
import { listSupplierBillsDueSoon } from "../payables/views";
import { can, canSeeCosts, type PermissionUser } from "../permissions";
import { listReceivingView, listPurchaseOrdersView } from "../purchasing/views";
import { listQuotesView, listSalesOrdersPageView, listSalesOrdersView } from "../quotes/views";
import { cashPositionSummary } from "../services/cash-accounts";
import { countMyOverdueReminders } from "../services/reminders";
import { listCustomers } from "../services/companies";
import { getSettingsSnapshot } from "../settings";
import { getNonVatMeter, formatNonVatPctLabel, NON_VAT_MESSAGES } from "../services/non-vat";
import {
  isIncomeTaxFiled,
  listTaxCalendar,
  selectNextIncomeTaxFilings,
} from "../services/tax-calendar";
import { fromScaled, toScaled } from "../quotes/calc";
import {
  HOME_RECENT_DESKTOP_ROWS,
  listRecentHomeActivity,
  type HomeActivityItem,
} from "./activity";
import {
  auditLogHref,
  billingsOverdueHref,
  billsOverPoHref,
  collectedThisMonthHref,
  customersNoWithholdingHref,
  pending2307Href,
  newBillingHref,
  newCustomerHref,
  newQuoteHref,
  nonVatHref,
  owedByCustomersHref,
  posAwaitingReceiptHref,
  quotesNeedsApprovalHref,
  quotesNoReplyHref,
  salesOrdersNeedsPoHref,
  supplierBillsDueSoonHref,
  taxCalendarHref,
  cashHomeHref,
  remindersOverdueHref,
  salesOrdersOpenStatusHref,
  salesOrdersToDeliverHref,
} from "./hrefs";
import {
  billingsOverdueActionWeight,
  billsOverPoActionWeight,
  pending2307ActionWeight,
  quoteActionWeight,
  receivingActionWeight,
  salesOrderActionWeight,
} from "./actionWeight";
import { hasOverdueOwed, owedByCustomersSplit, sumPesoAmounts } from "./money";
import { formatCompactPesoLimit } from "./nonVatCopy";
import {
  buildHomePipeline,
  type HomePipeline,
  OPEN_QUOTE_STATUSES,
  soUnbilledAmount,
} from "./pipeline";
import { loadHomeSales } from "./sales-data";
import {
  billedOfConfirmedSalesLabel,
  formatWholePeso,
  manilaDayOfMonth,
  manilaMonthKey,
  mtdVsSameDaysChip,
  owedOverdueChip,
  salesMonthLabel,
  salesMonthsRangeLabel,
  salesOrderCountLabel,
  salesYtdCaption,
  sameDaysEndYmd,
  shiftMonthKey,
  type HomeSales,
} from "./sales";
import {
  canShowActionRow,
  canShowHomeCashBalances,
  canShowMoneyFigure,
  isHomeEmpty,
  showTaxDeadline,
  type HomeActionKind,
  type HomeFeatureFlags,
  type HomeMoneyKind,
} from "./visibility";

export type HomeActionRow = {
  kind: HomeActionKind;
  label: string;
  /** Plain-words sub-line for shorthand a first-time user can't decode. */
  hint?: string;
  /** Finding 139: ₱ amount / ageing weight behind the count, when the
   *  already-fetched source rows carry one. Absent = count only. */
  detail?: string;
  count: number;
  href: string;
};

export type HomeMoneyRow = {
  kind: HomeMoneyKind;
  label: string;
  href: string;
  /** Primary amount (₱ string). */
  amount: string;
  /** Optional overdue slice for owed-by-customers (shown in red). */
  overdueAmount?: string;
  showOverdueRed?: boolean;
};

export type HomeTaxDeadline = {
  form: string;
  description: string;
  dueLabel: string;
  /** e.g. "Due Nov 16, 2026 · in 16 days" */
  dueDetail: string;
  /**
   * Phone one-line strip, e.g. "NOV 16 · 1701Q due in 16 days".
   * Built from the real badge / form / days — never hard-coded.
   */
  stripLabel: string;
  dueYmd: string | null;
  /** Uppercase month abbr for the date badge (NOV). */
  badgeMonth: string | null;
  /** Day-of-month for the date badge (16). */
  badgeDay: string | null;
  overdueUnfiledCount: number;
  href: string;
  incomeTaxFilings?: HomeIncomeTaxFilings | null;
};

/** The Home card's words for one income-tax occurrence (F8). A staff note
 *  ("Marked done") is not a filing — but it is not "Not filed yet" either. */
export function incomeTaxStatusLabel(input: {
  isFiled: boolean;
  filedDateFormatted: string | null;
  referenceNo: string | null;
  markedDone: boolean;
}): string {
  if (input.isFiled) {
    if (input.filedDateFormatted && input.referenceNo) return `Filed ${input.filedDateFormatted}, ref ${input.referenceNo}`;
    if (input.filedDateFormatted) return `Filed ${input.filedDateFormatted}`;
    return "Filed";
  }
  if (input.markedDone) return "Marked done — no filing reference recorded";
  return "Not filed yet";
}

export type HomeIncomeTaxItem = {
  form: "1701Q" | "1701A";
  obligationKey: "1701q" | "1701a";
  periodKey: string;
  occurrenceKey: string;
  periodLabel: string;
  dueYmd: string | null;
  dueFormatted: string;
  isFiled: boolean;
  /** F8: a staff "Mark as done" note exists but no BIR filing is recorded. */
  markedDone: boolean;
  filedDateYmd: string | null;
  filedDateFormatted: string | null;
  referenceNo: string | null;
  statusLabel: string;
  attachmentId: string | null;
  attachmentFileName: string | null;
  completionId: string | null;
};

export type HomeIncomeTaxFilings = {
  q1701: HomeIncomeTaxItem | null;
  a1701: HomeIncomeTaxItem | null;
};

export type HomeNonVat = {
  year: number;
  used: number;
  limit: number;
  pctLabel: string;
  barPct: number;
  level: string;
  warning: string | null;
  /** From Settings → Tax year (defaults 70 / 90). */
  warnFirstPct: number;
  warnSecondPct: number;
  href: string;
};

export type HomeKpiChange = {
  label: string;
  tone: "up" | "down" | "flat" | "none";
};

export type HomeKpis = {
  salesThisMonth: {
    /** e.g. "Sales (Nov)" — month from Manila now. Confirmed SOs, gross. */
    label: string;
    amount: string;
    orderCount: number;
    orderCountLabel: string;
    /** e.g. "₱X this year" — confirmed SO tax-year total. */
    ytdLabel: string;
    change: HomeKpiChange;
    /** Empty when both MTD and same-days prior are ₱0 (no chip). */
    vsCaption: string;
    /** Trainee hint under the card (plain words). */
    hint: string;
    href: string;
  };
  billedThisMonth: {
    /** e.g. "Billed (Oct)" — month from Manila now. */
    label: string;
    amount: string;
    change: HomeKpiChange;
    /** Empty when both MTD and same-days prior are ₱0 (no chip). */
    vsCaption: string;
    href: string;
  };
  owedByCustomers: {
    label: string;
    amount: string;
    overdueChip: { label: string; tone: "overdue" } | null;
    billingCount: number;
    billingCountLabel: string;
    href: string;
  };
  collectedThisMonth: {
    /** e.g. "Collected (Oct)". */
    label: string;
    /** Cash collected + 2307 received. */
    amount: string;
    /** Posted collection receipts (amount received). */
    cashCollected: string;
    /** 2307 credited on those collections. */
    received2307: string;
    /** Legacy muted line when there is no MTD chip (e.g. both ₱0). */
    caption: string;
    change: HomeKpiChange;
    vsCaption: string;
    href: string;
  };
  billedThisYear: {
    /** e.g. "Billed (2026)". */
    label: string;
    amount: string;
    barPct: number;
    pctLabel: string;
    /** Same line at both widths, e.g. "0.6% of ₱3M goal". Percent is the live meter. */
    phoneLimitLabel: string;
    /** "₱X of ₱Y billed (Z%)" — X and Y both in the settings tax-year window (the meter's period). */
    ofSalesLabel: string;
    /** "Plus ₱X in confirmed orders not yet billed"; null when the remainder is ₱0. */
    unbilledLabel: string | null;
    href: string;
  };
};

export type HomeHeaderActions = {
  newQuoteHref: string | null;
  newBillingHref: string | null;
};

export type HomeCountCard = {
  label: string;
  count: number;
  href: string;
};

export type HomeCashBalanceRow = {
  id: string;
  name: string;
  /** Type label + last-4 hint, e.g. "Bank account · ···1177"; null when neither is set. */
  detail: string | null;
  balance: string;
  href: string;
};

/**
 * Count cards under the KPI strip (ERP adoption item 9). Every figure is a
 * live count / balance computed from the same source its link opens:
 * - ordersToDeliver: the SO list's own "Still to deliver" total — own-company
 *   OPEN orders with at least one live line whose deliveredQty < qty (VOID
 *   excluded by status; CLOSED orders are fully delivered by construction).
 * - openSalesOrders: every own-company SO with status OPEN (the enum's only
 *   non-VOID, non-CLOSED state).
 * - cashBalances / unassignedCash: cashPositionSummary(), the exact figures
 *   the Cash pages show; only present behind the dashboard money gate.
 * Null / empty when the viewer may not see that figure.
 */
export type HomeCounts = {
  ordersToDeliver: HomeCountCard | null;
  openSalesOrders: HomeCountCard | null;
  /** Adoption item 13: MY open reminders past their date (reminders are
   *  personal — createdById is the viewer). Null without a viewer id. */
  overdueReminders: HomeCountCard | null;
  cashBalances: HomeCashBalanceRow[];
  unassignedCash: { balance: string; href: string } | null;
};

export type HomeDashboard = {
  empty: boolean;
  gettingStarted: { addCustomerHref: string; makeQuoteHref: string } | null;
  actions: HomeActionRow[];
  openActionCount: number;
  /** Sales chart + figures; null when the viewer lacks billing access. */
  sales: HomeSales | null;
  /** KPI strip; null without manage_billing (same gate as sales). */
  kpis: HomeKpis | null;
  header: HomeHeaderActions;
  counts: HomeCounts;
  money: HomeMoneyRow[];
  tax: HomeTaxDeadline | null;
  incomeTaxFilings?: HomeIncomeTaxFilings | null;
  /** Open quotes + open unbilled SOs; null when viewer lacks view on both. */
  pipeline: HomePipeline | null;
  /** Null under the VAT-registered category — the meter is hidden (plan section 4.8). */
  nonVat: HomeNonVat | null;
  recent: HomeActivityItem[];
  /** Audit log href when the viewer has `view_audit`; otherwise null (no View all). */
  auditHref: string | null;
  features: HomeFeatureFlags;
  withCosts: boolean;
  bookletWarnings: { type: string; warning: string; href: string }[];
};

const ACTION_LABELS: Record<HomeActionKind, string> = {
  quotesNeedsApproval: "Waiting for approval",
  quotesNoReply: "Quotes with no reply",
  salesOrdersNeedsPo: "SOs needing a PO",
  posAwaitingReceipt: "POs to receive",
  billsOverPo: "Bills over PO amount",
  billingsOverdue: "Billings past due",
  customersNoWithholding: "Withholding not set",
  pending2307: "2307 pending",
};

/** Exported for staff-copy / inventory tests. */
export const HOME_WITHHOLDING_NOT_SET_LABEL = ACTION_LABELS.customersNoWithholding;

/** Plain-words explanations for the shorthand labels above (trainee F4).
 *  Labels stay exactly as they are — staff-copy tests pin them — so the
 *  hints are additive, rendered as a small sub-line under the label. */
const ACTION_HINTS: Partial<Record<HomeActionKind, string>> = {
  billsOverPo: "Supplier bills recorded against a PO add up to more than the PO total",
  customersNoWithholding: "Customers with no withholding rates on file — set them before billing",
  pending2307: "Withholding certificates customers owe us — chase the originals",
};

const BADGE_MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"] as const;

function moneyRow(
  kind: HomeMoneyKind,
  label: string,
  href: string,
  amount: string,
  extra?: Partial<HomeMoneyRow>,
): HomeMoneyRow {
  return { kind, label, href, amount, ...extra };
}

function formatWeekdayLongDate(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00.000Z`);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(d);
}

function daysUntilYmd(ymd: string, now: Date): number {
  const today = manilaToday(now);
  const due = new Date(`${ymd}T00:00:00.000Z`);
  return Math.round((due.getTime() - today.getTime()) / 86_400_000);
}

function taxBadge(dueYmd: string | null): { badgeMonth: string | null; badgeDay: string | null } {
  if (!dueYmd || !/^\d{4}-\d{2}-\d{2}$/.test(dueYmd)) return { badgeMonth: null, badgeDay: null };
  const month = Number(dueYmd.slice(5, 7));
  const day = dueYmd.slice(8, 10);
  return { badgeMonth: BADGE_MONTHS[month - 1] ?? null, badgeDay: String(Number(day)) };
}

function buildTaxDetail(dueYmd: string | null, now: Date): string {
  if (!dueYmd) return "No upcoming date";
  const days = daysUntilYmd(dueYmd, now);
  const when = formatWeekdayLongDate(dueYmd);
  if (days < 0) {
    const n = Math.abs(days);
    return `Due ${when} · ${n} ${n === 1 ? "day" : "days"} overdue`;
  }
  if (days === 0) return `Due ${when} · today`;
  return `Due ${when} · in ${days} ${days === 1 ? "day" : "days"}`;
}

/**
 * Billed-year sub-line, same text at both widths.
 * e.g. pctLabel "0.6%" + 3_000_000 → "0.6% of ₱3M goal".
 */
export function billedYearPhoneLimitLabel(pctLabel: string, limit: number): string {
  return `${pctLabel} of ${formatCompactPesoLimit(limit)} goal`;
}

/** Compact phone tax strip: "NOV 16 · 1701Q due in 16 days". */
export function buildTaxStripLabel(opts: {
  form: string;
  badgeMonth: string | null;
  badgeDay: string | null;
  dueYmd: string | null;
  now?: Date;
}): string {
  const now = opts.now ?? new Date();
  const datePart =
    opts.badgeMonth && opts.badgeDay ? `${opts.badgeMonth} ${opts.badgeDay}` : "Tax";
  const form = opts.form?.trim() || "Tax calendar";
  if (!opts.dueYmd) return `${datePart} · ${form}`;
  const days = daysUntilYmd(opts.dueYmd, now);
  if (days < 0) {
    const n = Math.abs(days);
    return `${datePart} · ${form} ${n} ${n === 1 ? "day" : "days"} overdue`;
  }
  if (days === 0) return `${datePart} · ${form} due today`;
  return `${datePart} · ${form} due in ${days} ${days === 1 ? "day" : "days"}`;
}

function monthShortLabel(now: Date): string {
  const key = manilaMonthKey(now);
  return salesMonthLabel(key, null).short;
}

function buildKpis(opts: {
  sales: HomeSales;
  owedAmount: string;
  overdueCount: number;
  openCount: number;
  collected: string;
  collectedPriorSameDays: string;
  received2307: string;
  received2307PriorSameDays: string;
  nonVat: HomeNonVat | null;
  now: Date;
}): HomeKpis {
  const {
    sales,
    owedAmount,
    overdueCount,
    openCount,
    collected,
    collectedPriorSameDays,
    received2307,
    received2307PriorSameDays,
    nonVat,
    now,
  } = opts;
  const totalPaid = sumPesoAmounts([collected, received2307]);
  const totalPaidPrior = sumPesoAmounts([collectedPriorSameDays, received2307PriorSameDays]);
  const lastKey = shiftMonthKey(manilaMonthKey(now), -1);
  const mon = monthShortLabel(now);
  const year = Number(manilaMonthKey(now).slice(0, 4));
  const day = sales.mtdDay;
  const billedChip = sales.billedMtdChip;
  const collectedChip = mtdVsSameDaysChip(totalPaid, totalPaidPrior, lastKey, day);
  const collectedCaption =
    collectedChip != null ? "" : toScaled(totalPaid, 2) <= 0n ? "No payments yet" : `Posted collections in ${mon}`;

  const billingCount = openCount;
  const billingCountLabel =
    billingCount === 1 ? "1 billing" : `${billingCount.toLocaleString("en-US")} billings`;

  const salesChip = sales.mtdChip;
  const unbilledLabel =
    toScaled(sales.unbilledConfirmed, 2) > 0n
      ? `Plus ${formatWholePeso(sales.unbilledConfirmed)} in confirmed orders not yet billed`
      : null;

  return {
    salesThisMonth: {
      label: `Sales (${mon})`,
      amount: sales.thisMonth,
      orderCount: sales.orderCount,
      orderCountLabel: salesOrderCountLabel(sales.orderCount),
      ytdLabel: salesYtdCaption(sales.thisYear),
      change: salesChip?.change ?? { label: "—", tone: "none" },
      vsCaption: salesChip?.vsCaption ?? "",
      hint: "Confirmed sales orders this month.",
      href: sales.href,
    },
    billedThisMonth: {
      label: `Billed (${mon})`,
      amount: sales.billedThisMonth,
      change: billedChip?.change ?? { label: "—", tone: "none" },
      vsCaption: billedChip?.vsCaption ?? "",
      href: nonVatHref(),
    },
    owedByCustomers: {
      label: "Owed by customers",
      amount: owedAmount,
      overdueChip: owedOverdueChip(overdueCount, openCount),
      billingCount,
      billingCountLabel,
      href: owedByCustomersHref(),
    },
    collectedThisMonth: {
      label: `Collected (${mon})`,
      amount: totalPaid,
      cashCollected: collected,
      received2307,
      caption: collectedCaption,
      change: collectedChip?.change ?? { label: "—", tone: "none" },
      vsCaption: collectedChip?.vsCaption ?? "",
      href: collectedThisMonthHref(now),
    },
    billedThisYear: {
      label: `Billed (${year})`,
      amount: sales.billedThisYear,
      barPct: nonVat?.barPct ?? 0,
      pctLabel: nonVat?.pctLabel ?? "",
      phoneLimitLabel: nonVat ? billedYearPhoneLimitLabel(nonVat.pctLabel, nonVat.limit) : "",
      ofSalesLabel: billedOfConfirmedSalesLabel(sales.billedThisYear, sales.salesYtdTaxYear),
      unbilledLabel,
      href: nonVat?.href ?? nonVatHref(),
    },
  };
}

function headerActions(user: PermissionUser): HomeHeaderActions {
  return {
    newQuoteHref: can(user, "edit_data") ? newQuoteHref() : null,
    newBillingHref: can(user, "record_billing") ? newBillingHref() : null,
  };
}

async function loadHomePipeline(user: PermissionUser): Promise<HomePipeline | null> {
  const [quoteAgg, openSos] = await Promise.all([
    // Entity wall (PR-B): Home pipeline figures are HACIEN's — quotes and
    // orders tagged to another business are excluded from the totals.
    db.quote.aggregate({
      where: { status: { in: [...OPEN_QUOTE_STATUSES] }, businessId: null },
      _count: true,
      _sum: { contractPrice: true },
    }),
    db.salesOrder.findMany({
      where: { status: "OPEN", businessId: null },
      select: {
        contractPrice: true,
        billings: { where: { status: { not: "VOID" } }, select: { amount: true } },
      },
    }),
  ]);

  let soCount = 0;
  let soUnbilled = 0n;
  for (const so of openSos) {
    const remaining = soUnbilledAmount(
      String(so.contractPrice),
      so.billings.map((b) => String(b.amount)),
    );
    const rem = toScaled(remaining, 2);
    if (rem > 0n) {
      soCount += 1;
      soUnbilled += rem;
    }
  }

  const quotesTotal = quoteAgg._sum.contractPrice != null ? String(quoteAgg._sum.contractPrice) : "0.00";

  return buildHomePipeline({
    user,
    quotesCount: quoteAgg._count,
    quotesTotal,
    salesOrdersCount: soCount,
    salesOrdersUnbilled: fromScaled(soUnbilled, 2),
  });
}

async function loadHomeCounts(user: PermissionUser & { id?: string }, features: HomeFeatureFlags): Promise<HomeCounts> {
  const canViewOrders = can(user, "view");
  const showCash = canShowHomeCashBalances(user, features);
  const [toDeliverPage, openCount, cash, overdueReminders] = await Promise.all([
    // The linked list's own total, so the card can never disagree with the
    // page it opens (same doctrine as the Needs action parity tests).
    canViewOrders ? listSalesOrdersPageView({ toDeliver: true, businessId: "own" }, 1, 1) : null,
    canViewOrders ? db.salesOrder.count({ where: { status: "OPEN", businessId: null } }) : null,
    showCash ? cashPositionSummary() : null,
    // Reminders are personal: only the signed-in viewer's own overdue ones.
    canViewOrders && user.id ? countMyOverdueReminders(user.id, manilaToday()) : null,
  ]);
  return {
    ordersToDeliver:
      toDeliverPage != null
        ? { label: "Orders to deliver", count: toDeliverPage.total, href: salesOrdersToDeliverHref() }
        : null,
    openSalesOrders:
      openCount != null
        ? { label: "Open sales orders", count: openCount, href: salesOrdersOpenStatusHref() }
        : null,
    overdueReminders:
      overdueReminders != null
        ? { label: "Overdue reminders", count: overdueReminders, href: remindersOverdueHref() }
        : null,
    cashBalances: cash
      ? cash.accounts.map((a) => ({
          id: a.id,
          name: a.name,
          detail:
            [CASH_ACCOUNT_TYPE_LABELS[a.type], a.accountHintLast4 ? `···${a.accountHintLast4}` : null]
              .filter(Boolean)
              .join(" · ") || null,
          balance: a.balance,
          href: a.href,
        }))
      : [],
    unassignedCash:
      cash && toScaled(cash.unassignedNet, 2) !== 0n
        ? { balance: cash.unassignedNet, href: cashHomeHref() }
        : null,
  };
}

export async function loadHomeDashboard(
  user: PermissionUser,
  opts: { now?: Date } = {},
): Promise<HomeDashboard> {
  const now = opts.now ?? new Date();
  const withCosts = canSeeCosts(user);
  const [payablesEnabled, cashEnabled, booksEnabled] = await Promise.all([
    isPayablesEnabled(),
    isCashEnabled(),
    isBooksEnabled(),
  ]);
  const features: HomeFeatureFlags = { payablesEnabled, cashEnabled, booksEnabled };
  const header = headerActions(user);

  const customerCount = await db.customer.count({ where: { active: true } });
  if (isHomeEmpty(customerCount)) {
    const { settings } = await getSettingsSnapshot();
    const [meter, sales] = await Promise.all([
      getNonVatMeter(settings.taxYear, now),
      loadHomeSales(user, { now }),
    ]);
    const nonVat: HomeNonVat | null = meter
      ? {
          year: meter.year,
          used: meter.used,
          limit: meter.limit,
          pctLabel: formatNonVatPctLabel(meter.pct),
          barPct: meter.barPct,
          level: meter.level,
          warning: NON_VAT_MESSAGES[meter.level],
          warnFirstPct: meter.warnFirstPct,
          warnSecondPct: meter.warnSecondPct,
          href: nonVatHref(),
        }
      : null;
    const salesOut =
      sales == null ? null : { ...sales, rangeLabel: sales.rangeLabel ?? salesMonthsRangeLabel(sales.months) };
    return {
      empty: true,
      gettingStarted: { addCustomerHref: newCustomerHref(), makeQuoteHref: newQuoteHref() },
      actions: [],
      openActionCount: 0,
      sales: salesOut,
      kpis: salesOut
        ? buildKpis({
            sales: salesOut,
            owedAmount: "0.00",
            overdueCount: 0,
            openCount: 0,
            collected: "0.00",
            collectedPriorSameDays: "0.00",
            received2307: "0.00",
            received2307PriorSameDays: "0.00",
            nonVat,
            now,
          })
        : null,
      header,
      counts: await loadHomeCounts(user, features),
      money: [],
      tax: null,
      pipeline: null,
      nonVat,
      recent: [],
      auditHref: can(user, "view_audit") ? auditLogHref() : null,
      features,
      withCosts,
      bookletWarnings: await getAllBookletWarnings(),
    };
  }

  const period = currentMonthPeriod(now);
  const lastMonthKey = shiftMonthKey(manilaMonthKey(now), -1);
  const priorSameDaysTo = sameDaysEndYmd(lastMonthKey, manilaDayOfMonth(now));
  const priorSameDaysFrom = `${lastMonthKey}-01`;

  const [
    quotesNeedsApproval,
    quotesNoReply,
    salesOrdersNeedsPo,
    receiving,
    billingsOverdue,
    customersNoWh,
    ar,
    pending2307Count,
    collected,
    collectedPriorSameDays,
    received2307,
    received2307Prior,
    nonVatSnap,
    sales,
    recent,
    pipeline,
    bookletWarnings,
  ] = await Promise.all([
    listQuotesView({ needsApproval: true, now }, user),
    listQuotesView({ noReplyAfterDays: 7, now }, user),
    listSalesOrdersView({ needsPo: true }),
    listReceivingView({ history: false }, user),
    // OVERDUE filters before take:200 — same page Home links to.
    listBillings({ status: "OVERDUE" }),
    listCustomers({ withholdingPick: "NOT_SET" }),
    arAgingSummary(),
    countPending2307Certificates(),
    sumCollectionsReceived({ status: "POSTED", fromYmd: period.fromYmd, toYmd: period.toYmd }),
    sumCollectionsReceived({
      status: "POSTED",
      fromYmd: priorSameDaysFrom,
      toYmd: priorSameDaysTo,
    }),
    sumWithholdingCredited({ status: "POSTED", fromYmd: period.fromYmd, toYmd: period.toYmd }),
    sumWithholdingCredited({
      status: "POSTED",
      fromYmd: priorSameDaysFrom,
      toYmd: priorSameDaysTo,
    }),
    getSettingsSnapshot().then((s) => getNonVatMeter(s.settings.taxYear, now)),
    loadHomeSales(user, { now }),
    // Fetch exactly HOME_RECENT_DESKTOP_ROWS; phone CSS hides .home-ra-row-extra.
    listRecentHomeActivity(HOME_RECENT_DESKTOP_ROWS, { withCosts }),
    loadHomePipeline(user),
    getAllBookletWarnings(),
  ]);

  // Same list as /receiving (Awaiting delivery).
  const posAwaiting = receiving.length;

  let billsOverPoCount = 0;
  let billsOverPoRows: Awaited<ReturnType<typeof listPurchaseOrdersView>> = [];
  if (withCosts) {
    billsOverPoRows = await listPurchaseOrdersView({ billedOver: true }, user);
    billsOverPoCount = billsOverPoRows.length;
  }

  const actionCounts: Record<HomeActionKind, { count: number; href: string }> = {
    quotesNeedsApproval: { count: quotesNeedsApproval.length, href: quotesNeedsApprovalHref() },
    quotesNoReply: { count: quotesNoReply.length, href: quotesNoReplyHref() },
    salesOrdersNeedsPo: { count: salesOrdersNeedsPo.length, href: salesOrdersNeedsPoHref() },
    posAwaitingReceipt: { count: posAwaiting, href: posAwaitingReceiptHref() },
    billsOverPo: { count: billsOverPoCount, href: billsOverPoHref() },
    billingsOverdue: { count: billingsOverdue.length, href: billingsOverdueHref() },
    customersNoWithholding: { count: customersNoWh.length, href: customersNoWithholdingHref() },
    pending2307: { count: pending2307Count, href: pending2307Href() },
  };

  // Finding 139: weight per row, from the lists already fetched above for
  // the counts (plus arAgingSummary's overdue / pending-2307 sums) — no new
  // queries. customersNoWithholding has no amount or meaningful age in its
  // fetched rows, so it stays count-only.
  const todayYmd = isoDate(manilaToday(now));
  const actionDetails: Partial<Record<HomeActionKind, string | undefined>> = {
    quotesNeedsApproval: quoteActionWeight(quotesNeedsApproval, todayYmd, "waiting"),
    quotesNoReply: quoteActionWeight(quotesNoReply, todayYmd, "without reply"),
    salesOrdersNeedsPo: salesOrderActionWeight(salesOrdersNeedsPo, todayYmd),
    posAwaitingReceipt: receivingActionWeight(receiving, todayYmd),
    billsOverPo: billsOverPoActionWeight(billsOverPoRows, todayYmd),
    billingsOverdue: billingsOverdueActionWeight(ar.overdue, billingsOverdue),
    pending2307: pending2307ActionWeight(ar.pending2307),
  };

  const actions: HomeActionRow[] = (Object.keys(ACTION_LABELS) as HomeActionKind[])
    .filter((kind) => canShowActionRow(kind, actionCounts[kind].count, user))
    .map((kind) => ({
      kind,
      label: ACTION_LABELS[kind],
      ...(ACTION_HINTS[kind] ? { hint: ACTION_HINTS[kind] } : {}),
      ...(actionDetails[kind] ? { detail: actionDetails[kind] } : {}),
      count: actionCounts[kind].count,
      href: actionCounts[kind].href,
    }));

  const openActionCount = actions.reduce((sum, a) => sum + a.count, 0);

  const owed = owedByCustomersSplit(ar.totalReceivable, ar.overdue);

  const money: HomeMoneyRow[] = [];
  if (canShowMoneyFigure("owedByCustomers", user, features)) {
    money.push(
      moneyRow("owedByCustomers", "Owed by customers", owedByCustomersHref(), owed.total, {
        overdueAmount: owed.overdue,
        showOverdueRed: hasOverdueOwed(owed),
      }),
    );
  }
  if (canShowMoneyFigure("collectedThisMonth", user, features)) {
    money.push(moneyRow("collectedThisMonth", "Collected this month", collectedThisMonthHref(now), collected));
  }
  // "Billed this month" lives under Sales / KPIs (billing access only), not Money.
  if (canShowMoneyFigure("supplierBillsDueSoon", user, features)) {
    const dueSoon = await listSupplierBillsDueSoon(7, now);
    const dueTotal = sumPesoAmounts(dueSoon.map((b) => b.balance));
    money.push(
      moneyRow("supplierBillsDueSoon", "Supplier bills due in the next 7 days", supplierBillsDueSoonHref(now), dueTotal),
    );
  }

  const nonVat: HomeNonVat | null = nonVatSnap
    ? {
        year: nonVatSnap.year,
        used: nonVatSnap.used,
        limit: nonVatSnap.limit,
        pctLabel: formatNonVatPctLabel(nonVatSnap.pct),
        barPct: nonVatSnap.barPct,
        level: nonVatSnap.level,
        warning: NON_VAT_MESSAGES[nonVatSnap.level],
        warnFirstPct: nonVatSnap.warnFirstPct,
        warnSecondPct: nonVatSnap.warnSecondPct,
        href: nonVatHref(),
      }
    : null;

  const kpis =
    sales != null
      ? buildKpis({
          sales,
          owedAmount: owed.total,
          overdueCount: ar.overdueCount,
          openCount: ar.openCount,
          collected,
          collectedPriorSameDays,
          received2307,
          received2307PriorSameDays: received2307Prior,
          nonVat,
          now,
        })
      : null;

  let tax: HomeTaxDeadline | null = null;
  let incomeTaxFilings: HomeIncomeTaxFilings | null = null;
  if (showTaxDeadline(features, user)) {
    const cal = await listTaxCalendar(user, { view: "upcoming", now });
    const overdueUnfiled = cal.rows.filter((r) => r.status === "overdue" && !r.markedDone).length;
    const next = cal.rows.find(
      (r) => !r.markedDone && r.applies !== "does_not_apply" && r.dueYmd && r.status !== "overdue",
    ) ?? cal.rows.find((r) => !r.markedDone && r.applies !== "does_not_apply");

    const calAll = await listTaxCalendar(user, { view: "all", now });
    const todayYmd = isoDate(manilaToday(now));
    const { q1701, a1701 } = selectNextIncomeTaxFilings(calAll.rows, todayYmd);

    const mapFiling = (r: typeof q1701, form: "1701Q" | "1701A", key: "1701q" | "1701a"): HomeIncomeTaxItem | null => {
      if (!r) return null;
      // Staff "Mark as done" notes are not BIR filings — need reference number.
      const isFiled = isIncomeTaxFiled(r);
      const filedDateYmd = isFiled ? (r.doneDateYmd ?? null) : null;
      const filedDateFormatted = filedDateYmd ? formatDate(new Date(`${filedDateYmd}T00:00:00.000Z`)) : null;
      const referenceNo = isFiled ? (r.referenceNo ?? null) : null;
      // F8: a note-done occurrence is NOT filed, but the card must not claim
      // "Not filed yet" either — the calendar says Done. Middle state.
      const markedDone = !isFiled && Boolean(r.markedDone);
      const statusLabel = incomeTaxStatusLabel({ isFiled, filedDateFormatted, referenceNo, markedDone });
      return {
        form,
        obligationKey: key,
        periodKey: r.periodKey,
        occurrenceKey: r.occurrenceKey,
        periodLabel: r.periodLabel,
        dueYmd: r.dueYmd,
        dueFormatted: r.dueYmd ? formatDate(new Date(`${r.dueYmd}T00:00:00.000Z`)) : "Date to confirm",
        isFiled,
        markedDone,
        filedDateYmd,
        filedDateFormatted,
        referenceNo,
        statusLabel,
        attachmentId: isFiled ? r.attachmentId : null,
        attachmentFileName: isFiled ? r.attachmentFileName : null,
        completionId: isFiled ? r.completionId : null,
      };
    };

    incomeTaxFilings = {
      q1701: mapFiling(q1701, "1701Q", "1701q"),
      a1701: mapFiling(a1701, "1701A", "1701a"),
    };

    if (next || overdueUnfiled > 0 || incomeTaxFilings.q1701 || incomeTaxFilings.a1701) {
      const dueYmd = next?.dueYmd ?? null;
      const badge = taxBadge(dueYmd);
      const form = next?.form ?? "Tax calendar";
      // Phone strip: calm income-tax wording only — never "overdue" / alarming copy.
      const stripPrimary = incomeTaxFilings.q1701 ?? incomeTaxFilings.a1701;
      const calmStrip = stripPrimary
        ? stripPrimary.isFiled
          ? `${stripPrimary.form} · Filed`
          : `${stripPrimary.form} · Due ${stripPrimary.dueFormatted}`
        : `${badge.badgeMonth ?? "Tax"} ${badge.badgeDay ?? ""} · Tax calendar`.replace(/\s+/g, " ").trim();
      tax = {
        form,
        description: next?.description ?? "Open the tax calendar",
        dueLabel: dueYmd ? formatDate(new Date(`${dueYmd}T00:00:00.000Z`)) : "No upcoming date",
        dueDetail: buildTaxDetail(dueYmd, now),
        stripLabel: calmStrip,
        dueYmd,
        badgeMonth: badge.badgeMonth,
        badgeDay: badge.badgeDay,
        overdueUnfiledCount: overdueUnfiled,
        href: taxCalendarHref(),
        incomeTaxFilings,
      };
    }
  }

  const counts = await loadHomeCounts(user, features);

  const salesWithRange =
    sales == null
      ? null
      : { ...sales, rangeLabel: salesMonthsRangeLabel(sales.months) };

  return {
    empty: false,
    gettingStarted: null,
    actions,
    openActionCount,
    sales: salesWithRange,
    kpis,
    header,
    counts,
    money,
    tax,
    incomeTaxFilings,
    pipeline,
    nonVat,
    recent,
    auditHref: can(user, "view_audit") ? auditLogHref() : null,
    features,
    withCosts,
    bookletWarnings,
  };
}

/** Re-export for tests that assert month bounds in PHT. */
export function homeMonthBounds(now: Date = new Date()) {
  return currentMonthPeriod(now);
}

export function homeTodayPlusDaysYmd(days: number, now: Date = new Date()) {
  return isoDate(addDays(manilaToday(now), days));
}

/** Sum helper used by parity tests (same cent math as the dashboard). */
export function homeSumAmounts(amounts: readonly string[]): string {
  return sumPesoAmounts(amounts);
}

export function homeOwedSplit(total: string, overdue: string) {
  return owedByCustomersSplit(total, overdue);
}

export { can, canSeeCosts, toScaled, fromScaled };
