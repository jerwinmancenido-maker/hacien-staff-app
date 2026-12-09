/**
 * Specs — settings.documents (plan §6.4; Settings PR 10).
 *
 * The Documents section's two cards:
 *
 * 1. "Documents and numbering" — NUMBERING_SPEC is the card's
 *    DOCUMENT OF RECORD (the PRINT_SPEC / AUDIT_SPEC precedent): the
 *    card stays a bespoke host (NumberingForm) because its body is a
 *    table whose rows carry live inputs plus a computed example
 *    column — DataTableView projects plain model values and cannot
 *    carry it. The spec draws the card as one parameterised field
 *    group per numbered document (§6 intro's instantiation
 *    mechanism): the group template is defined once, instantiated
 *    once per NUMBERED_DOCS entry under that doc's root
 *    (/numbering/<key>), so a row's fields post as "<key>.prefix",
 *    "<key>.padding", "<key>.resetYearly" — exactly the names the
 *    numbering parser reads. The doc set below is pinned against
 *    NUMBERED_DOCS by tests/settings-pr10-parity.test.ts, so the
 *    record cannot drift from the code silently.
 *    What lands in code with PR 10 (O1): the host adopts the
 *    catalogue's StickySaveBar — "Saves Numbering only" (the label
 *    corrected in plan fix round 4 to match the `numbering` key the
 *    card writes) — and its top save button steps aside (R-O1: one
 *    save per card). The bar is keyed by the form's own
 *    completed-save count (the SettingsForm mechanism), which is
 *    what resets its dirty state after a save — never by the
 *    page-global settings version id (PR 10 cold review).
 *
 * 2. "Business documents" — DOCUMENTS_SPEC is spec-rendered through
 *    SettingsForm like every converted card: its one field as a
 *    NumberField with the shipped suffix, plus its StickySaveBar
 *    (O1 — the §8 PR 10 row's "Documents save bars").
 *
 * Save semantics never change (§8): both cards keep their existing
 * actions and parsers; only rendering and save placement move.
 *
 * Save-scope checks (§8): "Saves Numbering only" ↔
 * saveSettingsAction('numbering') writes the `numbering` key only.
 * "Saves Business documents only" ↔ saveSettingsAction('documents')
 * writes the `documents` key only (its parser reads expiryWarningDays
 * plus baseVersionId).
 */

import type { SpecComponent, SurfaceSpec } from "../catalog";

/** NUMBERED_DOCS (src/lib/settings/form.ts), transcribed; pinned by test. */
const NUMBERED_DOCS: { key: string; label: string }[] = [
  { key: "quote", label: "Quotes" },
  { key: "salesOrder", label: "Sales orders" },
  { key: "supplierPo", label: "Purchase Orders" },
  { key: "receivingReport", label: "Receiving reports" },
  { key: "billing", label: "Billings (internal)" },
  { key: "collection", label: "Collections (internal)" },
  { key: "supplierPayment", label: "Supplier payments (internal)" },
  { key: "expense", label: "Expenses (internal)" },
  { key: "cashTransfer", label: "Cash transfers (internal)" },
  { key: "storeOrder", label: "Store orders (web)" },
  { key: "lead", label: "Leads (web)" },
];

function docGroup(doc: { key: string; label: string }): SpecComponent[] {
  return [
    {
      id: `g-${doc.key}`,
      component: "FieldGroup",
      props: { legend: doc.label, root: `/numbering/${doc.key}` },
      children: [`g-${doc.key}-prefix`, `g-${doc.key}-padding`, `g-${doc.key}-reset`],
    },
    {
      id: `g-${doc.key}-prefix`,
      component: "FieldRow",
      props: { label: "Prefix", error: { path: `/errors/${doc.key}/prefix` } },
      children: [`g-${doc.key}-prefix-in`],
    },
    {
      id: `g-${doc.key}-prefix-in`,
      component: "TextField",
      props: { name: "prefix", value: { path: `/numbering/${doc.key}/prefix` } },
    },
    {
      id: `g-${doc.key}-padding`,
      component: "FieldRow",
      props: { label: "Number length (digits)", error: { path: `/errors/${doc.key}/padding` } },
      children: [`g-${doc.key}-padding-in`],
    },
    {
      id: `g-${doc.key}-padding-in`,
      component: "NumberField",
      props: { name: "padding", value: { path: `/numbering/${doc.key}/padding` }, min: 1 },
    },
    {
      id: `g-${doc.key}-reset`,
      component: "ToggleRow",
      props: {
        name: "resetYearly",
        label: "Restart yearly",
        value: { path: `/numbering/${doc.key}/resetYearly` },
      },
    },
  ];
}

export const NUMBERING_SPEC: SurfaceSpec = {
  protocolVersion: "1.0",
  surface: "settings.documents.numbering",
  components: [
    {
      id: "card",
      component: "SettingsCard",
      props: { title: "Documents and numbering" },
      children: [...NUMBERED_DOCS.map((d) => `g-${d.key}`), "save"],
    },
    ...NUMBERED_DOCS.flatMap(docGroup),
    {
      id: "save",
      component: "StickySaveBar",
      props: { scopeLabel: "Saves Numbering only", action: "numbering.save" },
    },
  ],
  dataModel: {
    numbering: { path: "/numbering" },
    errors: { path: "/errors" },
  },
  actions: {
    "numbering.save": { handler: "saveSettingsAction('numbering') (existing)" },
  },
};

export const DOCUMENTS_SPEC: SurfaceSpec = {
  protocolVersion: "1.0",
  surface: "settings.documents.business-documents",
  components: [
    {
      id: "card",
      component: "SettingsCard",
      props: { title: "Business documents" },
      children: ["f-expiryWarningDays", "save"],
    },
    {
      id: "f-expiryWarningDays",
      component: "FieldRow",
      props: {
        label: "Show \"Expires in N days\" from",
        error: { path: "/errors/expiryWarningDays" },
      },
      children: ["f-expiryWarningDays-in"],
    },
    {
      id: "f-expiryWarningDays-in",
      component: "NumberField",
      props: {
        name: "expiryWarningDays",
        value: { path: "/documents/expiryWarningDays" },
        suffix: "days before expiry",
      },
    },
    {
      id: "save",
      component: "StickySaveBar",
      props: { scopeLabel: "Saves Business documents only", action: "documents.save" },
    },
  ],
  dataModel: {
    documents: { path: "/documents" },
    errors: { path: "/errors" },
  },
  actions: {
    "documents.save": { handler: "saveSettingsAction('documents') (existing)" },
  },
};

/**
 * The Business documents spec as the settings page renders it:
 * SettingsForm owns the card chrome and title, so the tab spec omits
 * the SettingsCard node (the IDENTITY_TAB_SPEC precedent). The
 * Numbering card has no tab spec — its host is bespoke (above).
 */
export const DOCUMENTS_TAB_SPEC: SurfaceSpec = {
  ...DOCUMENTS_SPEC,
  components: DOCUMENTS_SPEC.components.filter((c) => c.id !== "card"),
};
