import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// P2-E dark mode polish (UI Plan v1 #38 + the two R2 code-census defects).
// Dark scheme ONLY: the faint token lifts to #8b96b0, the two hard-coded
// Home greys (#525252 captions, inline #4b5563 due line) take --text-2 in
// dark, and every status pill (the shared .chip tones used for quote / SO /
// PO / billing / collection statuses, plus the tab and Home chips) must
// read at least 4.5:1 in dark. Ratios are COMPUTED from the actual hex
// pairs parsed out of globals.css — no eyeballing.
//
// HARD FENCE: the LIGHT --text-3 (#707070, finding 1358) is Jerwin's
// pending F-8 eye. This test locks it: light values must not move.
const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
const incomeTaxCard = readFileSync(
  join(process.cwd(), "src/components/home/IncomeTaxFilingsCard.tsx"),
  "utf8",
);

type TokenMap = Record<string, string>;

function parseTokens(segment: string): TokenMap {
  const map: TokenMap = {};
  for (const m of segment.matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
    const [, name, value] = m;
    if (name && value) map[name] = value.trim();
  }
  return map;
}

// Light :root = the first :root block in the file.
const lightRootStart = css.indexOf(":root {");
const lightTokens = parseTokens(css.slice(lightRootStart, css.indexOf("}", lightRootStart)));

// Dark :root = the prefers-color-scheme block that flips --bg to #0b0e14.
const darkMediaIdx = css
  .split("@media (prefers-color-scheme: dark)")
  .findIndex((part, i) => i > 0 && part.slice(0, 1600).includes("--bg: #0b0e14"));
expect(darkMediaIdx).toBeGreaterThan(0);
const darkSegmentStart = css.indexOf(":root {", css.indexOf("--bg: #0b0e14") - 2000);
const darkTokens = parseTokens(css.slice(darkSegmentStart, css.indexOf("}", darkSegmentStart)));

// Dark resolution: light tokens overridden by the dark block, var() chased.
const merged: TokenMap = { ...lightTokens, ...darkTokens };
function resolveDark(name: string): string {
  let value: string | undefined = merged[name];
  expect(value, `token ${name} exists`).toBeTruthy();
  while (value !== undefined && value.startsWith("var(")) {
    value = merged[value.slice(4, -1)];
    expect(value).toBeTruthy();
  }
  return (value ?? "").toLowerCase();
}

function luminance(hex: string): number {
  const h = hex.replace("#", "");
  const chan = (i: number) => parseInt(h.slice(i, i + 2), 16) / 255;
  const f = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return 0.2126 * f(chan(0)) + 0.7152 * f(chan(2)) + 0.0722 * f(chan(4));
}

function contrast(fg: string, bg: string): number {
  const la = luminance(fg);
  const lb = luminance(bg);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

function ruleBlock(selector: string, from = 0): string {
  const start = css.indexOf(selector, from);
  expect(start, `rule ${selector} exists`).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf("}", start));
}

const darkBg = resolveDark("--bg"); // #0b0e14
const darkCard = resolveDark("--card"); // var(--white) -> #12161f
const darkRaised = resolveDark("--grey-100"); // #1c2331

describe("P2-E #38: dark faint lift", () => {
  it("sets the DARK --text-3 to #8b96b0", () => {
    expect(darkTokens["--text-3"]).toBe("#8b96b0");
  });

  it("clears 4.5:1 on the page, card and raised dark surfaces", () => {
    const faint = resolveDark("--text-3");
    expect(contrast(faint, darkBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(faint, darkCard)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(faint, darkRaised)).toBeGreaterThanOrEqual(4.5);
    // The Review 3 verified figures, recomputed from the hex pair.
    expect(contrast(faint, darkBg)).toBeCloseTo(6.52, 1);
    expect(contrast(faint, darkCard)).toBeCloseTo(6.11, 1);
    expect(contrast(faint, darkRaised)).toBeCloseTo(5.31, 1);
  });

  it("actually lifts: the old #6b7690 failed on card and raised surfaces", () => {
    expect(contrast("#6b7690", darkCard)).toBeLessThan(4.5);
    expect(contrast("#6b7690", darkRaised)).toBeLessThan(4.5);
  });
});

describe("P2-E: the F-8 fence — light mode is untouched", () => {
  it("keeps the LIGHT --text-3 at #707070 exactly", () => {
    expect(lightTokens["--text-3"]).toBe("#707070");
  });

  it("keeps the light base colours of the two defect elements", () => {
    expect(ruleBlock(".home-kl {")).toContain("color: #525252");
    expect(ruleBlock(".home-pipeline-row-caption {")).toContain("color: #525252");
    // The due line's light colour is its inline style — unchanged.
    expect(incomeTaxCard).toContain('color: "#4b5563"');
  });
});

describe("P2-E: R2 census defects fixed in dark only", () => {
  // The P2-E override block sits right after the dark :root block.
  const overrideAt = css.indexOf("P2-E dark polish (R2 code census defects)");

  it("routes the Home captions and the due line to --text-2 in dark", () => {
    expect(overrideAt).toBeGreaterThan(-1);
    const kl = ruleBlock(".home-kl,", overrideAt);
    expect(kl).toContain(".home-pipeline-row-caption");
    expect(kl).toContain("color: var(--text-2)");
    const due = ruleBlock(".income-tax-due {", overrideAt);
    // Inline style in the component, so the dark override needs !important.
    expect(due).toContain("color: var(--text-2) !important");
  });

  it("the fix clears 4.5:1 on the dark card; the old colours did not", () => {
    const fixed = resolveDark("--text-2"); // #99a3b8 in dark
    expect(fixed).toBe("#99a3b8");
    expect(contrast(fixed, darkCard)).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#525252", darkCard)).toBeCloseTo(2.32, 1);
    expect(contrast("#4b5563", darkCard)).toBeCloseTo(2.39, 1);
  });
});

describe("P2-E: status pill census in dark (shared .chip tones)", () => {
  // The pill classes behind every list status: Quote/SO/PO/billing/
  // collection statuses all render through Chip -> .chip tone classes.
  const chipPairs: { variant: string; fgToken: string; bgToken: string; rule: string }[] = [
    { variant: "grey (default)", fgToken: "--grey-700", bgToken: "--grey-100", rule: ".chip {" },
    { variant: "green", fgToken: "--green", bgToken: "--green-bg", rule: ".chip.green {" },
    { variant: "amber", fgToken: "--amber", bgToken: "--amber-bg", rule: ".chip.amber {" },
    { variant: "red", fgToken: "--red", bgToken: "--red-bg", rule: ".chip.red {" },
    { variant: "blue", fgToken: "--blue-dark", bgToken: "--blue-tint", rule: ".chip.blue {" },
  ];

  for (const { variant, fgToken, bgToken, rule } of chipPairs) {
    it(`chip ${variant}: text on pill background >= 4.5:1 in dark`, () => {
      const block = ruleBlock(rule);
      expect(block).toContain(`color: var(${fgToken})`);
      expect(block).toContain(`background: var(${bgToken}`);
      expect(contrast(resolveDark(fgToken), resolveDark(bgToken))).toBeGreaterThanOrEqual(4.5);
    });
  }

  it("chip dark: white on #0a0a0a (hard-coded pair, same in both schemes)", () => {
    const block = ruleBlock(".chip.dark {");
    expect(block).toContain("background: #0a0a0a");
    expect(block).toContain("color: #fff");
    expect(contrast("#ffffff", "#0a0a0a")).toBeGreaterThanOrEqual(4.5);
  });

  it("chip faint (delivery 'Not delivered'): rides the lifted --text-3", () => {
    // <span className="chip faint"> = default chip bg + .faint colour.
    expect(contrast(resolveDark("--text-3"), resolveDark("--grey-100"))).toBeGreaterThanOrEqual(4.5);
  });

  it("pill-tab chips: default + amber/red/green reuse the passing tokens", () => {
    expect(ruleBlock(".pill-tab-chip {")).toContain("color: var(--text-2)");
    expect(ruleBlock(".pill-tab-chip {")).toContain("background: var(--fill)");
    expect(contrast(resolveDark("--text-2"), resolveDark("--fill"))).toBeGreaterThanOrEqual(4.5);
    for (const [cls, fg, bg] of [
      [".pill-tab-chip.chip-amber {", "--amber", "--amber-bg"],
      [".pill-tab-chip.chip-red {", "--red", "--red-bg"],
      [".pill-tab-chip.chip-green {", "--green", "--green-bg"],
    ] as const) {
      const block = ruleBlock(cls);
      expect(block).toContain(`color: var(${fg})`);
      expect(block).toContain(`background: var(${bg}`);
      expect(contrast(resolveDark(fg), resolveDark(bg))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("home chips: hard-coded light pairs keep >= 4.5:1 internal contrast", () => {
    // By the UNSLOP scope note these badges stay light in both modes;
    // what matters is text vs their own pill background.
    const pairs: [string, string, string][] = [
      [".home-chip {", "#1d4ed8", "#eff6ff"],
      [".home-chip-down,", "#525252", "#f3f4f6"],
      [".home-chip-overdue {", "#b91c1c", "#fef2f2"],
    ];
    for (const [selector, fg, bg] of pairs) {
      const block = ruleBlock(selector);
      expect(block.toLowerCase()).toContain(`color: ${fg}`);
      expect(block.toLowerCase()).toContain(`background: ${bg}`);
      expect(contrast(fg, bg)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("P2-E class-first completion: the #737373 KPI sub-lines", () => {
  // Same defect class as the R2 pair, found by the P2-E census outside its
  // brief: .home-kpi-sub and .home-ks hard-code #737373, which computes to
  // 3.82:1 on the dark card #12161f -- under the 4.5:1 AA floor.
  const overrideAt = css.indexOf("P2-E dark polish (R2 code census defects)");

  it("routes both selectors to --text-2 in the dark override block", () => {
    expect(overrideAt).toBeGreaterThan(-1);
    const rule = ruleBlock(".home-kl,", overrideAt);
    expect(rule).toContain(".home-kpi-sub");
    expect(rule).toContain(".home-ks");
    expect(rule).toContain("color: var(--text-2)");
  });

  it("the old #737373 failed on the dark card; --text-2 clears 4.5:1", () => {
    expect(contrast("#737373", darkCard)).toBeCloseTo(3.82, 1);
    expect(contrast("#737373", darkCard)).toBeLessThan(4.5);
    const fixed = resolveDark("--text-2"); // #99a3b8 in dark
    expect(contrast(fixed, darkCard)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(fixed, darkCard)).toBeCloseTo(7.14, 1);
  });

  it("keeps the light base colours at #737373 (F-8 fence)", () => {
    expect(ruleBlock(".home-kpi-sub {")).toContain("color: #737373");
    expect(ruleBlock(".home-ks {")).toContain("color: #737373");
  });
});

describe("P2-E full-class sweep: every hard-coded colour in globals.css", () => {
  // The census behind this block: all 59 `color: #hex` declarations in
  // globals.css outside the :root token blocks, each measured against the
  // dark surface it actually renders on (page #0b0e14 / card #12161f /
  // raised #1c2331, its own background, or print paper). The count lock
  // below is the manifest: adding a new hard-coded colour anywhere in the
  // stylesheet fails this test until the census here is extended.
  const overrideAt = css.indexOf("P2-E dark polish (R2 code census defects)");

  it("census manifest: the stylesheet still holds exactly the 59 measured declarations", () => {
    const all = [...css.matchAll(/(?<![\w-])color:\s*#[0-9a-fA-F]{3,8}\b/g)];
    expect(all.length).toBe(59);
  });

  it("PR-A print preview lift: the two hard-coded inks clear 4.5:1 on the dark sheet", () => {
    // PR-A (next fix batch) added the only two declarations past the
    // original 57: the dark-preview lift for the print title/number text.
    // They render on the .pp-page sheet, whose background is var(--white)
    // — #12161f in dark (darkCard). Both values are the dark theme's own
    // ink tokens, hard-coded because the pp sheet is token-fenced.
    const praAt = css.indexOf("PR-A dark preview");
    expect(praAt).toBeGreaterThan(-1);
    expect(ruleBlock(".pp-title-block h1,", praAt)).toContain("color: #e9edf5");
    expect(ruleBlock(".pp-docnum-label,", praAt)).toContain("color: #99a3b8");
    expect(resolveDark("--text")).toBe("#e9edf5");
    expect(resolveDark("--text-2")).toBe("#99a3b8");
    expect(resolveDark("--white")).toBe("#12161f");
    expect(contrast("#e9edf5", darkCard)).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#e9edf5", darkCard)).toBeCloseTo(15.42, 1);
    expect(contrast("#99a3b8", darkCard)).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#99a3b8", darkCard)).toBeCloseTo(7.14, 1);
  });

  it("routes the three remaining card-text greys to --text-2 in dark", () => {
    expect(overrideAt).toBeGreaterThan(-1);
    const rule = ruleBlock(".home-kl,", overrideAt);
    for (const sel of [".home-ks-goal", ".home-sales-legend", ".home-sales-empty-copy"]) {
      expect(rule).toContain(sel);
    }
    expect(rule).toContain("color: var(--text-2)");
  });

  it("their pre-fix colours failed on the dark card; --text-2 clears 4.5:1", () => {
    expect(contrast("#737373", darkCard)).toBeCloseTo(3.82, 1);
    expect(contrast("#737373", darkCard)).toBeLessThan(4.5);
    expect(contrast("#525252", darkCard)).toBeLessThan(4.5);
    expect(contrast(resolveDark("--text-2"), darkCard)).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps the three light base colours (F-8 fence)", () => {
    expect(ruleBlock(".home-ks-goal {")).toContain("color: #737373");
    expect(ruleBlock(".home-sales-legend {")).toContain("color: #525252");
    expect(ruleBlock(".home-sales-empty-copy {")).toContain("color: #737373");
  });

  it("overdue count: #b91c1c (light --red) failed on the card; dark var(--red) clears it", () => {
    expect(contrast("#b91c1c", darkCard)).toBeCloseTo(2.8, 1);
    expect(contrast("#b91c1c", darkCard)).toBeLessThan(4.5);
    const rule = ruleBlock(".home-na-c.is-overdue {", overrideAt);
    expect(rule).toContain("color: var(--red)");
    expect(resolveDark("--red")).toBe("#de8f8f");
    expect(contrast(resolveDark("--red"), darkCard)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(resolveDark("--red"), darkCard)).toBeCloseTo(7.27, 1);
    // Light fence: the base rule keeps the hard-coded light red.
    expect(ruleBlock(".home-na-c.is-overdue {")).toContain("color: #b91c1c");
  });

  it("overview avatar: white on var(--text) flips near-white in dark; the tile takes --grey-200", () => {
    const base = ruleBlock(".overview-avatar {");
    expect(base).toContain("background: var(--text)");
    expect(base).toContain("color: #fff");
    // In dark, --text resolves to the light ink colour — white initials on
    // it would vanish (1.17:1). The dark override darkens the TILE instead.
    expect(resolveDark("--text")).toBe("#e9edf5");
    expect(contrast("#ffffff", resolveDark("--text"))).toBeCloseTo(1.17, 1);
    expect(contrast("#ffffff", resolveDark("--text"))).toBeLessThan(4.5);
    const rule = ruleBlock(".overview-avatar {", overrideAt);
    expect(rule).toContain("background: var(--grey-200)");
    expect(resolveDark("--grey-200")).toBe("#232b3b");
    expect(contrast("#ffffff", resolveDark("--grey-200"))).toBeGreaterThanOrEqual(4.5);
  });

  it("the #8a8a8a chart labels already clear 4.5:1 on every dark surface — no override needed", () => {
    for (const bg of [darkBg, darkCard, darkRaised]) {
      expect(contrast("#8a8a8a", bg)).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast("#8a8a8a", darkCard)).toBeCloseTo(5.24, 1);
    expect(ruleBlock(".home-sales-yl {")).toContain("color: #8a8a8a");
    expect(ruleBlock(".home-sales-ml {")).toContain("color: #8a8a8a");
    // Same hex, same pass. (The .home-change-none rule is currently not
    // referenced by any component; it is censused here all the same.)
    expect(ruleBlock(".home-change-none {")).toContain("color: #8a8a8a");
  });

  it(".alert.warn: the hard-coded light amber already has its dark override", () => {
    expect(ruleBlock(".alert.warn {")).toContain("color: #92400e");
    expect(contrast(resolveDark("--amber"), resolveDark("--amber-bg"))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(resolveDark("--amber"), resolveDark("--amber-bg"))).toBeCloseTo(7.08, 1);
  });

  it("own-background pairs: hard-coded text on its own background clears 4.5:1", () => {
    // [selector, colour declaration, background declaration, fg hex, bg hex]
    const pairs: [string, string, string, string, string][] = [
      [".avatar.dark {", "color: #fff", "background: #0a0a0a", "#ffffff", "#0a0a0a"],
      [".btn {", "color: #fff", "background: var(--blue)", "#ffffff", resolveDark("--blue")],
      [".filter-chip.active {", "color: #fff", "background: var(--blue)", "#ffffff", resolveDark("--blue")],
      [".books-nav .pill-tab.active {", "color: #fff", "background: var(--blue)", "#ffffff", resolveDark("--blue")],
      [".home-db div {", "color: #fff", "background: var(--blue)", "#ffffff", resolveDark("--blue")],
      [".quote-lot-badge {", "color: #fff", "background: var(--blue)", "#ffffff", resolveDark("--blue")],
      [".home-sales-tip {", "color: #fff", "background: #0a0a0a", "#ffffff", "#0a0a0a"],
      [".quote-tab-badge {", "color: #404040", "background: #f1f2f4", "#404040", "#f1f2f4"],
      [".quote-tg-wh {", "color: #1d4ed8", "background: #eff6ff", "#1d4ed8", "#eff6ff"],
      [".alert.wh-not-set {", "color: #111827", "background: #f3f4f6", "#111827", "#f3f4f6"],
      [".home-na-i {", "color: #404040", "background: #f5f5f5", "#404040", "#f5f5f5"],
      [".home-na-i.is-overdue {", "color: #b91c1c", "background: #fef2f2", "#b91c1c", "#fef2f2"],
      [".home-chip-up {", "color: #1d4ed8", "background: #eff6ff", "#1d4ed8", "#eff6ff"],
    ];
    for (const [selector, fgDecl, bgDecl, fg, bg] of pairs) {
      const block = ruleBlock(selector);
      expect(block, selector).toContain(fgDecl);
      expect(block, selector).toContain(bgDecl);
      expect(contrast(fg, bg), selector).toBeGreaterThanOrEqual(4.5);
    }
    // .home-chip-muted shares the .home-chip-down rule (own pair, passing).
    const down = ruleBlock(".home-chip-down,");
    expect(down).toContain(".home-chip-muted");
    expect(down).toContain("color: #525252");
    expect(down.toLowerCase()).toContain("background: #f3f4f6");
    expect(contrast("#525252", "#f3f4f6")).toBeGreaterThanOrEqual(4.5);
    // .quote-wh-pct-suffix renders inside .quote-tg-wh, on its #eff6ff.
    expect(ruleBlock(".quote-wh-pct-suffix {")).toContain("color: #1d4ed8");
    expect(contrast("#1d4ed8", "#eff6ff")).toBeGreaterThanOrEqual(4.5);
  });

  it("print-only colours sit on paper in both modes and keep their light hexes", () => {
    const paper = "#ffffff";
    // [selector, colour declaration, fg hex expanded] — all on paper.
    const printPairs: [string, string, string][] = [
      [".print-page {", "color: #111", "#111111"],
      [".print-meta th {", "color: #555", "#555555"],
      [".print-label {", "color: #555", "#555555"],
      [".pp-label-inline {", "color: #444", "#444444"],
      [".pp-party-contact-bits {", "color: #555", "#555555"],
      [".pp-item-detail {", "color: #555", "#555555"],
      [".pp-part-spec {", "color: #374151", "#374151"],
      [".pp-totals th {", "color: #333", "#333333"],
      [".pp-schedule-table th {", "color: #333", "#333333"],
      [".pp-sign-field {", "color: #555", "#555555"],
      [".pp-tax-line {", "color: #444", "#444444"],
      [".pp-contact-line {", "color: #444", "#444444"],
    ];
    for (const [selector, decl, fg] of printPairs) {
      expect(ruleBlock(selector), selector).toContain(decl);
      expect(contrast(fg, paper), selector).toBeGreaterThanOrEqual(4.5);
    }
    // The signatory name/position/date/hint group shares one rule.
    expect(ruleBlock(".pp-sign-name,")).toContain("color: #555");
    // White print bands: text sits on the --pp-navy band, not on paper.
    expect(css).toContain("--pp-navy: #0d1526");
    expect(ruleBlock(".pp-items thead th {")).toContain("color: #fff");
    expect(ruleBlock(".pp-total-emph th,")).toContain("color: #fff");
    expect(contrast("#ffffff", "#0d1526")).toBeGreaterThanOrEqual(4.5);
    // @page running footers/headers print on paper too.
    expect(contrast("#525252", paper)).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#737373", paper)).toBeGreaterThanOrEqual(4.5);
    // DOCUMENTED EXCEPTION, deliberately not fixed: .pp-faint #777 on
    // paper computes 4.48:1 — a hair under the bar, but it never renders
    // on a dark surface (paper in both modes, finding-1286 pin), a dark
    // override cannot reach it, and moving the light hex would change
    // printed output. Locked at its measured value so any change to it
    // is a deliberate act, not drift.
    expect(ruleBlock(".pp-faint {")).toContain("color: #777");
    expect(contrast("#777777", paper)).toBeCloseTo(4.48, 1);
  });
});

describe("P2-E fix round S-C: the override block is screen-scoped", () => {
  it("opens with @media screen and (prefers-color-scheme: dark), so app-screen prints stay light", () => {
    const overrideAt = css.indexOf("P2-E dark polish (R2 code census defects)");
    expect(overrideAt).toBeGreaterThan(-1);
    const mediaAt = css.indexOf("@media", overrideAt);
    // Without `screen`, a dark-mode browser printing an app screen
    // itself would resolve these colours for white paper and wash
    // the text out. (The dark :root token block is a different,
    // pre-existing block and is out of this fix's scope.)
    expect(css.slice(mediaAt, mediaAt + 46)).toBe("@media screen and (prefers-color-scheme: dark)");
    expect(css).toContain("Fix round S-C: the block is SCREEN-scoped");
  });
});
