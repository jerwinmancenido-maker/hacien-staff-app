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
//
// F-A hardening (test-only): content assertions run against
// comment-stripped CSS. Substring-matching the raw text is blind to a
// comment-out disablement — wrapping the pinned rule in /* … */ leaves
// every substring in place while the rule is dead in the browser (proven
// by the #449/#450 scenario hunts: 8/8 green with the rule commented
// out). The section marker is located in the RAW text first because the
// marker itself lives inside a header comment; the slice is then
// stripped before the content assertions run. The few checks that
// legitimately target comment text or raw positions (the marker's
// presence/count, its containment in the phone block, placement before
// the Release 19 section) stay on the raw text and are marked as such.
const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
const actionsMenu = readFileSync(
  join(process.cwd(), "src/components/docs/ActionsMenu.tsx"),
  "utf8",
);

/** Remove every CSS block comment (string-aware, mirroring css-brace-balance). */
const stripComments = (s: string) => {
  let out = "";
  let state: "normal" | "comment" | "single" | "double" = "normal";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    const next = s[i + 1];
    if (state === "comment") {
      if (ch === "*" && next === "/") {
        state = "normal";
        i++;
      }
      continue;
    }
    if (state === "single") {
      out += ch;
      if (ch === "'") state = "normal";
      continue;
    }
    if (state === "double") {
      out += ch;
      if (ch === '"') state = "normal";
      continue;
    }
    if (ch === "/" && next === "*") {
      state = "comment";
      i++;
      continue;
    }
    if (ch === "'") state = "single";
    else if (ch === '"') state = "double";
    out += ch;
  }
  return out;
};

const sectionStart = css.indexOf("Step 5 task 4.2 (finding 1654");
const section = sectionStart >= 0 ? css.slice(sectionStart) : "";

// Live (comment-stripped) views for every content assertion. The section
// slice begins INSIDE its header comment (the marker is comment text), so
// the comment tail up to its closing */ is dropped before stripping —
// that text is comment by construction, never live CSS.
const cssLive = stripComments(css);
const sectionLive =
  sectionStart >= 0
    ? stripComments(section.slice(section.indexOf("*/") + 2))
    : "";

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
    const base = blockAfter(".menu {", cssLive);
    expect(base).toContain("position: absolute");
    expect(base).toContain("right: 0");
    expect(base).toContain("min-width: calc(200px * var(--ui-scale, 1))");
    expect(base).not.toContain("left:");
    expect(base).not.toContain("max-width");
  });

  it("keeps .menu-wrap a plain relative inline-block anchor", () => {
    const base = blockAfter(".menu-wrap {", cssLive);
    expect(base).toContain("position: relative");
    expect(base).toContain("display: inline-block");
  });
});

describe("menu clamp — phone fix lives only at phone width", () => {
  it("has a named 4.2 section, exactly once", () => {
    // RAW-text check: the marker is header-comment text by design.
    expect(sectionStart).toBeGreaterThan(-1);
    expect(css.split("Step 5 task 4.2 (finding 1654").length).toBe(2);
  });

  it("lives inside the existing phone screen block, not a new one", () => {
    // tests/phone-ui-scale.test.ts reads the FIRST max-width: 640px
    // screen block in the file as the phone-scale block, so the clamp
    // rides inside that block instead of opening an earlier one.
    const phoneBlock = braceBlock(cssLive, "@media screen and (max-width: 640px) {");
    expect(phoneBlock).toContain("--ui-scale: 0.65;");
    // The clamp rule itself, live inside that same block.
    expect(phoneBlock).toContain("max-width: calc(100vw -");
    // RAW-text check: the 4.2 marker is header-comment text inside the
    // block, stripped from the live view by design.
    const phoneBlockRaw = braceBlock(css, "@media screen and (max-width: 640px) {");
    expect(phoneBlockRaw).toContain("Step 5 task 4.2 (finding 1654");
    expect(sectionStart).toBeGreaterThan(
      css.indexOf("@media screen and (max-width: 640px) {"),
    );
  });

  it("anchors the menu to the wrap's left edge at phone width", () => {
    const menu = blockAfter(".menu {", sectionLive);
    expect(menu).toContain("left: 0");
    expect(menu).toContain("right: auto");
  });

  it("caps the menu width to the viewport at phone width", () => {
    const menu = blockAfter(".menu {", sectionLive);
    expect(menu).toContain("max-width: calc(100vw -");
  });

  it("sits before the Release 19 tail section", () => {
    // RAW-text check: both markers live inside header comments.
    const r19 = css.indexOf("Release 19 (Done Review Step 3)");
    if (r19 > -1) expect(sectionStart).toBeLessThan(r19);
  });
});
