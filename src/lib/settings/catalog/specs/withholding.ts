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
 * to the table that shows it. The DataTable adoption itself (and the
 * stickyHeader / blankKinds rendering) lands in PR 5.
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
          { key: "code", label: "Code" },
          { key: "label", label: "Label" },
          { key: "lineKind", label: "Applies to" },
          { key: "atcCode", label: "ATC" },
          { key: "ratePct", label: "Rate %", numeric: true },
          { key: "active", label: "Active" },
          { key: "note", label: "Note" },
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
