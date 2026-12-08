/**
 * Spec — settings.company.identity (plan §6.4).
 *
 * The App identity card: its seven text fields as built — labels,
 * hints and the two full-width fields (policies URL, policy version
 * line) carried over from the conventional form. No D/O item targets
 * this card's contents; it is specced for shell consistency with the
 * rest of the Company section.
 *
 * NO StickySaveBar: App identity is a named R-O1 exception — the card
 * keeps its own save, the host form's top "Save changes" button, which
 * posts to the same existing action named below. Each FieldRow binds
 * its save error from the model's errors root (the identity schema's
 * required/length rules are the reachable field errors in this card).
 */

import type { SpecComponent, SurfaceSpec } from "../catalog";

function field(
  name: string,
  label: string,
  opts?: { hint?: string; full?: boolean },
): SpecComponent[] {
  return [
    {
      id: `f-${name}`,
      component: "FieldRow",
      props: {
        label,
        ...(opts?.hint ? { hint: opts.hint } : {}),
        ...(opts?.full ? { full: true } : {}),
        error: { path: `/errors/${name}` },
      },
      children: [`f-${name}-in`],
    },
    {
      id: `f-${name}-in`,
      component: "TextField",
      props: { name, value: { path: `/identity/${name}` } },
    },
  ];
}

const FIELDS: SpecComponent[] = [
  ...field("policiesUrl", "Policies page URL", {
    hint: "Printed as a QR code and link on quote and sales-order prints.",
    full: true,
  }),
  ...field("policiesDisplayHost", "Policies link, shown as text"),
  ...field("policyVersionLine", "Policy version line", {
    hint: "Footer line on customer-facing prints. Bumping a version waits for the retained lawyer's confirmation.",
    full: true,
  }),
  ...field("smsSenderId", "SMS sender ID (default)", {
    hint: "The UNISMS_SENDER_ID environment setting still overrides this at send time.",
  }),
  ...field("csvFilePrefix", "CSV export filename prefix", {
    hint: "Downloads are named <prefix>-<register>-…. Leave blank for no prefix.",
  }),
  ...field("appTitle", "App title", {
    hint: "Browser tab title, and the installed app's full name.",
  }),
  ...field("appShortName", "App short name", {
    hint: "The installed app's short name.",
  }),
];

export const IDENTITY_SPEC: SurfaceSpec = {
  protocolVersion: "1.0",
  surface: "settings.company.identity",
  components: [
    {
      id: "card",
      component: "SettingsCard",
      props: { title: "App identity" },
      children: FIELDS.filter((c) => c.component === "FieldRow").map((c) => c.id),
    },
    ...FIELDS,
  ],
  dataModel: {
    identity: { path: "/identity" },
    errors: { path: "/errors" },
  },
  actions: {
    "identity.save": { handler: "saveSettingsAction('identity') (existing)" },
  },
};

/**
 * The spec as the settings page renders it: SettingsForm owns the card
 * chrome and title, so the tab spec omits the SettingsCard node — the
 * USERS_TAB_SPEC precedent from PR 3.
 */
export const IDENTITY_TAB_SPEC: SurfaceSpec = {
  ...IDENTITY_SPEC,
  components: IDENTITY_SPEC.components.filter((c) => c.id !== "card"),
};
