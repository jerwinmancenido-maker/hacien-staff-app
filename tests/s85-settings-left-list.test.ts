// S-85: Settings page redesign — a left list of sections, each a clean card
// with short plain help text, the same 2-column field grid, and Save in the
// sticky top bar. Source tests (same pattern as S-66/S-71/S-84).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { desktopCss } from "./desktop-css";

const page = readFileSync("src/app/(app)/settings/page.tsx", "utf8");
// PR 2: the shell frame (nav, layout, intro) renders through the catalog
// renderer now — its markup lives in render.tsx; page.tsx keeps the
// section data and bodies.
const render = readFileSync("src/lib/settings/catalog/render.tsx", "utf8");
const css = desktopCss(readFileSync("src/app/globals.css", "utf8"));
const form = (f: string) => readFileSync(`src/app/(app)/settings/${f}`, "utf8");

const SECTIONS = [
  "Company and letterhead",
  "Documents and numbering",
  "Quote terms",
  "Tax and BIR",
  "Invoice booklet",
  "Users and roles",
  "Audit log",
];

describe("S-85 settings left list", () => {
  it("lists the seven sections in a left nav, not top pill tabs", () => {
    for (const label of SECTIONS) expect(page).toContain(`label: "${label}"`);
    expect(render).toContain('className="settings-nav"');
    expect(render).toContain('className="settings-layout"');
    expect(page).not.toContain("PillTabs");
    expect(page).not.toContain("settings-pill-tabs");
  });

  it("keeps old ?tab= keys resolving to their section", () => {
    for (const [old, section] of [
      ["print", "company"],
      ["features", "company"],
      ["numbering", "documents"],
      ["approval", "quote-terms"],
      ["lists", "quote-terms"],
      ['"tax-calendar"', "tax"],
      ["withholding", "tax"],
      ["billing", "booklet"],
      ["changelog", "audit"],
    ]) {
      expect(page).toContain(`${old}: "${section}"`);
    }
  });

  it("shows a short plain help line per section", () => {
    expect(render).toContain("settings-section-intro");
    expect(page).toContain("Records are never deleted.");
  });

  it("lays the nav beside full-width content and stacks on narrow screens", () => {
    expect(css).toContain(".settings-layout {");
    expect(css).toContain("grid-template-columns: 220px minmax(0, 1fr);");
    expect(css).toContain(".settings-layout .settings-page {\n  max-width: none;");
    expect(css).toContain(".settings-nav {");
    expect(css).toContain("@media (max-width: 768px) {");
  });
});

describe("S-85 Save in the sticky top bar", () => {
  it.each(["SettingsForm.tsx"])("%s has Save in a top bar", (f) => {
    const src = form(f);
    expect(src).toContain('className="edit-topbar"');
    expect(src).toContain('type="submit"');
  });

  it("NumberingForm.tsx carries the catalog StickySaveBar instead (Settings PR 10)", () => {
    // The plan supersedes the top-bar save for THIS form (plan §8
    // PR 10, O1): the card's save sits in the catalog StickySaveBar
    // at its foot, with its scope label. The top bar itself stays —
    // it carries the "Changes apply to new documents only." note —
    // but holds no button; the bar renders the form's only submit.
    const src = form("NumberingForm.tsx");
    expect(src).toContain('className="edit-topbar"');
    expect(src).not.toContain('type="submit"');
    expect(src).toContain("StickySaveBar");
    expect(src).toContain('scopeLabel="Saves Numbering only"');
  });

  it("PrintCompanyForm.tsx carries the catalog StickySaveBar instead (Settings PR 7)", () => {
    // The plan supersedes the top bar for THIS form (plan §8 PR 7,
    // O1): the card's save sits in the catalog StickySaveBar at its
    // foot, with its scope label. The other forms keep their top
    // bars until their own card PRs move them.
    const src = form("PrintCompanyForm.tsx");
    expect(src).not.toContain('className="edit-topbar"');
    expect(src).toContain("StickySaveBar");
    expect(src).toContain('scopeLabel="Saves Print & company only"');
  });

  it("UserForm.tsx carries FormActions at the bottom instead (Settings PR 3)", () => {
    // The plan supersedes the top bar for THIS form only (§6.4, O10):
    // the Add/Edit user submit sits at the bottom with a Cancel that
    // returns to the real list route. The other forms keep their top
    // bars until their own card PRs move them.
    const src = form("UserForm.tsx");
    expect(src).not.toContain('className="edit-topbar"');
    expect(src).toContain("FormActions");
    expect(src).toContain('cancelHref="/settings?tab=users"');
  });

  it("TaxCalendarForm.tsx and WithholdingForm.tsx carry the catalog StickySaveBar instead (Settings PR 5)", () => {
    // The plan supersedes the top bar for THESE forms (plan §8 PR 5,
    // O1): each card's save sits in the catalog StickySaveBar at its
    // foot, with its scope label. The other forms keep their top bars
    // until their own card PRs move them.
    for (const [f, label] of [
      ["TaxCalendarForm.tsx", "Saves Tax calendar only"],
      ["WithholdingForm.tsx", "Saves Withholding rates only"],
    ] as const) {
      const src = form(f);
      expect(src).not.toContain('className="edit-topbar"');
      expect(src).toContain("StickySaveBar");
      expect(src).toContain(`scopeLabel="${label}"`);
    }
  });

  it("forms other than Withholding no longer have a bottom Save bar", () => {
    for (const f of ["SettingsForm.tsx", "NumberingForm.tsx", "PrintCompanyForm.tsx", "TaxCalendarForm.tsx"]) {
      expect(form(f)).not.toContain("form-actions");
    }
  });

  it("Withholding keeps its bottom Add rate button; Save sits in its StickySaveBar (Settings PR 5)", () => {
    const src = form("WithholdingForm.tsx");
    expect(src).toContain("Add rate");
    expect(src).not.toContain('className="edit-topbar"');
    expect(src).toContain("StickySaveBar");
  });

  it("the 2-column field grid is unchanged", () => {
    expect(form("SettingsForm.tsx")).toContain('className="form-grid"');
    expect(css).toContain(".settings-page .form-grid,");
  });
});
