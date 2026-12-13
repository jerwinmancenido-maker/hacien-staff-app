// Print & company: collapsible sections stay mounted so collapsed fields still submit.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/settings",
  useSearchParams: () => new URLSearchParams("tab=print"),
}));

import { PrintCompanyForm } from "@/app/(app)/settings/PrintCompanyForm";
import type { FormState } from "@/lib/validation/forms";
import type { Settings } from "@/lib/settings/schema";

const noopAction = async (): Promise<FormState> => ({ ok: true });
const stubReveal = async (): Promise<string | null> => null;

const company: Settings["company"] = {
  name: "HACIEN Sample Co",
  tradeName: "HACIEN",
  tin: "000-000-000-000",
  address: "1 Sample St",
  phone: "02-0000",
  email: "office@example.com",
  website: "https://example.com",
  logoStorageKey: "",
};

const print: Settings["print"] = {
  paperSize: "A4",
  showInputTaxDisclaimer: true,
  showReceivingReportCosts: false,
  quoteTerms: "Net 30",
  deliveryNotes: "Deliver weekdays",
  warrantyNotes: "1 year",
  banks: [
    {
      bankName: "Sample Bank",
      accountName: "HACIEN",
      accountLast4: "1234",
      printFullAccountNumber: true,
      accountNumberFull: "1234-5678-9012",
    },
  ],
  eWallets: [],
};

// PR 7: the form receives the print section REDACTED (no full account
// number) plus one mask per stored number — page.tsx runs
// redactPrintForForm before rendering.
const formProps = {
  company,
  print: {
    ...print,
    banks: print.banks.map((b) => ({ ...b, accountNumberFull: "" })),
  },
  accountMasks: {
    banks: [{ maskedValue: "****1234", revealable: true as const }],
    eWallets: [] as null[],
  },
  versionId: "ver-print",
  action: noopAction,
  revealAction: stubReveal,
  isVatRegistered: false,
  maxMb: 10,
};

describe("PrintCompanyForm letterhead autofill guard — finding 1653", () => {
  it("letterhead inputs opt out of browser autofill", () => {
    const html = renderToStaticMarkup(createElement(PrintCompanyForm, formProps));
    // Every letterhead field (name, tradeName, tin, address, phone, email,
    // website) renders autoComplete="off" so a browser cannot write an email
    // address into the Website field again.
    for (const field of ["name", "tradeName", "tin", "address", "phone", "email", "website"]) {
      const m = html.match(new RegExp(`<(?:input|textarea)[^>]*name="${field}"[^>]*>`));
      expect(m, field).not.toBeNull();
      expect(m![0], field).toMatch(/autocomplete="off"/i);
    }
  });
});

describe("PrintCompanyForm collapsed sections", () => {
  it("keeps every section mounted with aria-expanded and collapsed fields still in the form", () => {
    const html = renderToStaticMarkup(createElement(PrintCompanyForm, formProps));

    expect(html).toContain('data-section="letterhead"');
    expect(html).toContain('data-section="paper"');
    expect(html).toContain('data-section="notes"');
    expect(html).toContain('data-section="payment"');

    // First open, others collapsed — but panels remain in markup (hidden-not-unmounted).
    expect(html).toMatch(/data-section="letterhead"[^>]*>[\s\S]*?aria-expanded="true"/);
    expect(html).toMatch(/data-section="paper"[^>]*>[\s\S]*?aria-expanded="false"/);
    expect(html).toMatch(/data-section="notes"[^>]*>[\s\S]*?aria-expanded="false"/);
    expect(html).toMatch(/data-section="payment"[^>]*>[\s\S]*?aria-expanded="false"/);

    expect(html).toContain('data-collapsed="0"'); // letterhead open
    expect(html).toContain('data-collapsed="1"'); // at least one collapsed
    expect(html).toContain("is-collapsed");

    // Fields from collapsed sections still present for submit.
    expect(html).toContain('name="paperSize"');
    expect(html).toContain('name="showInputTaxDisclaimer"');
    expect(html).not.toContain("showTermsQr");
    expect(html).not.toContain("Show terms QR on prints");
    // PR 7 (O4): the quote terms field moved to the Quote terms
    // section — it is no longer part of this form.
    expect(html).not.toContain('name="quoteTerms"');
    expect(html).toContain('name="deliveryNotes"');
    expect(html).toContain('name="warrantyNotes"');
    expect(html).toContain('name="banks.0.bankName"');
    // PR 7 (masking): the stored full number is not in the page at
    // all — the row shows its mask, and no input carries the field.
    expect(html).not.toContain('name="banks.0.accountNumberFull"');
    expect(html).not.toContain("1234-5678-9012");
    expect(html).toContain("****1234");

    // PR 7: summary hints on the panel headers + the scoped save bar.
    expect(html).toContain("No logo · contact details set");
    expect(html).toContain("A4 paper · receiving costs hidden");
    expect(html).toContain("Delivery notes set · warranty notes set");
    expect(html).toContain("2 payment accounts · 1 with full number stored");
    expect(html).toContain("Saves Print &amp; company only");
    expect(html).not.toContain("edit-topbar");

    // Pairing: trade name + TIN present; email + website present.
    expect(html).toContain('name="tradeName"');
    expect(html).toContain('name="tin"');
    expect(html).toContain('name="email"');
    expect(html).toContain('name="website"');

    expect(html).toContain("print-company-preview");
    expect(html).toContain("Live preview");
  });

  it("collapsed sections still contribute field values (not disabled / not omitted)", () => {
    const html = renderToStaticMarkup(createElement(PrintCompanyForm, formProps));

    // Behavior check without a DOM: collapsed-section controls keep name + current
    // value and are not disabled, so a real form submit would include them.
    const inputs = [{ name: "banks.0.bankName", valueAttr: 'value="Sample Bank"' }] as const;
    for (const field of inputs) {
      const re = new RegExp(`<[^>]+name="${field.name.replace(/\./g, "\\.")}"[^>]*>`);
      const tag = html.match(re)?.[0];
      expect(tag, `control ${field.name}`).toBeTruthy();
      expect(tag!).not.toMatch(/\bdisabled\b/);
      expect(tag!).toContain(field.valueAttr);
    }
    // PR 7: the masked full number contributes NOTHING to a submit —
    // the server-side preservation wrapper keeps the stored value.
    expect(html).not.toMatch(/name="banks\.0\.accountNumberFull"/);

    // Textareas put their value between tags (not value="…").
    expect(html).not.toMatch(/name="quoteTerms"/);
    expect(html).toMatch(/<textarea[^>]*name="deliveryNotes"[^>]*>Deliver weekdays<\/textarea>/);
    expect(html).toMatch(/<textarea[^>]*name="warrantyNotes"[^>]*>1 year<\/textarea>/);

    // Select keeps selected option. The old input-tax flag is a hidden value.
    // The terms QR switch is not in this form.
    expect(html).toMatch(/<select[^>]*name="paperSize"[^>]*>[\s\S]*?<option value="A4" selected=""/);
    expect(html).toMatch(/name="showInputTaxDisclaimer"[^>]*value="true"|value="true"[^>]*name="showInputTaxDisclaimer"/);
    expect(html).not.toMatch(/id="showInputTaxDisclaimer"/);
    expect(html).not.toContain("showTermsQr");

    // Hint matches billing/collection-only input-tax line (not quote / SO / statement).
    expect(html).toContain("Billing and collection prints always include: THIS DOCUMENT IS NOT VALID FOR CLAIM OF INPUT TAX.");
    expect(html).not.toContain("quote, sales order, and customer statement");
  });
});
