// Release 20 (Done Review Step 5, task 5.4) — findings 51, 214 (D15 family).
// The DRAFT/VOID watermark used to be a real DOM text node
// (.pp-watermark <div> in ProfessionalPrintDocument): (51) its text landed
// in the produced PDF's text layer, polluting extraction/search, and
// (214) as a positioned element with z-index 0 it painted OVER the
// document's non-positioned operative text (amount in words, terms).
// Pair finding 171 was closed-fixed on the mechanism's rendering; these
// pins hold the two legs the round still reproduced.
//
// Fix mechanism: the watermark is an <img> whose src is an inline SVG
// data URI (src/lib/print/watermark-image.ts). Image content never enters
// a PDF text layer and always prints (unlike CSS backgrounds, which a
// print dialog can drop); the .pp-watermark rule paints it BEHIND the
// content (z-index: -1 inside .pp-page's isolation stacking context).
//
// F-A hardening: CSS assertions run against comment-stripped CSS —
// substring-matching raw text is blind to a comment-out disablement
// (stripComments pattern copied from tests/num-wrap-phone.test.ts).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProfessionalPrintDocument } from "@/components/docs/ProfessionalPrintDocument";
import { watermarkImageSrc } from "@/lib/print/watermark-image";
import {
  draftPoFixture,
  quotePrintFixture,
  voidQuoteFixture,
} from "./fixtures/print-doc";

function html(doc: Parameters<typeof ProfessionalPrintDocument>[0]["doc"]) {
  return renderToStaticMarkup(createElement(ProfessionalPrintDocument, { doc }));
}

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

const css = stripComments(cssRaw);

function ruleBody(selector: string): string {
  const m = css.match(new RegExp(`\\${selector}\\s*\\{([^}]*)\\}`));
  if (!m) throw new Error(`rule ${selector} not found in stripped globals.css`);
  return m[1]!;
}

function watermarkImg(markup: string): string {
  const m = markup.match(/<img[^>]*class="pp-watermark"[^>]*>/);
  if (!m) throw new Error("no <img class=\"pp-watermark\"> in rendered markup");
  return m[0]!;
}

function pathData(svg: string): string {
  const m = svg.match(/<path d='([^']*)'/);
  if (!m) throw new Error("no <path d='...'> in decoded watermark SVG");
  return m[1]!;
}

function decodeSrc(imgTag: string): string {
  const m = imgTag.match(/src="data:image\/svg\+xml,([^"]*)"/);
  if (!m) throw new Error("watermark img src is not an SVG data URI");
  return decodeURIComponent(m[1]!);
}

describe("print watermark (findings 51, 214)", () => {
  it("renders DRAFT as an image, not a text node (draft PO)", () => {
    const markup = html(draftPoFixture());
    const img = watermarkImg(markup);
    // The stamp is vector paths, not an SVG <text> element — Chromium
    // preserves <text> as PDF text even inside an <img> (proven on this
    // task's renders), which would keep finding 51 alive.
    expect(decodeSrc(img)).toContain("<path");
    expect(decodeSrc(img)).not.toContain("<text");
    // No element carries the watermark word as a text node: the only DRAFT
    // occurrences in the whole document are inside the data URI.
    const withoutSrc = markup.replace(/src="data:[^"]*"/, 'src=""');
    expect(withoutSrc).not.toContain("DRAFT");
    expect(markup).not.toMatch(/<div class="pp-watermark"/);
  });

  it("renders VOID as an image, not a text node (void quote)", () => {
    const markup = html(voidQuoteFixture());
    const img = watermarkImg(markup);
    expect(decodeSrc(img)).toContain("<path");
    expect(decodeSrc(img)).not.toContain("<text");
    const withoutSrc = markup.replace(/src="data:[^"]*"/, 'src=""');
    expect(withoutSrc).not.toContain("VOID");
  });

  it("renders no watermark element on a non-draft, non-void document", () => {
    expect(html(quotePrintFixture())).not.toContain("pp-watermark");
  });

  it("the SVG stamp is the pale rotated treatment, readable as DRAFT/VOID", () => {
    for (const word of ["DRAFT", "VOID"] as const) {
      const src = watermarkImageSrc(word);
      expect(src.startsWith("data:image/svg+xml,")).toBe(true);
      const svg = decodeURIComponent(src.slice("data:image/svg+xml,".length));
      expect(svg).toContain("<svg");
      expect(svg).toContain("<path");
      expect(svg).not.toContain("<text");
      expect(svg).not.toContain(`>${word}<`);
      expect(svg).toContain("rotate(-28");
      // Pale red, same family as the old rgba(185, 28, 28, 0.1) text.
      expect(svg).toContain("#b91c1c");
      expect(svg).toMatch(/fill-opacity=['"]0\.1['"]/);
    }
  });

  it("each word's glyph path data is non-trivial and word-specific", () => {
    // Pin-strengthening (scenario-hunt Break 1 + cold-review Minor 1):
    // the pins above only asserted a <path> element exists — emptying
    // both path-data strings (an invisible stamp) stayed green 5/5, and
    // a DRAFT/VOID path swap would too. These pins assert the actual
    // glyph data per word.
    //
    // Real data at the time of pinning (Liberation Sans Bold paths in
    // src/lib/print/watermark-image.ts):
    //   DRAFT: d length 852, 8 M subpaths (5 letters + counters in
    //          D, R and A)
    //   VOID:  d length 861, 6 M subpaths (4 letters + counters in
    //          O and D)
    // The length floor (500) sits ~40% below both real lengths, so a
    // legitimate font regeneration should not false-fail, while an
    // empty path or a single glyph (~<300 chars) must fail. The M
    // counts are exact per word: subpath topology is fixed by the
    // letter shapes themselves (any Latin font keeps D/R/A/O counters),
    // and because the two counts differ, swapping the DRAFT and VOID
    // path data fails both assertions.
    const expected = {
      DRAFT: { minLength: 500, subpaths: 8 },
      VOID: { minLength: 500, subpaths: 6 },
    } as const;
    const seen = new Map<string, string>();
    for (const word of ["DRAFT", "VOID"] as const) {
      const src = watermarkImageSrc(word);
      const svg = decodeURIComponent(src.slice("data:image/svg+xml,".length));
      const d = pathData(svg);
      seen.set(word, d);
      expect(d.length).toBeGreaterThan(expected[word].minLength);
      expect(d.split("M").length - 1).toBe(expected[word].subpaths);
    }
    // The two words' glyph data must not be identical.
    expect(seen.get("DRAFT")).not.toBe(seen.get("VOID"));
  });

  it("CSS paints the watermark behind the content, as a contained image", () => {
    const wm = ruleBody(".pp-watermark");
    // Behind every content element of the page…
    expect(wm).toMatch(/z-index:\s*-1/);
    // …but above the page's own white background: the base .pp-page rule
    // (the one sizing the sheet — not the @media print override, which
    // also matches a naive first-occurrence search) must form the
    // stacking context that keeps the negative-z child inside it.
    const basePage = css.match(/\.pp-page\s*\{([^}]*min-height:\s*297mm[^}]*)\}/);
    if (!basePage) throw new Error("base .pp-page rule not found in stripped globals.css");
    expect(basePage[1]).toMatch(/isolation:\s*isolate/);
    // Image treatment: the stamp scales into its box without distortion.
    expect(wm).toMatch(/object-fit:\s*contain/);
    expect(wm).toMatch(/position:\s*absolute/);
    expect(wm).toMatch(/pointer-events:\s*none/);
    // The old text-node styling is gone (no glyph styling on an <img>).
    expect(wm).not.toMatch(/font-size:/);
    expect(wm).not.toMatch(/rotate\(/);
  });
});
