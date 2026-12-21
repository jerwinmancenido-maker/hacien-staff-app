// Sales Performance chart models (Slice 1, H2/H5).
//
// The shared bar-chart component (src/components/charts/BarChart.tsx) is a
// client component, but every number it paints is computed HERE, server-side,
// from the same compute model that feeds the drill tables and the per-chart
// sp-table-twin tables. The model that crosses the server/client boundary is
// data-only and serialisable: plain strings, numbers, booleans and arrays.
// No functions, class instances or server-only values are ever put in it
// (plan rev 3, Slice 1 client-boundary contract (a) and (d)).

import { peso, type CategoryRow, type MonthRow } from "./compute";

// ---------------------------------------------------------------------------
// Scale math (server-side)
// ---------------------------------------------------------------------------

export type AxisScale = { max: number; ticks: number[] };

/** "Nice" axis: round the top up to 1 / 2 / 2.5 / 5 / 10 × 10^n, five ticks. */
export function niceAxisScale(maxVal: number): AxisScale {
  if (!Number.isFinite(maxVal) || maxVal <= 0) return { max: 100, ticks: [100, 75, 50, 25, 0] };
  const exp = Math.pow(10, Math.floor(Math.log10(maxVal)));
  const frac = maxVal / exp;
  const nice = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 2.5 ? 2.5 : frac <= 5 ? 5 : 10;
  const top = nice * exp;
  return { max: top, ticks: [top, top * 0.75, top * 0.5, top * 0.25, 0] };
}

export function axisTickLabel(tick: number): string {
  if (tick === 0) return "₱0";
  if (tick >= 1_000_000) return `₱${(tick / 1_000_000).toFixed(1)}M`;
  if (tick >= 1_000) return `₱${Math.round(tick / 1_000)}k`;
  return `₱${Math.round(tick)}`;
}

/** Percentage of the scale max, clamped to 0–100. The one place bar sizes are made. */
export function sizePctOf(value: number, scaleMax: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(scaleMax) || scaleMax <= 0) return 0;
  return Math.min(100, Math.max(0, (value / scaleMax) * 100));
}

export function countLabel(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

// ---------------------------------------------------------------------------
// Serialisable chart model
// ---------------------------------------------------------------------------

export type ChartSeriesTone = "primary" | "prior" | "segment0" | "segment1" | "segment2" | "segment3" | "segment4";

export type ChartSeries = {
  key: string;
  label: string;
  tone: ChartSeriesTone;
  /** Legend words carrying the series total, e.g. "This year · ₱12,000.00 total". */
  legendLabel: string;
};

export type ChartSegment = {
  seriesKey: string;
  value: number;
  /** Pre-formatted value string from the compute model (agrees with the twins). */
  displayValue: string;
  /** Size along the chart's main axis, % of the scale max. */
  sizePct: number;
  /** Cumulative offset along the main axis, % of the scale max (stacked variant). */
  offsetPct: number;
  /** True when the series has no data for this group (e.g. no prior-year data). */
  missing?: boolean;
};

export type ChartGroup = {
  key: string;
  label: string;
  fullLabel: string;
  href?: string;
  ariaLabel: string;
  segments: ChartSegment[];
  sublabel?: string | null;
  /** Trailing value text for horizontal rows, e.g. "₱1,000.00 · 50.0%". */
  valueText?: string;
  /** Tooltip lines, built from the same compute-model strings as the twins. */
  tooltipLines: string[];
};

export type BarChartModel = {
  kind: "grouped" | "stacked" | "horizontal";
  scaleMax: number;
  ticks: { value: number; label: string }[];
  series: ChartSeries[];
  groups: ChartGroup[];
};

function ticksOf(scale: AxisScale): { value: number; label: string }[] {
  return scale.ticks.map((value) => ({ value, label: axisTickLabel(value) }));
}

// ---------------------------------------------------------------------------
// Monthly grouped model (H3 sales-performance main chart)
// ---------------------------------------------------------------------------

export function buildMonthlyBarChartModel(
  months: MonthRow[],
  hrefForMonth: (month: MonthRow) => string,
): BarChartModel {
  const maxMonthly = Math.max(...months.map((m) => Math.max(Number(m.amount), Number(m.priorAmount ?? 0))), 0);
  const scale = niceAxisScale(maxMonthly);
  const thisTotal = months.reduce((sum, m) => sum + Number(m.amount), 0);
  const priorMonths = months.filter((m) => m.hasPrior);
  const priorTotal = priorMonths.reduce((sum, m) => sum + Number(m.priorAmount ?? 0), 0);

  return {
    kind: "grouped",
    scaleMax: scale.max,
    ticks: ticksOf(scale),
    series: [
      { key: "this", label: "This year (confirmed sales orders)", tone: "primary", legendLabel: `This year · ${peso(String(thisTotal.toFixed(2)))} total` },
      { key: "prior", label: "Last year", tone: "prior", legendLabel: `Last year · ${peso(String(priorTotal.toFixed(2)))} total` },
    ],
    groups: months.map((m) => {
      const thisSeg: ChartSegment = {
        seriesKey: "this",
        value: Number(m.amount),
        displayValue: peso(m.amount),
        sizePct: sizePctOf(Number(m.amount), scale.max),
        offsetPct: 0,
      };
      const priorSeg: ChartSegment = m.hasPrior
        ? {
            seriesKey: "prior",
            value: Number(m.priorAmount ?? 0),
            displayValue: peso(m.priorAmount ?? "0.00"),
            sizePct: sizePctOf(Number(m.priorAmount ?? 0), scale.max),
            offsetPct: 0,
          }
        : {
            seriesKey: "prior",
            value: 0,
            displayValue: "No prior-year data",
            sizePct: 0,
            offsetPct: 0,
            missing: true,
          };
      return {
        key: m.key,
        label: m.label,
        fullLabel: m.fullLabel,
        href: hrefForMonth(m),
        ariaLabel: `${m.fullLabel}: ${peso(m.amount)}, ${countLabel(m.orders, "order")}; last year: ${
          m.hasPrior ? peso(m.priorAmount ?? "0.00") : "No prior-year data"
        }`,
        segments: [thisSeg, priorSeg],
        tooltipLines: [
          m.fullLabel,
          `This year ${peso(m.amount)} · ${countLabel(m.orders, "order")}`,
          m.hasPrior
            ? `Last year ${peso(m.priorAmount ?? "0.00")} · ${countLabel(m.priorOrders ?? 0, "order")}`
            : "Last year: No prior-year data",
        ],
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// Category horizontal model (H3 sales-performance category chart)
// ---------------------------------------------------------------------------

export function buildCategoryBarChartModel(
  rows: CategoryRow[],
  hrefForCategory: (row: CategoryRow) => string,
): BarChartModel {
  const maxCat = Math.max(...rows.map((c) => Number(c.amount)), 0);
  const scale = niceAxisScale(maxCat);
  return {
    kind: "horizontal",
    scaleMax: scale.max,
    ticks: ticksOf(scale),
    series: [
      { key: "category", label: "Confirmed sales", tone: "primary", legendLabel: "Confirmed sales by category" },
    ],
    groups: rows.map((c) => ({
      key: c.key,
      label: c.label,
      fullLabel: c.label,
      href: hrefForCategory(c),
      ariaLabel: `${c.label}: ${peso(c.amount)}, ${c.share} of confirmed sales`,
      sublabel: c.sublabel,
      valueText: `${peso(c.amount)} · ${c.share}`,
      segments: [
        {
          seriesKey: "category",
          value: Number(c.amount),
          displayValue: peso(c.amount),
          // Horizontal bars are sized against the largest category (as built),
          // not the nice axis, so the longest bar always fills its track.
          sizePct: maxCat > 0 ? sizePctOf(Number(c.amount), maxCat) : 0,
          offsetPct: 0,
        },
      ],
      tooltipLines: [c.label, `${peso(c.amount)} · ${c.share}`],
    })),
  };
}

// ---------------------------------------------------------------------------
// Stacked model (H5) — generic segment math over a true composition.
//
// A stack is only honest when each group's segments are parts of that
// group's whole. Callers must pass such a composition; this builder does
// the scale/segment math and nothing else.
// ---------------------------------------------------------------------------

export type StackedSeriesInput = { key: string; label: string };
export type StackedGroupInput = {
  key: string;
  label: string;
  fullLabel: string;
  href?: string;
  /** One value per series, same order as `series`. Missing entries count as 0. */
  values: number[];
  /** Pre-formatted display strings, same order as `series`. */
  displayValues: string[];
};

// Known limitation: series beyond the five segment tones cycle back through
// SEGMENT_TONES (tone is reused from series 6 on). Adding more tones is a
// design decision, not done here.
const SEGMENT_TONES: ChartSeriesTone[] = ["segment0", "segment1", "segment2", "segment3", "segment4"];

export function buildStackedBarChartModel(series: StackedSeriesInput[], groups: StackedGroupInput[]): BarChartModel {
  const totals = groups.map((g) => g.values.reduce((sum, v) => sum + (Number.isFinite(v) && v > 0 ? v : 0), 0));
  const scale = niceAxisScale(Math.max(...totals, 0));
  // Series totals use the SAME positive-only, finite-guarded treatment as
  // the group totals above, so the legend always equals the sum of the
  // segments actually stacked: negative, NaN and Infinity inputs contribute
  // 0 and can never reach a legend label (no peso("NaN")).
  const seriesTotals = series.map((_, i) =>
    groups.reduce((sum, g) => {
      const v = g.values[i] ?? 0;
      return sum + (Number.isFinite(v) && v > 0 ? v : 0);
    }, 0),
  );

  return {
    kind: "stacked",
    scaleMax: scale.max,
    ticks: ticksOf(scale),
    series: series.map((s, i) => ({
      key: s.key,
      label: s.label,
      tone: SEGMENT_TONES[i % SEGMENT_TONES.length]!,
      legendLabel: `${s.label} · ${peso(String(seriesTotals[i]!.toFixed(2)))} total`,
    })),
    groups: groups.map((g, gi) => {
      let offset = 0;
      const segments: ChartSegment[] = series.map((s, i) => {
        const raw = g.values[i] ?? 0;
        const value = Number.isFinite(raw) && raw > 0 ? raw : 0;
        const sizePct = sizePctOf(value, scale.max);
        const seg: ChartSegment = {
          seriesKey: s.key,
          value,
          displayValue: g.displayValues[i] ?? peso(String(value.toFixed(2))),
          sizePct,
          offsetPct: offset,
        };
        offset += sizePct;
        return seg;
      });
      return {
        key: g.key,
        label: g.label,
        fullLabel: g.fullLabel,
        href: g.href,
        ariaLabel: `${g.fullLabel}: ${series.map((s, i) => `${s.label} ${segments[i]!.displayValue}`).join("; ")}`,
        segments,
        tooltipLines: [
          g.fullLabel,
          ...series.map((s, i) => `${s.label} ${segments[i]!.displayValue}`),
          `Total ${peso(String(totals[gi]!.toFixed(2)))}`,
        ],
      };
    }),
  };
}

/** Tooltip horizontal position (% of plot width) for group `index`, clamped inside the card. */
export function clampedTooltipPct(index: number, groupCount: number): number {
  if (groupCount <= 0) return 50;
  const centre = ((index + 0.5) / groupCount) * 100;
  return Math.min(86, Math.max(14, centre));
}

/** Nearest group index for a pointer position expressed as a 0–1 fraction. */
export function nearestGroupIndex(fraction: number, groupCount: number): number {
  if (groupCount <= 0) return 0;
  if (!Number.isFinite(fraction)) return 0;
  return Math.min(groupCount - 1, Math.max(0, Math.floor(fraction * groupCount)));
}
