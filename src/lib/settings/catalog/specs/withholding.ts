/**
 * Spec — settings.tax.withholding (plan §6.2, HIGH RISK surface).
 *
 * The withholding rates card as a SettingsCard + DataTable +
 * StickySaveBar. §6.2's JSON names the surface/columns in the plan's
 * illustrative shape; this file follows the shipped SurfaceSpec shape
 * (PR 0's §6.1 adaptation): the table's rows bind to the model's
 * "/withholding/rates", and the save action is the existing
 * saveWithholdingAction, named only.
 *
 * Scope fence (§6.2): display and layout only. Rate values, the
 * scaled-integer rate handling, ATC codes and the save action are
 * untouched — this spec authorizes no change to what a rate IS, only
 * to the table that shows it.
 *
 * The DataTable adoption landed in PR 5 (D1): the live card renders
 * the shared DataTable, and the §6.2 CSS override that killed the
 * table's scroll region (overflow-x: visible + a fixed layout at
 * 100% width) is gone — the wrap scrolls again and the columns keep
 * their natural widths. The columns are unsortable in the spec and in
 * the live editor alike: row order is the editor's own state, and
 * sorting would desync the index-based row editing. stickyHeader /
 * blankKinds render through the component per §5 #25.
 */

import type { SurfaceSpec } from "../catalog";

export const WITHHOLDING_SPEC: SurfaceSpec = {
  protocolVersion: "1.0",
  surface: "settings.tax.withholding",
  components: [
    {
      id: "card",
      component: "SettingsCard",
      props: { title: "Withholding rates" },
      children: ["table", "save"],
    },
    {
      id: "table",
      component: "DataTable",
      props: {
        stickyHeader: true,
        blankKinds: { unset: "—", notApplicable: "n/a" },
        columns: [
          { key: "code", sortable: false, label: "Code" },
          { key: "label", sortable: false, label: "Label" },
          { key: "lineKind", sortable: false, label: "Applies to" },
          { key: "atcCode", sortable: false, label: "ATC" },
          { key: "ratePct", label: "Rate %", numeric: true, sortable: false },
          { key: "active", sortable: false, label: "Active" },
          { key: "note", sortable: false, label: "Note" },
        ],
        rows: { path: "/withholding/rates" },
      },
    },
    {
      id: "save",
      component: "StickySaveBar",
      props: { scopeLabel: "Saves Withholding rates only", action: "withholding.save" },
    },
  ],
  dataModel: { withholding: { path: "/withholding" } },
  actions: {
    "withholding.save": { handler: "saveWithholdingAction (existing)" },
  },
};
