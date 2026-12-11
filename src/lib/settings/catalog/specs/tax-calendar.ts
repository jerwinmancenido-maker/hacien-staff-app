/**
 * Spec — settings.tax.calendar (plan §6.4, PR 5; HIGH RISK surface,
 * display only). Lands O9.
 *
 * The Tax calendar card as a SettingsCard + ToggleRow + DataTable +
 * StickySaveBar (O1). This spec is the card's document of record: the
 * live card is the bespoke TaxCalendarForm, which renders its
 * obligations table through the SAME shared components this spec
 * names — the shared DataTable (stickyHeader per §5 #25) and the
 * catalog StickySaveBar — with the cells carrying the card's existing
 * editors. The save action, its parser and every posted name are the
 * existing ones; the spec authorizes no change to what the card
 * saves, only to how it renders.
 *
 * Blank kinds (§6.0 R-O10; tax-calendar cells are the deliberate
 * exception where "—" = unset and "n/a" = not applicable). A cell is
 * not-applicable when the obligation's own rule never reads it, per
 * src/lib/tax/calendar-dates.ts:
 * - Due day: 2551Q only — its rule is a fixed days-after-quarter-end
 *   count, and the owner's dueDay override is ignored by the code, so
 *   the cell can never apply. Every other obligation reads a dueDay
 *   override, so a blank there is unset ("—").
 * - Due month: every obligation except the ones whose due month the
 *   generation actually reads — 1701A, 1701, the two undated year-end
 *   items (books of accounts, inventory list). For 1701Q, 2550Q,
 *   0619-E, 2551Q and 1601-EQ a blank due month is not-applicable
 *   ("n/a"): their month comes from the period, never from this cell.
 * In the live editor the kinds surface as the inputs' placeholders
 * (the inputs stay visible and editable and post exactly as before);
 * in this spec's read-only projection they render as the glyphs in
 * the table's cells.
 *
 * Headers: the two shared due hints are NOT header text — the live
 * card shows them once, above the table, at every width, so the
 * headers stay at the column labels (the §6.4 tree's ≤2-line rule).
 *
 * Save-scope check (§8): scopeLabel "Saves Tax calendar only" ↔ the
 * taxCalendar parser reads only this card's fields
 * (corUploadedAndChecked, obligations.<key>.enabled/.dueDay/.dueMonth).
 */

import { TAX_CALENDAR_PROVISIONAL_BANNER } from "@/lib/tax/calendar-constants";
import type { SurfaceSpec } from "../catalog";

export const TAX_CALENDAR_SPEC: SurfaceSpec = {
  protocolVersion: "1.0",
  surface: "settings.tax.calendar",
  components: [
    {
      id: "card",
      component: "SettingsCard",
      props: { title: "Tax calendar" },
      children: ["t-cor", "table", "save"],
    },
    {
      id: "t-cor",
      component: "ToggleRow",
      props: {
        name: "corUploadedAndChecked",
        label: "COR uploaded and checked",
        description: `When off, the calendar shows: “${TAX_CALENDAR_PROVISIONAL_BANNER}”`,
        value: { path: "/taxCalendar/corUploadedAndChecked" },
      },
    },
    {
      id: "table",
      component: "DataTable",
      props: {
        stickyHeader: true,
        blankKinds: { unset: "—", notApplicable: "n/a" },
        columns: [
          { key: "label", label: "Form", sortable: false },
          { key: "enabled", label: "Show", sortable: false },
          { key: "dueDay", label: "Due day of month", sortable: false },
          { key: "dueMonth", label: "Due month (annual / year-end)", sortable: false },
        ],
        rows: { path: "/taxCalendar/obligations" },
      },
    },
    {
      id: "save",
      component: "StickySaveBar",
      props: { scopeLabel: "Saves Tax calendar only", action: "taxCalendar.save" },
    },
  ],
  dataModel: { taxCalendar: { path: "/taxCalendar" } },
  actions: {
    "taxCalendar.save": { handler: "saveSettingsAction('taxCalendar') (existing)" },
  },
};
