/**
 * Settings leaf label registry (Settings plan §4 — extends SETTINGS_LABELS).
 *
 * SETTINGS_LABELS names the sections; this registry names every LEAF
 * under them, so the settings change log can render a changed field in
 * human words (`invoiceBooklet.salesInvoice.atpNo` → "Sales Invoice —
 * ATP no.") instead of the camelCase humanizer's guess. Labels are the
 * settings forms' own wording wherever a form renders the field.
 *
 * Keys are dotted paths from the settings root. Group nodes carry
 * labels too ("invoiceBooklet.salesInvoice" → "Sales Invoice") and a
 * leaf's rendered label is its group label + " — " + its own label.
 * The per-section maps below are flattened into SETTINGS_LEAF_LABELS so
 * two sections may reuse a leaf name ("collection" the numbering group
 * vs "collection" the alert) without colliding.
 *
 * An unregistered path falls back to the raw path, returned unchanged:
 * fail-visible, never silent (plan §4). PR 9's coverage proof enumerates
 * the change log's leaf paths against this map; the unit test walks the
 * settings schema and asserts every leaf is registered, so a new schema
 * field without a label fails the gate instead of reaching the log.
 *
 * The change log's one non-schema family — withholding versions, whose
 * before/after snapshots are keyed by rate code — is composed by a
 * dedicated branch in settingsLeafLabel below (WITHHOLDING_FIELD_LABELS):
 * the codes are data, not schema, so they are deliberately NOT part of
 * SETTINGS_LEAF_LABELS and the schema-coverage walk does not see them.
 *
 * Pure functions, no state (OOP rule 7).
 */

import { SETTINGS_KEYS, SETTINGS_LABELS, type SettingsKey } from "./schema";

const NUMBERING_LEAVES: Record<string, string> = {
  prefix: "Prefix",
  padding: "Number length (digits)",
  resetYearly: "Restart yearly",
};

const BOOKLET_GROUP_LEAVES: Record<string, string> = {
  atpNo: "ATP no.",
  atpDate: "ATP date",
  printer: "Printer",
  seriesFrom: "Series from",
  seriesTo: "Series to",
  bookletCount: "Number of booklets",
  setsPerBooklet: "Sets per booklet",
  isNonVat: "Marked NON-VAT",
};

const ALERT_RULE_LEAVES: Record<string, string> = {
  enabled: "Send this alert",
  channel: "Channel",
  roles: "Alert roles",
  emails: "Extra email addresses",
};

const OBLIGATION_LEAVES: Record<string, string> = {
  enabled: "Enabled",
  dueDay: "Due day",
  dueMonth: "Due month",
};

/**
 * Withholding rate fields, as saveWithholdingRates' snapshot `view`
 * names them. Labels are the withholding table's shipped column
 * labels (§6.2: Label / Applies to / ATC / Rate % / Active / Note).
 */
const WITHHOLDING_FIELD_LABELS: Record<string, string> = {
  label: "Label",
  appliesTo: "Applies to",
  atcCode: "ATC",
  rate: "Rate %",
  active: "Active",
  note: "Note",
};

function spreadGroups(
  groups: Record<string, string>,
  leaves: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [group, groupLabel] of Object.entries(groups)) {
    out[group] = groupLabel;
    for (const [leaf, leafLabel] of Object.entries(leaves)) {
      out[`${group}.${leaf}`] = leafLabel;
    }
  }
  return out;
}

const BY_SECTION: Record<string, Record<string, string>> = {
  approval: {
    marginBelowPct: "Needs approval if margin is below (%)",
    totalAbove: "Needs approval if total is above",
    poTotalAbove: "Needs approval if a PO total is above",
  },
  quotes: {
    defaultValidityDays: "Quotes are valid for (days)",
    quoteTerms: "Default quote terms",
  },
  numbering: spreadGroups(
    {
      quote: "Quote",
      salesOrder: "Sales order",
      supplierPo: "Supplier PO",
      receivingReport: "Receiving report",
      billing: "Billing",
      collection: "Collection",
      supplierPayment: "Supplier payment",
      expense: "Expense",
      cashTransfer: "Cash transfer",
      storeOrder: "Store order",
      lead: "Lead",
    },
    NUMBERING_LEAVES,
  ),
  taxYear: {
    year: "Tax year",
    nonVatLimit: "Non-VAT sales limit",
    isVatRegistered: "VAT registered",
    warnFirstPct: "First warning at (%)",
    warnSecondPct: "Second warning at (%)",
    incomeTaxMethod: "Income tax method",
    incomeTaxMethodsByYear: "Income tax method by year",
    holidays: "Public holidays",
    booksType: "Books of accounts type",
  },
  company: {
    name: "Registered business name",
    tradeName: "Trade name",
    tin: "TIN (with branch code)",
    address: "Business address",
    phone: "Phone",
    email: "Email",
    website: "Website",
    logoStorageKey: "Letterhead logo",
  },
  lists: {
    paymentTerms: "Payment terms options",
    contactRoles: "Contact roles",
    paymentTermPresets: "Payment term presets",
  },
  documents: {
    expiryWarningDays: "Document expiry warning (days)",
  },
  invoiceBooklet: {
    // The top-level leaves are the legacy set the Sales Invoice group
    // mirrors (plan §6.3's parameterised groups).
    ...BOOKLET_GROUP_LEAVES,
    label: "Booklet label",
    ...spreadGroups(
      {
        salesInvoice: "Sales Invoice",
        deliveryReceipt: "Delivery Receipt",
        collectionReceipt: "Collection Receipt",
      },
      BOOKLET_GROUP_LEAVES,
    ),
  },
  collections: {
    overdueGraceDays: "Overdue grace (days)",
  },
  features: {
    payablesEnabled: "Enable Payables (supplier payments)",
    cashEnabled: "Enable Cash (accounts, expenses, transfers)",
    booksEnabled: "Enable Books — read-only BIR registers / export",
    payables2307Enabled: "Enable Payables 2307 to issue (withholding agent)",
    warrantyClaimsEnabled: "Enable Warranty claims (supplier claims on receiving lines)",
    itemsImportEnabled: "Enable CSV import (Item catalog)",
    periodCloseEnabled: "Enable Period close (Books — lock a month against new postings)",
    receivingEmailEnabled: "Email the team when goods are received",
    customerPaymentEmailEnabled: "Email the customer when a payment is applied to their billing",
    customerDeliveryEmailEnabled: "Email the customer when a delivery is recorded on their order",
  },
  alerts: spreadGroups(
    {
      goodsReceived: "Goods received",
      supplierPayment: "Supplier payment",
      collection: "Collection",
      quoteApproved: "Quote approved",
      salesOrderConfirmed: "Sales order confirmed",
    },
    ALERT_RULE_LEAVES,
  ),
  messaging: {
    orderTextsEnabled: "Order text updates",
    orderConfirmed: "“Order confirmed” text",
    orderDelivered: "“Order delivered” text",
    orderPayment: "“Payment received” text",
  },
  taxCalendar: {
    corUploadedAndChecked: "COR uploaded and checked",
    obligations: "Obligations",
    ...spreadGroups(
      {
        "obligations.1701q": "Form 1701Q",
        "obligations.1701": "Form 1701",
        "obligations.1701a": "Form 1701A",
        "obligations.2551q": "Form 2551Q",
        "obligations.2550q": "Form 2550Q",
        "obligations.0619e": "Form 0619-E",
        "obligations.1601eq": "Form 1601-EQ",
        "obligations.books_accounts": "Books of accounts",
        "obligations.inventory_list": "Inventory list",
      },
      OBLIGATION_LEAVES,
    ),
  },
  identity: {
    policiesUrl: "Policies page URL",
    policiesDisplayHost: "Policies link, shown as text",
    policyVersionLine: "Policy version line",
    smsSenderId: "SMS sender ID (default)",
    csvFilePrefix: "CSV export filename prefix",
    appTitle: "App title",
    appShortName: "App short name",
  },
  wording: {
    nonVatLabel: "Retired — the letterhead label is derived from the tax category",
    inputTaxDisclaimer: "Input-tax disclaimer (billing & collection)",
    billingDisclaimer: "Billing disclaimer (the one disclaimer)",
    packingListDisclaimer: "Packing list disclaimer",
    ewt2307Note: "2307 note (supplier payment voucher)",
    thankYou: "Thank-you line",
    quotationNotInvoice: "Quotation footer line",
    salesOrderNotInvoice: "Sales order footer line",
    termsHeading: "Terms heading",
    termsPoint1ValidityDefault: "Point 1 — validity sentence (default)",
    termsPoint1ValidityCustom: "Point 1 — validity sentence (custom days; keep {days})",
    termsPoint1Body: "Point 1 — body",
    termsPoint2Upfront: "Point 2 — 100% upfront",
    termsPoint2FiftyFifty: "Point 2 — 50% down, 50% on delivery",
    termsPoint2Net30: "Point 2 — Net 30",
    termsPoint2Cod: "Point 2 — COD (Option 1A)",
    termsPaymentAntiFraud: "Point 2 — anti-fraud sentence (standard)",
    termsCustomTermsAntiFraud: "Point 2 — anti-fraud sentence (custom terms, Option 3A)",
    termsPoint3WithLeadTime: "Point 3 — with lead time (keep {days})",
    termsPoint3NoLeadTime: "Point 3 — no lead time",
    termsPoint4: "Point 4 — delivery & damage reporting",
    termsPoint5Goods: "Point 5A — warranty (goods)",
    termsPoint5Services: "Point 5B — warranty (services only)",
    termsPoint6: "Point 6 — withholding tax",
    termsPoint7: "Point 7 — ownership, late payment & venue",
    termsLateInterestPctPerYear: "Late-payment interest (point 7)",
    termsAttorneysFeesPct: "Attorney's fees (point 7)",
  },
  storeCatalogue: {
    categoryVocabulary: "Store category vocabulary",
    floorDivisor: "Store floor divisor",
  },
  print: {
    paperSize: "Paper size",
    showInputTaxDisclaimer: "Show input-tax disclaimer",
    showReceivingReportCosts: "Show costs on receiving reports",
    quoteTerms: "Quote terms",
    deliveryNotes: "Delivery notes",
    warrantyNotes: "Warranty notes",
    banks: "Bank accounts",
    eWallets: "E-wallets",
  },
};

/** Every registered settings path (groups and leaves), fully qualified. */
export const SETTINGS_LEAF_LABELS: Record<string, string> = Object.fromEntries(
  Object.entries(BY_SECTION).flatMap(([section, leaves]) =>
    Object.entries(leaves).map(([path, label]) => [`${section}.${path}`, label] as const),
  ),
);

const SECTION_KEYS = new Set<string>(SETTINGS_KEYS);

/**
 * The human label for a settings path — "Sales Invoice — ATP no." for
 * `invoiceBooklet.salesInvoice.atpNo`. A bare section key returns the
 * section's SETTINGS_LABELS text. Any path with an unregistered leaf or
 * group returns the raw path unchanged (fail-visible, plan §4).
 */
/** Every registered path that is itself a group (has registered children). */
const GROUP_PATHS: ReadonlySet<string> = new Set(
  Object.keys(SETTINGS_LEAF_LABELS).flatMap((key) => {
    const parts = key.split(".");
    return parts.slice(1, -1).map((_, i) => parts.slice(0, i + 2).join("."));
  }),
);

export function settingsLeafLabel(path: string): string {
  if (SECTION_KEYS.has(path)) return SETTINGS_LABELS[path as SettingsKey];
  const segments = path.split(".").filter(Boolean);
  // Withholding versions (changedKey = WITHHOLDING_SETTINGS_KEY,
  // "withholding") are not a settings section: their snapshots are
  // keyed by rate code, so the path is withholding.<CODE>.<field> —
  // the code is the group, the rate field the leaf, composed exactly
  // like a schema group. Any other shape, or an unregistered field,
  // falls back to the raw path (fail-visible).
  if (segments[0] === "withholding") {
    if (segments.length !== 3) return path;
    const field = WITHHOLDING_FIELD_LABELS[segments[2]!];
    return field === undefined ? path : `${segments[1]} — ${field}`;
  }
  if (
    segments.length === 3 &&
    segments[0] === "taxYear" &&
    segments[1] === "incomeTaxMethodsByYear" &&
    /^\d{4}$/.test(segments[2]!)
  ) {
    const group = SETTINGS_LEAF_LABELS["taxYear.incomeTaxMethodsByYear"];
    if (group !== undefined) return `${group} — ${segments[2]}`;
  }
  if (segments.length < 2 || !SECTION_KEYS.has(segments[0]!)) return path;
  const leaf = SETTINGS_LEAF_LABELS[path];
  if (leaf === undefined) return path;
  if (segments.length === 2) return leaf;
  // A path that is itself a group reads as its own label alone: its
  // parent group is context, not part of its name (a change-log entry
  // for the whole "Form 1701Q" obligation group must not read
  // "Obligations — Form 1701Q", as if a leaf under Obligations had
  // changed).
  if (GROUP_PATHS.has(path)) return leaf;
  const group = SETTINGS_LEAF_LABELS[segments.slice(0, -1).join(".")];
  if (group === undefined) return path;
  return `${group} — ${leaf}`;
}
