import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CreatePosForm, type PreviewLine } from "@/components/purchasing/CreatePosForm";
import type { FormState } from "@/lib/validation/forms";

// Release 19 (Done Review Step 3) — the unified checkbox look Jerwin
// approved at the Step 2 prototype tap (2026-12-03), plus the Create POs
// bulk confirmation the same tap ruled in. Census scope (step2-census.md):
// Kind A (.check, 25) + Kind B (bare native, 12) get the new paint;
// Kind C (.create-pos, .wh-pick-row) is handed back to its incumbent
// native rendering. The real input stays in the DOM; only paint changes.
// These pins hold the CSS shape and the bulk-confirmation chain; the
// appearance itself is proven by the Step 3 captures.
const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
const formSrc = readFileSync(join(process.cwd(), "src/components/purchasing/CreatePosForm.tsx"), "utf8");

/** The Release 19 section: its header comment through end of file. */
const sectionStart = css.indexOf("Release 19 (Done Review Step 3) — unified checkbox look");
const section = sectionStart >= 0 ? css.slice(sectionStart) : "";

/** The declaration block that follows a selector (up to its closing brace). */
const blockAfter = (selector: string, source: string = section) => {
  const start = source.indexOf(selector);
  expect(start, `selector not found: ${selector}`).toBeGreaterThan(-1);
  return source.slice(start, source.indexOf("}", start));
};

/** Whitespace-collapsed text, so pins survive a formatter reflow. */
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** Brace-matched slice starting at `opener` (inclusive). */
const braceBlock = (source: string, opener: string) => {
  const start = source.indexOf(opener);
  expect(start, `opener not found: ${opener}`).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = source.indexOf("{", start); i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unterminated block for: ${opener}`);
};

describe("checkbox look — print isolation", () => {
  it("lives at the end of globals.css, wholly inside one @media screen block", () => {
    expect(sectionStart).toBeGreaterThan(-1);
    const screen = braceBlock(section, "@media screen {");
    // The screen block runs to the end of the section: nothing in the
    // Release 19 block can reach print rendering.
    expect(squash(section.slice(section.indexOf("@media screen {")))).toBe(squash(screen));
    expect(section).not.toContain("@media print");
    // The draw keyframes exist only inside this section.
    expect(css.indexOf("check-draw")).toBeGreaterThan(sectionStart);
  });
});

describe("checkbox look — the unified paint (Kinds A + B)", () => {
  it("paints the base box: 18px, card surface, text-3 border, 5px radius", () => {
    const base = blockAfter('input[type="checkbox"] {');
    expect(base).toContain("-webkit-appearance: none");
    expect(base).toContain("appearance: none");
    expect(base).toContain("width: calc(18px * var(--ui-scale, 1))");
    expect(base).toContain("height: calc(18px * var(--ui-scale, 1))");
    expect(base).toContain("background: var(--card)");
    expect(base).toContain("border: calc(1.5px * var(--ui-scale, 1)) solid var(--text-3)");
    expect(base).toContain("border-radius: calc(5px * var(--ui-scale, 1))");
    expect(base).toContain("background-color var(--motion-fast) var(--motion-ease)");
    expect(base).toContain("border-color var(--motion-fast) var(--motion-ease)");
  });

  it("hides the tick until checked (clip-path), then fills blue", () => {
    const tick = blockAfter('input[type="checkbox"]::before {');
    expect(tick).toContain("border-left: calc(2px * var(--ui-scale, 1)) solid #fff");
    expect(tick).toContain("border-bottom: calc(2px * var(--ui-scale, 1)) solid #fff");
    expect(tick).toContain("clip-path: inset(0 100% 0 0)");
    const checked = blockAfter('input[type="checkbox"]:checked {');
    expect(checked).toContain("background: var(--blue)");
    expect(checked).toContain("border-color: var(--blue)");
    expect(blockAfter('input[type="checkbox"]:checked::before {')).toContain("clip-path: inset(0 0 0 0)");
  });

  it("draws the tick over --motion-slow, only when motion is welcome", () => {
    const gate = braceBlock(section, "@media (prefers-reduced-motion: no-preference) {");
    expect(gate).toContain("animation: check-draw var(--motion-slow) var(--motion-ease);");
    const frames = braceBlock(section, "@keyframes check-draw {");
    expect(frames).toContain("clip-path: inset(0 100% 0 0)");
    expect(frames).toContain("clip-path: inset(0 0 0 0)");
  });

  it("pairs every tick clip-path with its -webkit- twin for old WebKit (fix round B4)", () => {
    const tick = blockAfter('input[type="checkbox"]::before {');
    expect(tick).toContain("-webkit-clip-path: inset(0 100% 0 0)");
    expect(blockAfter('input[type="checkbox"]:checked::before {')).toContain("-webkit-clip-path: inset(0 0 0 0)");
    const frames = braceBlock(section, "@keyframes check-draw {");
    expect(frames).toContain("-webkit-clip-path: inset(0 100% 0 0)");
    expect(frames).toContain("-webkit-clip-path: inset(0 0 0 0)");
  });

  it("keeps hover, focus and disabled states on the house tokens", () => {
    expect(blockAfter('input[type="checkbox"]:hover {')).toContain("border-color: var(--text-2)");
    const focus = blockAfter('input[type="checkbox"]:focus-visible {');
    expect(focus).toContain("outline: none");
    expect(focus).toContain("box-shadow: var(--focus-ring)");
    const disabled = blockAfter('input[type="checkbox"]:disabled {');
    expect(disabled).toContain("background: var(--fill)");
    expect(disabled).toContain("cursor: not-allowed");
    expect(blockAfter('input[type="checkbox"]:disabled:checked::before {')).toContain("border-color: var(--text-3)");
  });

  it("holds the box at 32px on phone with the tick scaled to match", () => {
    const phone = braceBlock(section, "@media (max-width: 640px) {");
    const box = blockAfter('input[type="checkbox"] {', phone);
    expect(box).toContain("width: 32px");
    expect(box).toContain("height: 32px");
    expect(box).toContain("border-width: 2px");
    expect(box).toContain("border-radius: 8px");
    const tick = blockAfter('input[type="checkbox"]::before {', phone);
    expect(tick).toContain("width: 15px");
    expect(tick).toContain("height: 8px");
    expect(tick).toContain("border-left-width: 3px");
  });

  it("makes reduced motion instant and hands forced colours back to the OS", () => {
    expect(squash(section)).toContain(
      squash('@media (prefers-reduced-motion: reduce) { input[type="checkbox"], .select-all-row { transition: none; } }'),
    );
    expect(squash(section)).toContain(
      squash(
        '@media (forced-colors: active) { input[type="checkbox"] { -webkit-appearance: auto; appearance: auto; } input[type="checkbox"]::before { content: none; } }',
      ),
    );
  });
});

describe("checkbox look — Kind C hand-back (Create POs + withholding picker)", () => {
  it("restores native rendering and kills the painted tick", () => {
    const handBack = blockAfter('.create-pos input[type="checkbox"],');
    expect(handBack).toContain("-webkit-appearance: auto");
    expect(handBack).toContain("appearance: auto");
    expect(handBack).toContain("background: revert");
    expect(handBack).toContain("border: revert");
    expect(handBack).toContain("transition: none");
    expect(squash(section)).toContain(
      squash('.create-pos input[type="checkbox"]::before, .wh-pick-row input[type="checkbox"]::before { content: none; }'),
    );
    expect(squash(section)).toContain(squash('.wh-pick-row input[type="checkbox"] { width: auto; height: auto; }'));
  });

  it("hands the incumbent focus outline back to Kind C (fix round B1)", () => {
    // The unified focus rule trades the global outline for the painted
    // ring; the hand-back zeroes the ring. Both halves are pinned: the
    // incumbent outline restored, and no painted shadow.
    const focus = blockAfter('.create-pos input[type="checkbox"]:focus-visible,');
    expect(focus).toContain("outline: calc(2px * var(--ui-scale, 1)) solid var(--blue)");
    expect(focus).toContain("outline-offset: calc(2px * var(--ui-scale, 1))");
    expect(focus).toContain("box-shadow: none");
    expect(squash(section)).toContain(
      squash('.wh-pick-row input[type="checkbox"]:focus-visible { outline: calc(2px * var(--ui-scale, 1)) solid var(--blue);'),
    );
  });

  it("keeps the shared hand-back free of margin (fix round B3)", () => {
    // A margin in the shared hand-back would override the withholding
    // picker's own incumbent row margin and shift its box; Create POs
    // keeps the reverted (UA) margin in its own rule instead.
    const handBack = blockAfter('.create-pos input[type="checkbox"],');
    expect(handBack).not.toContain("margin");
    expect(squash(section)).toContain(squash('.create-pos input[type="checkbox"] { margin: revert; }'));
  });
});

describe("Create POs bulk confirmation — CSS keyed on the derived toggle state", () => {
  it("washes the select-all row blue and appends the state label while its input is :checked", () => {
    expect(squash(section)).toContain(
      squash('.select-all-row:has(input[type="checkbox"]:checked) { background: var(--blue-tint); }'),
    );
    const label = blockAfter('.select-all-row:has(input[type="checkbox"]:checked) label::after {');
    expect(label).toContain('content: " — all open lines selected"');
    expect(label).toContain("color: var(--blue-dark)");
    expect(label).toContain("font-weight: 600");
  });

  it("switches the wash instantly — no transition on the select-all row (fix round B2)", () => {
    const row = blockAfter('.select-all-row {');
    expect(row).toContain("border-radius: var(--radius-sm)");
    expect(row).not.toContain("transition");
  });

  it("keys on a state CreatePosForm derives as exactly 'every selectable line selected'", () => {
    // allChecked counts only open (selectable) lines and requires at
    // least one; the toggle-all input is controlled by it. Its rendered
    // :checked is therefore the precise condition the CSS above keys on —
    // checking rows one by one reaches it, unchecking any row clears it.
    expect(squash(formSrc)).toContain(
      squash("const allChecked = open.length > 0 && open.every((r) => draft[r.key]?.checked);"),
    );
    expect(formSrc).toContain("checked={allChecked}");
    // Row boxes keep their own binding (locked rows render unchecked + disabled).
    expect(formSrc).toContain("checked={!row.locked && cur.checked}");
    expect(formSrc).toContain("disabled={row.locked}");
  });
});

const line = (over: Partial<PreviewLine>): PreviewLine => ({
  id: "line-1",
  sortOrder: 1,
  description: "TEST Widget",
  kind: "GOODS",
  qty: "5",
  unit: "pc",
  supplierId: "sup-1",
  supplierName: "Supplier One",
  supplierUnitCost: "100.00",
  orderedQty: "0",
  remainingQty: "5",
  purchaseOrders: [],
  purchaseOrder: null,
  ...over,
});

const action = async (): Promise<FormState> => ({ ok: true });

function render(lines: PreviewLine[]) {
  return renderToStaticMarkup(
    createElement(CreatePosForm, {
      soNumber: "SO-2026-0001",
      customerName: "Acme Corp",
      lines,
      suppliers: [{ id: "sup-1", name: "Supplier One" }],
      defaultDate: "2026-12-03",
      defaultAddress: "1 Street",
      action,
      cancelHref: "/sales-orders/so-2026-0001",
    }),
  );
}

/** The select-all row's markup: its div through the end of its label. */
const selectAllChunk = (html: string) => {
  const start = html.indexOf('<div class="select-all-row">');
  expect(start, "select-all row not rendered").toBeGreaterThan(-1);
  return html.slice(start, html.indexOf("</label>", start));
};

describe("Create POs bulk confirmation — rendered toggle state", () => {
  it("renders the toggle-all checked when every open line starts selected (confirmation shows)", () => {
    const chunk = selectAllChunk(render([line({}), line({ id: "line-2", sortOrder: 2 })]));
    expect(chunk).toContain("Select all open lines");
    expect(chunk).toContain("checked");
  });

  it("still renders it checked when a fully-ordered (locked) line sits beside open ones", () => {
    const chunk = selectAllChunk(render([line({}), line({ id: "line-2", sortOrder: 2, remainingQty: "0" })]));
    expect(chunk).toContain("checked");
  });

  it("renders it unchecked when no line is selectable (confirmation hidden)", () => {
    const chunk = selectAllChunk(render([line({ remainingQty: "0" })]));
    expect(chunk).not.toContain("checked");
  });
});
