/**
 * Spec — settings.booklet (plan §6.3, EXPANDED per group).
 *
 * §6.3 writes the booklet spec parameterised — one field set with a
 * "{group}" placeholder, instantiated once per receipt group under
 * group-prefixed ids. Specs ship expanded (the validator rejects an
 * unexpanded "{...}" segment), so this file carries the three full
 * instantiations: Sales Invoice, Delivery Receipt, Collection Receipt.
 * Field names are group-relative in the spec ("atpNo"); the renderer
 * composes the posted names from each FieldGroup's root
 * ("salesInvoice.atpNo" — the real booklet form's names, page.tsx).
 * Bindings are absolute ("/booklet/salesInvoice/atpNo").
 *
 * The linked set is exactly §6.3's: atpNo, atpDate, printer (Q4) —
 * series ranges, booklet counts, sets and the NON-VAT mark are NOT
 * linked. The groups are not symmetric in the data today (SI's series
 * fields fall back to legacy top-level values; DR/CR default 1/500) —
 * the spec binds the fields as they are; the fallbacks are data
 * behaviour, unchanged.
 *
 * PR 6 adoption (the card PR that builds this spec):
 * - The page renders BOOKLET_TAB_SPEC through SettingsForm's spec
 *   mode; the model comes from booklet-model.ts, which resolves the
 *   same per-group fallbacks the conventional field array applied.
 * - Hints: the atpDate / printer rows carry the shipped card's hints
 *   ("YYYY-MM-DD", "e.g. CEPRINTS EMPIRE INC.") — the conventional
 *   form shows them under the fields, and the FieldRow hint is their
 *   spec home (the tax-year precedent: the card's own words win).
 * - Error bindings: every FieldRow binds its save error from the
 *   model's errors root ("/errors/<group>/<field>") — the host's
 *   error model nests the posted name, so a failed save marks the
 *   row exactly as the conventional form marks the field (PR #543's
 *   error-presentation standard). The NON-VAT ToggleRow carries
 *   none: it has no error channel, and the parser's checked()
 *   cannot produce a boolean error (PR #543, noted).
 * - Series rows — a named delta from §6.3's drawing: §6.3 draws the
 *   series pair as ONE "Series from / to" FieldRow; the shipped
 *   card renders TWO rows ("Series from" / "Series to"), each with
 *   its own label association and error slot. The card PR carries
 *   the shipped shape (§8's parity rule; the shipped card's words
 *   win — the tax-year precedent; PR #543's label + error
 *   standard). Posted names and values are identical either way.
 * - FieldGroup decision (owed by PR #543's review, settled in
 *   PR 6): the catalog's FieldGroup renders the app's h3 group
 *   pattern, NOT a <fieldset>/<legend> — §5 #11's "grouped fields
 *   under one legend" names the group's legend TEXT and binding
 *   root, not an HTML grouping element. Full reasoning in PR 6's
 *   body; the short form: every grouped form in the app is
 *   h3-headed (SettingsForm's own conventional groups included), a
 *   real legend's browser layout fights the form grid and would
 *   change the card's shape (§8 parity), and each field keeps its
 *   own associated label, so no field loses its name — what is not
 *   carried is programmatic group membership, the same trade the
 *   conventional form already makes.
 *
 * Save-scope check (§8): scopeLabel "Saves Invoice booklet only" ↔
 * the invoiceBooklet parser reads the three groups' eight fields
 * each (its legacy top-level series fallbacks are fed by values
 * this same card posts for the SI group) plus baseVersionId.
 */

import type { SpecComponent, SurfaceSpec } from "../catalog";

type GroupDef = { id: string; key: string; legend: string };

const GROUPS: GroupDef[] = [
  { id: "gSI", key: "salesInvoice", legend: "Sales Invoice (SI)" },
  { id: "gDR", key: "deliveryReceipt", legend: "Delivery Receipt (DR)" },
  { id: "gCR", key: "collectionReceipt", legend: "Collection Receipt (CR)" },
];

function groupNodes(group: GroupDef): SpecComponent[] {
  const root = `/booklet/${group.key}`;
  const field = (
    rowSuffix: string,
    name: string,
    label: string,
    input: SpecComponent,
    hint?: string,
  ): SpecComponent[] => [
    {
      id: `${group.id}/fld-${rowSuffix}`,
      component: "FieldRow",
      props: {
        label,
        ...(hint ? { hint } : {}),
        error: { path: `/errors/${group.key}/${name}` },
      },
      children: [input.id],
    },
    input,
  ];
  const text = (suffix: string): SpecComponent => ({
    id: `${group.id}/fld-${suffix}-in`,
    component: "TextField",
    props: { name: suffix, value: { path: `${root}/${suffix}` } },
  });
  const number = (suffix: string): SpecComponent => ({
    id: `${group.id}/fld-${suffix}-in`,
    component: "NumberField",
    props: { name: suffix, value: { path: `${root}/${suffix}` } },
  });
  return [
    {
      id: group.id,
      component: "FieldGroup",
      props: { legend: group.legend, root },
      children: [
        `${group.id}/fld-atpNo`,
        `${group.id}/fld-atpDate`,
        `${group.id}/fld-printer`,
        `${group.id}/fld-seriesFrom`,
        `${group.id}/fld-seriesTo`,
        `${group.id}/fld-booklets`,
        `${group.id}/fld-sets`,
        `${group.id}/fld-nonvat`,
      ],
    },
    ...field("atpNo", "atpNo", "ATP no.", text("atpNo")),
    ...field("atpDate", "atpDate", "ATP date", text("atpDate"), "YYYY-MM-DD"),
    ...field("printer", "printer", "Printer", text("printer"), "e.g. CEPRINTS EMPIRE INC."),
    ...field("seriesFrom", "seriesFrom", "Series from", number("seriesFrom")),
    ...field("seriesTo", "seriesTo", "Series to", number("seriesTo")),
    ...field("booklets", "bookletCount", "Number of booklets", number("bookletCount")),
    ...field("sets", "setsPerBooklet", "Sets per booklet", number("setsPerBooklet")),
    {
      id: `${group.id}/fld-nonvat`,
      component: "ToggleRow",
      props: {
        label: "Marked NON-VAT",
        name: "isNonVat",
        description: "Marks this receipt type as NON-VAT",
        value: { path: `${root}/isNonVat` },
      },
    },
  ];
}

export const BOOKLET_SPEC: SurfaceSpec = {
  protocolVersion: "1.0",
  surface: "settings.booklet",
  components: [
    {
      id: "card",
      component: "SettingsCard",
      props: { title: "Invoice booklet" },
      children: ["note", "sameAs", "gSI", "gDR", "gCR", "save"],
    },
    {
      id: "note",
      component: "InlineNote",
      props: {
        text: "One ATP covers all three receipt types — enter it once on the Sales Invoice group.",
      },
    },
    {
      id: "sameAs",
      component: "LinkedGroupToggle",
      props: {
        label: "Same as Sales Invoice",
        sourceGroup: "gSI",
        targetGroups: ["gDR", "gCR"],
        fields: ["atpNo", "atpDate", "printer"],
      },
    },
    ...GROUPS.flatMap(groupNodes),
    {
      id: "save",
      component: "StickySaveBar",
      props: { scopeLabel: "Saves Invoice booklet only", action: "booklet.save" },
    },
  ],
  dataModel: { booklet: { path: "/booklet" }, errors: { path: "/errors" } },
  actions: {
    "booklet.save": { handler: "saveSettingsAction('invoiceBooklet') (existing)" },
  },
};

/**
 * The spec as the settings page renders it: SettingsForm owns the
 * card chrome and title, so the tab spec omits the SettingsCard node
 * (the ALERTS_TAB_SPEC precedent).
 */
export const BOOKLET_TAB_SPEC: SurfaceSpec = {
  ...BOOKLET_SPEC,
  components: BOOKLET_SPEC.components.filter((c) => c.id !== "card"),
};
