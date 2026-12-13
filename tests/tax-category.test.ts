/**
 * Tax category as a Settings value (tax-category-setting plan, sections
 * 4.2/4.3/4.7/4.9/5): the derivation, the derive-or-nothing print
 * block, the tripwire's pinned match set, the confirm-body helper, and
 * the placement rules (staff-side only, never in the document sheet,
 * never in the reminder email). The pinned-kind + latest-class print
 * semantics against a real database live in
 * tests/db/tax-category.db.test.ts.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/settings",
  useSearchParams: () => new URLSearchParams(""),
}));

import { DEFAULT_SETTINGS } from "@/lib/settings/defaults";
import type { Settings } from "@/lib/settings/schema";
import {
  getSettingsSnapshot,
  type SettingsStore,
  type SettingsVersionRecord,
} from "@/lib/settings/service";
import { printCompanyBlock } from "@/lib/print/company";
import { NON_VAT_LABEL, printTaxLabel } from "@/lib/print/tax-wording";
import {
  TAX_CATEGORY_CONFIRM_BODY,
  TAX_CATEGORY_TRIPWIRE_WARNING,
  taxCategoryTripwireActive,
} from "@/lib/print/tax-category";
import { buildQuoteSoTermsPoints } from "@/lib/print/terms-block";
import { PrintShell } from "@/components/docs/PrintShell";
import { ProfessionalPrintDocument } from "@/components/docs/ProfessionalPrintDocument";
import { buildStatementReminder } from "@/lib/services/statement-reminder";
import { DEFAULT_CONFIRM_BODY, resolveConfirmBody } from "@/app/(app)/settings/SettingsForm";
import { quotePrintFixture } from "./fixtures/print-doc";

const company = DEFAULT_SETTINGS.company;
const nonVatTaxYear = DEFAULT_SETTINGS.taxYear;
const vatTaxYear: Settings["taxYear"] = { ...DEFAULT_SETTINGS.taxYear, isVatRegistered: true };

describe("printTaxLabel — the one derivation", () => {
  it("non-VAT => the NON-VAT label; VAT-registered => no label", () => {
    expect(printTaxLabel(false)).toBe("NON-VAT");
    expect(printTaxLabel(false)).toBe(NON_VAT_LABEL);
    // The empty VAT branch is deliberate (plan section 4.2): the VAT
    // print treatment is the gated CAS transition, not this setting.
    expect(printTaxLabel(true)).toBe("");
  });
});

describe("printCompanyBlock — derive-or-nothing", () => {
  it("derives the label from the snapshot's tax category", () => {
    expect(printCompanyBlock(company, DEFAULT_SETTINGS.wording, nonVatTaxYear).nonVatLabel).toBe("NON-VAT");
    expect(printCompanyBlock(company, DEFAULT_SETTINGS.wording, vatTaxYear).nonVatLabel).toBe("");
    // No taxYear supplied => no label (never a stale-category fallback).
    expect(printCompanyBlock(company, DEFAULT_SETTINGS.wording).nonVatLabel).toBe("");
    expect(printCompanyBlock(company).nonVatLabel).toBe("");
  });

  it("ignores the retired wording.nonVatLabel leaf on the print path", () => {
    const garbage = { ...DEFAULT_SETTINGS.wording, nonVatLabel: "VAT-inclusive" };
    expect(printCompanyBlock(company, garbage, nonVatTaxYear).nonVatLabel).toBe("NON-VAT");
    expect(printCompanyBlock(company, garbage, vatTaxYear).nonVatLabel).toBe("");
  });
});

/** In-memory store with the same contract as the Prisma one (settings.test.ts pattern). */
function memoryStore(): SettingsStore & { rows: SettingsVersionRecord[] } {
  const rows: SettingsVersionRecord[] = [];
  let n = 0;
  return {
    rows,
    async latest() {
      return rows.reduce<SettingsVersionRecord | null>((a, r) => (!a || r.version > a.version ? r : a), null);
    },
    async byId(id) {
      return rows.find((r) => r.id === id) ?? null;
    },
    async create(input) {
      if (rows.some((r) => r.version === input.version)) throw new Error("unique version");
      const row = { ...structuredClone(input), id: `v${++n}`, effectiveFrom: new Date(Date.UTC(2026, 9, n)) };
      rows.push(row);
      return structuredClone(row);
    },
  };
}

describe("leaf-less historical snapshot", () => {
  it("a snapshot with no taxYear.isVatRegistered leaf parses to non-VAT — the safe direction", async () => {
    const store = memoryStore();
    const v1 = await getSettingsSnapshot(store);
    const oldData = structuredClone(v1.settings) as unknown as Record<string, unknown>;
    delete (oldData.taxYear as Record<string, unknown>).isVatRegistered;
    await store.create({
      version: 2,
      data: oldData as unknown as Settings,
      changedKey: null,
      before: null,
      after: null,
      createdById: null,
    });
    const snap = await getSettingsSnapshot(store);
    expect(snap.settings.taxYear.isVatRegistered).toBe(false);
    expect(printCompanyBlock(company, snap.settings.wording, snap.settings.taxYear).nonVatLabel).toBe("NON-VAT");
  });
});

// ------------------------------------------------------------- tripwire

const CLEAN = "For reference only. Official documents are issued separately.";
function settingsWith(opts: {
  vat: boolean;
  wording?: Partial<Settings["wording"]>;
}): Settings {
  return {
    ...DEFAULT_SETTINGS,
    taxYear: { ...DEFAULT_SETTINGS.taxYear, isVatRegistered: opts.vat },
    wording: { ...DEFAULT_SETTINGS.wording, ...(opts.wording ?? {}) },
  };
}

describe("taxCategoryTripwireActive — the pinned match set (plan section 4.7)", () => {
  it("never fires under the non-VAT category, however stale the texts", () => {
    expect(taxCategoryTripwireActive(settingsWith({ vat: false }))).toBe(false);
  });

  it("fires under VAT-registered with the default (stale) texts", () => {
    expect(taxCategoryTripwireActive(settingsWith({ vat: true }))).toBe(true);
  });

  it("fires when only the billingDisclaimer settings field is stale", () => {
    expect(
      taxCategoryTripwireActive(
        settingsWith({
          vat: true,
          wording: { packingListDisclaimer: CLEAN, termsPoint1Body: CLEAN },
        }),
      ),
    ).toBe(true);
  });

  it("fires when only the packingListDisclaimer settings field is stale", () => {
    expect(
      taxCategoryTripwireActive(
        settingsWith({
          vat: true,
          wording: { billingDisclaimer: CLEAN, termsPoint1Body: CLEAN },
        }),
      ),
    ).toBe(true);
  });

  it("fires when only the termsPoint1Body settings field is stale", () => {
    expect(
      taxCategoryTripwireActive(
        settingsWith({
          vat: true,
          wording: { billingDisclaimer: CLEAN, packingListDisclaimer: CLEAN },
        }),
      ),
    ).toBe(true);
  });

  it("STILL fires when all three settings fields are cleaned — the code-constants limb", () => {
    // Pinned by design: a settings-only tidy-up cannot clear the
    // tripwire while the code constants (BILLING_DISCLAIMER,
    // PACKING_LIST_DISCLAIMER, FALLBACK_TERMS_WORDING) still assert
    // the old category. Only the gated wording pass, deployed, can.
    expect(
      taxCategoryTripwireActive(
        settingsWith({
          vat: true,
          wording: {
            billingDisclaimer: CLEAN,
            packingListDisclaimer: CLEAN,
            termsPoint1Body: CLEAN,
          },
        }),
      ),
    ).toBe(true);
  });
});

// ------------------------------------------------------------- placement

describe("tripwire placement — staff-side only (plan sections 4.7/5)", () => {
  const doc = quotePrintFixture();

  it("PrintShell renders the warning inside a no-print element", () => {
    const markup = renderToStaticMarkup(
      createElement(PrintShell, {
        backHref: "/quotes/1",
        doc,
        missing: [],
        canManageSettings: true,
        taxCategoryWarning: TAX_CATEGORY_TRIPWIRE_WARNING,
      }),
    );
    // React escapes the apostrophe in "Jerwin's" as &#x27; in static markup.
    expect(markup).toContain(TAX_CATEGORY_TRIPWIRE_WARNING.replaceAll("'", "&#x27;"));
    expect(markup).toMatch(/tax-cal-notice[^>]*no-print|no-print[^>]*tax-cal-notice/);
  });

  it("the rendered document sheet alone never carries the warning", () => {
    const markup = renderToStaticMarkup(createElement(ProfessionalPrintDocument, { doc }));
    expect(markup).not.toContain(TAX_CATEGORY_TRIPWIRE_WARNING);
    expect(markup).not.toContain("Tax category warning");
  });

  it("the statement-reminder email body never gains the warning", () => {
    const draft = buildStatementReminder({
      customerName: "Sample Customer",
      companyName: "HACIEN",
      closingBalance: "1000.00",
      overdue: "0.00",
      from: null,
      to: null,
      asOf: new Date(Date.UTC(2026, 11, 13)),
    });
    expect(JSON.stringify(draft)).not.toContain(TAX_CATEGORY_TRIPWIRE_WARNING);
    expect(JSON.stringify(draft)).not.toContain("Tax category warning");
  });
});

// ------------------------------------------------------------- VAT print

describe("VAT-category print (plan section 5)", () => {
  it("the letterhead label is absent while the fenced prose still says Non-VAT", () => {
    // Built OUTSIDE the shared docs array in print-documents.test.ts:
    // those invariants assert every fixture print contains "non-vat",
    // and this VAT fixture must not weaken them. Its wording state is
    // the current fenced prose (the pre-pass state) — exactly the
    // state the label assertion must survive.
    const doc = {
      ...quotePrintFixture(),
      company: printCompanyBlock(company, DEFAULT_SETTINGS.wording, vatTaxYear),
      termsBlock: buildQuoteSoTermsPoints(
        { validityDays: 15, paymentTerms: "COD", leadTimeDays: null },
        DEFAULT_SETTINGS.wording,
      ),
    };
    const markup = renderToStaticMarkup(createElement(ProfessionalPrintDocument, { doc }));
    // Letterhead-scoped: no NON-VAT span at all under the VAT category.
    expect(markup).not.toContain('<span class="pp-nonvat">NON-VAT</span>');
    expect(markup).not.toContain("pp-nonvat");
    // The fenced prose is untouched by the flip: the Terms sentence
    // still asserts the old category (that is what the tripwire is for).
    expect(markup.toLowerCase()).toContain("non-vat");
    expect(markup).toContain("HACIEN is NON-VAT registered.");
  });
});

// ------------------------------------------------------------- confirm

describe("resolveConfirmBody — the section 4.9 fence", () => {
  const fence = { field: "isVatRegistered", from: "false", body: TAX_CATEGORY_CONFIRM_BODY };

  it("no override => the generic body", () => {
    expect(resolveConfirmBody(undefined, () => "true")).toBe(DEFAULT_CONFIRM_BODY);
    expect(DEFAULT_CONFIRM_BODY).toBe(
      "This saves a new settings version. Documents already made keep the old values.",
    );
  });

  it("override + posted value unchanged => the generic body", () => {
    expect(resolveConfirmBody(fence, () => "false")).toBe(DEFAULT_CONFIRM_BODY);
  });

  it("override + posted value changed => the fence body", () => {
    expect(resolveConfirmBody(fence, () => "true")).toBe(TAX_CATEGORY_CONFIRM_BODY);
  });

  it("override + field absent => the generic body", () => {
    expect(resolveConfirmBody(fence, () => null)).toBe(DEFAULT_CONFIRM_BODY);
  });
});
