import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { computeSalesPerformance } from "@/lib/sales-performance/compute";
import type { SalesPerformancePageData } from "@/lib/sales-performance/load";
import { SalesPerformanceView } from "@/components/sales-performance/SalesPerformanceView";

const TODAY = new Date("2026-12-16T00:00:00.000Z");

function pageData(
  over: Parameters<typeof computeSalesPerformance>[0],
  periodKey: "mtd" | "last_month" = "mtd",
  category?: string,
): SalesPerformancePageData {
  const model = computeSalesPerformance(over, { periodKey, today: TODAY, category });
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
      billedTotal: "1000.00",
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

  it("renders Date sent in the Open quotes nearing close table with six columns and a six-cell foot", () => {
    const data = pageData(rich);
    const html = renderToStaticMarkup(createElement(SalesPerformanceView, { data }));
    const start = html.indexOf('data-metric="open_quotes"');
    const end = html.indexOf('data-metric="overdue_invoices"');
    const card = html.slice(start, end);
    expect((card.match(/<th scope="col"/g) ?? []).length).toBe(6);
    expect(card).toContain("Date sent");
    expect(card).toContain('data-label="Date sent">2026-12-01</td>');
    expect(card).toMatch(/colspan="6"/i);
    const drillHtml = renderToStaticMarkup(createElement(SalesPerformanceView, { data, drillKey: "open-quotes" }));
    expect(drillHtml).toContain("Date sent");
    expect(drillHtml).toContain("1 Dec 2026");
  });

  it("keeps the chart Table toggle input outside the card head so CSS can reveal the table twin", () => {
    const multiMonth = {
      ...rich,
      orders: [
        ...rich.orders,
        { ...rich.orders[0]!, id: "so-2", number: "SO-2026-0002", dateYmd: "2026-11-02" },
      ],
    };
    const html = renderToStaticMarkup(createElement(SalesPerformanceView, { data: pageData(multiMonth) }));
    for (const metric of ["monthly_sales", "sales_by_category"]) {
      const start = html.indexOf(`data-metric="${metric}"`);
      const card = html.slice(start);
      const head = card.indexOf('class="sp-card-head"');
      const input = card.indexOf("sp-toggle-input");
      const twin = card.indexOf('class="sp-table-twin"');
      expect(input).toBeGreaterThan(-1);
      expect(input).toBeLessThan(head);
      expect(head).toBeLessThan(twin);
    }
  });

  it("shows 'Not filtered by category' on non-category widgets, 'Filtered by category' on margin, and names all omissions in the footnote", () => {
    const html = renderToStaticMarkup(
      createElement(SalesPerformanceView, { data: pageData(rich, "mtd", "Laptops & desktops") }),
    );
    for (const metric of [
      "sales_mtd",
      "sales_ytd",
      "invoiced",
      "collected",
      "ar_outstanding",
      "ar_overdue",
      "lifecycle",
      "open_quotes",
      "overdue_invoices",
      "monthly_sales",
    ]) {
      const start = html.indexOf(`data-metric="${metric}"`);
      expect(start, metric).toBeGreaterThan(-1);
      const next = html.indexOf('data-metric="', start + 20);
      const chunk = html.slice(start, next > start ? next : undefined);
      expect(chunk, metric).toContain("Not filtered by category");
    }
    const marginStart = html.indexOf('data-metric="gross_margin"');
    const marginEnd = html.indexOf('data-metric="ar_outstanding"');
    const margin = html.slice(marginStart, marginEnd);
    expect(margin).toContain("Filtered by category");
    expect(margin).not.toContain("Not filtered by category");
    const foot = html.slice(html.indexOf('<footer class="sp-footnote">'), html.indexOf("</footer>"));
    expect(foot).toContain("target attainment");
    expect(foot).toContain("customer mix");
    expect(foot).toContain("customer-type filter");
    expect(foot).toContain("stage aging and conversion");
    expect(foot).toContain("per-stage history");
    const uncat = {
      ...rich,
      orders: [
        ...rich.orders,
        { ...rich.orders[0]!, id: "so-uncat", number: "SO-2026-0003", lines: [{ description: "Misc", category: null, sales: "200.00", cost: "0.00", qty: "1" }] },
      ],
    };
    const uncatHtml = renderToStaticMarkup(
      createElement(SalesPerformanceView, { data: pageData(uncat, "mtd", "__uncategorised__") }),
    );
    expect(uncatHtml).toContain("Uncategorised");
    expect(uncatHtml).toContain("Filtered by category");
    expect((uncatHtml.match(/Not filtered by category/g) ?? []).length).toBeGreaterThanOrEqual(8);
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

  it("still renders live as-of widgets when the period matches nothing", () => {
    const data = pageData(
      {
        orders: [],
        invoices: [
          {
            id: "inv-old",
            number: "SI-2026-0100",
            invoiceDateYmd: "2026-10-05",
            dueDateYmd: "2026-10-20",
            customerId: "c1",
            customerName: "Alpha Provincial Schools Division Office",
            salesOrderId: null,
            salesOrderNumber: null,
            amount: "750.00",
            balance: "750.00",
            isGovernment: false,
            daysOverdue: 57,
            overdue: true,
          },
        ],
        collections: [],
        openQuotes: [],
        categories: [],
        hasAnyQuotes: false,
      },
      "last_month",
    );
    expect(data.model.zeroResult).toBe(true);
    const html = renderToStaticMarkup(createElement(SalesPerformanceView, { data }));
    expect(html).toContain("No records match these filters.");
    expect(html).toContain('data-metric="ar_overdue"');
    expect(html).toContain("₱750.00");
    expect(html).toContain("Overdue invoices");
    expect(html).toContain("Where orders are now");
  });
});
