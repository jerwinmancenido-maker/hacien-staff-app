// Sales Performance dashboard: pure metric computation.
//
// No database or React imports here, so every rule below is unit-testable.
// Money is handled in integer centavos (BigInt) and formatted only at the end.
//
// Approved metric rules (brief v2 + metric definitions v2):
// - Sales = confirmed sales orders only: OPEN or CLOSED, HACIEN own-company
//   (businessId null, applied by the loader), contractPrice, SO date.
// - Invoiced, collected, margin, AR and quotes are separate documents; they are
//   never added into sales.
// - Margin only on costed lines (line supplierTotal > 0); zero is "not recorded".
// - AR overdue: private customers only, days = today - dueDate with grace days
//   applied by the loader; government billings are never overdue (ERP rule).
// - Open quotes: SENT and validUntil >= today; soonest first.
// - Lifecycle: as-of snapshot, each quote/order once at its current stage.
// - Target attainment, customer mix and stage conversion are not shown.

import {
  PERIOD_LABELS,
  formatDayMonthYear,
  formatRangeLabel,
  monthToDateRange,
  periodRange,
  MONTH_SHORT,
  daysBetweenYmd,
  type PeriodKey,
  type PeriodRange,
} from "./period";
import { fromScaled, toScaled } from "../quotes/calc";

export const CATEGORY_ALL = "all";
export const UNCATEGORISED_TOKEN = "__uncategorised__";
export const UNCATEGORISED_LABEL = "Uncategorised";

// ---------------------------------------------------------------------------
// Input rows (built by load.ts from the ERP tables)
// ---------------------------------------------------------------------------

export type OrderLineInput = {
  description: string;
  /** Resolved from QuoteItem.item.category; null/blank is Uncategorised. */
  category: string | null;
  /** Customer-facing line total (non-VAT). */
  sales: string;
  /** supplierTotal; "0.00" means cost was not recorded. */
  cost: string;
  qty: string;
};

export type OrderInput = {
  id: string;
  number: string;
  dateYmd: string;
  status: "OPEN" | "CLOSED" | "VOID";
  customerId: string;
  customerName: string;
  /** Gross contract price. */
  amount: string;
  lines: OrderLineInput[];
  /** Any non-void delivery recorded on or before the as-of date. */
  hasDelivery: boolean;
  /** Any non-void billing (sales invoice) exists. */
  hasBilling: boolean;
  /** Sum of non-void Billing.amount on the order (each invoice is capped at remaining-to-bill). */
  billedTotal: string;
  /** Sum of unpaid balances on the order's non-void billings. */
  openBalance: string;
};

export type InvoiceInput = {
  id: string;
  number: string;
  invoiceDateYmd: string;
  dueDateYmd: string;
  customerId: string;
  customerName: string;
  salesOrderId: string | null;
  salesOrderNumber: string | null;
  amount: string;
  balance: string;
  isGovernment: boolean;
  daysOverdue: number;
  overdue: boolean;
};

export type CollectionInput = {
  id: string;
  number: string;
  /** Hand-written OR / acknowledgment receipt number; null falls back to the collection number. */
  receiptNo: string | null;
  dateYmd: string;
  customerId: string;
  customerName: string;
  amountReceived: string;
  invoiceRefs: string;
};

export type QuoteInput = {
  id: string;
  number: string;
  dateYmd: string;
  validUntilYmd: string;
  customerId: string;
  customerName: string;
  amount: string;
};

export type DatasetInput = {
  orders: OrderInput[];
  invoices: InvoiceInput[];
  collections: CollectionInput[];
  /** Loader returns SENT quotes with validUntil >= today; compute filters again defensively. */
  openQuotes: QuoteInput[];
  /** Distinct real Item.category values from the database (non-empty). */
  categories: string[];
  /** True when any Quote row exists (for the genuine-empty vs zero-result test). */
  hasAnyQuotes: boolean;
};

export type ComputeParams = {
  periodKey: PeriodKey;
  category?: string | null;
  /** DATE-style Date at UTC midnight of the Manila as-of day. */
  today: Date;
  /** When false, cost data is withheld (role cannot see costs). */
  includeCosts?: boolean;
};

// ---------------------------------------------------------------------------
// Output types
// ---------------------------------------------------------------------------

export type DrillColumn = { label: string; align?: "right"; nowrap?: boolean };
export type DrillRow = { cells: string[] };
export type Drill = {
  key: string;
  title: string;
  subtitle: string;
  document: string;
  columns: DrillColumn[];
  rows: DrillRow[];
  totalLabel: string;
  totalAmount: string | null;
  note?: string;
};

export type CustomerRow = {
  rank: number;
  customerId: string;
  customerName: string;
  amount: string;
  share: string;
  orders: number;
  href: string;
};

export type OpenQuoteRow = {
  id: string;
  number: string;
  customerId: string;
  customerName: string;
  dateYmd: string;
  validUntilYmd: string;
  daysLeft: number;
  amount: string;
  href: string;
};

export type OverdueRow = {
  id: string;
  number: string;
  customerId: string;
  customerName: string;
  invoiceDateYmd: string;
  dueDateYmd: string;
  daysOverdue: number;
  balance: string;
  href: string;
};

export type MonthRow = {
  key: string;
  monthIndex: number;
  label: string;
  fullLabel: string;
  amount: string;
  orders: number;
  priorAmount: string | null;
  priorOrders: number | null;
  hasPrior: boolean;
};

export type CategoryRow = {
  key: string;
  label: string;
  sublabel: string | null;
  amount: string;
  share: string;
  lines: number;
  orders: number;
};

export type StageKey = "quote_sent" | "awarded_po" | "delivered" | "invoiced" | "collected";

export type LifecycleStage = {
  key: StageKey;
  label: string;
  document: "Quote" | "SalesOrder";
  count: number;
  amount: string;
};

export type SalesPerformanceModel = {
  asOfYmd: string;
  period: PeriodRange;
  mtdRangeLabel: string;
  ytdRangeLabel: string;
  selectedCategory: string;
  selectedCategoryLabel: string;
  categoryOptions: { value: string; label: string }[];
  hasAnyRecords: boolean;
  zeroResult: boolean;
  empty: boolean;
  periodActivityCount: number;
  kpis: {
    salesMtd: { amount: string; count: number };
    salesYtd: { amount: string; count: number };
    invoiced: { amount: string; count: number };
    collected: { amount: string; count: number };
    margin: {
      pct: string | null;
      margin: string;
      costedSales: string;
      costedCost: string;
      totalSales: string;
      restricted: boolean;
    };
    arOutstanding: { amount: string; count: number };
    arOverdue: { amount: string; count: number };
  };
  customers: { count: number; top: CustomerRow[]; all: CustomerRow[]; totalAmount: string };
  openQuotes: { rows: OpenQuoteRow[]; top: OpenQuoteRow[]; totalAmount: string; count: number };
  overdue: { rows: OverdueRow[]; top: OverdueRow[]; totalAmount: string; count: number };
  monthly: {
    year: number;
    months: MonthRow[];
    activeMonths: number;
    lowTrend: boolean;
    yoySuppressed: boolean;
    yoyText: string;
  };
  categories: { rows: CategoryRow[]; totalAmount: string };
  lifecycle: { stages: LifecycleStage[]; totalOrders: number; totalOrderAmount: string };
  drills: Record<string, Drill>;
};

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

function cents(value: string): bigint {
  return toScaled(value, 2);
}

/** Deterministic peso string with commas: ₱1,234.50 */
export function peso(value: bigint | string): string {
  const c = typeof value === "string" ? cents(value) : value;
  const neg = c < 0n;
  const abs = neg ? -c : c;
  const whole = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const frac = (abs % 100n).toString().padStart(2, "0");
  return `${neg ? "-" : ""}₱${whole}.${frac}`;
}

/** Format a signed value already expressed in tenths of a percent. */
function tenthsToPct(tenths: bigint): string {
  const neg = tenths < 0n;
  const abs = neg ? -tenths : tenths;
  return `${neg ? "-" : ""}${abs / 10n}.${abs % 10n}%`;
}

/**
 * Signed one-decimal percent from a ratio of centavos (or any same-unit
 * BigInts). Rounds half away from zero on the absolute value and formats the
 * absolute tenths: BigInt `%` keeps the dividend's sign, so formatting the
 * signed quotient directly renders a negative ratio as e.g. "-19.-9%".
 */
export function sharePct(numerator: bigint, denominator: bigint): string {
  if (denominator === 0n) return "0.0%";
  const neg = (numerator < 0n) !== (denominator < 0n);
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  const tenths = (n * 1000n + d / 2n) / d;
  return tenthsToPct(neg ? -tenths : tenths);
}

/** Rounded shares (tenths of a percent) that sum to exactly 1000; remainder to largest row. */
export function sharesSummingTo100(amounts: bigint[]): string[] {
  const total = amounts.reduce((a, b) => a + b, 0n);
  if (total === 0n) return amounts.map(() => "0.0%");
  const tenths = amounts.map((a) => (a * 1000n + total / 2n) / total);
  const diff = 1000n - tenths.reduce((a, b) => a + b, 0n);
  if (diff !== 0n) {
    let largest = 0;
    for (let i = 1; i < amounts.length; i += 1) if (amounts[i]! > amounts[largest]!) largest = i;
    tenths[largest] = (tenths[largest] ?? 0n) + diff;
  }
  return tenths.map(tenthsToPct);
}

function oneDecimalPct(margin: bigint, sales: bigint): string {
  return sharePct(margin, sales);
}

function inRange(ymd: string, fromYmd: string, toYmd: string): boolean {
  return ymd >= fromYmd && ymd <= toYmd;
}

function isConfirmedOrder(o: OrderInput): boolean {
  return o.status === "OPEN" || o.status === "CLOSED";
}

function lineCategoryKey(line: OrderLineInput): string {
  const trimmed = (line.category ?? "").trim();
  if (!trimmed || trimmed.toLowerCase() === UNCATEGORISED_LABEL.toLowerCase()) return UNCATEGORISED_TOKEN;
  return trimmed;
}

function categoryLabelFor(value: string): string {
  if (value === CATEGORY_ALL) return "All categories";
  if (value === UNCATEGORISED_TOKEN) return UNCATEGORISED_LABEL;
  return value;
}

export function resolveCategory(raw: string | string[] | undefined | null, categories: string[]): string {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value || value === CATEGORY_ALL) return CATEGORY_ALL;
  if (value === UNCATEGORISED_TOKEN) return UNCATEGORISED_TOKEN;
  return categories.includes(value) ? value : CATEGORY_ALL;
}

function dayUnit(n: number): string {
  return n === 1 ? "day" : "days";
}

/**
 * Resolve a confirmed SO line's category. Direct lines use QuoteItem.item.category;
 * lot lines have no quote-line Item, so they use the single shared non-blank
 * category of their active components. Mixed, blank or missing categories fall
 * to Uncategorised rather than guessing one component's category for the lot.
 */
export function resolveLineCategory(
  quoteItemCategory: string | null | undefined,
  componentCategories: readonly (string | null | undefined)[] = [],
): string | null {
  const direct = quoteItemCategory?.trim();
  if (direct) return direct;
  const distinct = Array.from(
    new Set(componentCategories.map((c) => (c ?? "").trim()).filter((c): c is string => c.length > 0)),
  );
  return distinct.length === 1 ? distinct[0]! : null;
}

function orderStage(o: OrderInput): StageKey {
  if (o.hasBilling) {
    const fullyBilled = cents(o.billedTotal) >= cents(o.amount);
    const noUnpaidBalance = cents(o.openBalance) <= 0n;
    return fullyBilled && noUnpaidBalance ? "collected" : "invoiced";
  }
  if (o.hasDelivery) return "delivered";
  return "awarded_po";
}

const STAGE_LABELS: Record<StageKey, string> = {
  quote_sent: "Quote sent",
  awarded_po: "Awarded / PO",
  delivered: "Delivered",
  invoiced: "Invoiced",
  collected: "Collected",
};

export const STAGE_KEYS: readonly StageKey[] = ["quote_sent", "awarded_po", "delivered", "invoiced", "collected"];

// ---------------------------------------------------------------------------
// Main computation
// ---------------------------------------------------------------------------

export function computeSalesPerformance(input: DatasetInput, params: ComputeParams): SalesPerformanceModel {
  const todayYmd = params.today.toISOString().slice(0, 10);
  const period = periodRange(params.periodKey, params.today);
  const includeCosts = params.includeCosts !== false;

  const confirmed = input.orders.filter((o) => isConfirmedOrder(o) && o.dateYmd <= todayYmd);
  const nonVoidInvoices = input.invoices.filter((i) => cents(i.balance) >= 0n);
  const postedCollections = input.collections;

  const realCategories = Array.from(
    new Set(
      input.categories
        .map((c) => c.trim())
        .filter((c) => c.length > 0 && c.toLowerCase() !== UNCATEGORISED_LABEL.toLowerCase()),
    ),
  ).sort((a, b) => a.localeCompare(b));

  const hasUncategorised = confirmed.some((o) => o.lines.some((l) => lineCategoryKey(l) === UNCATEGORISED_TOKEN));
  const categoryOptionValues = [...realCategories, ...(hasUncategorised ? [UNCATEGORISED_TOKEN] : [])];
  const selectedCategory = resolveCategory(params.category, realCategories);
  const selectedCategoryLabel = categoryLabelFor(selectedCategory);
  const categoryOptions = [
    { value: CATEGORY_ALL, label: "All categories" },
    ...categoryOptionValues.map((v) => ({ value: v, label: categoryLabelFor(v) })),
  ];

  const matchesCategory = (line: OrderLineInput) =>
    selectedCategory === CATEGORY_ALL || lineCategoryKey(line) === selectedCategory;
  const orderMatchesCategory = (o: OrderInput) =>
    selectedCategory === CATEGORY_ALL || o.lines.some(matchesCategory);

  const periodOrdersAll = confirmed.filter((o) => inRange(o.dateYmd, period.fromYmd, period.toYmd));
  const periodOrders = periodOrdersAll.filter(orderMatchesCategory);
  const periodInvoices = nonVoidInvoices.filter((i) => inRange(i.invoiceDateYmd, period.fromYmd, period.toYmd));
  const periodCollections = postedCollections.filter((c) => inRange(c.dateYmd, period.fromYmd, period.toYmd));

  // Headline sales are fixed MTD / YTD from confirmed sales orders.
  const mtdRange = monthToDateRange(params.today);
  const salesMtdOrders = confirmed.filter((o) => inRange(o.dateYmd, mtdRange.fromYmd, mtdRange.toYmd));
  const salesYtdOrders = confirmed.filter((o) => inRange(o.dateYmd, `${params.today.getUTCFullYear()}-01-01`, todayYmd));

  const salesMtdCents = salesMtdOrders.reduce((sum, o) => sum + cents(o.amount), 0n);
  const salesYtdCents = salesYtdOrders.reduce((sum, o) => sum + cents(o.amount), 0n);

  const invoicedCents = periodInvoices.reduce((sum, i) => sum + cents(i.amount), 0n);
  const collectedCents = periodCollections.reduce((sum, c) => sum + cents(c.amountReceived), 0n);

  // Margin: only lines whose supplierTotal > 0 count. Zero cost is "not recorded".
  let filteredSalesTotal = 0n;
  let costedSales = 0n;
  let costedCost = 0n;
  const costedLines: {
    soNumber: string;
    dateYmd: string;
    customerName: string;
    item: string;
    category: string;
    sales: bigint;
    cost: bigint;
    marginPct: string;
  }[] = [];
  for (const o of periodOrders) {
    if (selectedCategory === CATEGORY_ALL) filteredSalesTotal += cents(o.amount);
    for (const line of o.lines) {
      if (!matchesCategory(line)) continue;
      const sales = cents(line.sales);
      if (selectedCategory !== CATEGORY_ALL) filteredSalesTotal += sales;
      if (!includeCosts) continue;
      const cost = cents(line.cost);
      if (cost > 0n) {
        const margin = sales - cost;
        costedSales += sales;
        costedCost += cost;
        costedLines.push({
          soNumber: o.number,
          dateYmd: o.dateYmd,
          customerName: o.customerName,
          item: line.description,
          category: categoryLabelFor(lineCategoryKey(line)),
          sales,
          cost,
          marginPct: oneDecimalPct(margin, sales),
        });
      }
    }
  }
  const marginCents = costedSales - costedCost;
  const marginPct = includeCosts && costedSales > 0n ? oneDecimalPct(marginCents, costedSales) : null;

  // AR: all non-void invoices as of today.
  const openInvoices = nonVoidInvoices.filter((i) => cents(i.balance) > 0n);
  const arOutstandingCents = openInvoices.reduce((sum, i) => sum + cents(i.balance), 0n);
  const overdueInvoices = openInvoices
    .filter((i) => !i.isGovernment && i.daysOverdue > 0)
    .sort((a, b) => b.daysOverdue - a.daysOverdue || a.dueDateYmd.localeCompare(b.dueDateYmd) || a.number.localeCompare(b.number));
  const arOverdueCents = overdueInvoices.reduce((sum, i) => sum + cents(i.balance), 0n);

  // Open quotes nearing close: SENT and not expired; soonest first.
  const openQuotes = input.openQuotes
    .map((q) => ({ ...q, daysLeft: daysBetweenYmd(todayYmd, q.validUntilYmd) }))
    .filter((q) => q.daysLeft >= 0)
    .sort((a, b) => a.daysLeft - b.daysLeft || a.validUntilYmd.localeCompare(b.validUntilYmd) || a.number.localeCompare(b.number));
  const openQuotesCents = openQuotes.reduce((sum, q) => sum + cents(q.amount), 0n);

  const openQuoteRows: OpenQuoteRow[] = openQuotes.map((q) => ({
    id: q.id,
    number: q.number,
    customerId: q.customerId,
    customerName: q.customerName,
    dateYmd: q.dateYmd,
    validUntilYmd: q.validUntilYmd,
    daysLeft: q.daysLeft,
    amount: fromScaled(cents(q.amount), 2),
    href: `/quotes/${q.id}`,
  }));

  const overdueRows: OverdueRow[] = overdueInvoices.map((i) => ({
    id: i.id,
    number: i.number,
    customerId: i.customerId,
    customerName: i.customerName,
    invoiceDateYmd: i.invoiceDateYmd,
    dueDateYmd: i.dueDateYmd,
    daysOverdue: i.daysOverdue,
    balance: fromScaled(cents(i.balance), 2),
    href: `/billing/billings/${i.id}`,
  }));

  // Top customers / buying customers (period + category dimension).
  const customerAgg = new Map<string, { id: string; name: string; amount: bigint; orders: number }>();
  for (const o of periodOrders) {
    let amount: bigint;
    if (selectedCategory === CATEGORY_ALL) amount = cents(o.amount);
    else amount = o.lines.filter(matchesCategory).reduce((sum, l) => sum + cents(l.sales), 0n);
    const row = customerAgg.get(o.customerId) ?? { id: o.customerId, name: o.customerName, amount: 0n, orders: 0 };
    row.amount += amount;
    row.orders += 1;
    customerAgg.set(o.customerId, row);
  }
  const filteredSalesCents = filteredSalesTotal;
  const allCustomers: CustomerRow[] = [...customerAgg.values()]
    .sort((a, b) => (b.amount === a.amount ? a.name.localeCompare(b.name) : b.amount > a.amount ? 1 : -1))
    .map((c, index) => ({
      rank: index + 1,
      customerId: c.id,
      customerName: c.name,
      amount: fromScaled(c.amount, 2),
      share: sharePct(c.amount, filteredSalesCents),
      orders: c.orders,
      href: `/customers/${c.id}`,
    }));
  const topCustomers = allCustomers.slice(0, 5);

  // Monthly sales vs last year: calendar year Jan-Dec, no category filter.
  const year = params.today.getUTCFullYear();
  const months: MonthRow[] = MONTH_SHORT.map((short, index) => {
    const mm = String(index + 1).padStart(2, "0");
    const thisKey = `${year}-${mm}`;
    const priorKey = `${year - 1}-${mm}`;
    const thisRows = confirmed.filter((o) => o.dateYmd.startsWith(thisKey));
    const priorRows = confirmed.filter((o) => o.dateYmd.startsWith(priorKey));
    const thisAmount = thisRows.reduce((sum, o) => sum + cents(o.amount), 0n);
    const priorAmount = priorRows.reduce((sum, o) => sum + cents(o.amount), 0n);
    return {
      key: thisKey,
      monthIndex: index,
      label: short,
      fullLabel: `${short} ${year}`,
      amount: fromScaled(thisAmount, 2),
      orders: thisRows.length,
      priorAmount: priorRows.length > 0 ? fromScaled(priorAmount, 2) : null,
      priorOrders: priorRows.length > 0 ? priorRows.length : null,
      hasPrior: priorRows.length > 0,
    };
  });
  const activeMonths = months.filter((m) => m.orders > 0);
  const lowTrend = activeMonths.length < 2;
  const canShowYoy =
    activeMonths.length >= 2 && activeMonths.every((m) => m.hasPrior && m.priorOrders !== null && m.priorOrders > 0);
  let yoyText = "Year-on-year change needs last year's figures";
  if (canShowYoy) {
    const thisSum = activeMonths.reduce((sum, m) => sum + cents(m.amount), 0n);
    const priorSum = activeMonths.reduce((sum, m) => sum + cents(m.priorAmount ?? "0.00"), 0n);
    if (priorSum > 0n) {
      const diff = thisSum - priorSum;
      const tenths = ((diff < 0n ? -diff : diff) * 1000n + priorSum / 2n) / priorSum;
      const sign = diff >= 0n ? "+" : "-";
      const word = diff >= 0n ? "above" : "below";
      yoyText = `${sign}${tenths / 10n}.${tenths % 10n}% ${word} last year`;
    }
  }

  // Sales by category (period + category filter).
  const categoryAgg = new Map<string, { amount: bigint; lines: number; orders: Set<string> }>();
  for (const o of periodOrdersAll) {
    for (const line of o.lines) {
      const key = lineCategoryKey(line);
      const row = categoryAgg.get(key) ?? { amount: 0n, lines: 0, orders: new Set<string>() };
      row.amount += cents(line.sales);
      row.lines += 1;
      row.orders.add(o.id);
      categoryAgg.set(key, row);
    }
  }
  const categoryKeys = [...categoryAgg.keys()]
    .filter((k) => selectedCategory === CATEGORY_ALL || k === selectedCategory)
    .sort((a, b) => {
      const diff = categoryAgg.get(b)!.amount - categoryAgg.get(a)!.amount;
      if (diff !== 0n) return diff > 0n ? 1 : -1;
      return categoryLabelFor(a).localeCompare(categoryLabelFor(b));
    });
  const catAmounts = categoryKeys.map((k) => categoryAgg.get(k)!.amount);
  const catShares = sharesSummingTo100(catAmounts);
  const categoryRows: CategoryRow[] = categoryKeys.map((key, index) => ({
    key,
    label: categoryLabelFor(key),
    sublabel: key === UNCATEGORISED_TOKEN ? "No category set on the item" : null,
    amount: fromScaled(catAmounts[index]!, 2),
    share: catShares[index]!,
    lines: categoryAgg.get(key)!.lines,
    orders: categoryAgg.get(key)!.orders.size,
  }));
  const categoryTotalCents = catAmounts.reduce((sum, a) => sum + a, 0n);

  // Lifecycle snapshot: all confirmed orders (as-of, not period-filtered) + open quotes.
  const stageBuckets = new Map<StageKey, { amount: bigint; rows: { number: string; dateYmd: string; customerName: string; amount: string }[] }>();
  for (const key of STAGE_KEYS) stageBuckets.set(key, { amount: 0n, rows: [] });
  for (const q of openQuotes) {
    const bucket = stageBuckets.get("quote_sent")!;
    bucket.amount += cents(q.amount);
    bucket.rows.push({ number: q.number, dateYmd: q.dateYmd, customerName: q.customerName, amount: fromScaled(cents(q.amount), 2) });
  }
  for (const o of confirmed) {
    const stage = orderStage(o);
    const bucket = stageBuckets.get(stage)!;
    bucket.amount += cents(o.amount);
    bucket.rows.push({ number: o.number, dateYmd: o.dateYmd, customerName: o.customerName, amount: fromScaled(cents(o.amount), 2) });
  }
  const stages: LifecycleStage[] = STAGE_KEYS.map((key) => ({
    key,
    label: STAGE_LABELS[key],
    document: key === "quote_sent" ? "Quote" : "SalesOrder",
    count: stageBuckets.get(key)!.rows.length,
    amount: fromScaled(stageBuckets.get(key)!.amount, 2),
  }));
  const totalOrderAmountCents = confirmed.reduce((sum, o) => sum + cents(o.amount), 0n);

  // Activity / empty / zero-result. zeroResult describes only the
  // period-filtered figures: the as-of figures (AR outstanding/overdue, open
  // quotes, lifecycle) are computed from live data regardless, and the view
  // still renders them when zeroResult is set.
  const hasAnyRecords =
    input.orders.length > 0 || nonVoidInvoices.length > 0 || postedCollections.length > 0 || input.hasAnyQuotes || input.openQuotes.length > 0;
  const periodActivityCount = periodOrdersAll.length + periodInvoices.length + periodCollections.length;
  const zeroResult =
    hasAnyRecords && (periodActivityCount === 0 || (selectedCategory !== CATEGORY_ALL && periodOrders.length === 0));
  const empty = !hasAnyRecords;

  const asOfYmd = todayYmd;

  // -------------------------------------------------------------------------
  // Drill-down source lists (one per widget). Every total foots to its widget.
  // -------------------------------------------------------------------------
  const drills: Record<string, Drill> = {};
  const soColumns: DrillColumn[] = [
    { label: "SO no.", nowrap: true },
    { label: "SO date", nowrap: true },
    { label: "Customer" },
    { label: "Status", nowrap: true },
    { label: "Amount (₱)", align: "right", nowrap: true },
  ];
  const soDrill = (key: string, title: string, subtitle: string, rows: OrderInput[], totalCents: bigint): Drill => ({
    key,
    title,
    subtitle,
    document: "Sales orders",
    columns: soColumns,
    rows: rows.map((o) => ({
      cells: [o.number, formatDayMonthYear(o.dateYmd), o.customerName, o.status === "CLOSED" ? "Closed" : "Open", peso(o.amount)],
    })),
    totalLabel: `Total ${peso(totalCents)} · ${rows.length} confirmed order${rows.length === 1 ? "" : "s"}`,
    totalAmount: fromScaled(totalCents, 2),
  });

  drills["sales-mtd"] = soDrill(
    "sales-mtd",
    "Confirmed sales orders",
    `SO date ${formatDayMonthYear(mtdRange.fromYmd)}-${formatDayMonthYear(mtdRange.toYmd)} · counts Sales this month`,
    salesMtdOrders,
    salesMtdCents,
  );
  drills["sales-ytd"] = soDrill(
    "sales-ytd",
    "Confirmed sales orders",
    `SO date 1 Jan-${formatDayMonthYear(todayYmd)} · counts Sales year to date`,
    salesYtdOrders,
    salesYtdCents,
  );

  const invColumns: DrillColumn[] = [
    { label: "Invoice no.", nowrap: true },
    { label: "Invoice date", nowrap: true },
    { label: "Customer" },
    { label: "SO ref.", nowrap: true },
    { label: "Amount (₱)", align: "right", nowrap: true },
  ];
  drills["invoiced"] = {
    key: "invoiced",
    title: "Sales invoices",
    subtitle: `Invoice date ${period.rangeLabel} · non-void sales invoices · not a sales figure`,
    document: "Sales invoices",
    columns: invColumns,
    rows: periodInvoices.map((i) => ({
      cells: [i.number, formatDayMonthYear(i.invoiceDateYmd), i.customerName, i.salesOrderNumber ?? "—", peso(i.amount)],
    })),
    totalLabel: `Total ${peso(invoicedCents)} · ${periodInvoices.length} invoice${periodInvoices.length === 1 ? "" : "s"}`,
    totalAmount: fromScaled(invoicedCents, 2),
  };

  const colColumns: DrillColumn[] = [
    { label: "OR no.", nowrap: true },
    { label: "OR date", nowrap: true },
    { label: "Customer" },
    { label: "Invoice ref." },
    { label: "Amount (₱)", align: "right", nowrap: true },
  ];
  drills["collected"] = {
    key: "collected",
    title: "Official receipts",
    subtitle: `OR date ${period.rangeLabel} · POSTED collections · not a sales figure`,
    document: "Official receipts",
    columns: colColumns,
    rows: periodCollections.map((c) => ({
      cells: [c.receiptNo?.trim() || c.number, formatDayMonthYear(c.dateYmd), c.customerName, c.invoiceRefs || "—", peso(c.amountReceived)],
    })),
    totalLabel: `Total ${peso(collectedCents)} · ${periodCollections.length} receipt${periodCollections.length === 1 ? "" : "s"}`,
    totalAmount: fromScaled(collectedCents, 2),
  };

  const marginColumns: DrillColumn[] = [
    { label: "SO no.", nowrap: true },
    { label: "Item" },
    { label: "Category" },
    { label: "Sales (₱)", align: "right", nowrap: true },
    { label: "Cost (₱)", align: "right", nowrap: true },
    { label: "Margin %", align: "right", nowrap: true },
  ];
  drills["margin"] = includeCosts
    ? {
        key: "margin",
        title: "Costed sales lines",
        subtitle: `Confirmed SO lines with cost recorded · SO date ${period.rangeLabel}${selectedCategory !== CATEGORY_ALL ? ` · ${selectedCategoryLabel}` : ""}`,
        document: "Sales order lines",
        columns: marginColumns,
        rows: costedLines.map((l) => ({
          cells: [l.soNumber, l.item, l.category, peso(l.sales), peso(l.cost), l.marginPct],
        })),
        totalLabel:
          costedLines.length > 0
            ? `Costed sales ${peso(costedSales)} · cost ${peso(costedCost)} · margin ${peso(marginCents)} (${marginPct})`
            : "No cost data yet",
        totalAmount: fromScaled(costedSales, 2),
        note: `Margin based on ${peso(costedSales)} of ${peso(filteredSalesTotal)} in confirmed sales with cost recorded. Lines with no recorded cost are excluded, never treated as zero cost.`,
      }
    : {
        key: "margin",
        title: "Costed sales lines",
        subtitle: "Cost data is restricted for your role",
        document: "Sales order lines",
        columns: marginColumns,
        rows: [],
        totalLabel: "Cost data is restricted for your role.",
        totalAmount: "0.00",
      };

  const arColumns: DrillColumn[] = [
    { label: "Invoice no.", nowrap: true },
    { label: "Invoice date", nowrap: true },
    { label: "Due date", nowrap: true },
    { label: "Customer" },
    { label: "Balance (₱)", align: "right", nowrap: true },
  ];
  drills["ar-outstanding"] = {
    key: "ar-outstanding",
    title: "Open invoices",
    subtitle: `Unpaid invoice balances as of ${formatDayMonthYear(asOfYmd)} · informational`,
    document: "Sales invoices",
    columns: arColumns,
    rows: openInvoices.map((i) => ({
      cells: [i.number, formatDayMonthYear(i.invoiceDateYmd), formatDayMonthYear(i.dueDateYmd), i.customerName, peso(i.balance)],
    })),
    totalLabel: `Total unpaid balance ${peso(arOutstandingCents)} · ${openInvoices.length} open invoice${openInvoices.length === 1 ? "" : "s"}`,
    totalAmount: fromScaled(arOutstandingCents, 2),
  };

  const overdueColumns: DrillColumn[] = [
    { label: "Invoice no.", nowrap: true },
    { label: "Customer" },
    { label: "Due date", nowrap: true },
    { label: "Days overdue", align: "right", nowrap: true },
    { label: "Balance (₱)", align: "right", nowrap: true },
  ];
  const overdueDrillRows = (rows: OverdueRow[]) =>
    rows.map((r) => ({
      cells: [r.number, r.customerName, formatDayMonthYear(r.dueDateYmd), `${r.daysOverdue} ${dayUnit(r.daysOverdue)}`, peso(r.balance)],
    }));
  drills["ar-overdue"] = {
    key: "ar-overdue",
    title: "Overdue invoices",
    subtitle: `Past Billing.dueDate, unpaid private-customer balances, as of ${formatDayMonthYear(asOfYmd)}`,
    document: "Sales invoices",
    columns: overdueColumns,
    rows: overdueDrillRows(overdueRows),
    totalLabel: `Total overdue ${peso(arOverdueCents)} · ${overdueRows.length} invoice${overdueRows.length === 1 ? "" : "s"}`,
    totalAmount: fromScaled(arOverdueCents, 2),
    note: "Days overdue = as-of date minus Billing.dueDate, with the ERP configured grace days applied. Government billings are never aged overdue by the ERP rule and are excluded.",
  };

  const qColumns: DrillColumn[] = [
    { label: "Quote no.", nowrap: true },
    { label: "Customer" },
    { label: "Date sent", nowrap: true },
    { label: "Valid until", nowrap: true },
    { label: "Days left", align: "right", nowrap: true },
    { label: "Amount (₱)", align: "right", nowrap: true },
  ];
  const quoteDrillRows = (rows: OpenQuoteRow[]) =>
    rows.map((q) => ({
      cells: [
        q.number,
        q.customerName,
        formatDayMonthYear(q.dateYmd),
        formatDayMonthYear(q.validUntilYmd),
        `${q.daysLeft} ${dayUnit(q.daysLeft)}`,
        peso(q.amount),
      ],
    }));
  drills["open-quotes"] = {
    key: "open-quotes",
    title: "Open quotes nearing close",
    subtitle: `Open quotes (SENT and not expired) by Quote.validUntil · days left from ${formatDayMonthYear(asOfYmd)}`,
    document: "Quotes",
    columns: qColumns,
    rows: quoteDrillRows(openQuoteRows),
    totalLabel: `Total ${peso(openQuotesCents)} · ${openQuoteRows.length} open quote${openQuoteRows.length === 1 ? "" : "s"}`,
    totalAmount: fromScaled(openQuotesCents, 2),
    note: "Open means status SENT and validUntil on or after the as-of date. DRAFT, WON, LOST, VOID and expired quotes are excluded.",
  };

  for (const stage of STAGE_KEYS) {
    const rows = stageBuckets.get(stage)!.rows;
    const amount = fromScaled(stageBuckets.get(stage)!.amount, 2);
    const title = stage === "quote_sent" ? "Open quotes" : `Orders at: ${STAGE_LABELS[stage]}`;
    const subtitle =
      stage === "quote_sent"
        ? "Open quotes (SENT and not expired) · as-of snapshot"
        : `Confirmed sales orders currently at ${STAGE_LABELS[stage]} · as-of snapshot, not period-filtered`;
    drills[`stage-${stage}`] =
      stage === "quote_sent"
        ? {
            key: `stage-${stage}`,
            title,
            subtitle,
            document: "Quotes",
            columns: qColumns,
            rows: quoteDrillRows(openQuoteRows),
            totalLabel: `Total ${peso(amount)} · ${rows.length} quote${rows.length === 1 ? "" : "s"}`,
            totalAmount: amount,
          }
        : {
            key: `stage-${stage}`,
            title,
            subtitle,
            document: "Sales orders",
            columns: [
              { label: "SO no.", nowrap: true },
              { label: "SO date", nowrap: true },
              { label: "Customer" },
              { label: "Amount (₱)", align: "right", nowrap: true },
              { label: "Stage", nowrap: true },
            ],
            rows: rows.map((r) => ({
              cells: [r.number, formatDayMonthYear(r.dateYmd), r.customerName, peso(r.amount), STAGE_LABELS[stage]],
            })),
            totalLabel: `Total ${peso(amount)} · ${rows.length} order${rows.length === 1 ? "" : "s"}`,
            totalAmount: amount,
          };
  }

  const customerColumns: DrillColumn[] = [
    { label: "#", align: "right", nowrap: true },
    { label: "Customer" },
    { label: "Confirmed sales (₱)", align: "right", nowrap: true },
    { label: "Share", align: "right", nowrap: true },
    { label: "Orders", align: "right", nowrap: true },
  ];
  const allCustomerDrillRows = allCustomers.map((c) => ({
    cells: [String(c.rank), c.customerName, peso(c.amount), c.share, String(c.orders)],
  }));
  const customerDrillTotalCents = filteredSalesCents;
  drills["top-customers"] = {
    key: "top-customers",
    title: "Top customers by sales",
    subtitle: `Confirmed sales orders dated ${period.rangeLabel}${selectedCategory !== CATEGORY_ALL ? ` · ${selectedCategoryLabel}` : ""}`,
    document: "Sales orders",
    columns: customerColumns,
    rows: allCustomerDrillRows,
    totalLabel: `Total ${peso(customerDrillTotalCents)} · ${allCustomers.length} customer${allCustomers.length === 1 ? "" : "s"}`,
    totalAmount: fromScaled(customerDrillTotalCents, 2),
  };

  drills["overdue-invoices"] = {
    key: "overdue-invoices",
    title: "Overdue invoices",
    subtitle: `All overdue invoices, most overdue first · as of ${formatDayMonthYear(asOfYmd)}`,
    document: "Sales invoices",
    columns: overdueColumns,
    rows: overdueDrillRows(overdueRows),
    totalLabel: `Total overdue ${peso(arOverdueCents)} · ${overdueRows.length} invoice${overdueRows.length === 1 ? "" : "s"}`,
    totalAmount: fromScaled(arOverdueCents, 2),
    note: "Private customers only; government billings are never aged overdue by the ERP rule. Grace days from ERP settings are applied.",
  };

  for (const m of months) {
    const rows = confirmed.filter((o) => o.dateYmd.startsWith(m.key));
    const total = rows.reduce((sum, o) => sum + cents(o.amount), 0n);
    drills[`month-${m.key}`] = soDrill(
      `month-${m.key}`,
      `Confirmed sales orders in ${m.fullLabel}`,
      `SO date in ${m.fullLabel} · counts the ${m.label} bar`,
      rows,
      total,
    );
  }

  // Category drill uses the current category selection (the chart row sets category + drill=category).
  {
    const drillRows: DrillRow[] = [];
    for (const o of periodOrders) {
      for (const line of o.lines) {
        if (!matchesCategory(line)) continue;
        drillRows.push({
          cells: [o.number, formatDayMonthYear(o.dateYmd), o.customerName, line.description, peso(line.sales)],
        });
      }
    }
    drills["category"] = {
      key: "category",
      title: selectedCategory === CATEGORY_ALL ? "Sales by category" : `Orders with lines in ${selectedCategoryLabel}`,
      subtitle: `Confirmed SO lines dated ${period.rangeLabel}`,
      document: "Sales order lines",
      columns: [
        { label: "SO no.", nowrap: true },
        { label: "SO date", nowrap: true },
        { label: "Customer" },
        { label: "Item" },
        { label: "Amount (₱)", align: "right", nowrap: true },
      ],
      rows: drillRows,
      totalLabel: `Total ${peso(categoryTotalCents)} · ${drillRows.length} line${drillRows.length === 1 ? "" : "s"}`,
      totalAmount: fromScaled(categoryTotalCents, 2),
    };
  }

  return {
    asOfYmd,
    period,
    mtdRangeLabel: formatRangeLabel(mtdRange.fromYmd, mtdRange.toYmd),
    ytdRangeLabel: formatRangeLabel(`${year}-01-01`, todayYmd),
    selectedCategory,
    selectedCategoryLabel,
    categoryOptions,
    hasAnyRecords,
    zeroResult,
    empty,
    periodActivityCount,
    kpis: {
      salesMtd: { amount: fromScaled(salesMtdCents, 2), count: salesMtdOrders.length },
      salesYtd: { amount: fromScaled(salesYtdCents, 2), count: salesYtdOrders.length },
      invoiced: { amount: fromScaled(invoicedCents, 2), count: periodInvoices.length },
      collected: { amount: fromScaled(collectedCents, 2), count: periodCollections.length },
      margin: {
        pct: marginPct,
        margin: fromScaled(marginCents, 2),
        costedSales: fromScaled(costedSales, 2),
        costedCost: fromScaled(costedCost, 2),
        totalSales: fromScaled(filteredSalesTotal, 2),
        restricted: !includeCosts,
      },
      arOutstanding: { amount: fromScaled(arOutstandingCents, 2), count: openInvoices.length },
      arOverdue: { amount: fromScaled(arOverdueCents, 2), count: overdueRows.length },
    },
    customers: {
      count: allCustomers.length,
      top: topCustomers,
      all: allCustomers,
      totalAmount: fromScaled(filteredSalesCents, 2),
    },
    openQuotes: { rows: openQuoteRows, top: openQuoteRows.slice(0, 5), totalAmount: fromScaled(openQuotesCents, 2), count: openQuoteRows.length },
    overdue: { rows: overdueRows, top: overdueRows.slice(0, 5), totalAmount: fromScaled(arOverdueCents, 2), count: overdueRows.length },
    monthly: {
      year,
      months,
      activeMonths: activeMonths.length,
      lowTrend,
      yoySuppressed: !canShowYoy,
      yoyText: lowTrend ? "Year-on-year change needs last year's figures" : yoyText,
    },
    categories: { rows: categoryRows, totalAmount: fromScaled(categoryTotalCents, 2) },
    lifecycle: {
      stages,
      totalOrders: confirmed.length,
      totalOrderAmount: fromScaled(totalOrderAmountCents, 2),
    },
    drills,
  };
}

export { PERIOD_LABELS };
