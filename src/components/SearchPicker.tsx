"use client";

// SearchPicker — a record picker in the product picker's style (owner call
// 2026-11-09): type to filter in the field itself, matches drop down in a
// panel under it, and the create action is a "+ Add …" row PINNED at the
// bottom of the panel (below the scrolling list), never a button beside the
// field. A pinned row cannot scroll out of sight the way an option inside a
// native <select> popup did (the 2026-11-08 sweep's failure), because the
// list scrolls inside the panel and the add row sits outside that scroll
// area. Replaces native selects for Customer / Contact / Address / Supplier
// in the quote and PO editors.

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { pickerKeyIntent } from "@/lib/picker-keys";

export type SearchPickerOption = { id: string; label: string; meta?: string };

type Props = {
  id?: string;
  ariaLabel: string;
  /** Selected option id; "" means nothing picked. */
  value: string;
  options: SearchPickerOption[];
  /** Hint shown in the field when nothing is picked. */
  placeholder: string;
  /** Row at the top of the panel that picks "" (e.g. "None", "—"). */
  emptyOptionLabel?: string;
  disabled?: boolean;
  onPick: (id: string) => void;
  /**
   * Grow the panel past the field's own width (finding 1408): set on
   * pickers anchored to a narrow field — the document line supplier cell
   * is 88px — so the results stay readable. The panel keeps its anchor;
   * the .quote-picker-wide rule gives it the min-width the app's other
   * narrow-trigger menus (account menu, row menus) already use. Every
   * other picker's panel is unchanged.
   */
  widePanel?: boolean;
  /** Pinned create row label without the "+ " prefix (e.g. "Add customer"). */
  addLabel?: string;
  onAdd?: () => void;
};

type Row = { id: string; label: string; meta?: string; isEmpty?: boolean };

/**
 * Panel rows for a query: the empty ("None") row first when it matches,
 * then the options whose label OR meta matches (meta carries the amount
 * and date on record pickers, so a record can be found by name, number,
 * amount or date). Exported for tests — this is the exact
 * list Enter picks from.
 */
export function pickerRows(options: SearchPickerOption[], emptyOptionLabel: string | undefined, queryText: string): Row[] {
  const t = queryText.trim().toLowerCase();
  const filtered = t ? options.filter((o) => `${o.label} ${o.meta ?? ""}`.toLowerCase().includes(t)) : options;
  return [
    ...(emptyOptionLabel && (!t || emptyOptionLabel.toLowerCase().includes(t)) ? [{ id: "", label: emptyOptionLabel, isEmpty: true }] : []),
    ...filtered,
  ];
}

/**
 * Where the highlight starts: on the currently picked row, so pressing
 * Enter without navigating KEEPS the current pick instead of landing on
 * the empty row (CTO fix 2026-11-09). Falls back to the first row.
 */
export function pickerActiveIndex(rows: Row[], value: string): number {
  const ix = rows.findIndex((r) => r.id === value);
  return ix >= 0 ? ix : 0;
}

export function SearchPicker({ id, ariaLabel, value, options, placeholder, emptyOptionLabel, disabled, onPick, addLabel, onAdd, widePanel }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  // Finding 1648 (fix round) — the defined focus-return target for a
  // drawer opened from the "+ Add …" row is THIS picker's input: the
  // add-row handler focuses the input (below) before calling onAdd, so
  // the drawer's layout-effect capture reads the input, and the drawer's
  // close restore lands back on the input. The input's onFocus normally
  // opens the panel, which must NOT happen for either of those two
  // programmatic focuses (the panel would re-open behind/after the
  // drawer), so each is preceded by a one-shot suppression: the flag is
  // armed before the capture focus, and re-armed after onAdd for the
  // drawer's restore focus. Decision: restore lands on the input with
  // the panel CLOSED — re-opening on restore was rejected, because the
  // user has just finished (or cancelled) the Add drawer and an
  // unsolicited dropdown is a surprise; the user can click or type to
  // open it again (typing opens it via onChange regardless).
  const suppressFocusOpenRef = useRef(false);


  const selected = options.find((o) => o.id === value) ?? null;
  const rows = pickerRows(options, emptyOptionLabel, query);

  // Keep the highlighted row visible: arrow keys can move the highlight
  // past the scrolled list's edge, and Enter must never confirm a row the
  // user cannot see (Bugbot, PR #175).
  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector(`[data-picker-ix="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, open, rows.length]);

  function openPanel() {
    if (disabled) return;
    setQuery("");
    setActive(pickerActiveIndex(pickerRows(options, emptyOptionLabel, ""), value));
    setOpen(true);
  }

  function closePanel() {
    setOpen(false);
    setQuery("");
  }

  function pick(row: Row) {
    // Re-picking the row already picked changes nothing — do not fire
    // onPick (the quote editor's customer handler resets contact,
    // delivery and terms on every pick; CTO fix 2026-11-09).
    if (row.id !== value) onPick(row.id);
    closePanel();
    inputRef.current?.blur();
  }

  function onKeyDown(ev: KeyboardEvent<HTMLInputElement>) {
    if (!open) {
      if (ev.key === "ArrowDown" || ev.key === "Enter") {
        ev.preventDefault();
        openPanel();
      }
      return;
    }
    if (ev.key === "Escape") {
      ev.preventDefault();
      closePanel();
      return;
    }
    if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp" && ev.key !== "Enter") return;
    // The navigation/commit math is the shared picker logic (finding
    // 1119) -- the same function the quote editor catalog pickers run.
    ev.preventDefault();
    const intent = pickerKeyIntent(ev.key, rows.length, active);
    if (intent?.kind === "highlight") {
      setActive(intent.index);
    } else if (intent?.kind === "commit") {
      const row = rows[intent.index];
      if (row) pick(row);
    }
  }

  return (
    <div
      className="search-picker-wrap"
      onBlur={(ev) => {
        if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) closePanel();
      }}
    >
      <input
        ref={inputRef}
        id={id}
        type="text"
        className="input"
        aria-label={ariaLabel}
        autoComplete="off"
        disabled={disabled}
        placeholder={placeholder}
        value={open ? query : (selected?.label ?? "")}
        onFocus={() => {
          if (suppressFocusOpenRef.current) {
            suppressFocusOpenRef.current = false;
            return;
          }
          openPanel();
        }}
        onChange={(ev) => {
          const next = ev.target.value;
          setQuery(next);
          setActive(pickerActiveIndex(pickerRows(options, emptyOptionLabel, next), value));
          setOpen(true);
        }}
        onKeyDown={onKeyDown}
      />
      <span className="search-picker-caret" aria-hidden>
        ▾
      </span>
      {open && !disabled ? (
        <div className={`quote-picker${widePanel ? " quote-picker-wide" : ""}`} role="listbox" aria-label={ariaLabel}>
          {rows.length === 0 ? (
            <div className="small muted">No match for “{query.trim()}”.</div>
          ) : (
            <ul ref={listRef} className="plain-list search-picker-list">
              {rows.map((row, ix) => (
                <li key={row.isEmpty ? "__empty__" : row.id}>
                  <button
                    type="button"
                    data-picker-ix={ix}
                    className={`quote-picker-opt${ix === active ? " is-active" : ""}`}
                    role="option"
                    aria-selected={ix === active}
                    onMouseEnter={() => setActive(ix)}
                    onClick={() => pick(row)}
                  >
                    <span className={`quote-picker-name${row.isEmpty ? " search-picker-empty" : ""}`}>{row.label}</span>
                    {row.meta ? <span className="quote-picker-meta">{row.meta}</span> : null}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {onAdd && addLabel ? (
            <button
              type="button"
              className="quote-picker-add"
              onClick={() => {
                closePanel();
                // Focus the persistent input before onAdd opens the
                // drawer in the same commit (the add row itself is
                // removed in that commit — see the ref comment above).
                suppressFocusOpenRef.current = true;
                inputRef.current?.focus({ preventScroll: true });
                onAdd();
                // Re-arm: the drawer's close restore focuses the input
                // again, and that focus must not re-open the panel.
                suppressFocusOpenRef.current = true;
              }}
            >
              + {addLabel}
            </button>
          ) : null}
          <button type="button" className="btn-link small" onClick={closePanel}>
            Close
          </button>
        </div>
      ) : null}
    </div>
  );
}
