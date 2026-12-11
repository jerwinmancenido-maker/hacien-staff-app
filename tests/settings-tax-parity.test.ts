/**
 * Render parity + adoption proofs — Settings PR 5 (plan §8): Tax and BIR.
 *
 * BASELINE (captured before replacement, per §8's baseline duty): the
 * golden posted-field maps below were recorded from the CONVENTIONAL
 * rendering at base 287a279f — the Tax year field array transcribed
 * verbatim from the settings page at that base, and the two bespoke
 * forms' posted names/values as their base sources construct them.
 * The converted surfaces are asserted against the SAME golden maps: a
 * converted card must post what the conventional card posts — every
 * field, including the pinned baseVersionId — and nothing else.
 *
 * HIGH RISK fence (§8, §6.2): this PR is display only. Nothing here
 * touches a rate value, a tax computation or a save parser; the
 * withholding golden pins the exact rows JSON the form posts, so a
 * changed rate payload fails this file.
 *
 * Named deliberate deltas (asserted explicitly, never absorbed):
 * - Books of accounts type (O10): the conventional "" option is
 *   labelled "Not chosen yet (date to confirm)"; the spec side renders
 *   SelectField.unsetLabel "Not chosen yet" (the PR 0 census resolved
 *   §9.5: the parenthetical belongs to the tax calendar's books
 *   obligation, not this field). The POSTED value is "" on both sides.
 * - Non-VAT limit (O2): the spec side's MoneyField DISPLAYS the
 *   grouped value; it posts the same raw peso string.
 * - Each converted card gains its StickySaveBar scope line (O1) and
 *   loses the top "Save changes" button (R-O1: one save per card).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/settings",
  useSearchParams: () => new URLSearchParams("tab=tax"),
}));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SettingsForm, type FieldSpec } from "@/app/(app)/settings/SettingsForm";
import { TaxCalendarForm, dueDayBlankKind, dueMonthBlankKind } from "@/app/(app)/settings/TaxCalendarForm";
import { WithholdingForm, type RateRow } from "@/app/(app)/settings/WithholdingForm";
import { taxYearModel } from "@/app/(app)/settings/tax-model";
import { SETTINGS_CATALOG, type SurfaceSpec } from "@/lib/settings/catalog/catalog";
import { SpecSurface } from "@/lib/settings/catalog/render";
import { validateSpec } from "@/lib/settings/catalog/validate";
import { taxYearSpec, taxYearTabSpec } from "@/lib/settings/catalog/specs/tax-year";
import { TAX_CALENDAR_SPEC } from "@/lib/settings/catalog/specs/tax-calendar";
import { WITHHOLDING_SPEC } from "@/lib/settings/catalog/specs/withholding";
import { SETTINGS_LABELS, type Settings } from "@/lib/settings/schema";
import { formatPeso } from "@/lib/format";
import {
  BOOKS_OF_ACCOUNTS_TYPE_LABELS,
  INCOME_TAX_METHOD_LABELS,
} from "@/lib/tax/calendar-constants";
import { formatHolidayLines } from "@/lib/tax/holidays";
import { incomeTaxMethodForYear, incomeTaxMethodSelectYears } from "@/lib/tax/income-tax-method";
import {
  TAX_CALENDAR_OBLIGATIONS,
  defaultTaxCalendarSettings,
  type TaxCalendarObligationKey,
} from "@/lib/tax/calendar-obligations";
import { DataTable } from "@/components/DataTable";
import type { FormState } from "@/lib/validation/forms";
import { extractFormFields, extractText } from "./settings-parity-harness";

const noopAction = async (): Promise<FormState> => ({ ok: true });
const VERSION_ID = "v-fixture-5";
const check = (on: boolean): string[] => (on ? ["false", "true"] : ["false"]);

function expectGolden(actual: Map<string, string[]>, golden: Map<string, string[]>) {
  for (const [name, values] of golden) {
    expect(actual.get(name), `posts ${name}`).toEqual(values);
  }
  for (const name of actual.keys()) {
    expect(golden.has(name), `no extra posted field ${name}`).toBe(true);
  }
}

// ---------------------------------------------------------------- tax year

const TAX_YEAR: Settings["taxYear"] = {
  year: 2026,
  nonVatLimit: 3000000,
  isVatRegistered: false,
  warnFirstPct: 70,
  warnSecondPct: 90,
  incomeTaxMethod: "EIGHT_PERCENT",
  incomeTaxMethodsByYear: { "2025": "EIGHT_PERCENT", "2027": "GRADUATED" },
  holidays: [{ ymd: "2026-01-01", kind: "regular", name: "New Year's Day" }],
  booksType: null,
};
const METHOD_YEARS = incomeTaxMethodSelectYears(TAX_YEAR.year, TAX_YEAR.incomeTaxMethodsByYear);

// The conventional field array, transcribed from page.tsx at base
// 287a279f (the exact array the page passed SettingsForm).
function taxYearFields(t: Settings["taxYear"]): FieldSpec[] {
  return [
    { name: "year", label: "Tax year", kind: "number", value: t.year },
    {
      name: "incomeTaxMethodsByYearPrior",
      label: "method prior",
      kind: "hidden",
      value: JSON.stringify(t.incomeTaxMethodsByYear ?? {}),
    },
    {
      name: "methodByYearYears",
      label: "method years",
      kind: "hidden",
      value: incomeTaxMethodSelectYears(t.year, t.incomeTaxMethodsByYear ?? {}).join(","),
    },
    ...incomeTaxMethodSelectYears(t.year, t.incomeTaxMethodsByYear ?? {}).map((y) => ({
      name: `methodByYear.${y}`,
      label: `Income tax method — ${y}${y === t.year ? " (active tax year)" : ""}`,
      kind: "select" as const,
      value: incomeTaxMethodForYear(t, y),
      options: [
        { value: "EIGHT_PERCENT", label: INCOME_TAX_METHOD_LABELS.EIGHT_PERCENT },
        { value: "GRADUATED", label: INCOME_TAX_METHOD_LABELS.GRADUATED },
      ],
      hint:
        y === t.year
          ? "Seed: 2026 = 8%; 2027 onward defaults to Graduated. On 8%, 2551Q is hidden and the annual return is 1701A. On Graduated, 2551Q is quarterly (25 days after quarter end) and annual is 1701 or 1701A."
          : "Saving another year’s method leaves other years untouched.",
      group: "Income tax method by year",
    })),
    {
      name: "booksType",
      label: "Books of accounts type",
      kind: "select",
      value: t.booksType ?? "",
      options: [
        { value: "", label: "Not chosen yet (date to confirm)" },
        { value: "loose_leaf", label: BOOKS_OF_ACCOUNTS_TYPE_LABELS.loose_leaf },
        { value: "computerized", label: BOOKS_OF_ACCOUNTS_TYPE_LABELS.computerized },
      ],
      hint: "Loose-leaf due Jan 15; computerized due Jan 30 — both rolled to the next working day when they fall on a weekend or holiday.",
    },
    {
      name: "isVatRegistered",
      label: "Company is VAT-registered",
      kind: "checkbox",
      value: t.isVatRegistered,
      hint: "Off today — the company is NON-VAT on the 8% income-tax option. This records the tax posture in one place; check with your accountant before changing it.",
    },
    { name: "nonVatLimit", label: "Non-VAT sales limit", kind: "number", value: t.nonVatLimit, prefix: "₱", hint: `Now ${formatPeso(t.nonVatLimit)}` },
    { name: "warnFirstPct", label: "First warning at", kind: "number", value: t.warnFirstPct, suffix: "% of the limit" },
    { name: "warnSecondPct", label: "Second warning at", kind: "number", value: t.warnSecondPct, suffix: "% of the limit" },
    {
      name: "holidays",
      label: "Holiday list (YYYY-MM-DD [regular|special] [name])",
      kind: "lines",
      value: formatHolidayLines(t.holidays ?? []),
      hint: "Editable. Seeded with 2026 only — add 2025 / 2027 (and later) yourself; the calendar warns when a year has no holidays. Due dates on a weekend or holiday move to the next working day (RMC 65-2016).",
      full: true,
    },
  ];
}

const GOLDEN_TAX_YEAR = new Map<string, string[]>([
  ["baseVersionId", [VERSION_ID]],
  ["year", ["2026"]],
  ["incomeTaxMethodsByYearPrior", [JSON.stringify(TAX_YEAR.incomeTaxMethodsByYear)]],
  ["methodByYearYears", ["2025,2026,2027"]],
  ["methodByYear.2025", ["EIGHT_PERCENT"]],
  ["methodByYear.2026", ["EIGHT_PERCENT"]],
  ["methodByYear.2027", ["GRADUATED"]],
  ["booksType", [""]],
  ["isVatRegistered", check(false)],
  ["nonVatLimit", ["3000000"]],
  ["warnFirstPct", ["70"]],
  ["warnSecondPct", ["90"]],
  ["holidays", ["2026-01-01 regular New Year's Day"]],
]);

function specTaxYearCard(t: Settings["taxYear"]): string {
  const years = incomeTaxMethodSelectYears(t.year, t.incomeTaxMethodsByYear ?? {});
  return renderToStaticMarkup(
    createElement(SettingsForm, {
      title: "Tax year",
      label: SETTINGS_LABELS.taxYear,
      versionId: VERSION_ID,
      action: noopAction,
      spec: taxYearTabSpec(years, t.year, `Now ${formatPeso(t.nonVatLimit)}`),
      model: taxYearModel(t, years),
      hiddenFields: [
        { name: "incomeTaxMethodsByYearPrior", value: JSON.stringify(t.incomeTaxMethodsByYear ?? {}) },
        { name: "methodByYearYears", value: years.join(",") },
      ],
    }),
  );
}

describe("Tax year parity (base 287a279f)", () => {
  it("baseline: the conventional card posts the golden map", () => {
    const html = renderToStaticMarkup(
      createElement(SettingsForm, {
        title: "Tax year",
        label: SETTINGS_LABELS.taxYear,
        versionId: VERSION_ID,
        action: noopAction,
        fields: taxYearFields(TAX_YEAR),
      }),
    );
    expectGolden(extractFormFields(html), GOLDEN_TAX_YEAR);
    // The conventional side of the O10 delta: the unset option's label.
    expect(extractText(html)).toContain("Not chosen yet (date to confirm)");
  });

  it("spec: the converted card posts the same golden map", () => {
    const html = specTaxYearCard(TAX_YEAR);
    expectGolden(extractFormFields(html), GOLDEN_TAX_YEAR);
    const text = extractText(html);
    // O10 delta, spec side: the unset label without the parenthetical.
    expect(text).toContain("Not chosen yet");
    expect(text).not.toContain("(date to confirm)");
    // O2: the MoneyField displays the grouped value.
    expect(html).toContain("3,000,000");
    // O1: the bar, scoped; the top button stepped aside.
    expect(text).toContain("Saves Tax year only");
    expect(html).toContain("sticky-save-bar");
    // The host's topbar survives only as the documents-only footer
    // line — its save button stepped aside for the bar (R-O1).
    const topbar = html.slice(html.indexOf("edit-topbar"), html.indexOf("form-grid"));
    expect(topbar).toContain("Changes apply to new documents only.");
    expect(topbar).not.toContain("<button");
    // Every conventional label and hint survives.
    for (const words of [
      "Tax year",
      "Income tax method by year",
      "Income tax method — 2025",
      "Income tax method — 2026 (active tax year)",
      "Income tax method — 2027",
      "Books of accounts type",
      "Company is VAT-registered",
      "Non-VAT sales limit",
      "First warning at",
      "Second warning at",
      "Holiday list (YYYY-MM-DD [regular|special] [name])",
      `Now ${formatPeso(TAX_YEAR.nonVatLimit)}`,
      "% of the limit",
    ]) {
      expect(text, `shows ${words}`).toContain(words);
    }
  });

  it("spec: a chosen books type and VAT-on post their values", () => {
    const t: Settings["taxYear"] = { ...TAX_YEAR, booksType: "computerized", isVatRegistered: true };
    const fields = extractFormFields(specTaxYearCard(t));
    expect(fields.get("booksType")).toEqual(["computerized"]);
    expect(fields.get("isVatRegistered")).toEqual(check(true));
  });

  it("the tax-year specs validate clean", () => {
    expect(validateSpec(taxYearSpec(METHOD_YEARS, 2026, "Now ₱3,000,000.00"), SETTINGS_CATALOG)).toEqual([]);
    expect(validateSpec(taxYearTabSpec(METHOD_YEARS, 2026, "Now ₱3,000,000.00"), SETTINGS_CATALOG)).toEqual([]);
    expect(validateSpec(TAX_CALENDAR_SPEC, SETTINGS_CATALOG)).toEqual([]);
  });
});

// -------------------------------------------------------------- withholding

const RATE_ROWS: RateRow[] = [
  { id: "wr-1", code: "GOV_GOODS_1", label: "Government goods 1% (WI640)", lineKind: "GOODS", atcCode: "WI640", ratePct: "1", active: true, note: "verify with BIR" },
  { code: "", label: "", lineKind: "GOODS", atcCode: "", ratePct: "", active: true, note: "verify with BIR" },
];

describe("Withholding adoption (D1 + O1)", () => {
  const html = renderToStaticMarkup(
    createElement(WithholdingForm, { rows: RATE_ROWS, versionId: VERSION_ID, action: noopAction }),
  );

  it("posts exactly the base form's payload: baseVersionId + the rows JSON, byte for byte", () => {
    const golden = new Map<string, string[]>([
      ["baseVersionId", [VERSION_ID]],
      ["rows", [JSON.stringify(RATE_ROWS)]],
    ]);
    expectGolden(extractFormFields(html), golden);
  });

  it("renders through the shared DataTable with the editor's hooks intact", () => {
    expect(html).toContain("table-wrap edit-table withholding-settings-table");
    expect(html).toContain('aria-label="Withholding rates"');
    // No sort buttons in the header: sorting would desync the
    // index-based row editing.
    const thead = html.slice(html.indexOf("<thead>"), html.indexOf("</thead>"));
    expect(thead).not.toContain("<button");
    for (const cls of ["col-code", "col-label", "col-applies", "col-atc", "col-rate", "col-active", "col-note"]) {
      expect(html, `column ${cls}`).toContain(cls);
    }
    for (const aria of ["Code", "Label", "Applies to", "ATC code", "Rate percent", "Active", "Note"]) {
      expect(html, `editor ${aria}`).toContain(`aria-label="${aria}"`);
    }
    // A persisted row's code stays read-only, as at base.
    const codeInput = html.match(/<input[^>]*aria-label="Code"[^>]*>/)![0];
    expect(codeInput).toContain("readOnly");
  });

  it("saves through the sticky bar, scoped, with no top button", () => {
    expect(html).toContain("sticky-save-bar");
    expect(html).toContain("Saves Withholding rates only");
    expect(html).not.toContain("edit-topbar");
    expect(html).toContain("Add rate");
  });

  it("D1 in CSS: the scroll-killing override is gone from globals.css", () => {
    const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
    expect(css).not.toContain(".withholding-settings-table {\n  overflow-x: visible;\n  max-height: none;\n}");
    expect(css).not.toContain("min-width: 0 !important;\n  width: 100%;\n  table-layout: fixed;");
    expect(css).toContain(".table-wrap.dt-sticky-header table.list thead th");
  });
});

// ------------------------------------------------------------- tax calendar

describe("Tax calendar adoption (O9 + O1)", () => {
  const seed = defaultTaxCalendarSettings();
  const html = renderToStaticMarkup(
    createElement(TaxCalendarForm, {
      label: "Tax calendar",
      versionId: VERSION_ID,
      action: noopAction,
      corUploadedAndChecked: seed.corUploadedAndChecked,
      obligations: seed.obligations,
      intro: "Owner-only.",
      corHint: "When off, the calendar shows the provisional banner.",
    }),
  );

  it("posts the base form's golden map", () => {
    const golden = new Map<string, string[]>([
      ["baseVersionId", [VERSION_ID]],
      ["corUploadedAndChecked", check(seed.corUploadedAndChecked)],
    ]);
    for (const def of TAX_CALENDAR_OBLIGATIONS) {
      const o = seed.obligations[def.key];
      golden.set(`obligations.${def.key}.enabled`, check(o.enabled));
      golden.set(`obligations.${def.key}.dueDay`, [o.dueDay == null ? "" : String(o.dueDay)]);
      golden.set(`obligations.${def.key}.dueMonth`, [o.dueMonth == null ? "" : String(o.dueMonth)]);
    }
    expectGolden(extractFormFields(html), golden);
    // Spot pins, independent of the fixture walk:
    const fields = extractFormFields(html);
    expect(fields.get("obligations.1701q.dueDay")).toEqual(["15"]);
    expect(fields.get("obligations.2551q.dueDay")).toEqual([""]);
    expect(fields.get("obligations.2551q.dueMonth")).toEqual([""]);
    expect(fields.get("obligations.1701a.dueMonth")).toEqual(["4"]);
  });

  it("blank kinds: the per-obligation ground truth (calendar-dates.ts)", () => {
    // day: notApplicable only for 2551Q (its rule never reads a due
    // day). month: read only by the annual forms, the year-end items
    // and books of accounts; notApplicable for the rest.
    const expected: Record<TaxCalendarObligationKey, { day: string; month: string }> = {
      "1701q": { day: "unset", month: "notApplicable" },
      "1701a": { day: "unset", month: "unset" },
      "1701": { day: "unset", month: "unset" },
      "2551q": { day: "notApplicable", month: "notApplicable" },
      "2550q": { day: "unset", month: "notApplicable" },
      "0619e": { day: "unset", month: "notApplicable" },
      "1601eq": { day: "unset", month: "notApplicable" },
      books_accounts: { day: "unset", month: "unset" },
      inventory_list: { day: "unset", month: "unset" },
    };
    for (const def of TAX_CALENDAR_OBLIGATIONS) {
      expect(dueDayBlankKind(def), `${def.key} dueDay`).toBe(expected[def.key].day);
      expect(dueMonthBlankKind(def), `${def.key} dueMonth`).toBe(expected[def.key].month);
    }
  });
});

// ------------------------------------------------- DataTable component legs

describe("DataTable PR 5 contracts (§5 #25)", () => {
  const columns = [
    { key: "a", label: "A" },
    { key: "b", label: "B" },
  ];

  it("stickyHeader marks the wrap; blankKinds render the kind glyph per cell", () => {
    const html = renderToStaticMarkup(
      createElement(DataTable, {
        columns,
        label: "T",
        stickyHeader: true,
        blankKinds: { unset: "—", notApplicable: "n/a" },
        rows: [
          { id: "1", cells: { a: "x", b: null }, blankKinds: { b: "notApplicable" } },
          { id: "2", cells: { a: null, b: "y" } },
        ],
      }),
    );
    expect(html).toContain("dt-sticky-header");
    expect(html).toContain('<span class="dt-blank">n/a</span>');
    expect(html).toContain('<span class="dt-blank">—</span>');
  });

  it("compat: without the new props a null cell renders empty and the wrap is unmarked", () => {
    const html = renderToStaticMarkup(
      createElement(DataTable, {
        columns,
        label: "T",
        rows: [{ id: "1", cells: { a: null, b: "y" } }],
      }),
    );
    expect(html).not.toContain("dt-sticky-header");
    expect(html).not.toContain("dt-blank");
  });

  it("the spec projection renders blank glyphs through SpecSurface (withholding spec)", () => {
    const model = {
      withholding: {
        rates: [
          { id: "r1", code: "X_1", label: "L", lineKind: "Goods lines", atcCode: "", ratePct: "1", active: "Yes", note: "", blankKinds: { atcCode: "notApplicable" } },
        ],
      },
    };
    const html = renderToStaticMarkup(createElement(SpecSurface, { spec: WITHHOLDING_SPEC as SurfaceSpec, model }));
    expect(html).toContain("dt-sticky-header");
    expect(html).toContain('<span class="dt-blank">n/a</span>');
    expect(html).toContain('<span class="dt-blank">—</span>');
    expect(html).toContain("Saves Withholding rates only");
  });
});
