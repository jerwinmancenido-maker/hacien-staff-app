/**
 * Spec — settings.quote-terms.payment-term-presets (plan §6.4 by way
 * of §11's PR 0 census amendment item 1(b); Settings PR 10).
 *
 * The Payment term presets card is a CENSUS-FOUND card: §6.4's Lists
 * spec carried the presets only as a hidden field, but the presets
 * are a distinct card in the Quote terms section — its own form
 * (PaymentTermPresetsForm), its own save action
 * (savePaymentTermPresetsAction, which writes the lists section's
 * paymentTermPresets leaf and nothing else). PR 8's Lists spec named
 * this card as PR 10's and did not touch it.
 *
 * This spec is the card's DOCUMENT OF RECORD, not its renderer (the
 * PRINT_SPEC / AUDIT_SPEC precedent): the host's rows are client
 * state (add-a-row, per-row controlled inputs) posted as one JSON
 * `rows` value — a shape no spec surface carries. The spec records
 * the card's structure in the catalog's shape: the explainer as the
 * card's InlineNote, the rows as a DataTable whose columns are the
 * shipped table's (Name / Terms text it fills in / Active), the
 * add-row button as a PrimaryButton, and the save as a
 * StickySaveBar.
 *
 * What lands in code with PR 10 (the §8 PR 10 consistency sweep):
 * the host adopts the catalogue's StickySaveBar — "Saves Payment
 * term presets only" — and its top save button steps aside (R-O1:
 * one save per card; the bar is keyed by the form's own
 * completed-save count so a completed save resets its dirty state —
 * never by the page-global settings version id, which would reset
 * it on ANY card's save (PR 10 cold review)). The card's bottom action row
 * (the "Add preset" button + its footnote) is the FormActions
 * pattern's local shape and stays as built. Save semantics never
 * change: the same action, the same `rows` JSON payload, the same
 * confirm dialog.
 *
 * Save-scope check (§8): "Saves Payment term presets only" ↔
 * savePaymentTermPresetsAction writes only the
 * lists.paymentTermPresets leaf (a new settings version of the lists
 * section; the Lists card's own save preserves the leaf through its
 * hidden input, and this card's save parses only `rows` +
 * baseVersionId).
 */

import type { SurfaceSpec } from "../catalog";

export const PAYMENT_TERM_PRESETS_SPEC: SurfaceSpec = {
  protocolVersion: "1.0",
  surface: "settings.quote-terms.payment-term-presets",
  components: [
    {
      id: "card",
      component: "SettingsCard",
      props: { title: "Payment term presets" },
      children: ["note", "rows", "add", "save"],
    },
    {
      id: "note",
      component: "InlineNote",
      props: {
        text: "In the quote and sales-order editors, picking a preset fills the terms field with the preset's text. The document keeps only that text — changing a preset later never changes a document already made. The names \"COD\", \"50/50\" and \"Net 30\" are matched by the printed payment schedule, so keep them as they are.",
      },
    },
    {
      id: "rows",
      component: "DataTable",
      props: {
        label: "Payment term presets",
        columns: [
          { key: "name", label: "Name" },
          { key: "text", label: "Terms text it fills in" },
          { key: "active", label: "Active" },
        ],
        rows: { path: "/presets/rows" },
      },
    },
    {
      id: "add",
      component: "PrimaryButton",
      props: { label: "Add preset", action: "presets.add" },
    },
    {
      id: "save",
      component: "StickySaveBar",
      props: { scopeLabel: "Saves Payment term presets only", action: "presets.save" },
    },
  ],
  dataModel: {
    presets: { path: "/presets" },
  },
  actions: {
    "presets.add": { handler: "host row state — appends a blank preset row (existing)" },
    "presets.save": { handler: "savePaymentTermPresetsAction (existing)" },
  },
};
