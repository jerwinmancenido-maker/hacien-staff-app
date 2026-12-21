"use client";

import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { formatPeso } from "@/lib/format";
import { BRAND_BLUE } from "@/lib/brand";
import { formatSalesAxisPeso, type HomeSalesMonth } from "@/lib/home/sales";

/** Left gutter for axis labels on screen (px); tight when axis is hidden. */
const PAD_L_PX = 52;
const PAD_L_EMPTY_PX = 10;
const PAD_T_PX = 8;
const PAD_R_PX = 18;
const PAD_B_PX = 0;
/** Fixed viewBox height; width expands so the chart fills the row (~114px CSS). */
const VB_H = 114;
/** Short empty-state plot; flat line near the top so little blank sits above it. */
const VB_H_EMPTY = 28;

function buildSmoothPath(points: { x: number; y: number }[]): string {
  if (points.length === 0) return "";
  if (points.length === 1) {
    const p = points[0]!;
    return `M${p.x},${p.y}`;
  }
  let d = `M${points[0]!.x},${points[0]!.y}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i]!;
    const p1 = points[i + 1]!;
    const mx = (p0.x + p1.x) / 2;
    d += ` C${mx},${p0.y} ${mx},${p1.y} ${p1.x},${p1.y}`;
  }
  return d;
}

/** Smooth path for a single segment between two points (matches {@link buildSmoothPath}). */
function buildSmoothSegment(p0: { x: number; y: number }, p1: { x: number; y: number }): string {
  const mx = (p0.x + p1.x) / 2;
  return `M${p0.x},${p0.y} C${mx},${p0.y} ${mx},${p1.y} ${p1.x},${p1.y}`;
}

type SeriesPoint = {
  x: number;
  y: number;
  value: number;
  month: HomeSalesMonth;
  i: number;
};

function seriesPaths(
  points: SeriesPoint[],
  empty: boolean,
): { solidPath: string; dashedPath: string; current: SeriesPoint | null; currentIsPartial: boolean } {
  const current = points.find((p) => p.month.isCurrent || p.month.isPartial) ?? points[points.length - 1] ?? null;
  const currentIsPartial = Boolean(current?.month.isPartial ?? current?.month.isCurrent);
  const solidPoints =
    !empty && currentIsPartial && points.length >= 2 ? points.slice(0, -1) : points;
  const solidPath = buildSmoothPath(solidPoints.map((p) => ({ x: p.x, y: p.y })));
  const dashedPath =
    !empty && currentIsPartial && points.length >= 2
      ? buildSmoothSegment(points[points.length - 2]!, points[points.length - 1]!)
      : "";
  return { solidPath, dashedPath, current, currentIsPartial };
}

/**
 * Plain SVG dual-line chart for Home Sales: confirmed SO value (blue) and
 * non-void billings (ink). Current (partial) month: hollow dot, dashed last
 * segment. Empty: flat baseline, no ₱ axis.
 */
export function SalesChart({
  months,
  axisTicks,
  empty = false,
}: {
  months: HomeSalesMonth[];
  axisTicks: number[];
  empty?: boolean;
  /** @deprecated alternate month labels are CSS; kept for call-site compat. */
  narrow?: boolean;
}) {
  const tipId = useId();
  const gradId = useId().replace(/:/g, "");
  const svgRef = useRef<SVGSVGElement>(null);
  const [vbW, setVbW] = useState(760);
  const [scale, setScale] = useState(1);

  const showAxis = !empty && axisTicks.length > 0;
  const chartMax = showAxis ? Math.max(0, ...axisTicks) : 1;
  const safeMax = chartMax > 0 ? chartMax : 1;
  const vbH = empty ? VB_H_EMPTY : VB_H;
  const padTPx = empty ? 6 : PAD_T_PX;

  const padL = (showAxis ? PAD_L_PX : PAD_L_EMPTY_PX) / scale;
  const padR = (empty ? 10 : PAD_R_PX) / scale;
  const padT = padTPx / scale;
  const padB = PAD_B_PX / scale;
  const innerW = Math.max(1, vbW - padL - padR);
  const innerH = Math.max(1, vbH - padT - padB);
  const n = Math.max(1, months.length);
  const slot = innerW / Math.max(1, n - 1 || 1);
  /** Empty: flat line just under the top padding (not at the SVG bottom). */
  const emptyLineY = padT + 2 / scale;

  useLayoutEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const sync = () => {
      const w = svg.clientWidth;
      const h = svg.clientHeight;
      if (w <= 0 || h <= 0) return;
      setVbW(vbH * (w / h));
      setScale(h / vbH);
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(svg);
    return () => ro.disconnect();
  }, [vbH]);

  const salesPoints = useMemo(() => {
    return months.map((m, i) => {
      const value = Number(m.amount);
      const x = n === 1 ? padL + innerW / 2 : padL + slot * i;
      const y = empty
        ? emptyLineY
        : padT + innerH * (1 - Math.max(0, value) / safeMax);
      return { x, y, value, month: m, i };
    });
  }, [months, n, padL, padT, innerW, innerH, slot, empty, safeMax, emptyLineY]);

  const billedPoints = useMemo(() => {
    return months.map((m, i) => {
      const value = Number(m.billedAmount ?? 0);
      const x = n === 1 ? padL + innerW / 2 : padL + slot * i;
      const y = empty
        ? emptyLineY
        : padT + innerH * (1 - Math.max(0, value) / safeMax);
      return { x, y, value, month: m, i };
    });
  }, [months, n, padL, padT, innerW, innerH, slot, empty, safeMax, emptyLineY]);

  const salesSeries = seriesPaths(salesPoints, empty);
  const billedSeries = seriesPaths(billedPoints, empty);
  // H3 (Slice 1): pointer scrub / keyboard selection. Default selection is
  // the current month, exactly as shipped; scrubbing moves the highlight
  // and the tooltip to the nearest point. The tooltip is clamped inside
  // the card and follows the pointer with no tweening (MASTER §15 r.14).
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const current =
    selectedIdx !== null && salesPoints[selectedIdx] ? salesPoints[selectedIdx]! : salesSeries.current;
  const currentIsPartial = Boolean(current?.month.isPartial ?? current?.month.isCurrent);
  const currentBilled =
    selectedIdx !== null && billedPoints[selectedIdx] ? billedPoints[selectedIdx]! : billedSeries.current;
  const chwRef = useRef<HTMLDivElement>(null);
  const scrubToClientX = (clientX: number) => {
    const el = chwRef.current;
    if (!el || months.length === 0) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const frac = (clientX - rect.left) / rect.width;
    const idx = Math.round(frac * (months.length - 1));
    setSelectedIdx(Math.min(months.length - 1, Math.max(0, idx)));
  };
  const onChwKeyDown = (e: React.KeyboardEvent) => {
    if (months.length === 0) return;
    const base = selectedIdx ?? current?.i ?? months.length - 1;
    let next: number | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") next = Math.min(months.length - 1, base + 1);
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = Math.max(0, base - 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = months.length - 1;
    if (next === null) return;
    e.preventDefault();
    setSelectedIdx(next);
  };
  const tipLeftPct = current ? Math.min(78, Math.max(22, (current.x / Math.max(1, vbW)) * 100)) : 78;

  const areaPath =
    salesPoints.length > 0
      ? `${buildSmoothPath(salesPoints.map((p) => ({ x: p.x, y: p.y })))} L${salesPoints[salesPoints.length - 1]!.x},${padT + innerH} L${salesPoints[0]!.x},${padT + innerH} Z`
      : "";

  // Deduplicate while keeping top→bottom order for the left axis.
  const axisLabels = showAxis
    ? Array.from(new Set([safeMax, ...[...axisTicks].reverse(), 0]))
    : [];

  return (
    <div className={`home-sales-chart${empty ? " is-empty" : ""}`}>
      {!empty ? (
        <div className="home-sales-legend" aria-label="Chart legend">
          <span className="home-sales-legend-item">
            <i className="home-sales-legend-swatch is-sales" aria-hidden />
            Sales
          </span>
          <span className="home-sales-legend-item">
            <i className="home-sales-legend-swatch is-billed" aria-hidden />
            Billed
          </span>
        </div>
      ) : null}
      {/* Y-axis lives inside .home-sales-chw so absolute top lines up with the
          SVG plot — not the legend above it (Bugbot: axis/legend overlap). */}
      <div
        className="home-sales-chw"
        ref={chwRef}
        tabIndex={empty ? undefined : 0}
        role={empty ? undefined : "group"}
        aria-label={empty ? undefined : "Sales chart scrubber: use arrow keys or drag to inspect a month"}
        onKeyDown={empty ? undefined : onChwKeyDown}
        onPointerDown={empty ? undefined : (e) => scrubToClientX(e.clientX)}
        onPointerMove={
          empty
            ? undefined
            : (e) => {
                if (e.buttons > 0) scrubToClientX(e.clientX);
              }
        }
      >
        {showAxis ? (
          <div className="home-sales-yl" aria-hidden="true">
            {axisLabels.map((t) => (
              <span key={t}>{formatSalesAxisPeso(t)}</span>
            ))}
          </div>
        ) : null}
        <svg
          ref={svgRef}
          className="home-sales-svg"
          viewBox={`0 0 ${vbW} ${vbH}`}
          preserveAspectRatio="xMidYMid meet"
          role="img"
          aria-label="Sales and billed for the last 12 months"
        >
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor={BRAND_BLUE} stopOpacity="0.28" />
              <stop offset="1" stopColor={BRAND_BLUE} stopOpacity="0" />
            </linearGradient>
          </defs>

          {showAxis
            ? axisLabels.map((t) => {
                const y = padT + innerH * (1 - t / safeMax);
                return (
                  <line
                    key={`g-${t}`}
                    x1={0}
                    x2={vbW}
                    y1={y}
                    y2={y}
                    className="home-sales-grid"
                  />
                );
              })
            : (
              <line
                x1={0}
                x2={vbW}
                y1={emptyLineY}
                y2={emptyLineY}
                className="home-sales-grid"
              />
            )}

          {!empty && areaPath ? <path d={areaPath} fill={`url(#${gradId})`} /> : null}

          {/* Billed (ink) under Sales so the blue sales line stays on top. */}
          {billedSeries.solidPath ? (
            <path
              d={billedSeries.solidPath}
              fill="none"
              className="home-sales-line home-sales-line-billed"
              strokeWidth={2 / scale}
            />
          ) : null}
          {billedSeries.dashedPath ? (
            <path
              d={billedSeries.dashedPath}
              fill="none"
              className="home-sales-line home-sales-line-billed home-sales-line-partial"
              strokeWidth={2 / scale}
            />
          ) : null}

          {salesSeries.solidPath ? (
            <path
              d={salesSeries.solidPath}
              fill="none"
              className="home-sales-line"
              strokeWidth={2.5 / scale}
            />
          ) : null}
          {salesSeries.dashedPath ? (
            <path
              d={salesSeries.dashedPath}
              fill="none"
              className="home-sales-line home-sales-line-partial"
              strokeWidth={2.5 / scale}
            />
          ) : null}

          {!empty
            ? salesPoints.map((p) =>
                p.month.isCurrent || p.month.isPartial ? null : (
                  <circle
                    key={`s-${p.month.key}`}
                    cx={p.x}
                    cy={p.y}
                    r={3 / scale}
                    className="home-sales-dot"
                  />
                ),
              )
            : null}

          {!empty
            ? billedPoints.map((p) =>
                p.month.isCurrent || p.month.isPartial || p.value <= 0 ? null : (
                  <circle
                    key={`b-${p.month.key}`}
                    cx={p.x}
                    cy={p.y}
                    r={2.5 / scale}
                    className="home-sales-dot home-sales-dot-billed"
                  />
                ),
              )
            : null}

          {!empty && current ? (
            <>
              <line
                x1={current.x}
                x2={current.x}
                y1={Math.min(current.y, currentBilled?.y ?? current.y)}
                y2={padT + innerH}
                className="home-sales-current-guide"
              />
              <circle
                cx={current.x}
                cy={current.y}
                r={7 / scale}
                className="home-sales-current-halo"
              />
              <circle
                cx={current.x}
                cy={current.y}
                r={4.5 / scale}
                className={
                  currentIsPartial
                    ? "home-sales-current-dot home-sales-current-dot-partial"
                    : "home-sales-current-dot"
                }
                data-partial={currentIsPartial ? "1" : undefined}
              />
              {currentBilled && currentBilled.value > 0 ? (
                <circle
                  cx={currentBilled.x}
                  cy={currentBilled.y}
                  r={3.5 / scale}
                  className={
                    currentIsPartial
                      ? "home-sales-current-dot-billed home-sales-current-dot-partial"
                      : "home-sales-current-dot-billed"
                  }
                />
              ) : null}
            </>
          ) : null}
        </svg>

        {!empty && current && (current.value > 0 || (currentBilled?.value ?? 0) > 0) ? (
          <div id={tipId} className="home-sales-tip" role="status" style={{ left: `${tipLeftPct}%` }}>
            <span>
              {current.month.shortLabel} {current.month.key.slice(0, 4)}
              {currentIsPartial ? " · so far" : ""}
            </span>
            <b className="num">Sales {formatPeso(current.month.amount)}</b>
            <b className="num">Billed {formatPeso(current.month.billedAmount ?? "0.00")}</b>
          </div>
        ) : null}
      </div>

      <div className="home-sales-ml" aria-hidden="true">
        {months.map((m) => (
          <span key={m.key} className={m.isCurrent || m.isPartial || m.key === current?.month.key ? "on" : undefined}>
            {m.shortLabel}
          </span>
        ))}
      </div>
    </div>
  );
}
