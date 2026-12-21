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
//
// Pointer capture is LAZY (fix round 2): the container does NOT capture on
// pointerdown. Capturing on pointerdown retargets the following mouse
// pointerup/click to the container, so a plain desktop mouse click on a
// drill <Link> selected but never navigated. Capture is taken only once
// the pointer has moved past DRAG_THRESHOLD_PX from the down point — i.e.
// only for a genuine drag — so: a plain mouse click and a touch tap on a
// drill link navigate normally; selection still happens on pointerdown;
// a drag scrubs with capture and its release click is suppressed in the
// capture-phase click handler, so a drag release over a link never
// navigates (the pre-slice behaviour).
//
// The drill links also carry draggable={false}: an <a href> is natively
// draggable, and a mouse press-and-move on one otherwise starts an HTML5
// drag session after the first move — every later pointermove is then
// delivered as a drag event instead, and the scrub freezes at the first
// group (live-proven in fix round 2 with an event trace).
// Keyboard: focus a group to select it; arrow keys on the plot move the
// selection and focus. The sp-table-twin tables remain the surface's table
// equivalent — this component never duplicates them.
//
// Contract (b): period navigation is a SOFT RSC re-render — the chart
// never remounts and focus stays on the activated period chip (proven live
// in the Slice 1 fix round, §7 delta verification). There is deliberately
// NO focus-restore machinery here: an earlier web-storage stash/restore
// never fired under soft navigation and could misfire (middle-click false
// stash, stale key stealing focus on a later visit), so it was removed.
// Contract (c): if this component never hydrates, the figures
// still exist in the server-rendered twins and KPI cards.

import { useRef, useState } from "react";
import Link from "next/link";
import {
  clampedTooltipPct,
  nearestGroupIndex,
  type BarChartModel,
  type ChartGroup,
} from "@/lib/sales-performance/chart-model";

function toneClass(tone: string): string {
  return `bc-tone-${tone}`;
}

// Width-aware tooltip alignment: near the card edges the tooltip is pinned
// to that edge (no centring transform) instead of being centred on its
// anchor and overflowing; in the middle it centres on the anchor. Combined
// with the .bc-tip max-width in globals.css, the tip stays inside the card
// at every width, however long its label is.
function tipAlign(pct: number): "start" | "mid" | "end" {
  if (pct <= 28) return "start";
  if (pct >= 72) return "end";
  return "mid";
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
  // Lazy-capture drag state (fix round 2): where the current press started,
  // whether it has become a genuine drag (moved past the threshold), and
  // whether the click that follows a drag release must be swallowed.
  const downPointRef = useRef<{ x: number; y: number } | null>(null);
  const draggedRef = useRef(false);
  const suppressClickRef = useRef(false);

  const DRAG_THRESHOLD_PX = 6;

  // Press start, shared by both chart containers: select on pointerdown
  // (tap/click selection), but take NO pointer capture yet.
  const beginScrub = (clientX: number, clientY: number, scrub: () => void) => {
    scrubbingRef.current = true;
    draggedRef.current = false;
    suppressClickRef.current = false;
    downPointRef.current = { x: clientX, y: clientY };
    scrub();
  };

  // Pointer move during a press: once the pointer has moved past the drag
  // threshold this press is a drag — only NOW take pointer capture (so the
  // scrub follows the pointer exactly, rule 14, even outside the plot) and
  // mark the press as dragged so its release click is suppressed.
  const moveScrub = (e: React.PointerEvent, scrub: () => void) => {
    if (!scrubbingRef.current) return;
    const start = downPointRef.current;
    if (start && !draggedRef.current) {
      const dist = Math.hypot(e.clientX - start.x, e.clientY - start.y);
      if (dist > DRAG_THRESHOLD_PX) {
        draggedRef.current = true;
        (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      }
    }
    scrub();
  };

  const endScrub = () => {
    if (draggedRef.current) suppressClickRef.current = true;
    scrubbingRef.current = false;
    draggedRef.current = false;
    downPointRef.current = null;
  };

  // Capture-phase click guard on both containers: the click that follows
  // a drag release is swallowed before it can reach a drill link. Plain
  // clicks and taps never set the flag, so they navigate untouched.
  const onClickCapture = (e: React.SyntheticEvent) => {
    if (!suppressClickRef.current) return;
    suppressClickRef.current = false;
    e.preventDefault();
    e.stopPropagation();
  };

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
        data-chart-id={chartId}
        className={`bc-hrows ${className}`}
        role="group"
        aria-label={ariaLabel}
        tabIndex={0}
        onKeyDown={onPlotKeyDown}
        onClickCapture={onClickCapture}
        onPointerDown={(e) => {
          beginScrub(e.clientX, e.clientY, () => scrubToY(e.clientY));
        }}
        onPointerMove={(e) => {
          moveScrub(e, () => scrubToY(e.clientY));
        }}
        onPointerUp={endScrub}
        onPointerCancel={endScrub}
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
            // The tooltip is rendered INSIDE the selected row and anchored
            // to it (position: absolute against the row), never detached to
            // the top of the card.
            const tipPct = Math.min(86, Math.max(14, seg.sizePct));
            const tipNode =
              selected === i ? (
                <span
                  className={`bc-tip bc-tip-h is-${tipAlign(tipPct)}`}
                  role="status"
                  style={tipAlign(tipPct) === "start" ? { left: 0 } : tipAlign(tipPct) === "end" ? { right: 0 } : { left: `${tipPct}%` }}
                >
                  {g.tooltipLines.map((line, li) => (
                    <span key={li} className={li === 0 ? "bc-tip-title" : undefined}>
                      {line}
                    </span>
                  ))}
                </span>
              ) : null;
            const rowWithTip = (
              <>
                {row}
                {tipNode}
              </>
            );
            return g.href ? (
              <Link
                key={g.key}
                className={cls}
                href={g.href}
                draggable={false}
                aria-label={g.ariaLabel}
                ref={(el) => {
                  groupRefs.current[i] = el;
                }}
                onFocus={() => setSelected(i)}
              >
                {rowWithTip}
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
                {rowWithTip}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  const stacked = model.kind === "stacked";
  return (
    <div ref={rootRef} data-chart-id={chartId} className={`bc-chart ${className}`}>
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
        onClickCapture={onClickCapture}
        onPointerDown={(e) => {
          beginScrub(e.clientX, e.clientY, () => scrubTo(e.clientX));
        }}
        onPointerMove={(e) => {
          moveScrub(e, () => scrubTo(e.clientX));
        }}
        onPointerUp={endScrub}
        onPointerCancel={endScrub}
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
                draggable={false}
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
          <div
            className={`bc-tip is-${tipAlign(clampedTooltipPct(selected, model.groups.length))}`}
            role="status"
            style={
              tipAlign(clampedTooltipPct(selected, model.groups.length)) === "start"
                ? { left: 0 }
                : tipAlign(clampedTooltipPct(selected, model.groups.length)) === "end"
                  ? { right: 0 }
                  : { left: `${clampedTooltipPct(selected, model.groups.length)}%` }
            }
          >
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
