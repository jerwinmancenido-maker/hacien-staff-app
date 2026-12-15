import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { computeSalesPerformance } from "@/lib/sales-performance/compute";
import type { SalesPerformancePageData } from "@/lib/sales-performance/load";
import { SalesPerformanceView } from "@/components/sales-performance/SalesPerformanceView";

const TODAY = new Date("2026-12-16T00:00:00.000Z");

function pageData(over: Parameters<typeof computeSalesPerformance>[0], periodKey: "mtd" | "last_month" = "mtd"): SalesPerformancePageData {
  const model = computeSalesPerformance(over, { periodKey, today: TODAY });
  return {
    model,
    asOfLabel: "16 Dec 2026, 5:45 PM PHT",
    periodKey,
    selectedCategory: model.selectedCategory,
    canSeeCosts: true,
    graceDays: 0,
  };
}

const rich = {
  categories: ["Laptops & desktops", "Managed network"],
  hasAnyQuotes: true,
  orders: [
    {
      id: "so-1",
      number: "SO-2026-0001",
      dateYmd: "2026-12-02",
      status: "OPEN" as const,
      customerId: "c1",
      customerName: "Alpha Provincial Schools Division Office",
      amount: "1000.00",
      lines: [{ description: "14-inch business laptop", category: "Laptops & desktops", sales: "1000.00", cost: "700.00", qty: "1" }],
      hasDelivery: true,
      hasBilling: true,
      openBalance: "100.00",
    },
  ],
  invoices: [
    {
      id: "inv-1",
      number: "SI-2026-0001",
      invoiceDateYmd: "2026-12-03",
      dueDateYmd: "2026-12-10",
      customerId: "c1",
      customerName: "Alpha Provincial Schools Division Office",
      salesOrderId: "so-1",
      salesOrderNumber: "SO-2026-0001",
      amount: "1000.00",
      balance: "100.00",
      isGovernment: false,
      daysOverdue: 6,
      overdue: true,
    },
  ],
  collections: [
    {
      id: "col-1",
      number: "CR-2026-0001",
      receiptNo: "OR-0001",
      dateYmd: "2026-12-05",
      customerId: "c1",
      customerName: "Alpha Provincial Schools Division Office",
      amountReceived: "200.00",
      invoiceRefs: "SI-2026-0001",
    },
  ],
  openQuotes: [
    {
      id: "q-1",
      number: "Q-2026-0001",
      dateYmd: "2026-12-01",
      validUntilYmd: "2026-12-20",
      customerId: "c1",
      customerName: "Alpha Provincial Schools Division Office",
      amount: "500.00",
    },
  ],
};

describe("Sales Performance view", () => {
  it("renders the dashboard with KPIs, tables, charts and the as-of timestamp", () => {
    const html = renderToStaticMarkup(createElement(SalesPerformanceView, { data: pageData(rich) }));
    expect(html).toContain("Sales Performance");
    expect(html).toContain("As of 16 Dec 2026, 5:45 PM PHT");
    expect(html).toContain("₱1,000.00");
    expect(html).toContain("30.0%");
    expect(html).toContain("Margin based on ₱1,000.00 of ₱1,000.00");
    expect(html).toContain("Open quotes nearing close");
    expect(html).toContain("Overdue invoices");
    expect(html).toContain("Where orders are now");
    expect(html).not.toContain("Target attainment");
    expect(html).not.toContain("Customer mix");
    expect(html.toLowerCase()).not.toContain("supplier");
  });

  it("renders the drill view with its total and as-of timestamp", () => {
    const data = pageData(rich);
    const html = renderToStaticMarkup(createElement(SalesPerformanceView, { data, drillKey: "sales-mtd" }));
    expect(html).toContain("← Back to Sales Performance");
    expect(html).toContain("Confirmed sales orders");
    expect(html).toContain("As of 16 Dec 2026, 5:45 PM PHT");
    expect(html).toContain("Total ₱1,000.00 · 1 confirmed order");
  });

  it("renders absence states for a genuinely empty database", () => {
    const data = pageData({ orders: [], invoices: [], collections: [], openQuotes: [], categories: [], hasAnyQuotes: false });
    const html = renderToStaticMarkup(createElement(SalesPerformanceView, { data }));
    expect(html).toContain("No confirmed sales orders yet.");
    expect(html).toContain("No cost data yet");
    expect(html).not.toContain("₱0.00");
  });

  it("renders the zero-result state for a period with no records", () => {
    const data = pageData(
      { orders: [], invoices: [], collections: [], openQuotes: [], categories: [], hasAnyQuotes: true },
      "last_month",
    );
    const html = renderToStaticMarkup(createElement(SalesPerformanceView, { data }));
    expect(html).toContain("No records match these filters.");
    expect(html).toContain("Clear filters");
  });
});
