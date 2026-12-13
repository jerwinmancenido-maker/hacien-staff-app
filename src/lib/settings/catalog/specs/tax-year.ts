/**
 * Spec — settings.tax.year (plan §6.4, PR 5; HIGH RISK surface,
 * display only).
 *
 * The Tax year card as a SettingsCard + fields + StickySaveBar (O1).
 * The card's save action, its parser and every value it posts are the
 * existing ones — this spec authorizes no change to what the card
 * saves, only to how it renders (§8: settings save semantics never
 * change in any PR).
 *
 * Deliberate deltas from the conventional form, each named:
 * - Books of accounts type (O10): the unset option renders through
 *   SelectField.unsetLabel as "Not chosen yet". The conventional
 *   option's label carried "(date to confirm)" — the PR 0 census
 *   resolved §9.5's open item: that parenthetical belongs to the tax
 *   calendar's books-of-accounts obligation due date, not to this
 *   field, and carries no pending date. No hint is owed here.
 * - Non-VAT sales limit (O2, R-O2): a MoneyField. It posts the same
 *   raw peso string the conventional number input posted; only the
 *   display gains the grouped formatting.
 * - Warning thresholds: the suffix is "% of the limit" — the shipped
 *   card's words. (§6.4's tree writes a bare "%"; the card's own text
 *   wins, as with every other label carried over verbatim.)
 *
 * The two method-by-year preservation inputs
 * (incomeTaxMethodsByYearPrior, methodByYearYears) are NOT catalog
 * fields: the host posts them as hidden inputs beside baseVersionId
 * (SettingsForm's hiddenFields), exactly as the conventional form's
 * kind:"hidden" fields posted them, so years outside the visible
 * selects keep their stored methods.
 *
 * The method selects sit in a FieldGroup rooted at
 * /taxYear/methodByYear: the group's key composes the posted names
 * ("methodByYear.<year>") the taxYear parser reads. A year's save
 * error binds at /errors/methodByYear — the host's error model
 * collapses the posted name's numeric segment, so per-year errors
 * surface on the group, never on a single year's row.
 *
 * Save-scope check (§8): scopeLabel "Saves Tax year only" ↔ the
 * taxYear parser reads only this card's fields (year, methodByYear.*,
 * booksType, isVatRegistered, nonVatLimit, warnFirstPct,
 * warnSecondPct, holidays) plus the two preservation inputs.
 */

import {
  BOOKS_OF_ACCOUNTS_TYPE_LABELS,
  INCOME_TAX_METHOD_LABELS,
} from "@/lib/tax/calendar-constants";
import type { SpecComponent, SurfaceSpec } from "../catalog";

const ACTIVE_YEAR_HINT =
  "Seed: 2026 = 8%; 2027 onward defaults to Graduated. On 8%, 2551Q is hidden and the annual return is 1701A. On Graduated, 2551Q is quarterly (25 days after quarter end) and annual is 1701 or 1701A.";
const OTHER_YEAR_HINT = "Saving another year’s method leaves other years untouched.";
const BOOKS_HINT =
  "Loose-leaf due Jan 15; computerized due Jan 30 — both rolled to the next working day when they fall on a weekend or holiday.";
const VAT_HINT =
  "This toggle is the company tax category, in one place. Changing it changes the internal tax posture AND the registration label on customer prints right away — new documents carry the new label, and billing-class reprints follow the current settings. The billing disclaimer, packing-list disclaimer and quotation terms texts still say Non-VAT until the gated wording pass lands (Jerwin's approval + legal/CPA verification); a warning stands on Settings and the affected print screens until it does. Check with your accountant before changing it.";
const HOLIDAYS_HINT =
  "Editable. Seeded with 2026 only — add 2025 / 2027 (and later) yourself; the calendar warns when a year has no holidays. Due dates on a weekend or holiday move to the next working day (RMC 65-2016).";

function row(
  id: string,
  label: string,
  opts: { hint?: string; full?: boolean; errorPath: string },
  child: SpecComponent,
): SpecComponent[] {
  return [
    {
      id,
      component: "FieldRow",
      props: {
        label,
        ...(opts.hint ? { hint: opts.hint } : {}),
        ...(opts.full ? { full: true } : {}),
        error: { path: opts.errorPath },
      },
      children: [child.id],
    },
    child,
  ];
}

export function taxYearSpec(years: number[], activeYear: number, nonVatLimitHint: string): SurfaceSpec {
  const methodRows: SpecComponent[] = years.flatMap((y) =>
    row(
      `m-${y}`,
      `Income tax method — ${y}${y === activeYear ? " (active tax year)" : ""}`,
      {
        hint: y === activeYear ? ACTIVE_YEAR_HINT : OTHER_YEAR_HINT,
        errorPath: "/errors/methodByYear",
      },
      {
        id: `m-${y}-in`,
        component: "SelectField",
        props: {
          name: String(y),
          value: { path: `/taxYear/methodByYear/${y}` },
          options: [
            { value: "EIGHT_PERCENT", label: INCOME_TAX_METHOD_LABELS.EIGHT_PERCENT },
            { value: "GRADUATED", label: INCOME_TAX_METHOD_LABELS.GRADUATED },
          ],
        },
      },
    ),
  );
  const components: SpecComponent[] = [
    {
      id: "card",
      component: "SettingsCard",
      props: { title: "Tax year" },
      children: ["f-year", "g-methodByYear", "f-booksType", "t-vat", "f-nonVatLimit", "f-warnFirst", "f-warnSecond", "f-holidays", "save"],
    },
    ...row("f-year", "Tax year", { errorPath: "/errors/year" }, {
      id: "f-year-in",
      component: "NumberField",
      props: { name: "year", value: { path: "/taxYear/year" } },
    }),
    {
      id: "g-methodByYear",
      component: "FieldGroup",
      props: { root: "/taxYear/methodByYear", legend: "Income tax method by year" },
      children: years.map((y) => `m-${y}`),
    },
    ...methodRows,
    ...row("f-booksType", "Books of accounts type", { hint: BOOKS_HINT, errorPath: "/errors/booksType" }, {
      id: "f-booksType-in",
      component: "SelectField",
      props: {
        name: "booksType",
        value: { path: "/taxYear/booksType" },
        options: [
          { value: "loose_leaf", label: BOOKS_OF_ACCOUNTS_TYPE_LABELS.loose_leaf },
          { value: "computerized", label: BOOKS_OF_ACCOUNTS_TYPE_LABELS.computerized },
        ],
        unsetLabel: "Not chosen yet",
      },
    }),
    {
      id: "t-vat",
      component: "ToggleRow",
      props: {
        name: "isVatRegistered",
        label: "Company is VAT-registered",
        description: VAT_HINT,
        value: { path: "/taxYear/isVatRegistered" },
      },
    },
    ...row("f-nonVatLimit", "Non-VAT sales limit", { hint: nonVatLimitHint, errorPath: "/errors/nonVatLimit" }, {
      id: "f-nonVatLimit-in",
      component: "MoneyField",
      props: { name: "nonVatLimit", value: { path: "/taxYear/nonVatLimit" }, currency: "PHP" },
    }),
    ...row("f-warnFirst", "First warning at", { errorPath: "/errors/warnFirstPct" }, {
      id: "f-warnFirst-in",
      component: "NumberField",
      props: { name: "warnFirstPct", value: { path: "/taxYear/warnFirstPct" }, suffix: "% of the limit" },
    }),
    ...row("f-warnSecond", "Second warning at", { errorPath: "/errors/warnSecondPct" }, {
      id: "f-warnSecond-in",
      component: "NumberField",
      props: { name: "warnSecondPct", value: { path: "/taxYear/warnSecondPct" }, suffix: "% of the limit" },
    }),
    ...row(
      "f-holidays",
      "Holiday list (YYYY-MM-DD [regular|special] [name])",
      { hint: HOLIDAYS_HINT, full: true, errorPath: "/errors/holidays" },
      {
        id: "f-holidays-in",
        component: "LinesField",
        props: { name: "holidays", value: { path: "/taxYear/holidays" }, rows: 8 },
      },
    ),
    {
      id: "save",
      component: "StickySaveBar",
      props: { scopeLabel: "Saves Tax year only", action: "taxYear.save" },
    },
  ];
  return {
    protocolVersion: "1.0",
    surface: "settings.tax.year",
    components,
    dataModel: {
      taxYear: { path: "/taxYear" },
      errors: { path: "/errors" },
    },
    actions: {
      "taxYear.save": { handler: "saveSettingsAction('taxYear') (existing)" },
    },
  };
}

/**
 * The spec as the settings page renders it: SettingsForm owns the
 * card chrome and title, so the tab spec omits the SettingsCard node
 * (the ALERTS_TAB_SPEC precedent).
 */
export function taxYearTabSpec(years: number[], activeYear: number, nonVatLimitHint: string): SurfaceSpec {
  const spec = taxYearSpec(years, activeYear, nonVatLimitHint);
  return { ...spec, components: spec.components.filter((c) => c.id !== "card") };
}
