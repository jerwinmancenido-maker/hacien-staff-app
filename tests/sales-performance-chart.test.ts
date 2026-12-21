import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { computeSalesPerformance, peso, type MonthRow } from "@/lib/sales-performance/compute";
import {
  axisTickLabel,
  buildCategoryBarChartModel,
  buildMonthlyBarChartModel,
  buildStackedBarChartModel,
  clampedTooltipPct,
  nearestGroupIndex,
  niceAxisScale,
  sizePctOf,
} from "@/lib/sales-performance/chart-model";
import { SalesPerformanceView } from "@/components/sales-performance/SalesPerformanceView";
import type { SalesPerformancePageData } from "@/lib/sales-performance/load";

const TODAY = new Date("2026-12-16T00:00:00.000Z");

function month(over: Partial<MonthRow>): MonthRow {
  return {
    key: "2026-01",
    monthIndex: 0,
    label: "Jan",
    fullLabel: "January 2026",
    amount: "0.00",
    orders: 0,
    priorAmount: null,
    priorOrders: null,
    hasPrior: false,
    ...over,
  };
}

describe("chart scale math (H2, server-side)", () => {
  it("nice axis rounds up to 1/2/2.5/5/10 steps with five ticks", () => {
    expect(niceAxisScale(0)).toEqual({ max: 100, ticks: [100, 75, 50, 25, 0] });
    expect(niceAxisScale(-5).max).toBe(100);
    expect(niceAxisScale(250_000).max).toBe(250_000);
    expect(niceAxisScale(260_000).max).toBe(500_000);
    expect(niceAxisScale(90).max).toBe(100);
    expect(niceAxisScale(101).max).toBe(200);
    for (const v of [1, 42, 999, 12_345, 987_654]) {
      const scale = niceAxisScale(v);
      expect(scale.max).toBeGreaterThanOrEqual(v);
      expect(scale.ticks).toHaveLength(5);
      expect(scale.ticks[4]).toBe(0);
    }
  });

  it("axis labels format pesos compactly", () => {
    expect(axisTickLabel(0)).toBe("₱0");
    expect(axisTickLabel(500)).toBe("₱500");
    expect(axisTickLabel(2_500)).toBe("₱3k");
    expect(axisTickLabel(1_500_000)).toBe("₱1.5M");
  });

  it("sizePctOf clamps to 0-100 and never divides by zero", () => {
    expect(sizePctOf(50, 100)).toBe(50);
    expect(sizePctOf(150, 100)).toBe(100);
    expect(sizePctOf(-1, 100)).toBe(0);
    expect(sizePctOf(10, 0)).toBe(0);
  });

  it("nearest group + tooltip clamp stay inside the card", () => {
    expect(nearestGroupIndex(0, 12)).toBe(0);
    expect(nearestGroupIndex(0.999, 12)).toBe(11);
    expect(nearestGroupIndex(2, 12)).toBe(11);
    expect(nearestGroupIndex(-1, 12)).toBe(0);
    expect(clampedTooltipPct(0, 12)).toBe(14);
    expect(clampedTooltipPct(11, 12)).toBe(86);
    expect(clampedTooltipPct(5, 12)).toBeCloseTo(45.83, 1);
  });
});

describe("monthly chart model (H3) — tooltip agrees with the twin", () => {
  const dataset = {
    categories: ["Laptops & desktops"],
    hasAnyQuotes: false,
    orders: [
      {
        id: "so-1",
        number: "SO-2026-0001",
        dateYmd: "2026-03-05",
        status: "OPEN" as const,
        customerId: "c1",
        customerName: "Alpha Schools",
        amount: "3000.00",
        lines: [{ description: "Laptop", category: "Laptops & desktops", sales: "3000.00", cost: "2000.00", qty: "1" }],
        hasDelivery: true,
        hasBilling: true,
        billedTotal: "3000.00",
        openBalance: "0.00",
      },
      {
        id: "so-0",
        number: "SO-2025-0009",
        dateYmd: "2025-03-11",
        status: "OPEN" as const,
        customerId: "c1",
        customerName: "Alpha Schools",
        amount: "1500.00",
        lines: [{ description: "Laptop", category: "Laptops & desktops", sales: "1500.00", cost: "900.00", qty: "1" }],
        hasDelivery: true,
        hasBilling: true,
        billedTotal: "1500.00",
        openBalance: "0.00",
      },
    ],
    invoices: [],
    collections: [],
    openQuotes: [],
  };

  it("builds tooltip lines from the same compute-model strings as the sp-table-twin", () => {
    const model = computeSalesPerformance(dataset, { periodKey: "mtd", today: TODAY });
    const chart = buildMonthlyBarChartModel(model.monthly.months, (m) => `/drill/${m.key}`);
    expect(chart.kind).toBe("grouped");
    expect(chart.groups).toHaveLength(12);
    const march = chart.groups.find((g) => g.key === "2026-03")!;
    const twinRow = model.monthly.months.find((m) => m.key === "2026-03")!;
    // Twin columns: This year ₱ / Orders / Last year ₱ / Prior-year orders.
    expect(march.tooltipLines[1]).toBe(`This year ${peso(twinRow.amount)} · ${twinRow.orders} order`);
    expect(march.tooltipLines[2]).toBe(`Last year ${peso(twinRow.priorAmount ?? "0.00")} · ${twinRow.priorOrders} order`);
    expect(march.segments[0]!.displayValue).toBe(peso(twinRow.amount));
    expect(march.segments[1]!.displayValue).toBe(peso(twinRow.priorAmount ?? "0.00"));
    expect(march.href).toBe("/drill/2026-03");
    // Scale covers both years; bar sizes are % of the same scale the axis prints.
    expect(chart.scaleMax).toBeGreaterThanOrEqual(3000);
    expect(march.segments[0]!.sizePct).toBeCloseTo((3000 / chart.scaleMax) * 100, 5);
    expect(march.segments[1]!.sizePct).toBeCloseTo((1500 / chart.scaleMax) * 100, 5);
    // A month with no prior data carries the missing marker, never a fake bar.
    const jan = chart.groups.find((g) => g.key === "2026-01")!;
    expect(jan.segments[1]!.missing).toBe(true);
    expect(jan.tooltipLines[2]).toContain("No prior-year data");
    // Bars are neutral: tones are series tones, never value-based.
    expect(chart.series.map((s) => s.tone)).toEqual(["primary", "prior"]);
  });

  it("category model sizes against the largest category and keeps twin strings", () => {
    const model = computeSalesPerformance(dataset, { periodKey: "mtd", today: TODAY });
    const chart = buildCategoryBarChartModel(model.categories.rows, (c) => `/cat/${c.key}`);
    const row = model.categories.rows[0]!;
    expect(chart.kind).toBe("horizontal");
    expect(chart.groups[0]!.segments[0]!.sizePct).toBe(100);
    expect(chart.groups[0]!.valueText).toBe(`${peso(row.amount)} · ${row.share}`);
    expect(chart.groups[0]!.tooltipLines).toEqual([row.label, `${peso(row.amount)} · ${row.share}`]);
  });
});

describe("stacked chart model (H5) — segment math", () => {
  it("stacks segments cumulatively on one shared scale", () => {
    const chart = buildStackedBarChartModel(
      [
        { key: "a", label: "Collected" },
        { key: "b", label: "Still open" },
      ],
      [
        { key: "m1", label: "Jan", fullLabel: "January", values: [300, 100], displayValues: ["₱300.00", "₱100.00"] },
        { key: "m2", label: "Feb", fullLabel: "February", values: [50, 50], displayValues: ["₱50.00", "₱50.00"] },
      ],
    );
    expect(chart.kind).toBe("stacked");
    expect(chart.scaleMax).toBe(500); // max stack total 400 -> nice 500
    const [a, b] = chart.groups[0]!.segments;
    expect(a!.sizePct).toBeCloseTo(60, 5);
    expect(a!.offsetPct).toBe(0);
    expect(b!.sizePct).toBeCloseTo(20, 5);
    expect(b!.offsetPct).toBeCloseTo(60, 5);
    expect(chart.groups[0]!.tooltipLines).toContain("Total ₱400.00");
    expect(chart.series[0]!.legendLabel).toContain("₱350.00 total");
    expect(chart.series.map((s) => s.tone)).toEqual(["segment0", "segment1"]);
  });

  it("treats negative and missing segment values as zero, never negative bars", () => {
    const chart = buildStackedBarChartModel(
      [{ key: "a", label: "A" }],
      [{ key: "m1", label: "Jan", fullLabel: "January", values: [-20], displayValues: ["₱0.00"] }],
    );
    expect(chart.groups[0]!.segments[0]!.sizePct).toBe(0);
    expect(chart.groups[0]!.segments[0]!.value).toBe(0);
  });
});

describe("period control rendering (H4)", () => {
  it("renders a server-side link control: segmented wrapper, four periods, instant active state", () => {
    const model = computeSalesPerformance(
      { categories: [], hasAnyQuotes: false, orders: [], invoices: [], collections: [], openQuotes: [] },
      { periodKey: "quarter", today: TODAY },
    );
    const data: SalesPerformancePageData = {
      model,
      asOfLabel: "16 Dec 2026, 5:45 PM PHT",
      periodKey: "quarter",
      selectedCategory: model.selectedCategory,
      canSeeCosts: true,
      graceDays: 0,
    };
    const html = renderToStaticMarkup(createElement(SalesPerformanceView, { data }));
    expect(html).toContain("sp-period-control");
    for (const label of ["This month", "Last month", "This quarter", "Year to date"]) {
      expect(html).toContain(label);
    }
    // Active period is marked on the server render itself — no client state,
    // no sliding indicator element anywhere in the markup.
    expect(html).toMatch(/sp-chip is-active[^>]*aria-current="true"[^>]*>This quarter/);
    expect(html).not.toContain("indicator");
    // Links stay link-driven with the period in the URL.
    expect(html).toContain('href="/sales-performance?period=last_month"');
    expect(html).toContain('href="/sales-performance?period=ytd"');
  });

  it("bar colours carry the C1 spec greys, not the as-built Release 32 greys", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync("src/app/globals.css", "utf8");
    expect(css).toContain("--sp-bar: #525252;");
    expect(css).toContain("--sp-bar-prior: #a3a3a3;");
    expect(css).not.toContain("--sp-bar: #404040;");
    expect(css).not.toContain("--sp-bar-prior: #8c8c8c;");
    // Segmented >=769px, wrapping chip rail below, both in the stylesheet.
    expect(css).toContain(".sp-period-control {");
    expect(css).toMatch(/@media \(max-width: 768px\)[\s\S]*?\.sp-period-control \{ display: flex; flex-wrap: wrap;/);
  });
});
