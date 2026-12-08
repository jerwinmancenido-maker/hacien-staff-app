/**
 * Spec — settings.company.features (plan §6.4).
 *
 * The Features card: its ten toggles as built, ending with the card's
 * StickySaveBar (O1; R-O1 — the host's top-right save steps aside when
 * the spec carries the bar). Toggle behaviour and the env overrides
 * behind them are unchanged; the spec describes rendering only.
 *
 * The one deliberate wording change in this spec (O10): the Books
 * toggle's label is the plan's disambiguated "Enable Books — read-only
 * BIR registers / export" — the conventional label "Enable Books
 * (read-only registers / export)" reads as the invoice booklet beside
 * the Period close toggle's own "(Books — …)" reference. Every other
 * label and description is the conventional form's, verbatim —
 * including the payables-2307 description's interpolation of the app
 * short name, which is why this spec is built by a function (the
 * shell spec's version-line precedent in specs/shell.ts).
 *
 * Save-scope check (§8): scopeLabel "Saves Features only" ↔ the card's
 * save action writes the `features` settings key and nothing else.
 */

import type { SpecComponent, SurfaceSpec } from "../catalog";

function toggle(id: string, name: string, label: string, description: string): SpecComponent {
  return {
    id,
    component: "ToggleRow",
    props: { name, label, description, value: { path: `/features/${name}` } },
  };
}

export function featuresSpec(appShortName: string): SurfaceSpec {
  const toggles: SpecComponent[] = [
    toggle("t-payables", "payablesEnabled", "Enable Payables (supplier payments)", "OFF by default."),
    toggle("t-cash", "cashEnabled", "Enable Cash (accounts, expenses, transfers)", "OFF by default."),
    toggle(
      "t-books",
      "booksEnabled",
      "Enable Books — read-only BIR registers / export",
      "OFF by default. Draft BIR format — confirm with accountant/RDO.",
    ),
    toggle(
      "t-payables2307",
      "payables2307Enabled",
      "Enable Payables 2307 to issue (withholding agent)",
      `OFF by default. Leave OFF — ${appShortName} does not withhold tax from suppliers unless tagged by BIR as a withholding agent.`,
    ),
    toggle(
      "t-items-import",
      "itemsImportEnabled",
      "Enable CSV import (Item catalog)",
      "OFF by default. Turn on to import items from a .csv file on the Items page.",
    ),
    toggle(
      "t-period-close",
      "periodCloseEnabled",
      "Enable Period close (Books — lock a month against new postings)",
      "OFF by default. Turn on to close and reopen months on the Books page. Closing a month refuses new postings dated in it until an Admin reopens it.",
    ),
    toggle(
      "t-warranty",
      "warrantyClaimsEnabled",
      "Enable Warranty claims (supplier claims on receiving lines)",
      "OFF by default. Turn on to file and track supplier warranty claims from the Receiving pages.",
    ),
    toggle(
      "t-receiving-email",
      "receivingEmailEnabled",
      "Email the team when goods are received",
      "ON by default. Who receives it is set under Email alerts below (default: the PO's creator and every active Admin/Approver). The bell also shows goods received in the last 7 days.",
    ),
    toggle(
      "t-customer-payment-email",
      "customerPaymentEmailEnabled",
      "Email the customer when a payment is applied to their billing",
      "OFF by default. Turn on to send one receipt email per billing a collection settles, sent to the customer's main contact email — what was applied (cash, plus withholding tax if any) and the balance left on that billing.",
    ),
    toggle(
      "t-customer-delivery-email",
      "customerDeliveryEmailEnabled",
      "Email the customer when a delivery is recorded on their order",
      "OFF by default. Turn on to send one email per delivery, sent to the customer's main contact email — the DR number, what was delivered, and what remains to deliver.",
    ),
  ];
  return {
    protocolVersion: "1.0",
    surface: "settings.company.features",
    components: [
      {
        id: "card",
        component: "SettingsCard",
        props: { title: "Features" },
        children: [...toggles.map((t) => t.id), "save"],
      },
      ...toggles,
      {
        id: "save",
        component: "StickySaveBar",
        props: { scopeLabel: "Saves Features only", action: "features.save" },
      },
    ],
    dataModel: {
      features: { path: "/features" },
      errors: { path: "/errors" },
    },
    actions: {
      "features.save": { handler: "saveSettingsAction('features') (existing)" },
    },
  };
}

/**
 * The spec as the settings page renders it: SettingsForm owns the card
 * chrome and title (it renders them today), so the tab spec omits the
 * SettingsCard node — the USERS_TAB_SPEC precedent from PR 3.
 */
export function featuresTabSpec(appShortName: string): SurfaceSpec {
  const spec = featuresSpec(appShortName);
  return { ...spec, components: spec.components.filter((c) => c.id !== "card") };
}
