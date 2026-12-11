/**
 * Spec — settings.quote-terms.approval (plan §6.4, PR 8; HIGH RISK
 * surface — approval-limit money thresholds, input formatting only).
 *
 * The Approval rules card as a SettingsCard + fields + StickySaveBar
 * (O1). The card's save action, its parser and every value it posts
 * are the existing ones — this spec authorizes no change to what the
 * card saves, only to how it renders (§8: settings save semantics
 * never change in any PR). Approval-rule semantics — who can approve
 * what, and what each threshold means — are untouched: the two peso
 * thresholds become MoneyFields (R-O2), which post the same raw peso
 * string the conventional number inputs posted (see the parity test);
 * only the display gains grouped formatting, at rest and while
 * editing (the MoneyField's in-edit formatter, PR 8).
 *
 * Labels, order and hints are the shipped card's own, verbatim: the
 * margin field first (the §6.4 tree lists the MoneyFields first, but
 * the card's order is the parity baseline, as with every other label
 * carried over in this sequence). The two peso hints are composed by
 * the page with formatPeso, exactly as the conventional field array
 * composed them, and arrive as parameters (the tax-year precedent).
 * The conventional ₱ prefix adornment has no catalog counterpart —
 * the MoneyField owns its digits (Money.format carries no sign; the
 * sign lives in the "Now ₱…" hint, as on the Tax year card).
 *
 * Save-scope check (§8): scopeLabel "Saves Approval rules only" ↔
 * the approval parser reads only this card's fields (marginBelowPct,
 * totalAbove, poTotalAbove) plus baseVersionId.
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
        error: { path: opts.errorPath },
      },
      children: [child.id],
    },
    child,
  ];
}

export function approvalSpec(totalAboveHint: string, poTotalAboveHint: string): SurfaceSpec {
  const components: SpecComponent[] = [
    {
      id: "card",
      component: "SettingsCard",
      props: { title: "Approval rules" },
      children: ["f-marginBelowPct", "f-totalAbove", "f-poTotalAbove", "save"],
    },
    ...row("f-marginBelowPct", "Needs approval if margin is below", { errorPath: "/errors/marginBelowPct" }, {
      id: "f-marginBelowPct-in",
      component: "NumberField",
      props: { name: "marginBelowPct", value: { path: "/approval/marginBelowPct" }, suffix: "%" },
    }),
    ...row("f-totalAbove", "Needs approval if total is above", { hint: totalAboveHint, errorPath: "/errors/totalAbove" }, {
      id: "f-totalAbove-in",
      component: "MoneyField",
      props: { name: "totalAbove", value: { path: "/approval/totalAbove" }, currency: "PHP" },
    }),
    ...row(
      "f-poTotalAbove",
      "PO needs Approver/Admin if total is above",
      { hint: poTotalAboveHint, errorPath: "/errors/poTotalAbove" },
      {
        id: "f-poTotalAbove-in",
        component: "MoneyField",
        props: { name: "poTotalAbove", value: { path: "/approval/poTotalAbove" }, currency: "PHP" },
      },
    ),
    {
      id: "save",
      component: "StickySaveBar",
      props: { scopeLabel: "Saves Approval rules only", action: "approval.save" },
    },
  ];
  return {
    protocolVersion: "1.0",
    surface: "settings.quote-terms.approval",
    components,
    dataModel: {
      approval: { path: "/approval" },
      errors: { path: "/errors" },
    },
    actions: {
      "approval.save": { handler: "saveSettingsAction('approval') (existing)" },
    },
  };
}

/**
 * The spec as the settings page renders it: SettingsForm owns the
 * card chrome and title, so the tab spec omits the SettingsCard node
 * (the ALERTS_TAB_SPEC precedent).
 */
export function approvalTabSpec(totalAboveHint: string, poTotalAboveHint: string): SurfaceSpec {
  const spec = approvalSpec(totalAboveHint, poTotalAboveHint);
  return { ...spec, components: spec.components.filter((c) => c.id !== "card") };
}
