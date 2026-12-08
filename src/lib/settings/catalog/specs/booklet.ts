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
    suffix: string,
    label: string,
    input: SpecComponent,
  ): SpecComponent[] => [
    {
      id: `${group.id}/fld-${suffix}`,
      component: "FieldRow",
      props: { label },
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
        `${group.id}/fld-series`,
        `${group.id}/fld-booklets`,
        `${group.id}/fld-sets`,
        `${group.id}/fld-nonvat`,
      ],
    },
    ...field("atpNo", "ATP no.", text("atpNo")),
    ...field("atpDate", "ATP date", text("atpDate")),
    ...field("printer", "Printer", text("printer")),
    {
      id: `${group.id}/fld-series`,
      component: "FieldRow",
      props: { label: "Series from / to" },
      children: [`${group.id}/fld-seriesFrom-in`, `${group.id}/fld-seriesTo-in`],
    },
    number("seriesFrom"),
    number("seriesTo"),
    ...field("booklets", "Number of booklets", number("bookletCount")),
    ...field("sets", "Sets per booklet", number("setsPerBooklet")),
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
  dataModel: { booklet: { path: "/booklet" } },
  actions: {
    "booklet.save": { handler: "saveSettingsAction('invoiceBooklet') (existing)" },
  },
};
