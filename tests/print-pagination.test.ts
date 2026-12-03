// Release 20 (Done Review Step 5, task 5.5) — finding 158 (Major).
// Rendered PDFs at the base head proved draft QT-2026-0015 and approved
// QT-2026-0014 each push a page 2 carrying ONLY the repeated letterhead,
// "Thank you for your business", the version line and "This is a
// quotation, not an invoice." — the .pp-foot footer alone spills because
// the document's flow misses one printed page by a few points (measured
// ~12px and ~47px on the two named documents).
//
// Fix shape: the closing group (.pp-closing and its units, plus .pp-foot)
// is tightened IN PRINT ONLY, in a dedicated @media print block placed
// after the base .pp-* rules so it wins the print cascade. The closing
// group still FLOWS across pages (owner 2026-11-10, QT-2026-0005: one
// unbreakable .pp-closing half-emptied page 1) — these pins also hold
// that no break-inside:avoid lands on .pp-closing itself. The footer's
// own keep-together rule (first @media print block) is untouched, and
// the screen values are untouched.
//
// F-A hardening: content assertions run against comment-stripped CSS —
// substring-matching raw text is blind to a comment-out disablement
// (stripComments pattern copied from tests/num-wrap-phone.test.ts). The
// section marker is located in the RAW text first because the marker
// itself lives inside a header comment; the slice is then stripped
// before the content assertions run.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const cssRaw = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");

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

const cssLive = stripComments(cssRaw);

const sectionStart = cssRaw.indexOf(
  "Release 20 (Done Review Step 5, task 5.5)",
);
const sectionRaw = sectionStart >= 0 ? cssRaw.slice(sectionStart) : "";
// The slice begins INSIDE its header comment (the marker is comment
// text), so drop the comment tail up to its closing */ before stripping.
const sectionBody = sectionRaw.slice(sectionRaw.indexOf("*/") + 2);
const sectionLive = stripComments(sectionBody);

function ruleBodyIn(haystack: string, selector: string): string {
  const m = haystack.match(
    new RegExp(`${selector.replace(/[.*+?^${"{}"}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`),
  );
  if (!m) throw new Error(`rule ${selector} not found`);
  return m[1]!;
}

describe("print pagination: closing group fits one page (finding 158)", () => {
  it("has a dedicated task 5.5 section", () => {
    expect(sectionStart).toBeGreaterThan(-1);
  });

  it("the section is a print-only block", () => {
    expect(sectionLive).toContain("@media print");
  });

  it("sits after the base .pp-foot rule so it wins the print cascade (raw position)", () => {
    const baseFoot = cssRaw.indexOf("Sit right after content on short quotes");
    expect(baseFoot).toBeGreaterThan(-1);
    expect(sectionStart).toBeGreaterThan(baseFoot);
  });

  it("tightens the closing group's own top margin in print", () => {
    expect(ruleBodyIn(sectionLive, ".pp-closing")).toContain("margin-top: 0;");
  });

  it("tightens the totals and amount-in-words spacing in print", () => {
    expect(ruleBodyIn(sectionLive, ".pp-totals")).toContain("margin-top: 2px;");
    expect(ruleBodyIn(sectionLive, ".pp-words")).toContain("margin-top: 6px;");
  });

  it("tightens the notes / terms / payment units in print", () => {
    expect(sectionLive).toMatch(
      /\.pp-notes,\s*\.pp-terms-block,\s*\.pp-pay,\s*\.pp-ewt-note\s*\{\s*margin-top: 6px;/,
    );
    expect(ruleBodyIn(sectionLive, ".pp-terms-block")).toContain(
      "line-height: 1.22;",
    );
  });

  it("tightens the TOTAL band padding in print", () => {
    expect(sectionLive).toMatch(
      /\.pp-total-emph th,\s*\.pp-total-emph td\s*\{\s*padding-top: 8px;\s*padding-bottom: 8px;/,
    );
  });

  it("tightens the signatories and footer spacing in print", () => {
    expect(ruleBodyIn(sectionLive, ".pp-signatories")).toContain(
      "margin-top: 8px;",
    );
    const foot = ruleBodyIn(sectionLive, ".pp-foot");
    expect(foot).toContain("margin-top: 4px;");
    expect(foot).toContain("padding-top: 6px;");
  });

  it("the closing group still FLOWS: no break-inside avoid on .pp-closing anywhere (stripped CSS)", () => {
    expect(cssLive).not.toMatch(/\.pp-closing\s*\{\s*break-inside:\s*avoid/);
  });

  it("the footer's keep-together rule from the first print block is untouched", () => {
    expect(cssLive).toMatch(
      /\.pp-foot\s*\{\s*margin-bottom: 0;\s*break-after: avoid;\s*break-inside: avoid;/,
    );
  });

  it("screen values are untouched (the base footer rule keeps its screen spacing)", () => {
    expect(cssLive).toMatch(
      /\.pp-foot\s*\{\s*margin-top: calc\(14px \* var\(--ui-scale, 1\)\);/,
    );
  });
});
