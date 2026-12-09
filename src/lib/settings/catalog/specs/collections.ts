/**
 * Spec — settings.booklet.collections (plan §6.3/§6.4; Settings
 * PR 10 consistency sweep).
 *
 * The Collections card is the booklet section's remaining
 * conventional card: §6.3 drew it as a one-field spec (NumberField
 * overdue grace days + StickySaveBar "Saves Collections only"), but
 * PR 6 shipped it in the conventional field array while the Invoice
 * booklet card above it went spec-rendered. PR 10's sweep (§8 PR 10
 * row) converts it, landing the §6.3 drawing and its save bar (O1)
 * so the section — and, with PR 10, the whole settings surface —
 * renders from specs.
 *
 * The card's save action, its parser and the value it posts are the
 * existing ones — this spec authorizes no change to what the card
 * saves, only to how it renders (§8: settings save semantics never
 * change in any PR). The booklet usage-grid link between the two
 * cards stays a plain page-level link under the booklet card,
 * exactly where it sits today (the grid itself is existing,
 * unchanged — §9.4).
 *
 * Save-scope check (§8): "Saves Collections only" ↔
 * saveSettingsAction('collections') writes the `collections` key
 * only; its parser reads overdueGraceDays plus baseVersionId.
 */

import type { SurfaceSpec } from "../catalog";

export const COLLECTIONS_SPEC: SurfaceSpec = {
  protocolVersion: "1.0",
  surface: "settings.booklet.collections",
  components: [
    {
      id: "card",
      component: "SettingsCard",
      props: { title: "Collections" },
      children: ["f-overdueGraceDays", "save"],
    },
    {
      id: "f-overdueGraceDays",
      component: "FieldRow",
      props: {
        label: "Overdue grace days",
        hint: "Days after due date before a balance is marked overdue.",
        error: { path: "/errors/overdueGraceDays" },
      },
      children: ["f-overdueGraceDays-in"],
    },
    {
      id: "f-overdueGraceDays-in",
      component: "NumberField",
      props: {
        name: "overdueGraceDays",
        value: { path: "/collections/overdueGraceDays" },
        suffix: "days",
      },
    },
    {
      id: "save",
      component: "StickySaveBar",
      props: { scopeLabel: "Saves Collections only", action: "collections.save" },
    },
  ],
  dataModel: {
    collections: { path: "/collections" },
    errors: { path: "/errors" },
  },
  actions: {
    "collections.save": { handler: "saveSettingsAction('collections') (existing)" },
  },
};

/**
 * The spec as the settings page renders it: SettingsForm owns the
 * card chrome and title, so the tab spec omits the SettingsCard node
 * (the LISTS_TAB_SPEC precedent).
 */
export const COLLECTIONS_TAB_SPEC: SurfaceSpec = {
  ...COLLECTIONS_SPEC,
  components: COLLECTIONS_SPEC.components.filter((c) => c.id !== "card"),
};
