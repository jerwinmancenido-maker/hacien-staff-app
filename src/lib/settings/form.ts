// Builds a settings section value from a submitted form (input names are the
// field paths inside the section, e.g. "quote.prefix").

import { PAYMENT_TERM_PRESET_SEED, paymentTermPresetsSchema, type SettingsKey } from "./schema";

type Get = (name: string) => string | null;

const lines = (v: string | null) =>
  (v ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

const checked = (v: string | null) => v === "on" || v === "true";

export const NUMBERED_DOCS = [
  { key: "quote", label: "Quotes" },
  { key: "salesOrder", label: "Sales orders" },
  { key: "supplierPo", label: "Purchase Orders" },
  { key: "receivingReport", label: "Receiving reports" },
  { key: "billing", label: "Billings (internal)" },
  { key: "collection", label: "Collections (internal)" },
  { key: "supplierPayment", label: "Supplier payments (internal)" },
  { key: "expense", label: "Expenses (internal)" },
  { key: "cashTransfer", label: "Cash transfers (internal)" },
  { key: "storeOrder", label: "Store orders (web)" },
  { key: "lead", label: "Leads (web)" },
] as const;

export function settingsValueFromForm(key: SettingsKey, get: Get): unknown {
  switch (key) {
    case "approval":
      return { marginBelowPct: get("marginBelowPct"), totalAbove: get("totalAbove"), poTotalAbove: get("poTotalAbove") };
    case "quotes":
      return { defaultValidityDays: get("defaultValidityDays"), quoteTerms: get("quoteTerms") ?? "" };
    case "numbering":
      return Object.fromEntries(
        NUMBERED_DOCS.map((d) => [
          d.key,
          {
            prefix: (get(`${d.key}.prefix`) ?? "").toUpperCase(),
            padding: get(`${d.key}.padding`),
            resetYearly: checked(get(`${d.key}.resetYearly`)),
          },
        ]),
      );
    case "taxYear": {
      const yearRaw = (get("year") ?? "").trim();
      const yearNum = Number(yearRaw);
      const booksRaw = (get("booksType") ?? "").trim();
      const booksType =
        booksRaw === "loose_leaf" || booksRaw === "computerized" ? booksRaw : null;
      // Holiday lines: "YYYY-MM-DD" or "YYYY-MM-DD regular|special Optional name"
      const holidays = lines(get("holidays")).flatMap((line) => {
        if (line.startsWith("#")) return [];
        const parts = line.split(/\s+/);
        const ymd = parts[0] ?? "";
        if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return [];
        let kind: "regular" | "special" = "regular";
        let nameParts: string[] = [];
        if (parts[1] === "regular" || parts[1] === "special") {
          kind = parts[1];
          nameParts = parts.slice(2);
        } else if (parts.length > 1) {
          nameParts = parts.slice(1);
        }
        const name = nameParts.join(" ").trim();
        return name ? [{ ymd, kind, name }] : [{ ymd, kind }];
      });
      // Preserve years outside the visible selects (hidden prior map).
      const priorRaw = get("incomeTaxMethodsByYearPrior") ?? "";
      let incomeTaxMethodsByYear: Record<string, "EIGHT_PERCENT" | "GRADUATED"> = {};
      if (priorRaw.trim()) {
        try {
          const parsed = JSON.parse(priorRaw) as Record<string, string>;
          for (const [k, v] of Object.entries(parsed)) {
            if (v === "EIGHT_PERCENT" || v === "GRADUATED") incomeTaxMethodsByYear[k] = v;
          }
        } catch {
          // Invalid prior JSON is ignored; per-year selects still apply.
          incomeTaxMethodsByYear = {};
        }
      }
      // Per-year selects: methodByYear.YYYY
      const selectYearsRaw = (get("methodByYearYears") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      const selectYears = selectYearsRaw.length
        ? selectYearsRaw
        : Number.isInteger(yearNum)
          ? [String(yearNum - 1), String(yearNum), String(yearNum + 1)]
          : [];
      for (const y of selectYears) {
        const raw = (get(`methodByYear.${y}`) ?? "").trim();
        if (raw === "EIGHT_PERCENT" || raw === "GRADUATED") {
          incomeTaxMethodsByYear[y] = raw;
        }
      }
      const activeKey = Number.isInteger(yearNum) ? String(yearNum) : "";
      const fromActiveSelect = activeKey ? get(`methodByYear.${activeKey}`) : null;
      const incomeTaxMethod =
        fromActiveSelect === "GRADUATED" || fromActiveSelect === "EIGHT_PERCENT"
          ? fromActiveSelect
          : get("incomeTaxMethod") === "GRADUATED"
            ? "GRADUATED"
            : "EIGHT_PERCENT";
      if (activeKey) incomeTaxMethodsByYear[activeKey] = incomeTaxMethod;
      return {
        year: yearRaw,
        nonVatLimit: get("nonVatLimit"),
        warnFirstPct: get("warnFirstPct"),
        warnSecondPct: get("warnSecondPct"),
        incomeTaxMethod,
        incomeTaxMethodsByYear,
        isVatRegistered: checked(get("isVatRegistered")),
        holidays,
        booksType,
      };
    }
    case "company":
      return {
        name: get("name") ?? "",
        tradeName: get("tradeName") ?? "",
        tin: get("tin") ?? "",
        address: get("address") ?? "",
        phone: get("phone") ?? "",
        email: get("email") ?? "",
        website: get("website") ?? "",
        logoStorageKey: get("logoStorageKey") ?? "",
      };
    case "lists": {
      // Presets ride along as a hidden JSON field (rendered by the Lists
      // form from the current settings) so saving the plain lists never
      // resets them; absent or unreadable JSON falls back to the seed.
      let paymentTermPresets: unknown = PAYMENT_TERM_PRESET_SEED;
      const rawPresets = get("paymentTermPresets");
      if (rawPresets) {
        try {
          const parsed = paymentTermPresetsSchema.safeParse(JSON.parse(rawPresets));
          if (parsed.success) paymentTermPresets = parsed.data;
        } catch {
          // Keep the seed fallback.
        }
      }
      return {
        paymentTerms: lines(get("paymentTerms")),
        contactRoles: lines(get("contactRoles")),
        paymentTermPresets,
      };
    }
    case "documents":
      return { expiryWarningDays: get("expiryWarningDays") };
    case "invoiceBooklet": {
      const readType = (prefix: string) => ({
        atpNo: (get(`${prefix}.atpNo`) ?? "").trim(),
        atpDate: (get(`${prefix}.atpDate`) ?? "").trim(),
        printer: (get(`${prefix}.printer`) ?? "").trim(),
        seriesFrom: get(`${prefix}.seriesFrom`) ?? get("seriesFrom") ?? "1",
        seriesTo: get(`${prefix}.seriesTo`) ?? get("seriesTo") ?? "500",
        bookletCount: get(`${prefix}.bookletCount`) ?? "10",
        setsPerBooklet: get(`${prefix}.setsPerBooklet`) ?? "50",
        isNonVat: get(`${prefix}.isNonVat`) !== null ? checked(get(`${prefix}.isNonVat`)) : true,
      });
      const si = readType("salesInvoice");
      const dr = readType("deliveryReceipt");
      const cr = readType("collectionReceipt");
      return {
        seriesFrom: si.seriesFrom,
        seriesTo: si.seriesTo,
        label: get("label") ?? "",
        atpNo: si.atpNo,
        atpDate: si.atpDate,
        printer: si.printer,
        bookletCount: si.bookletCount,
        setsPerBooklet: si.setsPerBooklet,
        isNonVat: si.isNonVat,
        salesInvoice: si,
        deliveryReceipt: dr,
        collectionReceipt: cr,
      };
    }
    case "collections":
      return { overdueGraceDays: get("overdueGraceDays") };
    case "features":
      return {
        payablesEnabled: checked(get("payablesEnabled")),
        cashEnabled: checked(get("cashEnabled")),
        booksEnabled: checked(get("booksEnabled")),
        payables2307Enabled: checked(get("payables2307Enabled")),
        warrantyClaimsEnabled: checked(get("warrantyClaimsEnabled")),
        itemsImportEnabled: checked(get("itemsImportEnabled")),
        periodCloseEnabled: checked(get("periodCloseEnabled")),
        receivingEmailEnabled: checked(get("receivingEmailEnabled")),
        customerPaymentEmailEnabled: checked(get("customerPaymentEmailEnabled")),
        customerDeliveryEmailEnabled: checked(get("customerDeliveryEmailEnabled")),
      };
    case "alerts": {
      // One block per event: <event>.enabled, <event>.role.<role>,
      // <event>.emails (one address per line). Channel is email-only today.
      const rule = (event: string) => ({
        enabled: checked(get(`${event}.enabled`)),
        channel: "email" as const,
        roles: [
          ...(checked(get(`${event}.role.admin`)) ? ["admin" as const] : []),
          ...(checked(get(`${event}.role.approver`)) ? ["approver" as const] : []),
          ...(checked(get(`${event}.role.staff`)) ? ["staff" as const] : []),
        ],
        emails: lines(get(`${event}.emails`)),
      });
      return {
        goodsReceived: rule("goodsReceived"),
        supplierPayment: rule("supplierPayment"),
        collection: rule("collection"),
        quoteApproved: rule("quoteApproved"),
        salesOrderConfirmed: rule("salesOrderConfirmed"),
      };
    }
    case "taxCalendar": {
      const keys = [
        "1701q",
        "1701",
        "1701a",
        "2551q",
        "2550q",
        "0619e",
        "1601eq",
        "books_accounts",
        "inventory_list",
      ] as const;
      const optionalInt = (raw: string | null) => {
        const t = (raw ?? "").trim();
        if (!t) return null;
        return Number(t);
      };
      return {
        corUploadedAndChecked: checked(get("corUploadedAndChecked")),
        obligations: Object.fromEntries(
          keys.map((k) => [
            k,
            {
              enabled: checked(get(`obligations.${k}.enabled`)),
              dueDay: optionalInt(get(`obligations.${k}.dueDay`)),
              dueMonth: optionalInt(get(`obligations.${k}.dueMonth`)),
            },
          ]),
        ),
      };
    }
    case "identity":
      return {
        policiesUrl: get("policiesUrl") ?? "",
        policiesDisplayHost: get("policiesDisplayHost") ?? "",
        policyVersionLine: get("policyVersionLine") ?? "",
        smsSenderId: get("smsSenderId") ?? "",
        csvFilePrefix: get("csvFilePrefix") ?? "",
        appTitle: get("appTitle") ?? "",
        appShortName: get("appShortName") ?? "",
      };
    case "wording":
      return {
        nonVatLabel: get("nonVatLabel") ?? "",
        inputTaxDisclaimer: get("inputTaxDisclaimer") ?? "",
        billingDisclaimer: get("billingDisclaimer") ?? "",
        packingListDisclaimer: get("packingListDisclaimer") ?? "",
        ewt2307Note: get("ewt2307Note") ?? "",
        thankYou: get("thankYou") ?? "",
        quotationNotInvoice: get("quotationNotInvoice") ?? "",
        salesOrderNotInvoice: get("salesOrderNotInvoice") ?? "",
        termsHeading: get("termsHeading") ?? "",
        termsPoint1ValidityDefault: get("termsPoint1ValidityDefault") ?? "",
        termsPoint1ValidityCustom: get("termsPoint1ValidityCustom") ?? "",
        termsPoint1Body: get("termsPoint1Body") ?? "",
        termsPoint2Upfront: get("termsPoint2Upfront") ?? "",
        termsPoint2FiftyFifty: get("termsPoint2FiftyFifty") ?? "",
        termsPoint2Net30: get("termsPoint2Net30") ?? "",
        termsPoint2Cod: get("termsPoint2Cod") ?? "",
        termsPaymentAntiFraud: get("termsPaymentAntiFraud") ?? "",
        termsCustomTermsAntiFraud: get("termsCustomTermsAntiFraud") ?? "",
        termsPoint3WithLeadTime: get("termsPoint3WithLeadTime") ?? "",
        termsPoint3NoLeadTime: get("termsPoint3NoLeadTime") ?? "",
        termsPoint4: get("termsPoint4") ?? "",
        termsPoint5Goods: get("termsPoint5Goods") ?? "",
        termsPoint5Services: get("termsPoint5Services") ?? "",
        termsPoint6: get("termsPoint6") ?? "",
        termsPoint7: get("termsPoint7") ?? "",
        termsLateInterestPctPerYear: get("termsLateInterestPctPerYear"),
        termsAttorneysFeesPct: get("termsAttorneysFeesPct"),
      };
    case "print": {
      const bankCount = Math.max(0, Number(get("bankCount") ?? "0") || 0);
      const eWalletCount = Math.max(0, Number(get("eWalletCount") ?? "0") || 0);
      const banks = Array.from({ length: Math.min(bankCount, 5) }, (_, i) => ({
        bankName: get(`banks.${i}.bankName`) ?? "",
        accountName: get(`banks.${i}.accountName`) ?? "",
        accountLast4: get(`banks.${i}.accountLast4`) ?? "",
        printFullAccountNumber: checked(get(`banks.${i}.printFullAccountNumber`)),
        accountNumberFull: get(`banks.${i}.accountNumberFull`) ?? "",
      })).filter((b) => b.bankName || b.accountName || b.accountLast4 || b.accountNumberFull);
      const eWallets = Array.from({ length: Math.min(eWalletCount, 5) }, (_, i) => ({
        provider: get(`eWallets.${i}.provider`) ?? "",
        accountName: get(`eWallets.${i}.accountName`) ?? "",
        accountLast4: get(`eWallets.${i}.accountLast4`) ?? "",
        printFullAccountNumber: checked(get(`eWallets.${i}.printFullAccountNumber`)),
        accountNumberFull: get(`eWallets.${i}.accountNumberFull`) ?? "",
      })).filter((b) => b.provider || b.accountName || b.accountLast4 || b.accountNumberFull);
      return {
        paperSize: get("paperSize") ?? "A4",
        showInputTaxDisclaimer: checked(get("showInputTaxDisclaimer")),
        showReceivingReportCosts: checked(get("showReceivingReportCosts")),
        quoteTerms: get("quoteTerms") ?? "",
        deliveryNotes: get("deliveryNotes") ?? "",
        warrantyNotes: get("warrantyNotes") ?? "",
        banks,
        eWallets,
      };
    }
  }
}

/**
 * The print section's value for the Print & company save (PR 7).
 *
 * Two kinds of field are deliberately ABSENT from that form, and an
 * absent field must never read as "clear the stored value" (Settings
 * plan §6.4: a section save must never wipe a key its form no longer
 * posts):
 * - `quoteTerms` — the text moved to its single home in the Quote
 *   terms section (quotes.quoteTerms, O4). Until the migration empties
 *   the legacy leaf, a print save preserves it untouched.
 * - `banks.<i>.accountNumberFull` / `eWallets.<i>.accountNumberFull` —
 *   the full receiving-account numbers never ride the page payload
 *   (masked + reveal-on-demand instead), so an unrevealed row posts
 *   nothing for the number; the stored number is preserved by row
 *   index. A POSTED value always wins — that is how a number is set,
 *   replaced, or (posted empty) removed. One exception: a row whose
 *   visible fields were ALL cleared in the post is being removed, so
 *   its number is not preserved (the parser drops the blank row).
 *
 * `current` is the stored print section the save is based on.
 */
export function printSectionValueFromForm(
  get: Get,
  current: {
    quoteTerms?: string | null;
    banks: ReadonlyArray<{ accountNumberFull?: string | null }>;
    eWallets: ReadonlyArray<{ accountNumberFull?: string | null }>;
  },
): unknown {
  const preservingGet: Get = (name) => {
    const posted = get(name);
    if (posted !== null) return posted;
    if (name === "quoteTerms") return current.quoteTerms ?? "";
    const row = /^(banks|eWallets)\.(\d+)\.accountNumberFull$/.exec(name);
    if (row) {
      const kind = row[1] as "banks" | "eWallets";
      const i = row[2];
      // Removal gesture: if every visible field of the row was cleared
      // in the post, the row is being removed — the preserved number
      // must not resurrect it (the parser drops fully-blank rows; a
      // resurrected row would fail validation on fields the user
      // cannot see a reason for). A partially-filled row keeps its
      // number, and its blank fields surface their normal errors.
      const nameField = kind === "banks" ? `banks.${i}.bankName` : `eWallets.${i}.provider`;
      const siblings = [get(nameField), get(`${kind}.${i}.accountName`), get(`${kind}.${i}.accountLast4`)];
      if (siblings.every((v) => (v ?? "").trim() === "")) return "";
      return current[kind][Number(i)]?.accountNumberFull ?? "";
    }
    return posted;
  };
  return settingsValueFromForm("print", preservingGet);
}

/** Flatten nested values to dotted keys, for showing changed leaves in the change log. */
export function flatten(value: unknown, prefix = ""): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return Object.entries(value).reduce<Record<string, unknown>>(
      (acc, [k, v]) => ({ ...acc, ...flatten(v, prefix ? `${prefix}.${k}` : k) }),
      {},
    );
  }
  return { [prefix || "value"]: value };
}

export function changedLeaves(before: unknown, after: unknown) {
  const b = flatten(before);
  const a = flatten(after);
  return Array.from(new Set([...Object.keys(b), ...Object.keys(a)]))
    .filter((k) => JSON.stringify(b[k]) !== JSON.stringify(a[k]))
    .map((k) => ({ key: k, before: b[k], after: a[k] }));
}
