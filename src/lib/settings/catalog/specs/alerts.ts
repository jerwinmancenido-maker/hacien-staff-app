/**
 * Spec — settings.company.alerts (plan §6.4, the light spec).
 *
 * The Email alerts card: one FieldGroup per alert event (the group's
 * root composes the posted names — "goodsReceived.enabled",
 * "goodsReceived.role.admin", "goodsReceived.emails" — exactly the
 * names the conventional form posts and settings/form.ts parses), the
 * event's help as the enabled toggle's description, and the card's
 * StickySaveBar (O1; R-O1).
 *
 * The events, labels and help texts come from ALERT_EVENTS — the same
 * constants the conventional form renders from — so the spec cannot
 * drift from the form's words. The model carries each rule's roles as
 * three booleans (roles.admin / roles.approver / roles.staff). The
 * posted names compose at render: the group's key ("goodsReceived",
 * from its root) plus each field's dotted name as written in the spec
 * — "enabled", "role.admin", "role.approver", "role.staff", "emails"
 * — giving exactly the parser's names ("goodsReceived.role.admin").
 *
 * Save-scope check (§8): scopeLabel "Saves Email alerts only" ↔ the
 * card's save action writes the `alerts` settings key and nothing else.
 */

import { ALERT_EVENTS } from "@/lib/settings/schema";
import type { SpecComponent, SurfaceSpec } from "../catalog";

function eventGroup(key: string, label: string, help: string): SpecComponent[] {
  const root = `/alerts/${key}`;
  return [
    {
      id: `g-${key}`,
      component: "FieldGroup",
      props: { root, legend: label },
      children: [`${key}-enabled`, `${key}-role-admin`, `${key}-role-approver`, `${key}-role-staff`, `${key}-emails`],
    },
    {
      id: `${key}-enabled`,
      component: "ToggleRow",
      props: { name: "enabled", label: "Send this alert", description: help, value: { path: `${root}/enabled` } },
    },
    {
      id: `${key}-role-admin`,
      component: "ToggleRow",
      props: { name: "role.admin", label: "Admins", value: { path: `${root}/roles/admin` } },
    },
    {
      id: `${key}-role-approver`,
      component: "ToggleRow",
      props: { name: "role.approver", label: "Approvers", value: { path: `${root}/roles/approver` } },
    },
    {
      id: `${key}-role-staff`,
      component: "ToggleRow",
      props: { name: "role.staff", label: "Staff", value: { path: `${root}/roles/staff` } },
    },
    {
      id: `${key}-emails`,
      component: "FieldRow",
      props: {
        label: "Extra email addresses (one per line)",
        full: true,
        error: { path: `/errors/${key}/emails` },
      },
      children: [`${key}-emails-in`],
    },
    {
      id: `${key}-emails-in`,
      component: "LinesField",
      props: { name: "emails", value: { path: `${root}/emails` }, rows: 8 },
    },
  ];
}

export const ALERTS_SPEC: SurfaceSpec = {
  protocolVersion: "1.0",
  surface: "settings.company.alerts",
  components: [
    {
      id: "card",
      component: "SettingsCard",
      props: { title: "Email alerts" },
      children: [...ALERT_EVENTS.map((ev) => `g-${ev.key}`), "save"],
    },
    ...ALERT_EVENTS.flatMap((ev) => eventGroup(ev.key, ev.label, ev.help)),
    {
      id: "save",
      component: "StickySaveBar",
      props: { scopeLabel: "Saves Email alerts only", action: "alerts.save" },
    },
  ],
  dataModel: {
    alerts: { path: "/alerts" },
    errors: { path: "/errors" },
  },
  actions: {
    "alerts.save": { handler: "saveSettingsAction('alerts') (existing)" },
  },
};

/**
 * The spec as the settings page renders it: SettingsForm owns the card
 * chrome and title, so the tab spec omits the SettingsCard node — the
 * USERS_TAB_SPEC precedent from PR 3. (The card's intro paragraph stays
 * page-level host content, exactly where it sits today.)
 */
export const ALERTS_TAB_SPEC: SurfaceSpec = {
  ...ALERTS_SPEC,
  components: ALERTS_SPEC.components.filter((c) => c.id !== "card"),
};
