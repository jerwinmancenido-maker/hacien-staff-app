/**
 * Render parity — Settings PR 4 (plan §8): Businesses + Company remainder.
 *
 * BASELINE (captured before replacement, per §8's baseline duty): the
 * golden posted-field maps below were recorded from the CONVENTIONAL
 * rendering at base af28f88b — SettingsForm with the field arrays the
 * settings page passes today, and BusinessesForm as built. The spec path
 * (added with the conversion) is asserted against the SAME golden maps:
 * a spec-rendered card must post what the conventional card posts —
 * every field, including the pinned baseVersionId — and nothing else.
 *
 * The one named, deliberate delta: the Features "Books" toggle label —
 * conventional "Enable Books (read-only registers / export)" vs the
 * plan's §6.4 disambiguated "Enable Books — read-only BIR registers /
 * export" on the spec side (O10). It is asserted explicitly on both
 * sides, never silently absorbed into a text comparison.
 *
 * Fixture design: mixed on/off toggles; alert rules with partial roles,
 * one multi-address list, one empty-everything rule; an identity with
 * an empty CSV prefix (the one identity field allowed to be blank).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SettingsForm, type FieldSpec } from "@/app/(app)/settings/SettingsForm";
import { BusinessesForm } from "@/app/(app)/settings/BusinessesForm";
import { ALERT_EVENTS, SETTINGS_LABELS } from "@/lib/settings/schema";
import type { BusinessRow } from "@/lib/services/businesses";
import type { FormState } from "@/lib/validation/forms";
import { extractFormFields, extractText } from "./settings-parity-harness";

const noopAction = async (): Promise<FormState> => ({ ok: true });
const VERSION_ID = "v-fixture-4";

// ------------------------------------------------------------------ fixture

const FIXTURE = {
  features: {
    payablesEnabled: true,
    cashEnabled: false,
    booksEnabled: true,
    payables2307Enabled: false,
    itemsImportEnabled: true,
    periodCloseEnabled: false,
    warrantyClaimsEnabled: true,
    receivingEmailEnabled: true,
    customerPaymentEmailEnabled: false,
    customerDeliveryEmailEnabled: true,
  },
  alerts: {
    goodsReceived: { enabled: true, channel: "email" as const, roles: ["admin", "approver"] as string[], emails: ["ops@example.com", "team@example.com"] },
    supplierPayment: { enabled: false, channel: "email" as const, roles: ["admin"] as string[], emails: [] as string[] },
    collection: { enabled: true, channel: "email" as const, roles: [] as string[], emails: ["solo@example.com"] },
    quoteApproved: { enabled: false, channel: "email" as const, roles: ["staff"] as string[], emails: [] as string[] },
    salesOrderConfirmed: { enabled: true, channel: "email" as const, roles: ["admin", "approver", "staff"] as string[], emails: [] as string[] },
  },
  identity: {
    policiesUrl: "https://example.com/policies",
    policiesDisplayHost: "example.com/policies",
    policyVersionLine: "Terms of Sale v9.9 · example.com/policies",
    smsSenderId: "ACME",
    csvFilePrefix: "",
    appTitle: "ACME Staff",
    appShortName: "ACME",
  },
};

// ------------------------------------------- conventional field arrays (base)
// Transcribed from src/app/(app)/settings/page.tsx at base af28f88b —
// the exact arrays the page passes SettingsForm today. The spec side is
// proven against the golden maps these arrays produce, so a transcription
// slip fails the baseline leg, not the conversion.

function featuresFields(f: typeof FIXTURE.features, appShortName: string): FieldSpec[] {
  return [
    { name: "payablesEnabled", label: "Enable Payables (supplier payments)", kind: "checkbox", value: f.payablesEnabled, hint: "OFF by default." },
    { name: "cashEnabled", label: "Enable Cash (accounts, expenses, transfers)", kind: "checkbox", value: f.cashEnabled, hint: "OFF by default." },
    { name: "booksEnabled", label: "Enable Books (read-only registers / export)", kind: "checkbox", value: f.booksEnabled, hint: "OFF by default. Draft BIR format — confirm with accountant/RDO." },
    { name: "payables2307Enabled", label: "Enable Payables 2307 to issue (withholding agent)", kind: "checkbox", value: f.payables2307Enabled, hint: `OFF by default. Leave OFF — ${appShortName} does not withhold tax from suppliers unless tagged by BIR as a withholding agent.` },
    { name: "itemsImportEnabled", label: "Enable CSV import (Item catalog)", kind: "checkbox", value: f.itemsImportEnabled, hint: "OFF by default. Turn on to import items from a .csv file on the Items page." },
    { name: "periodCloseEnabled", label: "Enable Period close (Books — lock a month against new postings)", kind: "checkbox", value: f.periodCloseEnabled, hint: "OFF by default. Turn on to close and reopen months on the Books page. Closing a month refuses new postings dated in it until an Admin reopens it." },
    { name: "warrantyClaimsEnabled", label: "Enable Warranty claims (supplier claims on receiving lines)", kind: "checkbox", value: f.warrantyClaimsEnabled, hint: "OFF by default. Turn on to file and track supplier warranty claims from the Receiving pages." },
    { name: "receivingEmailEnabled", label: "Email the team when goods are received", kind: "checkbox", value: f.receivingEmailEnabled, hint: "ON by default. Who receives it is set under Email alerts below (default: the PO's creator and every active Admin/Approver). The bell also shows goods received in the last 7 days." },
    { name: "customerPaymentEmailEnabled", label: "Email the customer when a payment is applied to their billing", kind: "checkbox", value: f.customerPaymentEmailEnabled, hint: "OFF by default. Turn on to send one receipt email per billing a collection settles, sent to the customer's main contact email — what was applied (cash, plus withholding tax if any) and the balance left on that billing." },
    { name: "customerDeliveryEmailEnabled", label: "Email the customer when a delivery is recorded on their order", kind: "checkbox", value: f.customerDeliveryEmailEnabled, hint: "OFF by default. Turn on to send one email per delivery, sent to the customer's main contact email — the DR number, what was delivered, and what remains to deliver." },
  ];
}

function alertsFields(a: typeof FIXTURE.alerts): FieldSpec[] {
  return ALERT_EVENTS.flatMap((ev) => {
    const rule = a[ev.key];
    return [
      { group: ev.label, name: `${ev.key}.enabled`, label: "Send this alert", kind: "checkbox" as const, value: rule.enabled, hint: ev.help },
      { name: `${ev.key}.role.admin`, label: "Admins", kind: "checkbox" as const, value: rule.roles.includes("admin") },
      { name: `${ev.key}.role.approver`, label: "Approvers", kind: "checkbox" as const, value: rule.roles.includes("approver") },
      { name: `${ev.key}.role.staff`, label: "Staff", kind: "checkbox" as const, value: rule.roles.includes("staff") },
      { name: `${ev.key}.emails`, label: "Extra email addresses (one per line)", kind: "lines" as const, value: rule.emails, full: true },
    ];
  });
}

function identityFields(i: typeof FIXTURE.identity): FieldSpec[] {
  return [
    { name: "policiesUrl", label: "Policies page URL", kind: "text", value: i.policiesUrl, hint: "Printed as a QR code and link on quote and sales-order prints.", full: true },
    { name: "policiesDisplayHost", label: "Policies link, shown as text", kind: "text", value: i.policiesDisplayHost },
    { name: "policyVersionLine", label: "Policy version line", kind: "text", value: i.policyVersionLine, hint: "Footer line on customer-facing prints. Bumping a version waits for the retained lawyer's confirmation.", full: true },
    { name: "smsSenderId", label: "SMS sender ID (default)", kind: "text", value: i.smsSenderId, hint: "The UNISMS_SENDER_ID environment setting still overrides this at send time." },
    { name: "csvFilePrefix", label: "CSV export filename prefix", kind: "text", value: i.csvFilePrefix, hint: "Downloads are named <prefix>-<register>-…. Leave blank for no prefix." },
    { name: "appTitle", label: "App title", kind: "text", value: i.appTitle, hint: "Browser tab title, and the installed app's full name." },
    { name: "appShortName", label: "App short name", kind: "text", value: i.appShortName, hint: "The installed app's short name." },
  ];
}

// ------------------------------------------------------------------- golden
// What a browser posts for the fixture, per card. A checkbox posts the
// hidden "false" plus "true" when checked (the settings pattern; the
// action reads the LAST value). baseVersionId pins the save to the
// version the form was rendered from — it must survive the conversion.

const check = (on: boolean): string[] => (on ? ["false", "true"] : ["false"]);

const GOLDEN_FEATURES = new Map<string, string[]>([
  ["baseVersionId", [VERSION_ID]],
  ["payablesEnabled", check(true)],
  ["cashEnabled", check(false)],
  ["booksEnabled", check(true)],
  ["payables2307Enabled", check(false)],
  ["itemsImportEnabled", check(true)],
  ["periodCloseEnabled", check(false)],
  ["warrantyClaimsEnabled", check(true)],
  ["receivingEmailEnabled", check(true)],
  ["customerPaymentEmailEnabled", check(false)],
  ["customerDeliveryEmailEnabled", check(true)],
]);

const GOLDEN_ALERTS = new Map<string, string[]>([
  ["baseVersionId", [VERSION_ID]],
  ["goodsReceived.enabled", check(true)],
  ["goodsReceived.role.admin", check(true)],
  ["goodsReceived.role.approver", check(true)],
  ["goodsReceived.role.staff", check(false)],
  ["goodsReceived.emails", ["ops@example.com\nteam@example.com"]],
  ["supplierPayment.enabled", check(false)],
  ["supplierPayment.role.admin", check(true)],
  ["supplierPayment.role.approver", check(false)],
  ["supplierPayment.role.staff", check(false)],
  ["supplierPayment.emails", [""]],
  ["collection.enabled", check(true)],
  ["collection.role.admin", check(false)],
  ["collection.role.approver", check(false)],
  ["collection.role.staff", check(false)],
  ["collection.emails", ["solo@example.com"]],
  ["quoteApproved.enabled", check(false)],
  ["quoteApproved.role.admin", check(false)],
  ["quoteApproved.role.approver", check(false)],
  ["quoteApproved.role.staff", check(true)],
  ["quoteApproved.emails", [""]],
  ["salesOrderConfirmed.enabled", check(true)],
  ["salesOrderConfirmed.role.admin", check(true)],
  ["salesOrderConfirmed.role.approver", check(true)],
  ["salesOrderConfirmed.role.staff", check(true)],
  ["salesOrderConfirmed.emails", [""]],
]);

const GOLDEN_IDENTITY = new Map<string, string[]>([
  ["baseVersionId", [VERSION_ID]],
  ["policiesUrl", ["https://example.com/policies"]],
  ["policiesDisplayHost", ["example.com/policies"]],
  ["policyVersionLine", ["Terms of Sale v9.9 · example.com/policies"]],
  ["smsSenderId", ["ACME"]],
  ["csvFilePrefix", [""]],
  ["appTitle", ["ACME Staff"]],
  ["appShortName", ["ACME"]],
]);

function expectGolden(actual: Map<string, string[]>, golden: Map<string, string[]>) {
  for (const [name, values] of golden) {
    expect(actual.get(name), `posts ${name}`).toEqual(values);
  }
  for (const name of actual.keys()) {
    expect(golden.has(name), `no extra posted field ${name}`).toBe(true);
  }
}

function conventionalCard(title: string, label: string, fields: FieldSpec[], showDocumentsOnlyFooter = true): string {
  return renderToStaticMarkup(
    createElement(SettingsForm, {
      title,
      label,
      versionId: VERSION_ID,
      action: noopAction,
      fields,
      showDocumentsOnlyFooter,
    }),
  );
}

// ------------------------------------------------------------------ baseline

describe("parity baseline (conventional path, base af28f88b)", () => {
  it("Features: the conventional card posts the golden map", () => {
    const html = conventionalCard("Features", SETTINGS_LABELS.features, featuresFields(FIXTURE.features, FIXTURE.identity.appShortName));
    expectGolden(extractFormFields(html), GOLDEN_FEATURES);
    expect(extractText(html)).toContain("Enable Books (read-only registers / export)");
  });

  it("Email alerts: the conventional card posts the golden map", () => {
    const html = conventionalCard("Email alerts", SETTINGS_LABELS.alerts, alertsFields(FIXTURE.alerts), false);
    expectGolden(extractFormFields(html), GOLDEN_ALERTS);
    const text = extractText(html);
    for (const ev of ALERT_EVENTS) expect(text).toContain(ev.label);
  });

  it("App identity: the conventional card posts the golden map", () => {
    const html = conventionalCard("App identity", SETTINGS_LABELS.identity, identityFields(FIXTURE.identity));
    expectGolden(extractFormFields(html), GOLDEN_IDENTITY);
  });
});

// ---------------------------------------------------------------- businesses

const BIZ_FIXTURE: BusinessRow[] = [
  { id: "b1", name: "Acme Trading", shortLabel: "AT", active: true, sortOrder: 1 },
  { id: "b2", name: "Beta Supplies", shortLabel: "BS", active: false, sortOrder: 2 },
];

function renderBusinesses(): string {
  return renderToStaticMarkup(
    createElement(BusinessesForm, {
      ownCompanyName: "ACME Own Co",
      businesses: BIZ_FIXTURE,
      saveAction: noopAction,
      toggleAction: noopAction,
    }),
  );
}

describe("parity baseline: Businesses forms post what they post today", () => {
  it("the whole card posts the golden field set (add + row + toggle forms)", () => {
    const fields = extractFormFields(renderBusinesses());
    // Add form: two empty fields, no id.
    // Row save forms: id + name + shortLabel (the inactive row's inputs
    // are disabled, so only its id posts). Toggle forms: id + the
    // target active value ("false" for the active row, "true" for the
    // switched-off one). Values are per-name in document order.
    expect(fields.get("id")).toEqual(["b1", "b1", "b2", "b2"]);
    expect(fields.get("name")).toEqual(["Acme Trading", ""]);
    expect(fields.get("shortLabel")).toEqual(["AT", ""]);
    expect(fields.get("active")).toEqual(["false", "true"]);
    for (const name of fields.keys()) {
      expect(["id", "name", "shortLabel", "active"]).toContain(name);
    }
  });

  it("the card's words are the baseline words", () => {
    const text = extractText(renderBusinesses());
    expect(text).toContain("Add a business");
    expect(text).toContain("Business name");
    expect(text).toContain("Short label");
    expect(text).toContain("Add business");
  });
});
