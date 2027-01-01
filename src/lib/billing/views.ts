// Read models for billing pages, AR aging, overdue badges, and statements.

import type { BillingStatus, CollectionMethod, CollectionStatus, Withholding2307Status } from "@prisma/client";
import { db } from "../db";
import { money, ymd } from "../documents/common";
import { formatAddress } from "../addresses/format";
import { fromScaled, toScaled } from "../quotes/calc";
import { getSettingsSnapshot } from "../settings";
import { agingBucket, emptyAging, sumAging, type AgingAmounts, type AgingBucket } from "./aging";
import { bookletGrid, BOOKLET_DOC_TYPES, formatBookletNumber, formatSerialDisplay, parseBookletSerial, type BookletType, type UsedDocSlot } from "./booklet";
import { billingToday, daysPastDue, expectedPaymentDateFromIar, formatExpectedPaymentLabel, isOverdue } from "./dates";
import { billingBalance, openingCreditAsOf, unappliedCash } from "./status";
import { customerCreditBalance, customerDepositBalance } from "../services/collections";
import { billingCoverageNote, billingPositionNote } from "./coverage";
import { billingPageWindow } from "./paging";
import { getNonVatMeter } from "../services/non-vat";
import { BILLING_DISCLAIMER } from "../print/tax-wording";

export const BILLING_STATUSES: BillingStatus[] = ["OPEN", "PARTIALLY_PAID", "PAID", "VOID"];
export const BILLING_STATUS_LABELS: Record<BillingStatus, string> = {
  OPEN: "Open",
  PARTIALLY_PAID: "Partially paid",
  PAID: "Paid",
  VOID: "Void",
};

export const COLLECTION_STATUS_LABELS: Record<CollectionStatus, string> = {
  POSTED: "Posted",
  VOID: "Void",
};

export type OverdueInfo = { overdue: boolean; days: number; label: string | null };

export function overdueInfo(dueDate: Date, balance: string, graceDays: number, today = billingToday(), isGovernment = false): OverdueInfo {
  if (isGovernment) return { overdue: false, days: 0, label: null };
  const days = daysPastDue(dueDate, today, graceDays, isGovernment);
  const overdue = isOverdue(dueDate, balance, today, graceDays, isGovernment);
  return { overdue, days, label: overdue ? `Overdue ${days} day${days === 1 ? "" : "s"}` : null };
}

function appliedOf(allocs: { cashApplied: unknown; withholdingApplied?: unknown }[]) {
  const cash = allocs.reduce((a, x) => a + toScaled(money(x.cashApplied as never), 2), 0n);
  // Return-credit applications carry no withholding (cash only).
  const wh = allocs.reduce((a, x) => a + toScaled(money((x.withholdingApplied ?? 0) as never), 2), 0n);
  return { cashApplied: fromScaled(cash, 2), withholdingApplied: fromScaled(wh, 2) };
}

/**
 * The include every balance below needs for settlement-only deduction
 * shares: rows placed on the billing (OTHER, not cash-affecting) from
 * POSTED collections — the recomputeBillingStatus definition. They
 * settle the billing without cash, so they reduce balances; collected
 * figures never read them.
 */
const SETTLED_DEDUCTIONS_INCLUDE = {
  where: { kind: "OTHER", cashAffecting: false, collection: { status: "POSTED" } },
  select: { amount: true },
} as const;

/** Applied totals for billingBalance: allocations + return-credit
 * applications, plus the settlement-only shares placed on the billing. */
function balanceApplied(b: {
  allocations: { cashApplied: unknown; withholdingApplied?: unknown }[];
  creditApplications: { cashApplied: unknown; withholdingApplied?: unknown }[];
  collectionDeductions: { amount: unknown }[];
}) {
  return {
    ...appliedOf([...b.allocations, ...b.creditApplications]),
    settledApplied: fromScaled(
      b.collectionDeductions.reduce((a, x) => a + toScaled(money(x.amount as never), 2), 0n),
      2,
    ),
  };
}

type BillingListFilters = {
  customerId?: string;
  salesOrderId?: string;
  status?: BillingStatus | "ALL" | "OVERDUE";
  q?: string;
  /** Inclusive Manila YYYY-MM-DD bounds on invoiceDate (DATE column). */
  fromYmd?: string;
  toYmd?: string;
};

/** Shared where-clause for list + uncapped sum (listBillingsPage pages with it; listBillings keeps take:200). */
function billingsWhere(filters: BillingListFilters) {
  const where: {
    customerId?: string;
    salesOrderId?: string;
    status?: BillingStatus | { not: "VOID" };
    invoiceDate?: { gte?: Date; lte?: Date };
    OR?: ({ number: { contains: string } } | { customer: { name: { contains: string } } } | { invoiceNo: number })[];
  } = {};
  if (filters.customerId) where.customerId = filters.customerId;
  if (filters.salesOrderId) where.salesOrderId = filters.salesOrderId;
  if (filters.status && filters.status !== "ALL" && filters.status !== "OVERDUE") where.status = filters.status;
  if (filters.fromYmd || filters.toYmd) {
    where.invoiceDate = {
      ...(filters.fromYmd ? { gte: new Date(`${filters.fromYmd}T00:00:00.000Z`) } : {}),
      ...(filters.toYmd ? { lte: new Date(`${filters.toYmd}T00:00:00.000Z`) } : {}),
    };
    // Month / range views skip voids so totals match "billed this month".
    if (!filters.status || filters.status === "ALL") where.status = { not: "VOID" };
  }
  if (filters.q?.trim()) {
    const q = filters.q.trim();
    const asNo = Number(q);
    where.OR = [
      { number: { contains: q } },
      { customer: { name: { contains: q } } },
      ...(Number.isInteger(asNo) ? [{ invoiceNo: asNo }] : []),
    ];
  }
  return where;
}

/**
 * Uncapped Σ(amount) with the same filters as listBillings (voids excluded on
 * month/range views). Home money must use this — listBillings is take:200.
 */
export async function sumBillingsAmount(filters: BillingListFilters = {}): Promise<string> {
  if (filters.status === "OVERDUE") {
    throw new Error("sumBillingsAmount does not support OVERDUE; use arAgingSummary().overdueCount / overdue.");
  }
  const agg = await db.billing.aggregate({ where: billingsWhere(filters), _sum: { amount: true } });
  return money(agg._sum.amount ?? 0);
}

async function billingsList(filters: BillingListFilters, window: { skip: number; take: number }) {
  const snap = await getSettingsSnapshot();
  const grace = snap.settings.collections.overdueGraceDays;
  const today = billingToday();
  const overdueOnly = filters.status === "OVERDUE";
  const where = billingsWhere(filters);
  // OVERDUE: exclude voids up front; filter overdue before paging so recent
  // current invoices cannot crowd overdue rows off the page.
  if (overdueOnly) where.status = { not: "VOID" };

  const rows = await db.billing.findMany({
    where,
    include: {
      customer: { select: { id: true, name: true, withholdingType: true } },
      salesOrder: {
        select: {
          id: true,
          number: true,
          iarDate: true,
          buyerPoNo: true,
          quote: { select: { number: true, buyerPoNo: true } },
        },
      },
      allocations: { where: { collection: { status: "POSTED" } } },
      // Audit D: return-credit applications reduce the balance too.
      // Audit D: only POSTED returns count — a voided return un-applies its credit.
      creditApplications: { where: { customerCredit: { customerReturn: { status: "POSTED" } } } },
      collectionDeductions: SETTLED_DEDUCTIONS_INCLUDE,
    },
    orderBy: [{ invoiceDate: "desc" }, { createdAt: "desc" }],
    // Page after overdue filter (below). Other statuses page in the DB query.
    ...(overdueOnly ? {} : { skip: window.skip, take: window.take }),
  });
  const mapped = rows.map((b) => {
    const isGov = b.customer.withholdingType === "GOVERNMENT";
    const effectiveExpectedDate = b.expectedDate ?? (b.salesOrder?.iarDate ? expectedPaymentDateFromIar(b.salesOrder.iarDate) : null);
    const balance = billingBalance(money(b.amount), balanceApplied(b));
    const od = overdueInfo(b.dueDate, balance, grace, today, isGov);
    return {
      id: b.id,
      number: b.number,
      invoiceNo: b.invoiceNo,
      invoiceDate: ymd(b.invoiceDate)!,
      dueDate: ymd(b.dueDate)!,
      expectedDate: ymd(effectiveExpectedDate),
      expectedPaymentLabel: effectiveExpectedDate ? formatExpectedPaymentLabel(effectiveExpectedDate) : null,
      isGovernment: isGov,
      amount: money(b.amount),
      balance,
      status: b.status,
      customer: b.customer,
      salesOrder: b.salesOrder,
      overdue: od,
      aging: agingBucket(b.dueDate, today, isGov) as AgingBucket,
    };
  });
  if (overdueOnly) return mapped.filter((r) => r.overdue.overdue).slice(window.skip, window.skip + window.take);
  return mapped;
}

/** First 200 matching rows — the long-standing shape for detail/search/home callers. */
export async function listBillings(filters: BillingListFilters = {}) {
  return billingsList(filters, { skip: 0, take: 200 });
}

export type BillingListPage = {
  rows: Awaited<ReturnType<typeof listBillings>>;
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
};

/**
 * One page of the billings list plus the full filtered count (finding 1023:
 * the plain list capped at take:200, so billings past 200 were unreachable).
 * The money totals elsewhere (arAgingSummary, taxYearBillingMeter,
 * sumBillingsAmount) are separate uncapped aggregations, untouched by paging.
 */
export async function listBillingsPage(
  filters: BillingListFilters & { page?: number; pageSize?: number } = {},
): Promise<BillingListPage> {
  const { page, pageSize, ...listFilters } = filters;
  if (listFilters.status === "OVERDUE") {
    // Overdue is decided in memory, so count and page the mapped list itself.
    const all = await billingsList(listFilters, { skip: 0, take: Number.MAX_SAFE_INTEGER });
    const win = billingPageWindow(all.length, page, pageSize);
    return {
      rows: all.slice(win.skip, win.skip + win.take),
      total: all.length,
      page: win.page,
      pageSize: win.pageSize,
      totalPages: win.totalPages,
    };
  }
  const total = await db.billing.count({ where: billingsWhere(listFilters) });
  const win = billingPageWindow(total, page, pageSize);
  const rows = await billingsList(listFilters, { skip: win.skip, take: win.pageSize });
  return { rows, total, page: win.page, pageSize: win.pageSize, totalPages: win.totalPages };
}

export async function getBillingView(id: string) {
  const snap = await getSettingsSnapshot();
  const grace = snap.settings.collections.overdueGraceDays;
  const b = await db.billing.findUnique({
    where: { id },
    include: {
      customer: { select: { id: true, name: true, tin: true, withholdingType: true } },
      salesOrder: {
        select: {
          id: true,
          number: true,
          terms: true,
          contractPrice: true,
          status: true,
          iarDate: true,
          buyerPoNo: true,
          quote: { select: { number: true, buyerPoNo: true } },
        },
      },
      allocations: {
        where: { collection: { status: "POSTED" } },
        include: { collection: { select: { id: true, number: true, date: true, method: true, receiptNo: true, status: true } } },
      },
      // Audit D: return-credit applications, with their credit memo number.
      creditApplications: {
        where: { customerCredit: { customerReturn: { status: "POSTED" } } },
        include: { customerCredit: { include: { customerReturn: { select: { number: true, returnDate: true } } } } },
      },
      collectionDeductions: SETTLED_DEDUCTIONS_INCLUDE,
      attachments: { where: { archivedAt: null }, orderBy: { createdAt: "desc" } },
      withholdings: {
        orderBy: { createdAt: "desc" },
        include: {
          lines: { where: { amount: { gt: 0 } }, orderBy: [{ atcCode: "asc" }, { createdAt: "asc" }] },
        },
      },
    },
  });
  if (!b) return null;
  const isGov = b.customer.withholdingType === "GOVERNMENT";
  const effectiveExpectedDate = b.expectedDate ?? (b.salesOrder?.iarDate ? expectedPaymentDateFromIar(b.salesOrder.iarDate) : null);
  const applied = balanceApplied(b);
  const balance = billingBalance(money(b.amount), applied);
  const od = overdueInfo(b.dueDate, balance, grace, undefined, isGov);
  // Markers pair 3 (Billing vs SO): where this billing sits against the
  // whole order — total billed so far + this billing's position. Live
  // (non-void) billings only; VOID billings keep the plain view.
  const siblings =
    b.status !== "VOID"
      ? await db.billing.findMany({
          where: { salesOrderId: b.salesOrderId, status: { not: "VOID" } },
          select: { id: true, amount: true },
          orderBy: { createdAt: "asc" },
        })
      : [];
  const billedTotal = fromScaled(
    siblings.reduce((acc, s) => acc + toScaled(money(s.amount), 2), 0n),
    2,
  );
  const billingCoverage =
    b.status !== "VOID"
      ? {
          note: billingCoverageNote({ billedTotal, contractPrice: money(b.salesOrder.contractPrice) }),
          position: billingPositionNote(
            siblings.findIndex((s) => s.id === b.id),
            siblings.length,
          ),
        }
      : null;
  return {
    id: b.id,
    number: b.number,
    invoiceNo: b.invoiceNo,
    invoiceDate: ymd(b.invoiceDate)!,
    dueDate: ymd(b.dueDate)!,
    expectedDate: ymd(effectiveExpectedDate),
    expectedPaymentLabel: effectiveExpectedDate ? formatExpectedPaymentLabel(effectiveExpectedDate) : null,
    isGovernment: isGov,
    amount: money(b.amount),
    withholdingExpected: money(b.withholdingExpected),
    netExpected: money(b.netExpected),
    status: b.status,
    notes: b.notes,
    voidReason: b.voidReason,
    voidedAt: b.voidedAt,
    needsAdminCheck: b.needsAdminCheck,
    customer: b.customer,
    salesOrder: { ...b.salesOrder, contractPrice: money(b.salesOrder.contractPrice) },
    /** Markers pair 3: coverage vs the SO (null on VOID billings). */
    billingCoverage,
    balance,
    applied,
    overdue: od,
    allocations: b.allocations.map((a) => ({
      id: a.id,
      cashApplied: money(a.cashApplied),
      withholdingApplied: money(a.withholdingApplied),
      collection: {
        ...a.collection,
        date: ymd(a.collection.date)!,
      },
    })),
    // Audit D: credit-memo applications on this billing.
    creditApplications: b.creditApplications.map((a) => ({
      id: a.id,
      cashApplied: money(a.cashApplied),
      appliedOn: ymd(a.appliedOn)!,
      creditMemo: a.customerCredit.customerReturn.number,
      creditMemoDate: ymd(a.customerCredit.customerReturn.returnDate)!,
    })),
    attachments: b.attachments.map((a) => ({
      id: a.id,
      fileName: a.fileName,
      mimeType: a.mimeType,
      sizeBytes: a.sizeBytes,
      href: `/files/attachments/${a.id}`,
    })),
    withholdings: b.withholdings.map((w) => ({
      id: w.id,
      amount: money(w.amount),
      rate: String(w.rate),
      atcCode: w.atcCode,
      status: w.status as Withholding2307Status,
      receivedAt: ymd(w.receivedAt),
      periodFrom: ymd(w.periodFrom),
      periodTo: ymd(w.periodTo),
      lines: w.lines.map((l) => ({
        id: l.id,
        amount: money(l.amount),
        rate: String(l.rate),
        atcCode: l.atcCode,
      })),
    })),
  };
}

type CollectionListFilters = {
  customerId?: string;
  status?: CollectionStatus | "ALL";
  q?: string;
  /** Inclusive Manila YYYY-MM-DD bounds on collection date (DATE column). */
  fromYmd?: string;
  toYmd?: string;
};

/** Shared where-clause for list + uncapped sum (list pages still page with take:200). */
function collectionsWhere(filters: CollectionListFilters) {
  const where: {
    customerId?: string;
    status?: CollectionStatus;
    date?: { gte?: Date; lte?: Date };
    OR?: ({ number: { contains: string } } | { receiptNo: { contains: string } } | { customer: { name: { contains: string } } } | { reference: { contains: string } })[];
  } = {};
  if (filters.customerId) where.customerId = filters.customerId;
  if (filters.status && filters.status !== "ALL") where.status = filters.status;
  if (filters.fromYmd || filters.toYmd) {
    where.date = {
      ...(filters.fromYmd ? { gte: new Date(`${filters.fromYmd}T00:00:00.000Z`) } : {}),
      ...(filters.toYmd ? { lte: new Date(`${filters.toYmd}T00:00:00.000Z`) } : {}),
    };
  }
  if (filters.q?.trim()) {
    const q = filters.q.trim();
    where.OR = [{ number: { contains: q } }, { receiptNo: { contains: q } }, { customer: { name: { contains: q } } }, { reference: { contains: q } }];
  }
  return where;
}

/**
 * Uncapped Σ(amountReceived) with the same filters as listCollections.
 * Home money must use this — listCollections is take:200.
 */
export async function sumCollectionsReceived(filters: CollectionListFilters = {}): Promise<string> {
  const agg = await db.collection.aggregate({
    where: collectionsWhere(filters),
    _sum: { amountReceived: true },
  });
  return money(agg._sum.amountReceived ?? 0);
}

/** Posted collection allocations' 2307 credited, same filters as sumCollectionsReceived. */
export async function sumWithholdingCredited(filters: CollectionListFilters = {}): Promise<string> {
  const rows = await db.collectionAllocation.findMany({
    where: { collection: collectionsWhere(filters) },
    select: { withholdingApplied: true },
  });
  let cents = 0n;
  for (const row of rows) cents += toScaled(money(row.withholdingApplied), 2);
  return fromScaled(cents, 2);
}

/** S-74: collections posted against this SO's billings (any status). */
export async function listSalesOrderCollections(salesOrderId: string) {
  const rows = await db.collection.findMany({
    where: { allocations: { some: { billing: { salesOrderId } } } },
    orderBy: [{ date: "desc" }, { createdAt: "desc" }],
  });
  return rows.map((c) => ({
    id: c.id,
    number: c.number,
    date: ymd(c.date)!,
    amountReceived: money(c.amountReceived),
    status: c.status,
  }));
}

export async function listCollections(filters: CollectionListFilters = {}) {
  const where = collectionsWhere(filters);
  const rows = await db.collection.findMany({
    where,
    include: {
      customer: { select: { id: true, name: true } },
      cashAccount: { select: { id: true, name: true } },
      allocations: true,
    },
    orderBy: [{ date: "desc" }, { createdAt: "desc" }],
    take: 200,
  });
  return rows.map((c) => {
    const cashApplied = fromScaled(
      c.allocations.reduce((a, x) => a + toScaled(money(x.cashApplied), 2), 0n),
      2,
    );
    const credit = unappliedCash(money(c.amountReceived), c.allocations.map((a) => money(a.cashApplied)));
    return {
      id: c.id,
      number: c.number,
      date: ymd(c.date)!,
      method: c.method as CollectionMethod,
      receiptNo: c.receiptNo,
      amountReceived: money(c.amountReceived),
      cashAccount: c.cashAccount,
      cashApplied,
      unappliedCredit: credit,
      status: c.status,
      // Audit E: deposit / advance — money held as customer credit.
      isDeposit: c.isDeposit,
      customer: c.customer,
    };
  });
}

export async function getCollectionView(id: string) {
  const c = await db.collection.findUnique({
    where: { id },
    include: {
      customer: { select: { id: true, name: true, tin: true } },
      cashAccount: { select: { id: true, name: true } },
      allocations: {
        include: {
          billing: { select: { id: true, number: true, invoiceNo: true, amount: true, dueDate: true, status: true } },
        },
      },
      attachments: {
        where: { archivedAt: null },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          fileName: true,
          sizeBytes: true,
          mimeType: true,
          createdAt: true,
          uploadedBy: { select: { name: true } },
        },
      },
      withholdings: true,
    },
  });
  if (!c) return null;
  const cashApplied = fromScaled(
    c.allocations.reduce((a, x) => a + toScaled(money(x.cashApplied), 2), 0n),
    2,
  );
  return {
    id: c.id,
    number: c.number,
    date: ymd(c.date)!,
    method: c.method,
    reference: c.reference,
    checkBank: c.checkBank,
    checkDate: ymd(c.checkDate),
    receiptNo: c.receiptNo,
    amountReceived: money(c.amountReceived),
    cashAccount: c.cashAccount,
    cashApplied,
    unappliedCredit: unappliedCash(money(c.amountReceived), c.allocations.map((a) => money(a.cashApplied))),
    notes: c.notes,
    status: c.status,
    // Audit E: deposit / advance.
    isDeposit: c.isDeposit,
    voidReason: c.voidReason,
    needsAdminCheck: c.needsAdminCheck,
    customer: c.customer,
    allocations: c.allocations.map((a) => ({
      id: a.id,
      cashApplied: money(a.cashApplied),
      withholdingApplied: money(a.withholdingApplied),
      billing: {
        ...a.billing,
        amount: money(a.billing.amount),
        dueDate: ymd(a.billing.dueDate)!,
      },
    })),
    attachments: c.attachments.map((a) => ({
      id: a.id,
      fileName: a.fileName,
      sizeBytes: a.sizeBytes,
      mimeType: a.mimeType,
      uploadedBy: a.uploadedBy.name,
      createdAt: a.createdAt,
      href: `/files/attachments/${a.id}`,
    })),
    withholdings: c.withholdings.map((w) => ({
      id: w.id,
      amount: money(w.amount),
      rate: String(w.rate),
      atcCode: w.atcCode,
      status: w.status,
      billingId: w.billingId,
      periodFrom: ymd(w.periodFrom),
      periodTo: ymd(w.periodTo),
      receivedAt: ymd(w.receivedAt),
    })),
  };
}

/** Staff-recorded billings and collections still waiting for an Admin check. */
export async function listNeedsAdminCheck() {
  const [billings, collections] = await Promise.all([
    db.billing.findMany({
      where: { needsAdminCheck: true, status: { not: "VOID" } },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: { id: true, number: true, invoiceNo: true, amount: true, customer: { select: { name: true } } },
    }),
    db.collection.findMany({
      where: { needsAdminCheck: true, status: { not: "VOID" } },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: { id: true, number: true, amountReceived: true, customer: { select: { name: true } } },
    }),
  ]);
  return {
    billings: billings.map((b) => ({
      id: b.id,
      number: b.number,
      label: `Booklet #${formatBookletNumber(b.invoiceNo)}`,
      customer: b.customer.name,
      amount: money(b.amount),
      href: `/billing/billings/${b.id}`,
    })),
    collections: collections.map((c) => ({
      id: c.id,
      number: c.number,
      label: "Collection",
      customer: c.customer.name,
      amount: money(c.amountReceived),
      href: `/billing/collections/${c.id}`,
    })),
  };
}

export type CustomerAgingRow = {
  customerId: string;
  customerName: string;
  aging: AgingAmounts;
  overdue: string;
  credit: string;
};

/**
 * Unapplied customer credit for every customer with POSTED collections, in one
 * pass (same math as customerCreditBalance per id).
 */
async function customerCreditsGrouped(): Promise<Map<string, { name: string; credit: string }>> {
  const collections = await db.collection.findMany({
    where: { status: "POSTED" },
    select: {
      customerId: true,
      amountReceived: true,
      allocations: { select: { cashApplied: true } },
      customer: { select: { name: true } },
    },
  });
  const scaled = new Map<string, { name: string; credit: bigint }>();
  for (const c of collections) {
    const unapplied = unappliedCash(
      money(c.amountReceived),
      c.allocations.map((a) => money(a.cashApplied)),
    );
    const cur = scaled.get(c.customerId) ?? { name: c.customer.name, credit: 0n };
    cur.credit += toScaled(unapplied, 2);
    scaled.set(c.customerId, cur);
  }
  // Same second source as customerCreditBalance: unapplied credit memos.
  const returnCredits = await db.customerCredit.findMany({
    where: { customerReturn: { status: "POSTED" } },
    select: {
      customerId: true,
      amount: true,
      applications: { select: { cashApplied: true } },
      customer: { select: { name: true } },
    },
  });
  for (const c of returnCredits) {
    const applied = c.applications.reduce((a, x) => a + toScaled(money(x.cashApplied), 2), 0n);
    const cur = scaled.get(c.customerId) ?? { name: c.customer.name, credit: 0n };
    cur.credit += toScaled(money(c.amount), 2) - applied;
    scaled.set(c.customerId, cur);
  }
  const out = new Map<string, { name: string; credit: string }>();
  for (const [id, v] of scaled) out.set(id, { name: v.name, credit: fromScaled(v.credit, 2) });
  return out;
}

/**
 * Count of PENDING 2307 certificates awaiting receipt (amount > 0, collection
 * POSTED). Same rows as the pending2307 sum below and the PENDING rows on
 * /billing/2307, so the count, the peso total, and the list always agree.
 * Same number on Home and /billing/2307.
 */
export async function countPending2307Certificates(): Promise<number> {
  return db.withholding2307.count({
    where: { status: "PENDING", amount: { gt: 0 }, collection: { status: "POSTED" } },
  });
}

export async function arAgingSummary(): Promise<{
  totalReceivable: string;
  overdue: string;
  /** Count of non-void billings with balance > 0 that are past due (grace applied). */
  overdueCount: number;
  /** Id of the newest (latest-created) overdue billing, or null when none is overdue. */
  newestOverdueBillingId: string | null;
  /** Count of non-void billings with balance > 0 (open AR). */
  openCount: number;
  /** Peso sum of PENDING 2307 amounts (kept for billing hub; count is separate). */
  pending2307: string;
  /** Count of PENDING 2307 certificates awaiting receipt (same rows as pending2307). */
  pending2307Count: number;
  credit: string;
  byCustomer: CustomerAgingRow[];
  graceDays: number;
}> {
  const snap = await getSettingsSnapshot();
  const grace = snap.settings.collections.overdueGraceDays;
  const today = billingToday();
  const billings = await db.billing.findMany({
    where: { status: { not: "VOID" } },
    include: {
      customer: { select: { id: true, name: true, withholdingType: true } },
      allocations: { where: { collection: { status: "POSTED" } } },
      // F14: return-credit applications reduce the balance too — the
      // global summary missed the merge the list/detail loaders already
      // had (Audit D), so a billing settled by a credit memo still
      // counted as fully owed here, on Home, and on the billing hub.
      creditApplications: { where: { customerCredit: { customerReturn: { status: "POSTED" } } } },
      collectionDeductions: SETTLED_DEDUCTIONS_INCLUDE,
    },
  });
  const byCustomer = new Map<string, { name: string; rows: { dueDate: Date; balance: string; isGovernment?: boolean }[]; overdue: bigint }>();
  let totalRecv = 0n;
  let totalOverdue = 0n;
  let overdueCount = 0;
  let newestOverdue: { id: string; createdAt: Date } | null = null;
  let openCount = 0;
  for (const b of billings) {
    const isGov = b.customer.withholdingType === "GOVERNMENT";
    const balance = billingBalance(money(b.amount), balanceApplied(b));
    const bal = toScaled(balance, 2);
    if (bal <= 0n) continue;
    openCount += 1;
    totalRecv += bal;
    const od = isOverdue(b.dueDate, balance, today, grace, isGov);
    if (od) {
      totalOverdue += bal;
      overdueCount += 1;
      // Newest = latest createdAt; the id breaks ties so the pick is
      // deterministic. The bell's overdue fingerprint reads this — it
      // is computed from the rows already loaded here, no extra query.
      if (
        !newestOverdue ||
        b.createdAt.getTime() > newestOverdue.createdAt.getTime() ||
        (b.createdAt.getTime() === newestOverdue.createdAt.getTime() && b.id > newestOverdue.id)
      ) {
        newestOverdue = { id: b.id, createdAt: b.createdAt };
      }
    }
    const bucket = byCustomer.get(b.customerId) ?? { name: b.customer.name, rows: [], overdue: 0n };
    bucket.rows.push({ dueDate: b.dueDate, balance, isGovernment: isGov });
    if (od) bucket.overdue += bal;
    byCustomer.set(b.customerId, bucket);
  }

  const [pending2307, pending2307Count, creditsByCustomer] = await Promise.all([
    db.withholding2307.aggregate({
      where: { status: "PENDING", amount: { gt: 0 }, collection: { status: "POSTED" } },
      _sum: { amount: true },
    }),
    countPending2307Certificates(),
    customerCreditsGrouped(),
  ]);

  const customers: CustomerAgingRow[] = [...byCustomer.entries()].map(([customerId, v]) => ({
    customerId,
    customerName: v.name,
    aging: sumAging(v.rows, today),
    overdue: fromScaled(v.overdue, 2),
    credit: creditsByCustomer.get(customerId)?.credit ?? "0.00",
  }));

  let totalCredit = customers.reduce((a, row) => a + toScaled(row.credit, 2), 0n);

  // Also include customers with credit but no open AR.
  for (const [customerId, v] of creditsByCustomer) {
    if (byCustomer.has(customerId)) continue;
    if (toScaled(v.credit, 2) <= 0n) continue;
    totalCredit += toScaled(v.credit, 2);
    customers.push({
      customerId,
      customerName: v.name,
      aging: emptyAging(),
      overdue: "0.00",
      credit: v.credit,
    });
  }

  customers.sort((a, b) => b.aging.total.localeCompare(a.aging.total) || a.customerName.localeCompare(b.customerName));

  return {
    totalReceivable: fromScaled(totalRecv, 2),
    overdue: fromScaled(totalOverdue, 2),
    overdueCount,
    newestOverdueBillingId: newestOverdue?.id ?? null,
    openCount,
    pending2307: money(pending2307._sum.amount ?? 0),
    pending2307Count,
    credit: fromScaled(totalCredit, 2),
    byCustomer: customers,
    graceDays: grace,
  };
}

export async function list2307(filters: { status?: Withholding2307Status | "ALL"; customerId?: string } = {}) {
  const where: {
    amount: { gt: number };
    status?: Withholding2307Status;
    customerId?: string;
    collection: { status: "POSTED" };
  } = { amount: { gt: 0 }, collection: { status: "POSTED" } };
  if (filters.status && filters.status !== "ALL") where.status = filters.status;
  if (filters.customerId) where.customerId = filters.customerId;
  const rows = await db.withholding2307.findMany({
    where,
    include: {
      customer: { select: { id: true, name: true } },
      billing: { select: { id: true, number: true, invoiceNo: true } },
      collection: { select: { id: true, number: true, date: true } },
      attachments: { where: { archivedAt: null } },
      lines: { orderBy: [{ atcCode: "asc" }, { createdAt: "asc" }] },
    },
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
    take: 200,
  });
  // One display row per ATC line (fallback to parent when no lines yet).
  return rows.flatMap((w) => {
    const base = {
      parentId: w.id,
      status: w.status,
      receivedAt: ymd(w.receivedAt),
      periodFrom: ymd(w.periodFrom),
      periodTo: ymd(w.periodTo),
      customer: w.customer,
      billing: w.billing,
      collection: w.collection ? { ...w.collection, date: ymd(w.collection.date)! } : null,
      attachments: w.attachments.map((a) => ({ id: a.id, fileName: a.fileName, href: `/files/attachments/${a.id}` })),
    };
    const activeLines = w.lines.filter((l) => toScaled(money(l.amount), 2) > 0n);
    const lines =
      activeLines.length > 0
        ? activeLines
        : w.lines.length === 0
          ? [{ id: w.id, rate: w.rate, atcCode: w.atcCode, amount: w.amount }]
          : [];
    return lines.map((line) => ({
      ...base,
      id: line.id,
      // Mark-received acts on the parent; every line carries the action control.
      markId: w.id,
      amount: money(line.amount),
      rate: String(line.rate),
      atcCode: line.atcCode,
    }));
  });
}

export async function getBookletView(docType: BookletType = "SI", page = 1) {
  const snap = await getSettingsSnapshot();
  const range =
    docType === "DR"
      ? snap.settings.invoiceBooklet.deliveryReceipt
      : docType === "CR"
        ? snap.settings.invoiceBooklet.collectionReceipt
        : snap.settings.invoiceBooklet.salesInvoice ?? snap.settings.invoiceBooklet;

  let used: { invoiceNo: number; id: string; number: string; status: string }[] = [];
  if (docType === "SI") {
    const billings = await db.billing.findMany({
      where: { invoiceNo: { gte: range.seriesFrom, lte: range.seriesTo } },
      select: { id: true, number: true, invoiceNo: true, status: true },
    });
    used = billings.map((b) => ({
      invoiceNo: b.invoiceNo,
      id: b.id,
      number: b.number,
      status: b.status,
    }));
  } else if (docType === "DR") {
    const deliveries = await db.delivery.findMany({
      select: { id: true, drNumber: true, voidedAt: true },
    });
    used = deliveries.flatMap((d) => {
      const n = parseBookletSerial(d.drNumber);
      if (n == null || n < range.seriesFrom || n > range.seriesTo) return [];
      return [{
        invoiceNo: n,
        id: d.id,
        number: `DR #${formatSerialDisplay(d.drNumber)}`,
        status: d.voidedAt ? "VOID" : "RECORDED",
      }];
    });
  } else if (docType === "CR") {
    const collections = await db.collection.findMany({
      where: { receiptNo: { not: null } },
      select: { id: true, number: true, receiptNo: true, status: true },
    });
    used = collections.flatMap((c) => {
      const n = parseBookletSerial(c.receiptNo);
      if (n == null || n < range.seriesFrom || n > range.seriesTo) return [];
      return [{
        invoiceNo: n,
        id: c.id,
        number: formatSerialDisplay(c.receiptNo)!,
        status: c.status,
      }];
    });
  }

  const spoiled = await db.spoiledBookletNumber.findMany({
    where: { type: docType, number: { gte: range.seriesFrom, lte: range.seriesTo } },
    select: { id: true, number: true, reason: true },
  });

  // The serial claim is the permanent record: it survives document deletes,
  // so a claimed number whose document was deleted (and which was never
  // marked spoiled) still counts as used. Without this the grid — and the
  // next-free suggestion built on it — would offer a number the write path
  // then rejects as already used.
  const claims = await db.bookletSerialClaim.findMany({
    where: { type: docType, number: { gte: range.seriesFrom, lte: range.seriesTo } },
    select: { number: true },
  });
  const covered = new Set<number>([...used.map((u) => u.invoiceNo), ...spoiled.map((s) => s.number)]);
  const claimedOnly: UsedDocSlot[] = claims
    .filter((c) => !covered.has(c.number))
    .map((c) => ({ invoiceNo: c.number, status: "RECORDED" }));

  const typeName = BOOKLET_DOC_TYPES[docType]?.label ?? "Sales Invoice";
  const grid = bookletGrid(range, [...used, ...claimedOnly], spoiled, typeName, page);

  return {
    docType,
    typeName,
    range,
    ...grid,
    spoiled,
  };
}

export type BookletWarning = { type: BookletType; warning: string; href: string };

export async function getAllBookletWarnings(): Promise<BookletWarning[]> {
  const types: BookletType[] = ["SI", "DR", "CR"];
  const views = await Promise.all(types.map((t) => getBookletView(t)));
  return views.flatMap((v) =>
    v.warning ? [{ type: v.docType, warning: v.warning, href: `/billing/booklet?type=${v.docType}` }] : [],
  );
}

export async function customerArSnapshot(customerId: string) {
  const snap = await getSettingsSnapshot();
  const grace = snap.settings.collections.overdueGraceDays;
  const today = billingToday();
  const [customer, billings] = await Promise.all([
    db.customer.findUnique({ where: { id: customerId }, select: { withholdingType: true } }),
    db.billing.findMany({
      where: { customerId, status: { not: "VOID" } },
      include: {
        allocations: { where: { collection: { status: "POSTED" } } },
        // Audit D: return-credit applications reduce the balance too.
        // Audit D: only POSTED returns count.
        creditApplications: { where: { customerCredit: { customerReturn: { status: "POSTED" } } } },
        collectionDeductions: SETTLED_DEDUCTIONS_INCLUDE,
      },
    }),
  ]);
  const isGov = customer?.withholdingType === "GOVERNMENT";
  const rows = billings.map((b) => {
    const balance = billingBalance(money(b.amount), balanceApplied(b));
    return { dueDate: b.dueDate, balance, isGovernment: isGov, overdue: isOverdue(b.dueDate, balance, today, grace, isGov) };
  });
  const aging = sumAging(rows, today);
  const overdue = fromScaled(
    rows.filter((r) => r.overdue).reduce((a, r) => a + toScaled(r.balance, 2), 0n),
    2,
  );
  const credit = await customerCreditBalance(customerId);
  // Audit E: deposits held — unapplied cash on isDeposit collections.
  const deposits = await customerDepositBalance(customerId);
  const anyOverdue = rows.some((r) => r.overdue);
  // D33: "ever billed" is separate from "still owed" — a customer whose
  // billings are all paid has an aging total of 0 but was billed.
  return { aging, overdue, credit, deposits, anyOverdue, graceDays: grace, balanceDue: aging.total, hasBillings: billings.length > 0 };
}

/** Statement of account data (printable). The document title stays in the header; the disclaimer field carries the one shared BIR reference-only text (BILLING_DISCLAIMER). */
export async function getStatement(customerId: string, from?: Date | null, to?: Date | null) {
  const snap = await getSettingsSnapshot();
  const customer = await db.customer.findUnique({
    where: { id: customerId },
    include: {
      addresses: { where: { archivedAt: null, kind: "BILLING" }, orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }], take: 1 },
    },
  });
  if (!customer) return null;

  const billingWhere: { customerId: string; status: { not: "VOID" }; invoiceDate?: { gte?: Date; lte?: Date } } = {
    customerId,
    status: { not: "VOID" },
  };
  if (from || to) {
    billingWhere.invoiceDate = {};
    if (from) billingWhere.invoiceDate.gte = from;
    if (to) billingWhere.invoiceDate.lte = to;
  }

  const billings = await db.billing.findMany({
    where: billingWhere,
    include: {
      allocations: { where: { collection: { status: "POSTED" } } },
      // Audit D: return-credit applications (opening balance below).
      // Audit D: only POSTED returns count.
      creditApplications: { where: { customerCredit: { customerReturn: { status: "POSTED" } } } },
    },
    orderBy: [{ invoiceDate: "asc" }, { invoiceNo: "asc" }],
  });
  const collections = await db.collection.findMany({
    where: {
      customerId,
      status: "POSTED",
      ...(from || to
        ? { date: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } }
        : {}),
    },
    include: {
      allocations: true,
      // Settlement-only shares this collection placed on billings
      // (OTHER, not cash-affecting, billingId set — the PR #398
      // placement definition). They settle billings without cash, so
      // the walk below carries them on their own line; the unplaced
      // remainder row (billingId null) settles nothing and never
      // appears here.
      deductions: {
        where: { kind: "OTHER", cashAffecting: false, billingId: { not: null } },
        select: { amount: true },
      },
    },
    orderBy: [{ date: "asc" }, { createdAt: "asc" }],
  });
  // Audit D: credit memos in range (POSTED returns only).
  const returnCredits = await db.customerCredit.findMany({
    where: {
      customerId,
      customerReturn: {
        status: "POSTED",
        ...(from || to
          ? { returnDate: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } }
          : {}),
      },
    },
    include: { applications: true, customerReturn: { select: { number: true, returnDate: true } } },
    orderBy: [{ customerReturn: { returnDate: "asc" } }, { createdAt: "asc" }],
  });

  // Opening balance: billings before `from` still open, minus collections before `from`.
  let opening = 0n;
  if (from) {
    const priorBillings = await db.billing.findMany({
      where: { customerId, status: { not: "VOID" }, invoiceDate: { lt: from } },
      // Only applications dated before `from` (not today's full allocation history).
      include: {
        allocations: { where: { collection: { status: "POSTED" }, appliedOn: { lt: from } } },
        // Audit D: return-credit applications dated before `from`.
        creditApplications: {
          where: { appliedOn: { lt: from }, customerCredit: { customerReturn: { status: "POSTED" } } },
        },
        // Settlement-only shares placed before `from`: a deduction row
        // carries no applied-on date of its own, so its collection's
        // date is the placement date.
        collectionDeductions: {
          where: { kind: "OTHER", cashAffecting: false, collection: { status: "POSTED", date: { lt: from } } },
          select: { amount: true },
        },
      },
    });
    for (const b of priorBillings) {
      opening += toScaled(billingBalance(money(b.amount), balanceApplied(b)), 2);
    }
    // Unapplied credit as of `from`: prior collections minus applications before `from`.
    const priorCols = await db.collection.findMany({
      where: { customerId, status: "POSTED", date: { lt: from } },
      include: { allocations: true },
    });
    // Audit D: prior return credits minus their applications before `from`.
    const priorReturnCredits = await db.customerCredit.findMany({
      where: { customerId, customerReturn: { status: "POSTED", returnDate: { lt: from } } },
      include: { applications: true },
    });
    const openingCredit = openingCreditAsOf(
      [
        ...priorCols.map((c) => ({
          amountReceived: money(c.amountReceived),
          applications: c.allocations.map((a) => ({ cashApplied: money(a.cashApplied), date: a.appliedOn })),
        })),
        ...priorReturnCredits.map((c) => ({
          amountReceived: money(String(c.amount)),
          applications: c.applications.map((a) => ({ cashApplied: money(String(a.cashApplied)), date: a.appliedOn })),
        })),
      ],
      from,
    );
    opening -= toScaled(openingCredit, 2);
  }

  type Line =
    | { kind: "billing"; date: string; invoiceNo: number; dueDate: string; amount: string; id: string }
    | {
        kind: "collection";
        date: string;
        method: CollectionMethod;
        receiptNo: string | null;
        cash: string;
        withholding: string;
        id: string;
        unapplied: string;
        // Audit E: a deposit collection is labelled as a deposit.
        isDeposit: boolean;
      }
    // Audit D: a credit memo reduces what the customer owes.
    | { kind: "credit"; date: string; number: string; amount: string; id: string }
    // A settlement-only share placed by an in-period collection: it
    // reduces what the customer owes without any cash moving.
    | { kind: "settlement"; date: string; receiptNo: string | null; number: string; amount: string; id: string };

  const lines: Line[] = [];
  for (const b of billings) {
    lines.push({
      kind: "billing",
      date: ymd(b.invoiceDate)!,
      invoiceNo: b.invoiceNo,
      dueDate: ymd(b.dueDate)!,
      amount: money(b.amount),
      id: b.id,
    });
  }
  for (const c of collections) {
    const cash = fromScaled(
      c.allocations.reduce((a, x) => a + toScaled(money(x.cashApplied), 2), 0n),
      2,
    );
    const wh = fromScaled(
      c.allocations.reduce((a, x) => a + toScaled(money(x.withholdingApplied), 2), 0n),
      2,
    );
    lines.push({
      kind: "collection",
      date: ymd(c.date)!,
      method: c.method,
      receiptNo: c.receiptNo,
      cash,
      withholding: wh,
      unapplied: unappliedCash(money(c.amountReceived), c.allocations.map((a) => money(a.cashApplied))),
      id: c.id,
      isDeposit: c.isDeposit,
    });
  }
  // Audit D: credit memos (full credit amount; applications against billings
  // are already reflected by the billing lines showing the full amount minus
  // nothing — the memo line itself is the reduction, so never double-count).
  for (const cr of returnCredits) {
    lines.push({
      kind: "credit",
      date: ymd(cr.customerReturn.returnDate)!,
      number: cr.customerReturn.number,
      amount: money(String(cr.amount)),
      id: cr.id,
    });
  }
  // Settlement-only shares placed by in-period collections: one line
  // per collection, dated at the collection's date (a deduction row
  // carries no date of its own — the same rule the opening balance
  // uses for shares placed before `from`).
  for (const c of collections) {
    const settled = fromScaled(
      c.deductions.reduce((a, x) => a + toScaled(money(x.amount as never), 2), 0n),
      2,
    );
    if (toScaled(settled, 2) <= 0n) continue;
    lines.push({
      kind: "settlement",
      date: ymd(c.date)!,
      receiptNo: c.receiptNo,
      number: c.number,
      amount: settled,
      id: `${c.id}:settlement`,
    });
  }
  lines.sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind));

  let running = opening;
  const withBalance = lines.map((line) => {
    if (line.kind === "billing") running += toScaled(line.amount, 2);
    else if (line.kind === "collection") {
      running -= toScaled(line.cash, 2) + toScaled(line.withholding, 2);
      // Unapplied credit still reduces what the customer owes in net terms when shown as credit.
      running -= toScaled(line.unapplied, 2);
    } else if (line.kind === "settlement") {
      // A share settled without cash reduces what the customer owes by
      // its full amount — no cash moved, so it never touches the
      // collection line above.
      running -= toScaled(line.amount, 2);
    } else {
      // Audit D: a credit memo reduces what the customer owes by its full amount.
      running -= toScaled(line.amount, 2);
    }
    return { ...line, runningBalance: fromScaled(running, 2) };
  });

  const ar = await customerArSnapshot(customerId);
  const billingAddress = customer.addresses[0] ? formatAddress(customer.addresses[0]) : customer.address;

  return {
    disclaimer: BILLING_DISCLAIMER,
    company: snap.settings.company,
    customer: { id: customer.id, name: customer.name, tin: customer.tin, address: billingAddress },
    from: from ? ymd(from) : null,
    to: to ? ymd(to) : null,
    openingBalance: fromScaled(opening, 2),
    lines: withBalance,
    closingBalance: fromScaled(running, 2),
    credit: ar.credit,
    aging: ar.aging,
  };
}

/**
 * Gross billings YTD for the tax year (same source as the sidebar
 * non-VAT meter). Null under the VAT-registered category — the
 * ₱3M ceiling no longer exists, so the card hides (plan section 4.8).
 */
export async function taxYearBillingMeter() {
  const snap = await getSettingsSnapshot();
  const meter = await getNonVatMeter(snap.settings.taxYear);
  if (!meter) return null;
  return {
    year: meter.year,
    gross: fromScaled(toScaled(meter.used, 2), 2),
    limit: fromScaled(toScaled(meter.limit, 2), 2),
    pct: meter.pct,
    warnFirstPct: meter.warnFirstPct,
    warnSecondPct: meter.warnSecondPct,
  };
}
