import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Release 20 (Done Review Step 5, task 4.2) — finding 1654 (Major).
// On SO-2026-0002 at 390px the record Actions dropdown measured
// left = -32px — every label sliced — because .menu is anchored right: 0
// to .menu-wrap, and at phone width the record header stacks so the wrap
// lands at the LEFT edge of the viewport (x = 10px) while the menu is
// 130px wide at the phone ui-scale. The fix is one mechanism: at phone
// width the menu anchors to the wrap's left edge and its width is capped
// to the viewport, so its box always sits inside [0, 100vw]. Desktop
// placement is untouched. Census: .menu/.menu-wrap have exactly one
// consumer — ActionsMenu, on the quote, sales-order and purchase-order
// record pages. These pins hold the CSS shape; the geometry itself is
// proven by the task's before/after 390px bounding-box measurements
// (PR body census table).
const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
const actionsMenu = readFileSync(
  join(process.cwd(), "src/components/docs/ActionsMenu.tsx"),
  "utf8",
);

const sectionStart = css.indexOf("Step 5 task 4.2 (finding 1654");
const section = sectionStart >= 0 ? css.slice(sectionStart) : "";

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

/** The declaration block that follows a selector (up to its closing brace). */
const blockAfter = (selector: string, source: string) => {
  const start = source.indexOf(selector);
  expect(start, `selector not found: ${selector}`).toBeGreaterThan(-1);
  return source.slice(start, source.indexOf("}", start));
};

describe("menu clamp — census: .menu/.menu-wrap have one consumer", () => {
  it("ActionsMenu renders the .menu-wrap / .menu pair", () => {
    expect(actionsMenu).toContain('className="menu-wrap"');
    expect(actionsMenu).toContain('className="menu"');
    expect(actionsMenu).toContain('className={`menu-item');
  });
});

describe("menu clamp — desktop mechanism is untouched", () => {
  it("keeps the base .menu rule right-anchored with no left offset", () => {
    const base = blockAfter(".menu {", css);
    expect(base).toContain("position: absolute");
    expect(base).toContain("right: 0");
    expect(base).toContain("min-width: calc(200px * var(--ui-scale, 1))");
    expect(base).not.toContain("left:");
    expect(base).not.toContain("max-width");
  });

  it("keeps .menu-wrap a plain relative inline-block anchor", () => {
    const base = blockAfter(".menu-wrap {", css);
    expect(base).toContain("position: relative");
    expect(base).toContain("display: inline-block");
  });
});

describe("menu clamp — phone fix lives only at phone width", () => {
  it("has a named 4.2 section, exactly once", () => {
    expect(sectionStart).toBeGreaterThan(-1);
    expect(css.split("Step 5 task 4.2 (finding 1654").length).toBe(2);
  });

  it("lives inside the existing phone screen block, not a new one", () => {
    // tests/phone-ui-scale.test.ts reads the FIRST max-width: 640px
    // screen block in the file as the phone-scale block, so the clamp
    // rides inside that block instead of opening an earlier one.
    const phoneBlock = braceBlock(css, "@media screen and (max-width: 640px) {");
    expect(phoneBlock).toContain("--ui-scale: 0.65;");
    expect(phoneBlock).toContain("Step 5 task 4.2 (finding 1654");
    expect(sectionStart).toBeGreaterThan(
      css.indexOf("@media screen and (max-width: 640px) {"),
    );
  });

  it("anchors the menu to the wrap's left edge at phone width", () => {
    const menu = blockAfter(".menu {", section);
    expect(menu).toContain("left: 0");
    expect(menu).toContain("right: auto");
  });

  it("caps the menu width to the viewport at phone width", () => {
    const menu = blockAfter(".menu {", section);
    expect(menu).toContain("max-width: calc(100vw -");
  });

  it("sits before the Release 19 tail section", () => {
    const r19 = css.indexOf("Release 19 (Done Review Step 3)");
    if (r19 > -1) expect(sectionStart).toBeLessThan(r19);
  });
});
