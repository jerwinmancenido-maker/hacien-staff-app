/**
 * Spec — settings.quote-terms.lists (plan §6.4, PR 8).
 *
 * The Lists card as a SettingsCard + fields + StickySaveBar (O1):
 * the two line lists as LinesFields, whose height fits their content
 * (O9 — the §5 #21 fix: auto-grow, the spec's rows as the floor,
 * instead of the conventional fixed 8-row box). The card's save
 * action, its parser and every value it posts are the existing
 * ones — this spec authorizes no change to what the card saves,
 * only to how it renders (§8: settings save semantics never change
 * in any PR).
 *
 * The paymentTermPresets payload is NOT a catalog field: the host
 * posts it as a hidden input beside baseVersionId (SettingsForm's
 * hiddenFields), exactly as the conventional form's kind:"hidden"
 * field posted it, so saving the plain lists never resets the
 * presets the card below edits (the Tax year preservation-input
 * precedent). The presets card itself is PR 10's (§11 census
 * amendment item 1b) and is not touched here.
 *
 * Labels and hints are the shipped card's own, verbatim. Neither
 * LinesField names a rows floor: the catalog default (min 3 lines,
 * grow with content) is the O9 behaviour the card adopts.
 *
 * Save-scope check (§8): scopeLabel "Saves Lists only" ↔ the lists
 * parser reads only this card's fields (paymentTerms, contactRoles)
 * plus the host's paymentTermPresets preservation input and
 * baseVersionId.
 */

import type { SpecComponent, SurfaceSpec } from "../catalog";

function row(
  id: string,
  label: string,
  opts: { hint?: string; errorPath: string },
  child: SpecComponent,
): SpecComponent[] {
  return [
    {
      id,
      component: "FieldRow",
      props: {
        label,
        ...(opts.hint ? { hint: opts.hint } : {}),
        full: true,
        error: { path: opts.errorPath },
      },
      children: [child.id],
    },
    child,
  ];
}

export const LISTS_SPEC: SurfaceSpec = {
  protocolVersion: "1.0",
  surface: "settings.quote-terms.lists",
  components: [
    {
      id: "card",
      component: "SettingsCard",
      props: { title: "Lists" },
      children: ["f-paymentTerms", "f-contactRoles", "save"],
    },
    ...row("f-paymentTerms", "Payment terms options", { hint: "One per line.", errorPath: "/errors/paymentTerms" }, {
      id: "f-paymentTerms-in",
      component: "LinesField",
      props: { name: "paymentTerms", value: { path: "/lists/paymentTerms" } },
    }),
    ...row("f-contactRoles", "Contact roles", { hint: "One per line.", errorPath: "/errors/contactRoles" }, {
      id: "f-contactRoles-in",
      component: "LinesField",
      props: { name: "contactRoles", value: { path: "/lists/contactRoles" } },
    }),
    {
      id: "save",
      component: "StickySaveBar",
      props: { scopeLabel: "Saves Lists only", action: "lists.save" },
    },
  ],
  dataModel: {
    lists: { path: "/lists" },
    errors: { path: "/errors" },
  },
  actions: {
    "lists.save": { handler: "saveSettingsAction('lists') (existing)" },
  },
};

/**
 * The spec as the settings page renders it: SettingsForm owns the
 * card chrome and title, so the tab spec omits the SettingsCard node
 * (the ALERTS_TAB_SPEC precedent).
 */
export const LISTS_TAB_SPEC: SurfaceSpec = {
  ...LISTS_SPEC,
  components: LISTS_SPEC.components.filter((c) => c.id !== "card"),
};
