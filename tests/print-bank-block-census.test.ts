import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AttachmentSheet } from "@/lib/print/attachment";
import { PackingListDocument } from "@/components/docs/PackingListDocument";
import { paymentInstructionsFromSettings } from "@/lib/print/company";
import { DEFAULT_SETTINGS } from "@/lib/settings/defaults";

const root = process.cwd();
const src = (p: string) => readFileSync(join(root, p), "utf8");

// Step 5 task 5.3 (findings 53/113/131/161/197/232/177): the bank /
// e-wallet payment block belongs on payment-ask prints only (quote,
// sales order, billing, customer statement). It must NOT ride delivery
// documents — the packing list / delivery attachment sheet goes to
// drivers and customer receiving staff.
describe("bank payment block — per-kind census (task 5.3)", () => {
  function sheetWithBanks(): AttachmentSheet {
    const sheet = {
      deliveryId: "del-1",
      salesOrderId: "so-1",
      salesOrderNumber: "SO-2026-0001",
      drNumber: "10452",
      siNumbers: "10",
      deliveryDate: "November 21, 2026",
      receivedBy: null,
      customerName: "Acme Corporation",
      customerAddress: "123 Gate Street, Pasig",
      contactName: null,
      contactPhone: null,
      items: [
        {
          description: "HDMI cable",
          meta: null,
          qty: "3 pc",
          serials: ["SN-9"],
          note: null,
          isLot: false,
          parts: [],
        },
      ],
      warrantyNotes: null,
      // A pinned Settings snapshot WITH a bank configured — the old
      // behaviour printed it on this delivery sheet.
      banks: [{ label: "Sample Bank", accountName: "HACIEN Sample", accountPrinted: "****1234" }],
      company: {
        registeredName: "HACIEN Information Technology Solutions",
        tradeName: "",
        tin: "",
        address: "",
        phone: "",
        email: "",
        website: "",
        logoUrl: null,
      },
      qrSvg: "",
      policiesUrl: "https://haciensolutions.com/policies",
      versionLine: "Policies v2.2",
      packingDisclaimer: "PACKING LIST / ATTACHMENT ONLY",
      inputTaxDisclaimer: "THIS DOCUMENT IS NOT VALID FOR CLAIM OF INPUT TAX.",
      bankLabel: "HACIEN bank details",
      footerLine: "HACIEN Information Technology Solutions",
      footerMark: "■ HACIEN",
      missing: [],
    };
    return sheet as unknown as AttachmentSheet;
  }

  it("the packing list renders NO bank/payment block even when Settings carry banks", () => {
    const html = renderToStaticMarkup(createElement(PackingListDocument, { sheet: sheetWithBanks() }));
    expect(html).not.toContain("Sample Bank");
    expect(html).not.toContain("****1234");
    expect(html).not.toContain("bank details");
    expect(html).not.toContain("pp-pay");
    // The delivery content itself is untouched.
    expect(html).toContain("HDMI cable");
    expect(html).toContain("Packing List");
  });

  it("the attachment-sheet model no longer builds a payment block from Settings", () => {
    const model = src("src/lib/print/attachment.ts");
    expect(model).not.toContain("paymentInstructionsFromSettings");
    expect(model).not.toContain("banks:");
    expect(model).not.toContain("bankLabel");
    const doc = src("src/components/docs/PackingListDocument.tsx");
    expect(doc).not.toContain("sheet.banks");
    expect(doc).not.toContain("pp-pay");
  });

  it("payment-ask kinds keep their block: quote, sales order, billing, customer statement", () => {
    const views = src("src/lib/print/views.ts");
    for (const kind of ["quote", "sales_order", "billing", "customer_statement"]) {
      const call = views.match(new RegExp(`baseFooter\\("${kind}"[^)]*\\)`));
      expect(call, `baseFooter call for ${kind}`).not.toBeNull();
      expect(call![0]).toContain("includePayment: true");
    }
    // The shared renderer still prints the block when a model carries it.
    const doc = src("src/components/docs/ProfessionalPrintDocument.tsx");
    expect(doc).toContain("Bank / e-wallet details");
    expect(doc).toContain("doc.paymentInstructions");
  });

  it("kinds that never carried the block still do not: collection, supplier PO, receiving, supplier payment, expense, supplier statement", () => {
    const views = src("src/lib/print/views.ts");
    for (const kind of ["collection", "supplier_po", "receiving_report", "supplier_payment", "expense", "supplier_statement"]) {
      const call = views.match(new RegExp(`baseFooter\\("${kind}"[^)]*\\)`));
      expect(call, `baseFooter call for ${kind}`).not.toBeNull();
      expect(call![0]).not.toContain("includePayment: true");
    }
  });

  it("the shared payment-instructions source is unchanged (banks + e-wallets, print rules applied)", () => {
    const out = paymentInstructionsFromSettings({
      ...DEFAULT_SETTINGS.print,
      banks: [
        {
          bankName: "Sample Bank",
          accountName: "HACIEN Sample",
          accountLast4: "1234",
          printFullAccountNumber: false,
          accountNumberFull: "",
        },
      ],
      eWallets: [
        {
          provider: "GCash",
          accountName: "HACIEN Sample",
          accountLast4: "9876",
          printFullAccountNumber: false,
          accountNumberFull: "",
        },
      ],
    });
    expect(out.map((p) => [p.kind, p.label, p.accountPrinted])).toEqual([
      ["bank", "Sample Bank", "****1234"],
      ["ewallet", "GCash", "****9876"],
    ]);
  });
});
