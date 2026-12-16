// Sales Performance dashboard: read-only database loader.
// Turns the ERP tables into the pure input rows and computes the model.
// No writes, no caches, no external calls.

import { db } from "../db";
import { getSettingsSnapshot } from "../settings";
import { billingBalance } from "../billing/status";
import { billingToday, daysPastDue, isOverdue } from "../billing/dates";
import { money, ymd } from "../documents/common";
import { fromScaled, toScaled } from "../quotes/calc";
import { canSeeCosts, type PermissionUser } from "../permissions";
import {
  computeSalesPerformance,
  resolveCategory,
  resolveLineCategory,
  type CollectionInput,
  type DatasetInput,
  type InvoiceInput,
  type OrderInput,
  type QuoteInput,
  type SalesPerformanceModel,
} from "./compute";
import { formatAsOfPht, parsePeriodKey, type PeriodKey } from "./period";

type AppliedRow = { cashApplied: unknown; withholdingApplied?: unknown };
type BillingMoneyRow = {
  amount: unknown;
  allocations: AppliedRow[];
  creditApplications: AppliedRow[];
  collectionDeductions: { amount: unknown }[];
};

function appliedOf(allocs: AppliedRow[]): { cash: bigint; withholding: bigint } {
  let cash = 0n;
  let withholding = 0n;
  for (const a of allocs) {
    cash += toScaled(money(a.cashApplied as never), 2);
    withholding += toScaled(money((a.withholdingApplied ?? 0) as never), 2);
  }
  return { cash, withholding };
}

/** Same settlement math as src/lib/billing/views.ts balanceApplied(). */
function billingApplied(b: BillingMoneyRow): { cashApplied: string; withholdingApplied: string; settledApplied: string } {
  const a = appliedOf(b.allocations);
  const c = appliedOf(b.creditApplications);
  let settled = 0n;
  for (const d of b.collectionDeductions) settled += toScaled(money(d.amount as never), 2);
  return {
    cashApplied: fromScaled(a.cash + c.cash, 2),
    withholdingApplied: fromScaled(a.withholding + c.withholding, 2),
    settledApplied: fromScaled(settled, 2),
  };
}

export type SalesPerformancePageData = {
  model: SalesPerformanceModel;
  asOfLabel: string;
  periodKey: PeriodKey;
  /** Raw category search param resolved to a known value (for links). */
  selectedCategory: string;
  canSeeCosts: boolean;
  graceDays: number;
};

export async function loadSalesPerformance(params: {
  user: PermissionUser;
  period?: string | string[];
  category?: string | string[];
  now?: Date;
}): Promise<SalesPerformancePageData> {
  const now = params.now ?? new Date();
  const today = billingToday(now);
  const todayYmd = ymd(today)!;
  const periodKey = parsePeriodKey(params.period);
  const includeCosts = canSeeCosts(params.user);

  const snap = await getSettingsSnapshot();
  const graceDays = snap.settings.collections.overdueGraceDays;

  const [billingRows, collectionRows, orderRows, quoteRows, quoteCount, itemRows] = await Promise.all([
    db.billing.findMany({
      where: { status: { not: "VOID" } },
      orderBy: [{ invoiceDate: "desc" }, { createdAt: "desc" }],
      select: {
        id: true,
        number: true,
        invoiceDate: true,
        dueDate: true,
        amount: true,
        status: true,
        customerId: true,
        customer: { select: { id: true, name: true, withholdingType: true } },
        salesOrder: { select: { id: true, number: true } },
        allocations: { where: { collection: { status: "POSTED" } }, select: { cashApplied: true, withholdingApplied: true } },
        creditApplications: {
          where: { customerCredit: { customerReturn: { status: "POSTED" } } },
          select: { cashApplied: true },
        },
        collectionDeductions: {
          where: { kind: "OTHER", cashAffecting: false, collection: { status: "POSTED" } },
          select: { amount: true },
        },
      },
    }),
    db.collection.findMany({
      where: { status: "POSTED" },
      orderBy: [{ date: "desc" }, { createdAt: "desc" }],
      select: {
        id: true,
        number: true,
        receiptNo: true,
        date: true,
        amountReceived: true,
        customerId: true,
        customer: { select: { id: true, name: true } },
        allocations: { select: { billing: { select: { number: true } } } },
      },
    }),
    db.salesOrder.findMany({
      where: { status: { in: ["OPEN", "CLOSED"] }, businessId: null, date: { lte: today } },
      orderBy: [{ date: "desc" }, { number: "desc" }],
      select: {
        id: true,
        number: true,
        date: true,
        status: true,
        contractPrice: true,
        customerId: true,
        customer: { select: { id: true, name: true } },
        items: {
          where: { removedAt: null },
          orderBy: { sortOrder: "asc" },
          select: {
            quoteItemId: true,
            description: true,
            qty: true,
            total: true,
            supplierTotal: true,
            components: {
              where: { removedAt: null },
              orderBy: { sortOrder: "asc" },
              select: { item: { select: { category: true } } },
            },
          },
        },
        deliveries: { where: { voidedAt: null }, select: { deliveryDate: true } },
        billings: { where: { status: { not: "VOID" } }, select: { id: true, amount: true } },
      },
    }),
    db.quote.findMany({
      where: { status: "SENT", validUntil: { gte: today } },
      orderBy: [{ validUntil: "asc" }, { number: "asc" }],
      select: {
        id: true,
        number: true,
        date: true,
        validUntil: true,
        contractPrice: true,
        customerId: true,
        customer: { select: { id: true, name: true } },
      },
    }),
    db.quote.count(),
    db.item.findMany({
      where: { category: { not: null } },
      select: { category: true },
      distinct: ["category"],
    }),
  ]);

  // Billing balances from the same applied totals as the billing views.
  const billingById = new Map<string, { balanceCents: bigint; balance: string }>();
  const invoices: InvoiceInput[] = billingRows.map((b) => {
    const balance = billingBalance(money(b.amount), billingApplied(b));
    const balanceCents = toScaled(balance, 2);
    billingById.set(b.id, { balanceCents, balance });
    const isGovernment = b.customer.withholdingType === "GOVERNMENT";
    const daysOverdue = daysPastDue(b.dueDate, today, graceDays, isGovernment);
    return {
      id: b.id,
      number: b.number,
      invoiceDateYmd: ymd(b.invoiceDate)!,
      dueDateYmd: ymd(b.dueDate)!,
      customerId: b.customerId,
      customerName: b.customer.name,
      salesOrderId: b.salesOrder?.id ?? null,
      salesOrderNumber: b.salesOrder?.number ?? null,
      amount: money(b.amount),
      balance,
      isGovernment,
      daysOverdue,
      overdue: isOverdue(b.dueDate, balance, today, graceDays, isGovernment),
    };
  });

  const collections: CollectionInput[] = collectionRows.map((c) => {
    const refs = Array.from(new Set(c.allocations.map((a) => a.billing?.number).filter((n): n is string => !!n)));
    return {
      id: c.id,
      number: c.number,
      receiptNo: c.receiptNo,
      dateYmd: ymd(c.date)!,
      customerId: c.customerId,
      customerName: c.customer.name,
      amountReceived: money(c.amountReceived),
      invoiceRefs: refs.join(", "),
    };
  });

  // Resolve each SO line's category through QuoteItem.item.category, falling
  // back to active SalesOrderItemComponent.item.category for lot lines (their
  // quote-line Item is null).
  const quoteItemIds = Array.from(
    new Set(
      orderRows.flatMap((o) => o.items.map((i) => i.quoteItemId).filter((id): id is string => !!id)),
    ),
  );
  const categoryByQuoteItem = new Map<string, string | null>();
  if (quoteItemIds.length > 0) {
    const qItems = await db.quoteItem.findMany({
      where: { id: { in: quoteItemIds } },
      select: { id: true, item: { select: { category: true } } },
    });
    for (const qi of qItems) {
      const cat = qi.item?.category?.trim();
      categoryByQuoteItem.set(qi.id, cat ? cat : null);
    }
  }

  const orders: OrderInput[] = orderRows.map((o) => {
    let billedTotal = 0n;
    let openBalance = 0n;
    for (const b of o.billings) {
      billedTotal += toScaled(money(b.amount), 2);
      const row = billingById.get(b.id);
      if (row && row.balanceCents > 0n) openBalance += row.balanceCents;
    }
    return {
      id: o.id,
      number: o.number,
      dateYmd: ymd(o.date)!,
      status: o.status,
      customerId: o.customerId,
      customerName: o.customer.name,
      amount: money(o.contractPrice),
      lines: o.items.map((i) => ({
        description: i.description,
        category: resolveLineCategory(
          i.quoteItemId ? categoryByQuoteItem.get(i.quoteItemId) ?? null : null,
          i.components.map((c) => c.item?.category ?? null),
        ),
        sales: money(i.total),
        cost: money(i.supplierTotal),
        qty: money(i.qty),
      })),
      hasDelivery: o.deliveries.some((d) => (ymd(d.deliveryDate) ?? "") <= todayYmd),
      hasBilling: o.billings.length > 0,
      billedTotal: fromScaled(billedTotal, 2),
      openBalance: fromScaled(openBalance, 2),
    };
  });

  const openQuotes: QuoteInput[] = quoteRows.map((q) => ({
    id: q.id,
    number: q.number,
    dateYmd: ymd(q.date)!,
    validUntilYmd: ymd(q.validUntil)!,
    customerId: q.customerId,
    customerName: q.customer.name,
    amount: money(q.contractPrice),
  }));

  const categories = Array.from(
    new Set(
      itemRows
        .map((i) => (i.category ?? "").trim())
        .filter((c) => c.length > 0),
    ),
  ).sort((a, b) => a.localeCompare(b));

  const selectedCategory = resolveCategory(params.category, categories);

  const dataset: DatasetInput = {
    orders,
    invoices,
    collections,
    openQuotes,
    categories,
    hasAnyQuotes: quoteCount > 0,
  };

  const model = computeSalesPerformance(dataset, {
    periodKey,
    category: selectedCategory,
    today,
    includeCosts,
  });

  return {
    model,
    asOfLabel: formatAsOfPht(now),
    periodKey,
    selectedCategory,
    canSeeCosts: includeCosts,
    graceDays,
  };
}
