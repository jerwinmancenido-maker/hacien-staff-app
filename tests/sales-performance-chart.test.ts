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
    const model = computeSalesPerformance(dataset, { periodKey: "ytd", today: TODAY });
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

  it("H4 cascade: the mobile chip rail is the rule that actually wins at <=768px", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync("src/app/globals.css", "utf8");
    // The segmented base rule is scoped to desktop only, so it cannot
    // cascade-defeat the mobile block (the pre-fix-round bug: an unmediated
    // later rule at equal specificity silently won at every width).
    expect(css).toMatch(/@media \(min-width: 769px\) \{\s*\.sp-period-control \{ display: inline-flex;/);
    expect(css).not.toMatch(/^\.sp-period-control \{/m);
    // The effective mobile block: wrapping rail AND 44px chips at every
    // width <=768px (not only <=639px).
    const mobile = css.match(/@media \(max-width: 768px\) \{\s*\.sp-chip-rail[\s\S]*?\n\}/);
    expect(mobile).not.toBeNull();
    expect(mobile![0]).toContain(".sp-period-control { display: flex; flex-wrap: wrap;");
    expect(mobile![0]).toContain(".sp-period-control .sp-chip {");
    expect(mobile![0]).toContain("height: 44px");
    // F16 guard: the LAST (max-width: 768px) block in the file is still the
    // tax-calendar one — no 768 block may be added after it.
    const last768 = css.slice(css.lastIndexOf("@media (max-width: 768px)"));
    expect(last768).toContain("tax-cal");
  });

  it("focus-restore machinery is gone: soft RSC navigation retains focus on the chip", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/components/charts/BarChart.tsx", "utf8");
    expect(src).not.toContain("sp-chart-restore");
    expect(src).not.toContain("sessionStorage");
    expect(src).toContain("SOFT RSC re-render");
  });

  it("tooltips are width-aware and the horizontal tip is anchored to its row", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync("src/app/globals.css", "utf8");
    const src = readFileSync("src/components/charts/BarChart.tsx", "utf8");
    expect(css).toContain("max-width: min(260px, calc(100% - 12px))");
    expect(css).toMatch(/\.bc-tip-h \{ top: calc\(100% \+ 2px\); \}/);
    expect(src).toContain("tipAlign");
    // Home tip: the stale <=640px right/max-width constraint is gone.
    expect(css).not.toContain("max-width: 42%");
  });
});

describe("stacked chart model (H5) — legend consistency (fix round)", () => {
  it("series totals use the same positive-only finite guard as group totals", () => {
    const chart = buildStackedBarChartModel(
      [
        { key: "a", label: "A" },
        { key: "b", label: "B" },
      ],
      [
        { key: "m1", label: "Jan", fullLabel: "January", values: [100, -40], displayValues: ["₱100.00", "₱0.00"] },
        { key: "m2", label: "Feb", fullLabel: "February", values: [Number.NaN, 50], displayValues: ["₱0.00", "₱50.00"] },
        { key: "m3", label: "Mar", fullLabel: "March", values: [Number.POSITIVE_INFINITY, 25], displayValues: ["₱0.00", "₱25.00"] },
      ],
    );
    // Legend total for each series = sum over groups of that series' stacked
    // segment values (positive-only, finite-guarded).
    const segSum = (si: number) => chart.groups.reduce((s, g) => s + g.segments[si]!.value, 0);
    expect(chart.series[0]!.legendLabel).toBe(`A · ${peso(String(segSum(0).toFixed(2)))} total`);
    expect(chart.series[1]!.legendLabel).toBe(`B · ${peso(String(segSum(1).toFixed(2)))} total`);
    expect(chart.series[0]!.legendLabel).toContain("₱100.00 total");
    expect(chart.series[1]!.legendLabel).toContain("₱75.00 total");
    for (const s of chart.series) {
      expect(s.legendLabel).not.toContain("NaN");
      expect(s.legendLabel).not.toContain("Infinity");
    }
  });
});

describe("P6 mobile category filter sheet (fix round)", () => {
  it("SSR renders the desktop category menu; the sheet trigger is hydration-gated (fix round 2)", () => {
    const model = computeSalesPerformance(
      { categories: ["Laptops & desktops"], hasAnyQuotes: false, orders: [], invoices: [], collections: [], openQuotes: [] },
      { periodKey: "ytd", today: TODAY },
    );
    const data: SalesPerformancePageData = {
      model,
      asOfLabel: "16 Dec 2026, 5:45 PM PHT",
      periodKey: "ytd",
      selectedCategory: model.selectedCategory,
      canSeeCosts: true,
      graceDays: 0,
    };
    const html = renderToStaticMarkup(createElement(SalesPerformanceView, { data }));
    // Progressive enhancement: server markup carries the working native
    // details menu; the sheet trigger appears only after the client
    // component mounts (so a no-JS page never shows a dead trigger).
    expect(html).toContain("sp-cat-select");
    expect(html).not.toContain("sp-cat-sheet-trigger");
  });

  it("sheet is built on ModalPortal with drag-dismiss and token motion", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/components/sales-performance/SpCategorySheet.tsx", "utf8");
    const css = readFileSync("src/app/globals.css", "utf8");
    expect(src).toContain("ModalPortal");
    expect(src).toContain("DISMISS_THRESHOLD_PX");
    expect(src).toContain('role="status"');
    expect(css).toContain(".sp-sheet {");
    // Portal token guard: the sheet renders at <body>, outside .sp-dashboard,
    // so its backdrop must re-declare the --sp-* tokens it consumes.
    expect(css).toMatch(/\.sp-sheet-backdrop \{ --sp-card: #ffffff; --sp-ink: #0a0a0a;/);
    expect(css).toContain("@keyframes sp-sheet-in");
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{\s*\.sp-sheet \{ animation: none; \}/);
    // Mobile swap lives in the effective <=768px block; desktop keeps details.
    const mobile = css.match(/@media \(max-width: 768px\) \{\s*\.sp-chip-rail[\s\S]*?\n\}/);
    // The desktop hide for the trigger is scoped to >=769px — an unmediated
    // display:none later in the file would cascade-defeat the mobile rule
    // (this exact bug was caught live in the fix round).
    expect(css).toMatch(/@media \(min-width: 769px\) \{\s*\.sp-cat-sheet-trigger \{ display: none; \}/);
    expect(css).not.toMatch(/^\.sp-cat-sheet-trigger \{ display: none; \}/m);
    // Fix round 2: the <=768px hide of the desktop menu is gated on the
    // hydration marker, and the sheet trigger is >=44px at <=768px.
    expect(mobile![0]).toContain("html.sp-sheet-ready .sp-cat-select { display: none; }");
    expect(mobile![0]).toContain(".sp-chip-rail .sp-cat-sheet-trigger { display: inline-flex; height: 44px; }");
  });

  it("sheet exit is implemented: is-exiting state at 80% duration, focus via close() on every path", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/components/sales-performance/SpCategorySheet.tsx", "utf8");
    const css = readFileSync("src/app/globals.css", "utf8");
    expect(src).toContain("is-exiting");
    expect(src).toContain("exitDurationMs");
    // Option clicks route through the same close() as every dismissal.
    expect(src).toMatch(/onClick=\{close\}/);
    expect(src).not.toContain("onClick={() => setOpen(false)}");
    // Hydration marker set by the mounted component.
    expect(src).toContain("sp-sheet-ready");
    // Exit transition at 80% of the entrance token; sheet body scrolls on
    // touch (touch-action lives on the handle only, never the sheet).
    expect(css).toMatch(/\.sp-sheet\.is-exiting \{ animation: none; transition: transform calc\(var\(--motion-base\) \* 0\.8\)/);
    const sheetRule = css.match(/\.sp-sheet \{[^}]*\}/);
    expect(sheetRule).not.toBeNull();
    expect(sheetRule![0]).not.toContain("touch-action");
    expect(css).toContain(".sp-sheet-handle { display: flex; justify-content: center; padding: 6px 0 2px; cursor: grab; touch-action: none; }");
  });

  it("motion token parser honours both ms and s units (live token computes to .18s)", async () => {
    const { motionTokenToMs } = await import("../src/components/sales-performance/SpCategorySheet");
    expect(motionTokenToMs("180ms")).toBe(180);
    expect(motionTokenToMs(".18s")).toBe(180);
    expect(motionTokenToMs("0.18s")).toBe(180);
    expect(motionTokenToMs("250ms")).toBe(250);
    expect(Number.isNaN(motionTokenToMs(""))).toBe(true);
    expect(Number.isNaN(motionTokenToMs("ease-out"))).toBe(true);
  });

  it("BarChart capture is lazy: no capture on pointerdown, drag-release click suppressed", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/components/charts/BarChart.tsx", "utf8");
    expect(src).toContain("DRAG_THRESHOLD_PX");
    expect(src).toContain("onClickCapture");
    expect(src).toContain("suppressClickRef");
    // setPointerCapture may only appear inside the threshold-crossing
    // move handler, never in a pointerdown handler.
    expect(src).not.toMatch(/onPointerDown=[\s\S]{0,200}setPointerCapture/);
    // Drill links are not natively draggable: an <a href> dragstart would
    // convert a scrub drag into an HTML5 drag session and freeze the
    // selection at the first group (live-proven in fix round 2).
    expect(src.split("\n").filter((l) => l.trim() === "draggable={false}").length).toBe(2);
  });
});
