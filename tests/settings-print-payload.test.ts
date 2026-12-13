// PR 7 — the payload-inspection proof (plan §8, PR 7 row): a stored
// full account number must be ABSENT from everything the settings
// page sends to the client — the redacted data model AND the
// rendered form — until Reveal asks for it. The full chain is proven
// here: real redaction → real rendered form → the fields that form
// would post → the real print parser wrapper → the stored numbers
// survive a save that never saw them.
//
// Sentinel numbers are invented fixture values. Assertions check for
// their ABSENCE — the values are never printed by this suite.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/settings",
  useSearchParams: () => new URLSearchParams("tab=print"),
}));

import { PrintCompanyForm } from "@/app/(app)/settings/PrintCompanyForm";
import { redactPrintForForm } from "@/lib/print/account-number";
import { printSectionValueFromForm } from "@/lib/settings/form";
import { extractFormFields } from "./settings-parity-harness";
import type { FormState } from "@/lib/validation/forms";
import type { Settings } from "@/lib/settings/schema";

const BANK_FULL = "7777-8888-9999";
const WALLET_FULL = "0917-555-0134";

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

const storedPrint: Settings["print"] = {
  paperSize: "A4",
  showInputTaxDisclaimer: true,
  showReceivingReportCosts: false,
  quoteTerms: "Legacy terms text",
  deliveryNotes: "Deliver weekdays",
  warrantyNotes: "1 year",
  banks: [
    {
      bankName: "Sample Bank",
      accountName: "HACIEN Sample Co",
      accountLast4: "9999",
      printFullAccountNumber: true,
      accountNumberFull: BANK_FULL,
    },
    {
      bankName: "Second Bank",
      accountName: "HACIEN",
      accountLast4: "4321",
      printFullAccountNumber: false,
      accountNumberFull: "",
    },
  ],
  eWallets: [
    {
      provider: "GCash",
      accountName: "HACIEN",
      accountLast4: "0134",
      printFullAccountNumber: false,
      accountNumberFull: WALLET_FULL,
    },
  ],
};

describe("redactPrintForForm — the client-bound data model carries no full number", () => {
  it("blanks every full number and hands back masks in its place", () => {
    const { print, masks } = redactPrintForForm(storedPrint);
    const payload = JSON.stringify({ print, masks });
    expect(payload).not.toContain(BANK_FULL);
    expect(payload).not.toContain(WALLET_FULL);
    expect(print.banks[0]!.accountNumberFull).toBe("");
    expect(print.eWallets[0]!.accountNumberFull).toBe("");
    expect(masks.banks[0]).toEqual({ maskedValue: "****9999", revealable: true });
    expect(masks.eWallets[0]).toEqual({ maskedValue: "****0134", revealable: true });
    // A row with no stored number gets no mask (the form shows the entry input).
    expect(masks.banks[1]).toBeNull();
    // Everything else crosses untouched.
    expect(print.banks[0]!.bankName).toBe("Sample Bank");
    expect(print.banks[0]!.accountLast4).toBe("9999");
    expect(print.quoteTerms).toBe("Legacy terms text");
  });
});

describe("PrintCompanyForm — the rendered page payload", () => {
  const { print, masks } = redactPrintForForm(storedPrint);
  const html = renderToStaticMarkup(
    createElement(PrintCompanyForm, {
      company,
      print,
      accountMasks: masks,
      versionId: "ver-payload",
      action: noopAction,
      revealAction: stubReveal,
      isVatRegistered: false,
      maxMb: 10,
    }),
  );

  it("contains no full account number anywhere in the markup", () => {
    expect(html).not.toContain(BANK_FULL);
    expect(html).not.toContain(WALLET_FULL);
  });

  it("shows the masked forms with a Reveal control per stored number", () => {
    expect(html).toContain("****9999");
    expect(html).toContain("****0134");
    expect(html).toContain("Reveal");
    expect(html).toContain("Change");
  });

  it("mounts no full-number input for a stored number, and no quoteTerms field at all (O4)", () => {
    const fields = extractFormFields(html);
    expect(fields.get("banks.0.accountNumberFull")).toBeUndefined();
    expect(fields.get("eWallets.0.accountNumberFull")).toBeUndefined();
    // The row with NO stored number does get the entry input (mounted
    // in the markup; the harness records no value for an empty input).
    expect(html).toContain('name="banks.1.accountNumberFull"');
    expect(html).not.toContain('name="banks.0.accountNumberFull"');
    expect(fields.get("quoteTerms")).toBeUndefined();
    expect(fields.get("deliveryNotes")).toEqual(["Deliver weekdays"]);
    expect(fields.get("warrantyNotes")).toEqual(["1 year"]);
  });

  it("shows the summary hints and the scoped save bar", () => {
    expect(html).toContain("No logo · contact details set");
    expect(html).toContain("A4 paper · receiving costs hidden");
    expect(html).toContain("Delivery notes set · warranty notes set");
    expect(html).toContain("3 payment accounts · 2 with full number stored");
    expect(html).toContain("Saves Print &amp; company only");
  });

  it("the save chain: what this form posts preserves the stored numbers and the legacy terms", () => {
    const fields = extractFormFields(html);
    // The action's getter takes the LAST posted value per name.
    const get = (name: string) => {
      const v = fields.get(name);
      const last = v && v.length ? v[v.length - 1] : undefined;
      return last ?? null;
    };
    const value = printSectionValueFromForm(get, storedPrint) as {
      quoteTerms?: string;
      banks: { accountNumberFull?: string }[];
      eWallets: { accountNumberFull?: string }[];
    };
    expect(value.banks[0]!.accountNumberFull).toBe(BANK_FULL);
    expect(value.eWallets[0]!.accountNumberFull).toBe(WALLET_FULL);
    expect(value.banks[1]!.accountNumberFull).toBe("");
    expect(value.quoteTerms).toBe("Legacy terms text");
  });
});
