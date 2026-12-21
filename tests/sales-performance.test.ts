import { describe, expect, it } from "vitest";
import {
  UNCATEGORISED_TOKEN,
  computeSalesPerformance,
  peso,
  resolveLineCategory,
  sharePct,
  sharesSummingTo100,
  type CollectionInput,
  type DatasetInput,
  type InvoiceInput,
  type OrderInput,
  type QuoteInput,
} from "@/lib/sales-performance/compute";
import { formatAsOfPht, parsePeriodKey, periodRange } from "@/lib/sales-performance/period";

const TODAY = new Date("2026-12-16T00:00:00.000Z"); // Manila date-style

function order(over: Partial<OrderInput> & { id: string }): OrderInput {
  const amount = over.amount ?? "1000.00";
  return {
    number: over.id.toUpperCase(),
    dateYmd: "2026-12-05",
    status: "OPEN",
    customerId: "c1",
    customerName: "Customer One",
    amount,
    lines: [{ description: "Laptop", category: "Laptops & desktops", sales: amount, cost: "600.00", qty: "1" }],
    hasDelivery: false,
    hasBilling: false,
    billedTotal: over.hasBilling ? amount : "0.00",
    openBalance: "0.00",
    ...over,
  };
}

function invoice(over: Partial<InvoiceInput> & { id: string }): InvoiceInput {
  return {
    number: over.id.toUpperCase(),
    invoiceDateYmd: "2026-12-05",
    dueDateYmd: "2026-12-20",
    customerId: "c1",
    customerName: "Customer One",
    salesOrderId: null,
    salesOrderNumber: null,
    amount: "1000.00",
    balance: "1000.00",
    isGovernment: false,
    daysOverdue: 0,
    overdue: false,
    ...over,
  };
}

function collection(over: Partial<CollectionInput> & { id: string }): CollectionInput {
  return {
    number: over.id.toUpperCase(),
    receiptNo: null,
    dateYmd: "2026-12-10",
    customerId: "c1",
    customerName: "Customer One",
    amountReceived: "500.00",
    invoiceRefs: "SI-1",
    ...over,
  };
}

function quote(over: Partial<QuoteInput> & { id: string }): QuoteInput {
  return {
    number: over.id.toUpperCase(),
    dateYmd: "2026-12-01",
    validUntilYmd: "2026-12-20",
    customerId: "c1",
    customerName: "Customer One",
    amount: "1000.00",
    ...over,
  };
}

function dataset(over: Partial<DatasetInput> = {}): DatasetInput {
  return {
    orders: [],
    invoices: [],
    collections: [],
    openQuotes: [],
    categories: ["Laptops & desktops", "Managed network"],
    hasAnyQuotes: false,
    ...over,
  };
}

describe("period presets", () => {
  it("resolves the four allowed presets and prints the range", () => {
    expect(periodRange("mtd", TODAY)).toMatchObject({ fromYmd: "2026-12-01", toYmd: "2026-12-16", rangeLabel: "1-16 Dec 2026" });
    expect(periodRange("last_month", TODAY)).toMatchObject({ fromYmd: "2026-11-01", toYmd: "2026-11-30", rangeLabel: "1-30 Nov 2026" });
    expect(periodRange("quarter", TODAY)).toMatchObject({ fromYmd: "2026-10-01", toYmd: "2026-12-16", rangeLabel: "1 Oct-16 Dec 2026" });
    expect(periodRange("ytd", TODAY)).toMatchObject({ fromYmd: "2026-01-01", toYmd: "2026-12-16", rangeLabel: "1 Jan-16 Dec 2026" });
  });

  it("handles last month across a year boundary", () => {
    const jan = new Date("2026-01-15T00:00:00.000Z");
    expect(periodRange("last_month", jan)).toMatchObject({ fromYmd: "2025-12-01", toYmd: "2025-12-31", rangeLabel: "1-31 Dec 2025" });
  });

  it("parses only known period keys, defaulting to this month", () => {
    expect(parsePeriodKey("ytd")).toBe("ytd");
    expect(parsePeriodKey("custom")).toBe("mtd");
    expect(parsePeriodKey(undefined)).toBe("mtd");
    expect(parsePeriodKey(["quarter", "mtd"])).toBe("quarter");
  });

  it("formats the as-of timestamp in PHT", () => {
    expect(formatAsOfPht(new Date("2026-12-15T09:45:00.000Z"))).toBe("15 Dec 2026, 5:45 PM PHT");
  });
});

describe("sales, invoiced and collected stay separate", () => {
  const data = dataset({
    orders: [
      order({ id: "so-1", dateYmd: "2026-12-02", amount: "1000.00", customerId: "c1", customerName: "Alpha" }),
      order({ id: "so-2", dateYmd: "2026-12-10", status: "CLOSED", amount: "500.50", customerId: "c2", customerName: "Beta" }),
      order({ id: "so-3", dateYmd: "2026-12-05", status: "VOID", amount: "9999.00" }),
      order({ id: "so-4", dateYmd: "2026-01-15", amount: "2000.00" }),
      order({ id: "so-5", dateYmd: "2025-12-01", amount: "700.00" }),
      order({ id: "so-6", dateYmd: "2026-12-20", amount: "400.00" }), // after as-of: excluded
    ],
    invoices: [invoice({ id: "inv-1", invoiceDateYmd: "2026-12-03", amount: "300.00", balance: "300.00" })],
    collections: [collection({ id: "col-1", dateYmd: "2026-12-04", amountReceived: "200.00" })],
  });
  const model = computeSalesPerformance(data, { periodKey: "mtd", today: TODAY });

  it("counts confirmed sales orders only: OPEN or CLOSED, dated up to the as-of day", () => {
    expect(model.kpis.salesMtd).toEqual({ amount: "1500.50", count: 2 });
    expect(model.kpis.salesYtd).toEqual({ amount: "3500.50", count: 3 });
    expect(model.kpis.invoiced).toEqual({ amount: "300.00", count: 1 });
    expect(model.kpis.collected).toEqual({ amount: "200.00", count: 1 });
  });

  it("drills to the same order sets", () => {
    expect(model.drills["sales-mtd"]!.rows).toHaveLength(2);
    expect(model.drills["sales-mtd"]!.totalAmount).toBe("1500.50");
    expect(model.drills["sales-ytd"]!.rows).toHaveLength(3);
    expect(model.drills["sales-ytd"]!.totalAmount).toBe("3500.50");
    expect(model.drills["invoiced"]!.totalAmount).toBe("300.00");
    expect(model.drills["collected"]!.totalAmount).toBe("200.00");
  });
});

describe("gross margin on costed lines only", () => {
  const data = dataset({
    orders: [
      order({
        id: "so-1",
        amount: "1000.00",
        lines: [
          { description: "Laptop", category: "Laptops & desktops", sales: "600.00", cost: "450.00", qty: "1" },
          { description: "Cable", category: "Laptops & desktops", sales: "400.00", cost: "0.00", qty: "2" },
        ],
      }),
    ],
  });

  it("excludes zero cost from the margin and shows coverage", () => {
    const model = computeSalesPerformance(data, { periodKey: "mtd", today: TODAY });
    expect(model.kpis.margin.pct).toBe("25.0%");
    expect(model.kpis.margin.costedSales).toBe("600.00");
    expect(model.kpis.margin.costedCost).toBe("450.00");
    expect(model.kpis.margin.margin).toBe("150.00");
    expect(model.kpis.margin.totalSales).toBe("1000.00");
    expect(model.drills["margin"]!.rows).toHaveLength(1);
    expect(model.drills["margin"]!.totalAmount).toBe("600.00");
    expect(model.drills["margin"]!.totalLabel).toContain("Costed sales ₱600.00");
    expect(model.drills["margin"]!.note).toContain("₱600.00 of ₱1,000.00");
  });

  it("renders a negative margin with one leading sign on the card and the drill lines", () => {
    const model = computeSalesPerformance(
      dataset({
        orders: [
          order({
            id: "so-loss",
            amount: "1000.00",
            lines: [{ description: "Laptop", category: "Laptops & desktops", sales: "1000.00", cost: "1199.00", qty: "1" }],
          }),
        ],
      }),
      { periodKey: "mtd", today: TODAY },
    );
    expect(model.kpis.margin.pct).toBe("-19.9%");
    expect(model.drills["margin"]!.rows).toHaveLength(1);
    expect(model.drills["margin"]!.rows[0]!.cells).toContain("-19.9%");
    expect(model.drills["margin"]!.totalLabel).toContain("(-19.9%)");
  });

  it("shows no cost data when nothing is costed", () => {
    const model = computeSalesPerformance(
      dataset({
        orders: [
          order({
            id: "so-1",
            lines: [{ description: "Cable", category: null, sales: "500.00", cost: "0.00", qty: "1" }],
          }),
        ],
      }),
      { periodKey: "mtd", today: TODAY },
    );
    expect(model.kpis.margin.pct).toBeNull();
    expect(model.drills["margin"]!.rows).toHaveLength(0);
    expect(model.drills["margin"]!.totalLabel).toBe("No cost data yet");
  });

  it("withholds cost data when the role cannot see costs", () => {
    const model = computeSalesPerformance(data, { periodKey: "mtd", today: TODAY, includeCosts: false });
    expect(model.kpis.margin.restricted).toBe(true);
    expect(model.kpis.margin.pct).toBeNull();
    expect(model.drills["margin"]!.rows).toHaveLength(0);
  });
});

describe("AR outstanding and AR overdue", () => {
  const data = dataset({
    invoices: [
      invoice({ id: "inv-private-overdue", invoiceDateYmd: "2026-11-01", dueDateYmd: "2026-12-10", balance: "100.00", daysOverdue: 6, overdue: true }),
      invoice({ id: "inv-gov", invoiceDateYmd: "2026-11-01", dueDateYmd: "2026-11-20", balance: "500.00", isGovernment: true, daysOverdue: 26, overdue: false }),
      invoice({ id: "inv-current", invoiceDateYmd: "2026-12-10", dueDateYmd: "2026-12-28", balance: "1000.00" }),
      invoice({ id: "inv-paid", invoiceDateYmd: "2026-12-01", dueDateYmd: "2026-12-05", amount: "800.00", balance: "0.00" }),
    ],
  });
  const model = computeSalesPerformance(data, { periodKey: "mtd", today: TODAY });

  it("counts all open balances as outstanding, only private overdue balances as overdue", () => {
    expect(model.kpis.arOutstanding).toEqual({ amount: "1600.00", count: 3 });
    expect(model.kpis.arOverdue).toEqual({ amount: "100.00", count: 1 });
    expect(model.drills["ar-outstanding"]!.rows).toHaveLength(3);
    expect(model.drills["ar-outstanding"]!.totalAmount).toBe("1600.00");
    expect(model.drills["ar-overdue"]!.rows).toHaveLength(1);
    expect(model.drills["ar-overdue"]!.rows[0]!.cells[0]).toBe("INV-PRIVATE-OVERDUE");
    expect(model.drills["ar-overdue"]!.totalAmount).toBe("100.00");
  });

  it("sorts overdue invoices by days overdue descending", () => {
    const model2 = computeSalesPerformance(
      dataset({
        invoices: [
          invoice({ id: "a", dueDateYmd: "2026-12-10", balance: "10.00", daysOverdue: 6, overdue: true }),
          invoice({ id: "b", dueDateYmd: "2026-11-20", balance: "20.00", daysOverdue: 26, overdue: true }),
        ],
      }),
      { periodKey: "mtd", today: TODAY },
    );
    expect(model2.overdue.rows.map((r) => r.id)).toEqual(["b", "a"]);
  });
});

describe("open quotes nearing close", () => {
  const data = dataset({
    openQuotes: [
      quote({ id: "q-later", validUntilYmd: "2026-12-25", amount: "500.00" }),
      quote({ id: "q-today", validUntilYmd: "2026-12-16", amount: "1000.00" }),
      quote({ id: "q-expired", validUntilYmd: "2026-12-15", amount: "300.00" }),
    ],
    hasAnyQuotes: true,
  });
  const model = computeSalesPerformance(data, { periodKey: "mtd", today: TODAY });

  it("keeps SENT quotes that are not expired, soonest first", () => {
    expect(model.openQuotes.count).toBe(2);
    expect(model.openQuotes.totalAmount).toBe("1500.00");
    expect(model.openQuotes.rows.map((q) => [q.id, q.daysLeft])).toEqual([
      ["q-today", 0],
      ["q-later", 9],
    ]);
    expect(model.drills["open-quotes"]!.totalAmount).toBe("1500.00");
    expect(model.drills["open-quotes"]!.rows).toHaveLength(2);
  });
});

describe("lifecycle snapshot", () => {
  const data = dataset({
    openQuotes: [quote({ id: "q-1", amount: "250.00" })],
    hasAnyQuotes: true,
    orders: [
      order({ id: "so-a", amount: "100.00", hasDelivery: false, hasBilling: false }),
      order({ id: "so-b", amount: "200.00", hasDelivery: true, hasBilling: false }),
      order({ id: "so-c", amount: "300.00", hasDelivery: true, hasBilling: true, openBalance: "50.00" }),
      order({ id: "so-d", amount: "400.00", hasDelivery: true, hasBilling: true, openBalance: "0.00" }),
      order({ id: "so-void", status: "VOID", amount: "9999.00", hasBilling: true, openBalance: "0.00" }),
    ],
  });
  const model = computeSalesPerformance(data, { periodKey: "mtd", today: TODAY });
  const stage = (key: string) => model.lifecycle.stages.find((s) => s.key === key)!;

  it("counts each quote or order once at its current stage", () => {
    expect(stage("quote_sent")).toMatchObject({ count: 1, amount: "250.00" });
    expect(stage("awarded_po")).toMatchObject({ count: 1, amount: "100.00" });
    expect(stage("delivered")).toMatchObject({ count: 1, amount: "200.00" });
    expect(stage("invoiced")).toMatchObject({ count: 1, amount: "300.00" });
    expect(stage("collected")).toMatchObject({ count: 1, amount: "400.00" });
    expect(model.lifecycle.totalOrders).toBe(4);
    expect(model.lifecycle.totalOrderAmount).toBe("1000.00");
  });

  it("reconciles the order stages to the same order set and foots each drill", () => {
    const orderStages = model.lifecycle.stages.filter((s) => s.key !== "quote_sent");
    expect(orderStages.reduce((n, s) => n + s.count, 0)).toBe(model.lifecycle.totalOrders);
    expect(orderStages.reduce((sum, s) => sum + Number(s.amount), 0)).toBeCloseTo(1000, 2);
    for (const s of model.lifecycle.stages) {
      expect(model.drills[`stage-${s.key}`]!.totalAmount).toBe(s.amount);
      expect(model.drills[`stage-${s.key}`]!.rows).toHaveLength(s.count);
    }
  });

  it("keeps an order Invoiced when only a partial invoice is fully paid", () => {
    const partial = dataset({
      orders: [
        order({ id: "so-partial", amount: "1000.00", hasBilling: true, billedTotal: "400.00", openBalance: "0.00" }),
        order({ id: "so-full", amount: "1000.00", hasBilling: true, billedTotal: "1000.00", openBalance: "0.00" }),
        order({ id: "so-unpaid", amount: "1000.00", hasBilling: true, billedTotal: "1000.00", openBalance: "100.00" }),
      ],
    });
    const m = computeSalesPerformance(partial, { periodKey: "mtd", today: TODAY });
    const stage = (key: string) => m.lifecycle.stages.find((s) => s.key === key)!;
    expect(stage("invoiced")).toMatchObject({ count: 2, amount: "2000.00" });
    expect(stage("collected")).toMatchObject({ count: 1, amount: "1000.00" });
    expect(m.drills["stage-invoiced"]!.rows.map((r) => r.cells[0])).toEqual(["SO-PARTIAL", "SO-UNPAID"]);
  });
});

describe("line category resolution", () => {
  it("prefers the direct quote-item category when present", () => {
    expect(resolveLineCategory("Laptops & desktops", ["Managed network"])).toBe("Laptops & desktops");
  });

  it("resolves a lot line through its shared component category", () => {
    expect(resolveLineCategory(null, ["Laptops & desktops", "Laptops & desktops"])).toBe("Laptops & desktops");
    expect(resolveLineCategory("  ", [" Managed network "])).toBe("Managed network");
  });

  it("keeps mixed or blank component lots in Uncategorised", () => {
    expect(resolveLineCategory(null, ["Laptops & desktops", "Managed network"])).toBeNull();
    expect(resolveLineCategory(null, [null, "  "])).toBeNull();
    expect(resolveLineCategory(null, [])).toBeNull();
  });
});

describe("categories, uncategorised bucket and category filter", () => {
  const data = dataset({
    orders: [
      order({
        id: "so-1",
        amount: "1000.00",
        customerId: "c1",
        customerName: "Alpha",
        lines: [
          { description: "Laptop", category: "Laptops & desktops", sales: "600.00", cost: "400.00", qty: "1" },
          { description: "Switch", category: "Managed network", sales: "400.00", cost: "200.00", qty: "1" },
        ],
      }),
      order({
        id: "so-2",
        amount: "550.00",
        customerId: "c2",
        customerName: "Beta",
        lines: [
          { description: "Laptop", category: "Laptops & desktops", sales: "500.00", cost: "0.00", qty: "1" },
          { description: "Misc", category: null, sales: "50.00", cost: "0.00", qty: "1" },
        ],
      }),
    ],
  });

  it("groups by real Item.category and puts blanks in Uncategorised", () => {
    const model = computeSalesPerformance(data, { periodKey: "mtd", today: TODAY });
    expect(model.categories.rows.map((r) => [r.label, r.amount, r.share])).toEqual([
      ["Laptops & desktops", "1100.00", "71.0%"],
      ["Managed network", "400.00", "25.8%"],
      ["Uncategorised", "50.00", "3.2%"],
    ]);
    expect(model.categories.rows[2]!.sublabel).toBe("No category set on the item");
    expect(model.drills["category"]!.totalAmount).toBe("1550.00");
  });

  it("applies the category filter to category, customers and margin only", () => {
    const model = computeSalesPerformance(data, { periodKey: "mtd", today: TODAY, category: "Managed network" });
    expect(model.selectedCategory).toBe("Managed network");
    expect(model.categories.rows.map((r) => [r.label, r.amount])).toEqual([["Managed network", "400.00"]]);
    expect(model.customers.all.map((c) => [c.customerName, c.amount, c.orders])).toEqual([["Alpha", "400.00", 1]]);
    expect(model.customers.totalAmount).toBe("400.00");
    expect(model.kpis.margin.pct).toBe("50.0%");
    expect(model.kpis.margin.costedSales).toBe("400.00");
    expect(model.kpis.margin.totalSales).toBe("400.00");
    expect(model.drills["category"]!.totalAmount).toBe("400.00");
    // Monthly and lifecycle are not category-filtered.
    expect(model.monthly.months[11]!.amount).toBe("1550.00");
    expect(model.lifecycle.totalOrderAmount).toBe("1550.00");
  });

  it("filters the uncategorised bucket by token", () => {
    const model = computeSalesPerformance(data, { periodKey: "mtd", today: TODAY, category: UNCATEGORISED_TOKEN });
    expect(model.selectedCategory).toBe(UNCATEGORISED_TOKEN);
    expect(model.selectedCategoryLabel).toBe("Uncategorised");
    expect(model.categories.rows.map((r) => r.label)).toEqual(["Uncategorised"]);
    expect(model.customers.totalAmount).toBe("50.00");
  });
});

describe("monthly sales vs last year", () => {
  const data = dataset({
    orders: [
      order({ id: "jan26", dateYmd: "2026-01-10", amount: "1000.00" }),
      order({ id: "dec26", dateYmd: "2026-12-02", amount: "500.00" }),
      order({ id: "jan25", dateYmd: "2025-01-10", amount: "800.00" }),
    ],
  });

  it("shows 12 calendar months and suppresses YoY when any active month lacks a prior-year baseline", () => {
    const model = computeSalesPerformance(data, { periodKey: "mtd", today: TODAY });
    expect(model.monthly.months).toHaveLength(12);
    expect(model.monthly.months[0]).toMatchObject({ key: "2026-01", amount: "1000.00", orders: 1, priorAmount: "800.00", priorOrders: 1, hasPrior: true });
    expect(model.monthly.months[11]).toMatchObject({ key: "2026-12", amount: "500.00", orders: 1, priorAmount: null, hasPrior: false });
    expect(model.monthly.activeMonths).toBe(2);
    expect(model.monthly.lowTrend).toBe(false);
    expect(model.monthly.yoySuppressed).toBe(true);
    expect(model.monthly.yoyText).toBe("Year-on-year change needs last year's figures");
    expect(model.drills["month-2026-01"]!.totalAmount).toBe("1000.00");
    expect(model.drills["month-2026-12"]!.rows).toHaveLength(1);
  });

  it("drops to the one-row table state with fewer than two active months", () => {
    const model = computeSalesPerformance(
      dataset({ orders: [order({ id: "dec26", dateYmd: "2026-12-02", amount: "500.00" })] }),
      { periodKey: "mtd", today: TODAY },
    );
    expect(model.monthly.activeMonths).toBe(1);
    expect(model.monthly.lowTrend).toBe(true);
  });

  it("computes YoY only when every active month has a prior-year baseline", () => {
    const model = computeSalesPerformance(
      dataset({
        orders: [
          order({ id: "jan26", dateYmd: "2026-01-10", amount: "1100.00" }),
          order({ id: "feb26", dateYmd: "2026-02-10", amount: "900.00" }),
          order({ id: "jan25", dateYmd: "2025-01-10", amount: "1000.00" }),
          order({ id: "feb25", dateYmd: "2025-02-10", amount: "1000.00" }),
        ],
      }),
      { periodKey: "mtd", today: TODAY },
    );
    expect(model.monthly.yoySuppressed).toBe(false);
    expect(model.monthly.yoyText).toBe("+0.0% above last year");
  });
});

describe("empty and zero-result states", () => {
  it("marks an empty database as empty, not zero-result", () => {
    const model = computeSalesPerformance(dataset(), { periodKey: "mtd", today: TODAY });
    expect(model.empty).toBe(true);
    expect(model.zeroResult).toBe(false);
    expect(model.kpis.salesMtd.count).toBe(0);
    expect(model.kpis.margin.pct).toBeNull();
  });

  it("shows zero-result when records exist but the period matches nothing", () => {
    const model = computeSalesPerformance(
      dataset({ orders: [order({ id: "nov", dateYmd: "2026-11-10", amount: "100.00" })] }),
      { periodKey: "mtd", today: TODAY },
    );
    expect(model.empty).toBe(false);
    expect(model.zeroResult).toBe(true);
  });

  it("keeps live as-of figures in the model when the period matches nothing", () => {
    const model = computeSalesPerformance(
      dataset({
        invoices: [
          invoice({ id: "inv-old", invoiceDateYmd: "2026-10-05", dueDateYmd: "2026-10-20", amount: "750.00", balance: "750.00", daysOverdue: 57, overdue: true }),
        ],
      }),
      { periodKey: "last_month", today: TODAY },
    );
    expect(model.zeroResult).toBe(true);
    expect(model.kpis.arOverdue).toEqual({ amount: "750.00", count: 1 });
    expect(model.kpis.arOutstanding).toEqual({ amount: "750.00", count: 1 });
    expect(model.overdue.rows).toHaveLength(1);
  });

  it("shows zero-result for a category with no orders in the period", () => {
    const model = computeSalesPerformance(
      dataset({ orders: [order({ id: "dec", dateYmd: "2026-12-02", amount: "100.00" })] }),
      { periodKey: "mtd", today: TODAY, category: "Managed network" },
    );
    expect(model.zeroResult).toBe(true);
  });
});

describe("drill-down footing for every widget", () => {
  const data = dataset({
    hasAnyQuotes: true,
    orders: [
      order({
        id: "so-1",
        dateYmd: "2026-12-02",
        amount: "1000.00",
        customerId: "c1",
        customerName: "Alpha",
        hasBilling: true,
        hasDelivery: true,
        openBalance: "100.00",
        lines: [{ description: "Laptop", category: "Laptops & desktops", sales: "1000.00", cost: "700.00", qty: "1" }],
      }),
      order({
        id: "so-2",
        dateYmd: "2026-11-02",
        amount: "500.00",
        customerId: "c2",
        customerName: "Beta",
        status: "CLOSED",
        hasBilling: true,
        hasDelivery: true,
        openBalance: "0.00",
        lines: [{ description: "Switch", category: "Managed network", sales: "500.00", cost: "300.00", qty: "1" }],
      }),
    ],
    invoices: [invoice({ id: "inv-1", salesOrderId: "o1", salesOrderNumber: "SO-1", invoiceDateYmd: "2026-12-03", dueDateYmd: "2026-12-10", balance: "100.00", daysOverdue: 6, overdue: true })],
    collections: [collection({ id: "col-1", dateYmd: "2026-12-05", amountReceived: "250.00" })],
    openQuotes: [quote({ id: "q-1", validUntilYmd: "2026-12-20", amount: "1000.00" })],
  });
  const model = computeSalesPerformance(data, { periodKey: "mtd", today: TODAY });

  it("every KPI, chart and stage opens a source list with the same total", () => {
    expect(model.drills["sales-mtd"]!.totalAmount).toBe(model.kpis.salesMtd.amount);
    expect(model.drills["sales-ytd"]!.totalAmount).toBe(model.kpis.salesYtd.amount);
    expect(model.drills["invoiced"]!.totalAmount).toBe(model.kpis.invoiced.amount);
    expect(model.drills["collected"]!.totalAmount).toBe(model.kpis.collected.amount);
    expect(model.drills["margin"]!.totalAmount).toBe(model.kpis.margin.costedSales);
    expect(model.drills["ar-outstanding"]!.totalAmount).toBe(model.kpis.arOutstanding.amount);
    expect(model.drills["ar-overdue"]!.totalAmount).toBe(model.kpis.arOverdue.amount);
    expect(model.drills["open-quotes"]!.totalAmount).toBe(model.openQuotes.totalAmount);
    expect(model.drills["top-customers"]!.totalAmount).toBe(model.customers.totalAmount);
    expect(model.drills["category"]!.totalAmount).toBe(model.categories.totalAmount);
    for (const stage of model.lifecycle.stages) {
      expect(model.drills[`stage-${stage.key}`]!.totalAmount).toBe(stage.amount);
    }
    for (const m of model.monthly.months) {
      expect(model.drills[`month-${m.key}`]!.totalAmount).toBe(m.amount);
    }
    expect(model.drills["sales-mtd"]!.rows).toHaveLength(model.kpis.salesMtd.count);
    expect(model.drills["invoiced"]!.rows).toHaveLength(model.kpis.invoiced.count);
    expect(model.drills["collected"]!.rows).toHaveLength(model.kpis.collected.count);
    expect(model.drills["ar-outstanding"]!.rows).toHaveLength(model.kpis.arOutstanding.count);
    expect(model.drills["ar-overdue"]!.rows).toHaveLength(model.kpis.arOverdue.count);
    expect(model.drills["open-quotes"]!.rows).toHaveLength(model.openQuotes.count);
  });
});

describe("formatting helpers", () => {
  it("formats negative shares with a single leading sign", () => {
    expect(sharePct(-19900n, 100000n)).toBe("-19.9%");
    expect(sharePct(-1n, 3n)).toBe("-33.3%");
    expect(sharePct(-1n, 100000n)).toBe("0.0%");
    expect(sharePct(19900n, 100000n)).toBe("19.9%");
  });

  it("formats pesos and shares", () => {
    expect(peso("1286450.00")).toBe("₱1,286,450.00");
    expect(sharePct(50290000n, 128645000n)).toBe("39.1%");
    expect(sharesSummingTo100([50290000n, 31700000n, 16500000n, 12875050n, 11289950n, 2995000n, 2995000n])).toEqual([
      "39.2%",
      "24.6%",
      "12.8%",
      "10.0%",
      "8.8%",
      "2.3%",
      "2.3%",
    ]);
  });
});
