/**
 * Spec — settings.company.wording (plan §6.4 by way of §11's PR 0
 * census amendment item 1(a); Settings PR 10).
 *
 * The Print wording card is a CENSUS-FOUND card: §2's enumeration
 * folded it into Print & company's parenthetical, but it is a
 * distinct card in the Company section — its own SettingsForm, save
 * key `wording`, 27 posted names (the census amendment said 26; the
 * code at the PR 10 base agrees with itself at 27 across the schema
 * object, the defaults, the form parser's `wording` case and this
 * card's field array — the amendment's count was off by one,
 * corrected here as a census fact and pinned by
 * tests/settings-pr10-parity.test.ts).
 *
 * Tax-category build (Release 31): the nonVatLabel EDITOR is retired
 * — the letterhead label is derived from the tax category setting,
 * not typed. This spec renders 26 editable fields plus a read-only
 * derived display in its place; the schema leaf is retained and the
 * host posts it unchanged through a hidden preservation input, so
 * the card still posts exactly the same 27 names.
 *
 * §9.4 FENCE (binding): this spec is SHELL CONSISTENCY ONLY. No print
 * content changes: every field name, label, kind and group below is
 * the shipped card's own, verbatim; the values bind to the stored
 * wording section; the save is the existing saveSettingsAction
 * ('wording'). The Terms of Sale version-line bump is lawyer-gated
 * and out of scope — nothing here touches it (the version line is
 * not a field of this card at all). The wording texts themselves are
 * lawyer-governed (the page's own intro paragraph says so, and it
 * stays page-level host content, exactly where it sits today).
 *
 * What lands with PR 10 for this card:
 * - O1: the card gains its StickySaveBar — "Saves Print wording
 *   only" — and loses the top save button (R-O1: one save per card).
 *   PR 7's body named this landing as PR 10's.
 * - The groups render through FieldGroup (legend only, root
 *   "/wording" — a root at the section itself composes no posted-name
 *   prefix, so the fields post exactly the flat names the parser
 *   reads), the same h3 group pattern the conventional form's group
 *   headers render.
 * - Textareas render through LinesField (auto-fit height, floor 3 —
 *   the §5 #21 fix): the conventional box was a fixed rows=3
 *   textarea; height is not a posted value, the posted text is
 *   byte-identical.
 *
 * Field errors bind per field at /errors/<name>: the wording schema's
 * legalText rule ("Wording can't be blank.", max 2000) and the two
 * figures' range rules are the reachable field errors in this card.
 *
 * Save-scope check (§8): scopeLabel "Saves Print wording only" ↔
 * saveSettingsAction('wording') writes the `wording` key only; the
 * parser's `wording` case reads exactly these 27 names (26 rendered
 * fields + the host's hidden preservation input for the retired
 * nonVatLabel leaf) plus baseVersionId.
 */

import type { SpecComponent, SurfaceSpec } from "../catalog";

type WordingField = {
  group: string;
  name: string;
  label: string;
  kind: "text" | "textarea" | "number";
  suffix?: string;
};

/** The shipped card's fields, verbatim (page.tsx at base 23786aec). */
const WORDING_FIELDS: WordingField[] = [
  { group: "Document wording", name: "inputTaxDisclaimer", label: "Input-tax disclaimer (billing & collection)", kind: "textarea" },
  { group: "Document wording", name: "billingDisclaimer", label: "Billing disclaimer (the one disclaimer)", kind: "textarea" },
  { group: "Document wording", name: "packingListDisclaimer", label: "Packing list disclaimer", kind: "textarea" },
  { group: "Document wording", name: "ewt2307Note", label: "2307 note (supplier payment voucher)", kind: "textarea" },
  { group: "Document wording", name: "thankYou", label: "Thank-you line", kind: "text" },
  { group: "Document wording", name: "quotationNotInvoice", label: "Quotation footer line", kind: "text" },
  { group: "Document wording", name: "salesOrderNotInvoice", label: "Sales order footer line", kind: "text" },
  { group: "Terms of Sale — points 1 to 3", name: "termsHeading", label: "Terms heading", kind: "text" },
  { group: "Terms of Sale — points 1 to 3", name: "termsPoint1ValidityDefault", label: "Point 1 — validity sentence (default)", kind: "textarea" },
  { group: "Terms of Sale — points 1 to 3", name: "termsPoint1ValidityCustom", label: "Point 1 — validity sentence (custom days; keep {days})", kind: "text" },
  { group: "Terms of Sale — points 1 to 3", name: "termsPoint1Body", label: "Point 1 — body", kind: "textarea" },
  { group: "Terms of Sale — points 1 to 3", name: "termsPoint2Upfront", label: "Point 2 — 100% upfront", kind: "textarea" },
  { group: "Terms of Sale — points 1 to 3", name: "termsPoint2FiftyFifty", label: "Point 2 — 50% down, 50% on delivery", kind: "textarea" },
  { group: "Terms of Sale — points 1 to 3", name: "termsPoint2Net30", label: "Point 2 — Net 30", kind: "textarea" },
  { group: "Terms of Sale — points 1 to 3", name: "termsPoint2Cod", label: "Point 2 — COD (Option 1A)", kind: "textarea" },
  { group: "Terms of Sale — points 1 to 3", name: "termsPaymentAntiFraud", label: "Point 2 — anti-fraud sentence (standard)", kind: "textarea" },
  { group: "Terms of Sale — points 1 to 3", name: "termsCustomTermsAntiFraud", label: "Point 2 — anti-fraud sentence (custom terms, Option 3A)", kind: "textarea" },
  { group: "Terms of Sale — points 1 to 3", name: "termsPoint3WithLeadTime", label: "Point 3 — with lead time (keep {days})", kind: "textarea" },
  { group: "Terms of Sale — points 1 to 3", name: "termsPoint3NoLeadTime", label: "Point 3 — no lead time", kind: "textarea" },
  { group: "Terms of Sale — points 4 to 7", name: "termsPoint4", label: "Point 4 — delivery & damage reporting", kind: "textarea" },
  { group: "Terms of Sale — points 4 to 7", name: "termsPoint5Goods", label: "Point 5A — warranty (goods)", kind: "textarea" },
  { group: "Terms of Sale — points 4 to 7", name: "termsPoint5Services", label: "Point 5B — warranty (services only)", kind: "textarea" },
  { group: "Terms of Sale — points 4 to 7", name: "termsPoint6", label: "Point 6 — withholding tax", kind: "textarea" },
  { group: "Terms of Sale — points 4 to 7", name: "termsPoint7", label: "Point 7 — ownership, late payment & venue", kind: "textarea" },
  { group: "Terms figures", name: "termsLateInterestPctPerYear", label: "Late-payment interest (point 7)", kind: "number", suffix: "% a year" },
  { group: "Terms figures", name: "termsAttorneysFeesPct", label: "Attorney's fees (point 7)", kind: "number", suffix: "%" },
];

const GROUPS: { legend: string; slug: string }[] = [
  { legend: "Document wording", slug: "document-wording" },
  { legend: "Terms of Sale — points 1 to 3", slug: "terms-1-3" },
  { legend: "Terms of Sale — points 4 to 7", slug: "terms-4-7" },
  { legend: "Terms figures", slug: "terms-figures" },
];

function fieldRow(f: WordingField): SpecComponent[] {
  const child: SpecComponent =
    f.kind === "textarea"
      ? {
          id: `f-${f.name}-in`,
          component: "LinesField",
          props: { name: f.name, value: { path: `/wording/${f.name}` } },
        }
      : f.kind === "number"
        ? {
            id: `f-${f.name}-in`,
            component: "NumberField",
            props: {
              name: f.name,
              value: { path: `/wording/${f.name}` },
              ...(f.suffix ? { suffix: f.suffix } : {}),
            },
          }
        : {
            id: `f-${f.name}-in`,
            component: "TextField",
            props: { name: f.name, value: { path: `/wording/${f.name}` } },
          };
  return [
    {
      id: `f-${f.name}`,
      component: "FieldRow",
      props: {
        label: f.label,
        ...(f.kind === "textarea" ? { full: true } : {}),
        error: { path: `/errors/${f.name}` },
      },
      children: [child.id],
    },
    child,
  ];
}

/**
 * The retired leaf's replacement row: a read-only display of the
 * DERIVED registration label (the host model carries the text at
 * /derived/registrationLabel). It posts nothing — the leaf itself
 * rides the host's hidden preservation input.
 */
const REGISTRATION_LABEL_ROW: SpecComponent[] = [
  {
    id: "f-registrationLabel",
    component: "FieldRow",
    props: { label: "Registration label on letterheads" },
    children: ["f-registrationLabel-note"],
  },
  {
    id: "f-registrationLabel-note",
    component: "InlineNote",
    props: { text: { path: "/derived/registrationLabel" } },
  },
];

const groupComponents: SpecComponent[] = GROUPS.flatMap((g) => {
  const fields = WORDING_FIELDS.filter((f) => f.group === g.legend);
  const extra = g.legend === "Document wording" ? REGISTRATION_LABEL_ROW : [];
  return [
    {
      id: `g-${g.slug}`,
      component: "FieldGroup",
      props: { legend: g.legend, root: "/wording" },
      children: [...extra.map((c) => c.id).filter((id) => id === "f-registrationLabel"), ...fields.map((f) => `f-${f.name}`)],
    } satisfies SpecComponent,
    ...extra,
    ...fields.flatMap(fieldRow),
  ];
});

export const WORDING_SPEC: SurfaceSpec = {
  protocolVersion: "1.0",
  surface: "settings.company.wording",
  components: [
    {
      id: "card",
      component: "SettingsCard",
      props: { title: "Print wording (lawyer-governed)" },
      children: [...GROUPS.map((g) => `g-${g.slug}`), "save"],
    },
    ...groupComponents,
    {
      id: "save",
      component: "StickySaveBar",
      props: { scopeLabel: "Saves Print wording only", action: "wording.save" },
    },
  ],
  dataModel: {
    wording: { path: "/wording" },
    derived: { path: "/derived" },
    errors: { path: "/errors" },
  },
  actions: {
    "wording.save": { handler: "saveSettingsAction('wording') (existing)" },
  },
};

/**
 * The spec as the settings page renders it: SettingsForm owns the
 * card chrome and title, so the tab spec omits the SettingsCard node
 * (the IDENTITY_TAB_SPEC precedent).
 */
export const WORDING_TAB_SPEC: SurfaceSpec = {
  ...WORDING_SPEC,
  components: WORDING_SPEC.components.filter((c) => c.id !== "card"),
};
