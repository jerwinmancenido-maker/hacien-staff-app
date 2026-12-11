// PR-A — print brand block: letterhead settle gate, brand fallback swap,
// dark-preview plate, and print re-pin.
//
// The unit project runs in node without a DOM (repo convention), so the
// behaviour is pinned at three levels: the pure mount/error discriminators
// and the settled store (the exact decision logic the leaf runs in the
// browser), static markup of the letterhead + Print button, and source/CSS
// pins for the wiring the node tests cannot execute.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { CompanyLetterhead } from "@/components/docs/CompanyLetterhead";
import { PrintButton } from "@/components/docs/PrintButton";
import {
  getLetterheadSettled,
  letterheadErrorAction,
  letterheadMountAction,
  resetLetterheadSettled,
  setLetterheadSettled,
} from "@/components/docs/letterhead-settled";
import { BRAND_LETTERHEAD_LOGO } from "@/lib/print/company";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const css = read("src/app/globals.css");

const company = {
  registeredName: "HACIEN Sample Trading Co.",
  tradeName: "HACIEN",
  tin: "123-456-789-000",
  address: "Unit 1, Sample St.",
  phone: "",
  email: "billing@example.com",
  website: "",
  logoUrl: "/files/company-logo",
};

describe("letterhead mount check (exact PR-A conclusions)", () => {
  it("uploaded logo present and still loading → wait (unsettled)", () => {
    expect(letterheadMountAction({ complete: false, naturalWidth: 0, showingBrand: false })).toBe("wait");
  });

  it("already-cached uploaded image (complete + decoded) → settle on mount", () => {
    expect(letterheadMountAction({ complete: true, naturalWidth: 512, showingBrand: false })).toBe("settle");
  });

  it("uploaded logo erroring before hydration (complete but broken) → swap, never settle directly", () => {
    expect(letterheadMountAction({ complete: true, naturalWidth: 0, showingBrand: false })).toBe("swap");
  });

  it("truncated logo file (valid header, broken body — browser cannot decode) → swap fires", () => {
    // The route magic sniff passes this file; the browser decode is the
    // ground truth and reports complete with naturalWidth 0.
    expect(letterheadMountAction({ complete: true, naturalWidth: 0, showingBrand: false })).toBe("swap");
  });

  it("brand SVG already complete before hydration → settles on mount, no naturalWidth condition", () => {
    // /brand/logo-full.svg is a viewBox-only SVG: naturalWidth can be 0
    // while fully loaded.
    expect(letterheadMountAction({ complete: true, naturalWidth: 0, showingBrand: true })).toBe("settle");
  });

  it("brand logo not complete at mount → wait for its load event", () => {
    expect(letterheadMountAction({ complete: false, naturalWidth: 0, showingBrand: true })).toBe("wait");
  });
});

describe("letterhead error path", () => {
  it("uploaded logo failing to load → brand fallback swap fires", () => {
    expect(letterheadErrorAction(false)).toBe("swap");
  });

  it("brand logo itself failing → settle (fail-open, no second swap)", () => {
    expect(letterheadErrorAction(true)).toBe("settle");
  });
});

describe("settled store (Print gate)", () => {
  beforeEach(() => {
    resetLetterheadSettled();
  });

  it("starts unsettled — Print is blocked until the letterhead settles", () => {
    expect(getLetterheadSettled()).toBe(false);
  });

  it("delayed logo response past the Print click → still unsettled until the settle lands", () => {
    expect(getLetterheadSettled()).toBe(false);
    setLetterheadSettled();
    expect(getLetterheadSettled()).toBe(true);
  });

  it("soft navigation: page A settles → page B mount resets → B blocked until B settles", () => {
    setLetterheadSettled(); // page A settled
    expect(getLetterheadSettled()).toBe(true);
    resetLetterheadSettled(); // page B leaf mounts: reset before its mount check
    expect(getLetterheadSettled()).toBe(false); // B delayed logo: Print disabled on B
    setLetterheadSettled(); // B own letterhead settles
    expect(getLetterheadSettled()).toBe(true);
  });

  it("uploaded logo erroring before hydration: swap leaves the gate closed until the brand load settles it", () => {
    expect(letterheadMountAction({ complete: true, naturalWidth: 0, showingBrand: false })).toBe("swap");
    expect(getLetterheadSettled()).toBe(false);
    setLetterheadSettled(); // brand image onLoad after the swap
    expect(getLetterheadSettled()).toBe(true);
  });
});

describe("letterhead rendering", () => {
  it("uploaded logo present: renders the uploaded src as a custom logo", () => {
    const markup = renderToStaticMarkup(createElement(CompanyLetterhead, { company }));
    expect(markup).toContain(`src="/files/company-logo"`);
    expect(markup).toContain(`data-brand-logo="custom"`);
  });

  it("no uploaded logo: brand fallback unchanged", () => {
    const markup = renderToStaticMarkup(
      createElement(CompanyLetterhead, { company: { ...company, logoUrl: BRAND_LETTERHEAD_LOGO } }),
    );
    expect(markup).toContain(`src="${BRAND_LETTERHEAD_LOGO}"`);
    expect(markup).toContain(`data-brand-logo="full"`);
    expect(markup).toContain(`alt="HACIEN"`);
  });

  it("the logo sits inside the clearspace element the preview plate styles", () => {
    const markup = renderToStaticMarkup(createElement(CompanyLetterhead, { company }));
    expect(markup).toContain("pp-logo-clearspace");
  });

  it("composed: dark uploaded logo errors in dark preview → brand logo on the plate", () => {
    expect(letterheadErrorAction(false)).toBe("swap");
    const markup = renderToStaticMarkup(
      createElement(CompanyLetterhead, { company: { ...company, logoUrl: BRAND_LETTERHEAD_LOGO } }),
    );
    expect(markup).toMatch(/pp-logo-clearspace[^>]*>[\s\S]*?src="\/brand\/logo-full\.svg"/);
    expect(css).toMatch(/@media screen \{[^}]*\.pp-logo-clearspace \{[^}]*background: #fff/);
  });
});

describe("PrintButton gate wiring", () => {
  it("renders disabled with the Loading letterhead… hint INSIDE the button while unsettled", () => {
    const markup = renderToStaticMarkup(createElement(PrintButton, {}));
    expect(markup).toContain("disabled");
    const button = markup.slice(markup.indexOf("<button"), markup.indexOf("</button>"));
    expect(button).toContain("Loading letterhead…");
    expect(button).toContain("no-print");
  });

  it("leaf + button share the settled store (source pin)", () => {
    const leaf = read("src/components/docs/LetterheadLogo.tsx");
    const button = read("src/components/docs/PrintButton.tsx");
    expect(leaf).toContain("resetLetterheadSettled()");
    expect(leaf).toContain("letterheadMountAction");
    expect(leaf).toContain("BRAND_LETTERHEAD_LOGO");
    expect(button).toContain("useSyncExternalStore");
    expect(button).toContain("subscribeLetterheadSettled");
  });

  it("CompanyLetterhead renders the logo through the LetterheadLogo leaf (source pin)", () => {
    const letterhead = read("src/components/docs/CompanyLetterhead.tsx");
    expect(letterhead).toContain("<LetterheadLogo");
  });
});

describe("preview plate, dark header text, and print re-pin (CSS)", () => {
  it("dark-artwork logo in dark preview: light backing plate exists in screen preview", () => {
    expect(css).toMatch(/@media screen \{\s*\.pp-logo-clearspace \{\s*background: #fff/);
  });

  it("preview header text (title, document number) is lifted in dark preview only", () => {
    const dark = css.slice(css.indexOf("@media screen and (prefers-color-scheme: dark) {\n  .pp-title-block h1"));
    expect(dark).toContain(".pp-docnum-value");
    expect(dark.slice(0, dark.indexOf("}"))).toContain("color: #e9edf5");
  });

  it("dark lift block sits AFTER the base title/docnum rules it overrides (cascade order is load-bearing)", () => {
    // The lift selectors only TIE the base rules on specificity, so source
    // order decides the cascade: at its original position ahead of the base
    // rules the lift was dead CSS and the dark preview rendered the title
    // and number navy-on-dark, while the colour census stayed green (it
    // counts declarations, not cascade outcomes). This pin makes that
    // exact regression a test failure.
    const liftAt = css.indexOf("@media screen and (prefers-color-scheme: dark) {\n  .pp-title-block h1");
    expect(liftAt).toBeGreaterThan(-1);
    const lastBaseAt = Math.max(
      css.indexOf("\n.pp-title-block h1 {"),
      css.indexOf("\n.pp-docnum-label {"),
      css.indexOf("\n.pp-docnum-value {"),
      css.indexOf("\n.pp-title-sub {"),
      css.indexOf("\n.pp-docnum-sub {"),
    );
    expect(lastBaseAt).toBeGreaterThan(-1);
    expect(liftAt).toBeGreaterThan(lastBaseAt);
  });

  it("@media print re-pins .pp-page background and --pp-* tokens dark-on-light", () => {
    const printBlock = css.slice(css.indexOf("PR-A print separation"));
    expect(printBlock).toContain("@media print");
    expect(printBlock).toContain(".pp-page");
    expect(printBlock).toContain("background: #fff");
    expect(printBlock).toContain("--pp-navy: #0d1526");
    expect(printBlock).toContain("--pp-ink: #0a0a0a");
  });

  it("@media print removes the plate (no grey box on paper)", () => {
    const printBlock = css.slice(css.indexOf("PR-A print separation"));
    expect(printBlock).toMatch(/\.pp-logo-clearspace \{\s*background: transparent/);
  });
});

describe("print surface census (every surface through CompanyLetterhead + gated PrintButton)", () => {
  const shellPages = [
    "src/app/print/quotes/[id]/page.tsx",
    "src/app/print/sales-orders/[id]/page.tsx",
    "src/app/print/billings/[id]/page.tsx",
    "src/app/print/collections/[id]/page.tsx",
    "src/app/print/purchase-orders/[id]/page.tsx",
    "src/app/print/expenses/[id]/page.tsx",
    "src/app/print/receiving-reports/[id]/page.tsx",
    "src/app/print/supplier-payments/[id]/page.tsx",
    "src/app/print/statements/[customerId]/page.tsx",
    "src/app/print/supplier-statements/[supplierId]/page.tsx",
  ];
  it("PrintShell surfaces: letterhead via ProfessionalPrintDocument → CompanyLetterhead; button via PrintShell", () => {
    for (const page of shellPages) expect(read(page), page).toContain("PrintShell");
    expect(read("src/components/docs/PrintShell.tsx")).toContain("<PrintButton");
    expect(read("src/components/docs/ProfessionalPrintDocument.tsx")).toContain("<CompanyLetterhead");
  });

  it("packing-list attachment: own gated PrintButton + PackingListDocument → CompanyLetterhead", () => {
    expect(read("src/app/print/deliveries/[id]/attachment/page.tsx")).toContain("<PrintButton");
    expect(read("src/components/docs/PackingListDocument.tsx")).toContain("<CompanyLetterhead");
  });

  it("book/tax surfaces: own gated PrintButton + CompanyLetterhead directly", () => {
    for (const page of [
      "src/app/print/books/[register]/page.tsx",
      "src/app/print/books/tax/2307-received/page.tsx",
      "src/app/print/books/tax/ewt-withheld/page.tsx",
      "src/app/print/books/tax/income/page.tsx",
      "src/app/print/books/tax/sales-summary/page.tsx",
    ]) {
      const src = read(page);
      expect(src, page).toContain("<PrintButton");
      expect(src, page).toContain("<CompanyLetterhead");
    }
  });
});
