"use client";

// Shared neutral bar-chart family (Slice 1, H2/H5).
//
// Data-only serialisable props: the model is built server-side in
// lib/sales-performance/chart-model.ts from the compute model, so tooltip
// values are the compute model's own formatted strings and always agree
// with the drill tables and the sp-table-twin tables (contract (d)).
// Bars are neutral (C1): colour never encodes value; series are told apart
// by tone class + legend labels, never by value-based colouring.
//
// Interaction (H3): pointer scrub selects the nearest group and the tooltip
// is clamped inside the card; dragging follows the pointer exactly with no
// tweening while held (MASTER §15 rule 14) — there are no transitions on
// the bars or the tooltip. Tap-to-select works on touch via pointer events.
// Keyboard: focus a group to select it; arrow keys on the plot move the
// selection and focus. The sp-table-twin tables remain the surface's table
// equivalent — this component never duplicates them.
//
// Contract (b): period navigation is a full server re-render. When a
// navigation link is activated while focus is inside this chart, the chart
// id is stashed in sessionStorage and focus is restored to the plot on the
// next mount. Contract (c): if this component never hydrates, the figures
// still exist in the server-rendered twins and KPI cards.

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  clampedTooltipPct,
  nearestGroupIndex,
  type BarChartModel,
  type ChartGroup,
} from "@/lib/sales-performance/chart-model";

const RESTORE_KEY = "sp-chart-restore";

function toneClass(tone: string): string {
  return `bc-tone-${tone}`;
}

function seriesTone(model: BarChartModel, seriesKey: string): string {
  return model.series.find((s) => s.key === seriesKey)?.tone ?? "primary";
}

export function BarChart({
  model,
  chartId,
  ariaLabel,
  className = "",
}: {
  model: BarChartModel;
  chartId: string;
  ariaLabel: string;
  className?: string;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const plotRef = useRef<HTMLDivElement>(null);
  const groupsRef = useRef<HTMLDivElement>(null);
  const groupRefs = useRef<(HTMLElement | null)[]>([]);
  const scrubbingRef = useRef(false);

  // Contract (b): restore focus after a full server re-render navigation,
  // and remember to do so when a link outside the chart is activated while
  // focus lives inside this chart.
  useEffect(() => {
    try {
      if (sessionStorage.getItem(RESTORE_KEY) === chartId) {
        sessionStorage.removeItem(RESTORE_KEY);
        plotRef.current?.focus({ preventScroll: true });
      }
    } catch {
      // Storage unavailable: focus restore is best-effort, never fatal.
    }
    const onDocPointerDown = (e: PointerEvent) => {
      const root = rootRef.current;
      if (!root || !root.contains(document.activeElement)) return;
      const target = e.target as HTMLElement | null;
      const anchor = target?.closest?.("a[href]");
      if (anchor && !root.contains(anchor)) {
        try {
          sessionStorage.setItem(RESTORE_KEY, chartId);
        } catch {
          // Best-effort only.
        }
      }
    };
    document.addEventListener("pointerdown", onDocPointerDown, true);
    return () => document.removeEventListener("pointerdown", onDocPointerDown, true);
  }, [chartId]);

  const scrubTo = (clientX: number) => {
    const el = groupsRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    setSelected(nearestGroupIndex((clientX - rect.left) / rect.width, model.groups.length));
  };

  const scrubToY = (clientY: number) => {
    const el = groupsRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0) return;
    setSelected(nearestGroupIndex((clientY - rect.top) / rect.height, model.groups.length));
  };

  const onPlotKeyDown = (e: React.KeyboardEvent) => {
    const count = model.groups.length;
    if (count === 0) return;
    let next: number | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") next = Math.min(count - 1, (selected ?? -1) + 1);
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = Math.max(0, (selected ?? count) - 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = count - 1;
    if (next === null) return;
    e.preventDefault();
    setSelected(next);
    groupRefs.current[next]?.focus({ preventScroll: true });
  };

  const selectedGroup: ChartGroup | null = selected !== null ? (model.groups[selected] ?? null) : null;

  if (model.kind === "horizontal") {
    return (
      <div
        ref={rootRef}
        className={`bc-hrows ${className}`}
        role="group"
        aria-label={ariaLabel}
        tabIndex={0}
        onKeyDown={onPlotKeyDown}
        onPointerDown={(e) => {
          scrubbingRef.current = true;
          (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
          scrubToY(e.clientY);
        }}
        onPointerMove={(e) => {
          if (scrubbingRef.current) scrubToY(e.clientY);
        }}
        onPointerUp={() => {
          scrubbingRef.current = false;
        }}
        onPointerCancel={() => {
          scrubbingRef.current = false;
        }}
      >
        <div ref={groupsRef} className="bc-hrows-inner">
          {model.groups.map((g, i) => {
            const seg = g.segments[0]!;
            const row = (
              <>
                <span className="sp-cat-name">
                  {g.label}
                  {g.sublabel ? <span className="sp-cat-sub">{g.sublabel}</span> : null}
                </span>
                <span className="sp-cat-track">
                  <span className={`sp-cat-fill ${toneClass(seriesTone(model, seg.seriesKey))}`} style={{ width: `${seg.sizePct}%` }} />
                </span>
                <span className="sp-cat-val">{g.valueText ?? seg.displayValue}</span>
              </>
            );
            const cls = `sp-cat-row bc-hrow${selected === i ? " is-selected" : ""}`;
            return g.href ? (
              <Link
                key={g.key}
                className={cls}
                href={g.href}
                aria-label={g.ariaLabel}
                ref={(el) => {
                  groupRefs.current[i] = el;
                }}
                onFocus={() => setSelected(i)}
              >
                {row}
              </Link>
            ) : (
              <div
                key={g.key}
                className={cls}
                aria-label={g.ariaLabel}
                tabIndex={0}
                ref={(el) => {
                  groupRefs.current[i] = el;
                }}
                onFocus={() => setSelected(i)}
              >
                {row}
              </div>
            );
          })}
        </div>
        {selectedGroup ? (
          <div
            className="bc-tip bc-tip-h"
            role="status"
            style={{ left: `${Math.min(86, Math.max(14, selectedGroup.segments[0]!.sizePct))}%` }}
          >
            {selectedGroup.tooltipLines.map((line, li) => (
              <span key={li} className={li === 0 ? "bc-tip-title" : undefined}>
                {line}
              </span>
            ))}
          </div>
        ) : null}
      </div>
    );
  }

  const stacked = model.kind === "stacked";
  return (
    <div ref={rootRef} className={`bc-chart ${className}`}>
      <div className="sp-yaxis" aria-hidden="true">
        {model.ticks.map((t) => (
          <span key={t.value}>{t.label}</span>
        ))}
      </div>
      <div
        ref={plotRef}
        className="sp-plot bc-plot"
        role="group"
        aria-label={ariaLabel}
        tabIndex={0}
        onKeyDown={onPlotKeyDown}
        onPointerDown={(e) => {
          scrubbingRef.current = true;
          (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
          scrubTo(e.clientX);
        }}
        onPointerMove={(e) => {
          if (scrubbingRef.current) scrubTo(e.clientX);
        }}
        onPointerUp={() => {
          scrubbingRef.current = false;
        }}
        onPointerCancel={() => {
          scrubbingRef.current = false;
        }}
      >
        <div className="sp-gridlines" aria-hidden="true">
          {model.ticks.map((t) => (
            <i key={t.value} />
          ))}
        </div>
        <div ref={groupsRef} className="sp-bar-groups bc-groups">
          {model.groups.map((g, i) => {
            const inner = (
              <>
                <span className={`sp-bars bc-bars${stacked ? " is-stacked" : ""}`}>
                  {stacked
                    ? g.segments.map((seg) => (
                        <span
                          key={seg.seriesKey}
                          className={`bc-seg ${toneClass(seriesTone(model, seg.seriesKey))}`}
                          style={{ height: `${seg.sizePct}%`, bottom: `${seg.offsetPct}%` }}
                        />
                      ))
                    : g.segments.map((seg) =>
                        seg.missing ? (
                          <span key={seg.seriesKey} className="sp-bar-missing" />
                        ) : (
                          <span
                            key={seg.seriesKey}
                            className={`sp-bar ${toneClass(seriesTone(model, seg.seriesKey))}`}
                            style={{ height: `${seg.sizePct}%` }}
                          />
                        ),
                      )}
                </span>
                <span className="sp-month-label">{g.label}</span>
                {!stacked && g.segments.some((s) => s.missing) ? <span className="sp-no-prior">No prior-year data</span> : null}
              </>
            );
            const cls = `sp-month-group bc-group${selected === i ? " is-selected" : ""}`;
            return g.href ? (
              <Link
                key={g.key}
                className={cls}
                href={g.href}
                aria-label={g.ariaLabel}
                ref={(el) => {
                  groupRefs.current[i] = el;
                }}
                onFocus={() => setSelected(i)}
              >
                {inner}
              </Link>
            ) : (
              <div
                key={g.key}
                className={cls}
                aria-label={g.ariaLabel}
                tabIndex={0}
                ref={(el) => {
                  groupRefs.current[i] = el;
                }}
                onFocus={() => setSelected(i)}
              >
                {inner}
              </div>
            );
          })}
        </div>
        {selectedGroup && selected !== null ? (
          <div className="bc-tip" role="status" style={{ left: `${clampedTooltipPct(selected, model.groups.length)}%` }}>
            {selectedGroup.tooltipLines.map((line, li) => (
              <span key={li} className={li === 0 ? "bc-tip-title" : undefined}>
                {line}
              </span>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
