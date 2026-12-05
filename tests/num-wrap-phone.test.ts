import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Release 20 (Done Review Step 5, task 4.1) — findings 1655 (Major), 601, 115.
// At 390px the record meta rows (.kv) paired a fixed label column with a
// right-aligned .num nowrap value inside an overflow-hiding card, slicing
// money mid-number; .stat .value had the same nowrap-era exposure (601);
// and the billing "Booklet invoice no." value carried .num, so it sat at
// the far right edge grouped with the money column instead of its meta
// column (115). The fix is one mechanism: at phone width the meta row
// stacks and numeric values wrap whole; the booklet number loses .num.
// These pins hold the CSS shape; the appearance is proven by the task's
// before/after 390px captures (PR body census table).
//
// F-A hardening (test-only): content assertions run against
// comment-stripped CSS. Substring-matching the raw text is blind to a
// comment-out disablement — wrapping the pinned block in /* … */ leaves
// every substring in place while the rule is dead in the browser (proven
// by the #449/#450 scenario hunts: 8/8 green with the block commented
// out). The section marker is located in the RAW text first because the
// marker itself lives inside a header comment; the slice is then
// stripped before the content assertions run. The few checks that
// legitimately target comment text or raw positions (the section's
// placement before the Release 19 section, whose name lives in ITS
// header comment) stay on the raw text and are marked as such below.
const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
const billingPage = readFileSync(
  join(process.cwd(), "src/app/(app)/billing/billings/[id]/page.tsx"),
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

const sectionStart = css.indexOf(
  "Release 20 (Done Review Step 5, task 4.1)",
);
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

describe("num wrap — desktop mechanism is untouched", () => {
  it("keeps the base .num rule nowrap/right-aligned (desktop unchanged)", () => {
    const base = blockAfter(".num {", cssLive);
    expect(base).toContain("white-space: nowrap");
    expect(base).toContain("text-align: right");
    expect(base).toContain("font-variant-numeric: tabular-nums");
  });

  it("keeps the base .kv two-column grid (desktop unchanged)", () => {
    const base = blockAfter(".kv {", cssLive);
    expect(base).toContain("grid-template-columns:");
    expect(base).toContain("140px");
  });
});

describe("num wrap — phone mechanism fix lives only at phone width", () => {
  it("lives inside one @media screen and (max-width: 640px) block", () => {
    expect(sectionStart).toBeGreaterThan(-1);
    expect(sectionLive).toContain("@media screen and (max-width: 640px)");
    expect(sectionLive).not.toContain("@media print");
    // The section sits BEFORE the Release 19 checkbox section, whose own
    // pins require that section to remain the file tail. RAW-text check:
    // both markers live inside header comments, so this placement check
    // legitimately reads the raw file.
    const r19 = css.indexOf("Release 19 (Done Review Step 3)");
    expect(sectionStart).toBeLessThan(r19);
    const media = braceBlock(sectionLive, "@media screen and (max-width: 640px) {");
    expect(media).toContain(".kv");
    // Same placement pin for the media block itself, on the RAW slice
    // ("Release 19" is header-comment text, stripped from sectionLive).
    const rawMedia = braceBlock(section, "@media screen and (max-width: 640px) {");
    expect(section.indexOf(rawMedia) + rawMedia.length).toBeLessThan(
      section.indexOf("Release 19"),
    );
  });

  it("stacks the record meta row to a single minmax(0, 1fr) column", () => {
    const kv = blockAfter(".kv,", sectionLive);
    expect(kv).toContain("grid-template-columns: minmax(0, 1fr)");
  });

  it("makes .num values inside meta rows wrap whole, left-aligned with their label", () => {
    const num = blockAfter(".kv .num,", sectionLive);
    expect(num).toContain("white-space: normal");
    expect(num).toContain("text-align: left");
    // Money must render whole: no ellipsis machinery on record values.
    expect(sectionLive).not.toContain("text-overflow");
  });

  it("gives .stat .value the wrap-safe treatment (601)", () => {
    const value = blockAfter(".stat .value {", sectionLive);
    expect(value).toContain("white-space: normal");
    expect(value).toContain("overflow-wrap: break-word");
  });
});

describe("num wrap — billing record meta (115 + 1655)", () => {
  it("booklet invoice number no longer carries .num (stays in its meta column)", () => {
    expect(billingPage).toContain(
      '<dd className="strong">{formatBookletNumber(b.invoiceNo)}</dd>',
    );
    expect(billingPage).not.toContain(
      '<dd className="num strong">{formatBookletNumber(b.invoiceNo)}</dd>',
    );
  });

  it("billing money rows keep .num (they are the 1655 surfaces the stack unwraps)", () => {
    expect(billingPage).toContain(
      '<dd className="num">{formatPeso(b.netExpected)}</dd>',
    );
    expect(billingPage).toContain(
      '<dd className="num strong">{formatPeso(b.balance)}</dd>',
    );
  });
});
