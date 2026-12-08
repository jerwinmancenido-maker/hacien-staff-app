"use client";

// List table: whole row clickable (mouse or Enter), sticky header, sortable columns.
// Cells are rendered on the server and passed in; sorting uses `sort` values.
// Rows with href include a real <a> so open-in-new-tab / middle-click work.
//
// Settings PR 5 (§5 #25): the component carries the catalog's two table
// contracts itself — `stickyHeader` (its thead stays pinned inside its
// own scroll wrap; the .dt-sticky-header rule in globals.css) and
// `blankKinds` (a null cell renders the glyph for its kind — "unset"
// vs "notApplicable" — instead of an ambiguous empty cell). Both are
// opt-in: a caller that passes neither gets exactly the old rendering.

import { useMemo, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";

export type Column = { key: string; label: string; numeric?: boolean; sortable?: boolean; className?: string };
export type BlankKind = "unset" | "notApplicable";
export type Row = {
  id: string;
  href?: string;
  inactive?: boolean;
  cells: Record<string, ReactNode>;
  sort?: Record<string, string | number | null>;
  /** Per-cell blank kind for null cells, when the table sets blankKinds. Default "unset". */
  blankKinds?: Partial<Record<string, BlankKind>>;
  /** Extra data-* attributes for the row element (PR 5: the tax
   * calendar's rows carry their obligation key/schedule for CSS). */
  data?: Record<string, string>;
};

const INTERACTIVE = "a, button, input, select, textarea, label, [data-no-row-click]";

function cellClass(c: Column) {
  const parts = [c.className, c.numeric ? "num" : ""].filter(Boolean);
  return parts.length ? parts.join(" ") : undefined;
}

export function DataTable({
  columns,
  rows,
  label,
  wrapClassName,
  stickyHeader,
  blankKinds,
}: {
  columns: Column[];
  rows: Row[];
  label: string;
  wrapClassName?: string;
  /** Pin the header inside the scroll wrap (catalog §5 #25). */
  stickyHeader?: boolean;
  /** Glyphs for blank cells: a null cell renders its kind's glyph. */
  blankKinds?: Record<BlankKind, string>;
}) {
  const router = useRouter();
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [dir, setDir] = useState<1 | -1>(1);

  const sorted = useMemo(() => {
    if (!sortKey) return rows;
    return [...rows].sort((a, b) => {
      const av = a.sort?.[sortKey] ?? "";
      const bv = b.sort?.[sortKey] ?? "";
      if (typeof av === "number" && typeof bv === "number") return (av - bv) * dir;
      return String(av).localeCompare(String(bv), "en", { numeric: true, sensitivity: "base" }) * dir;
    });
  }, [rows, sortKey, dir]);

  function toggleSort(key: string) {
    if (sortKey === key) setDir(dir === 1 ? -1 : 1);
    else {
      setSortKey(key);
      setDir(1);
    }
  }

  function open(row: Row, e: MouseEvent | KeyboardEvent) {
    if (!row.href) return;
    if ((e.target as HTMLElement).closest(INTERACTIVE)) return;
    if ("button" in e && e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    router.push(row.href);
  }

  return (
    <div className={`table-wrap${stickyHeader ? " dt-sticky-header" : ""}${wrapClassName ? ` ${wrapClassName}` : ""}`}>
      <table className="list" aria-label={label}>
        <thead>
          <tr>
            {columns.map((c) => {
              const active = sortKey === c.key;
              return (
                <th
                  key={c.key}
                  className={cellClass(c)}
                  aria-sort={active ? (dir === 1 ? "ascending" : "descending") : undefined}
                >
                  {c.sortable === false ? (
                    c.label
                  ) : (
                    <button type="button" onClick={() => toggleSort(c.key)}>
                      {c.label}
                      <span className="sort" aria-hidden>
                        {active ? (dir === 1 ? "↑" : "↓") : ""}
                      </span>
                    </button>
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row) => (
            <tr
              key={row.id}
              {...Object.fromEntries(Object.entries(row.data ?? {}).map(([k, v]) => [`data-${k}`, v]))}
              className={`${row.href ? "clickable row-has-link" : ""}${row.inactive ? " inactive" : ""}`}
              tabIndex={row.href ? 0 : undefined}
              onClick={(e) => open(row, e)}
              onKeyDown={(e) => {
                if (e.key === "Enter") open(row, e);
              }}
            >
              {columns.map((c, i) => {
                const cell = row.cells[c.key];
                const blankKind: BlankKind | null =
                  cell == null && blankKinds ? (row.blankKinds?.[c.key] ?? "unset") : null;
                return (
                  <td key={c.key} className={cellClass(c)} data-col={c.key} data-label={c.label || undefined}>
                    {i === 0 && row.href ? <a href={row.href} className="row-stretched-link" tabIndex={-1} aria-hidden /> : null}
                    {blankKind ? <span className="dt-blank">{blankKinds![blankKind]}</span> : cell}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
