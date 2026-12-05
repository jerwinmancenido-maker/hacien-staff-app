import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { codCollectionLine, firstNonEmpty, formatSiNumbers, getAttachmentSheetModel, itemMetaText, splitSerials, type AttachmentSheet } from "@/lib/print/attachment";
import { COD_POINT2_TEXT } from "@/lib/print/terms-block";
import { PackingListDocument } from "@/components/docs/PackingListDocument";
import { QR_CAPTION } from "@/lib/print/qr";

// Seam for the model-builder pins in the task-5.8 block below: the DB
// and the Settings store are mocked so getAttachmentSheetModel runs
// against a snapshot whose Point-2 COD wording the test controls (the
// "hostile snapshot"). No other test in this file touches either seam.
const seam = vi.hoisted(() => ({ terms: "COD" as string | null, codText: "" }));

vi.mock("@/lib/db", () => ({
  db: {
    delivery: {
      findUnique: async () => ({
        id: "delivery-seam",
        voidedAt: null,
        drNumber: "DR-SEAM",
        deliveryDate: new Date("2026-11-21T00:00:00.000Z"),
        receivedBy: null,
        items: [],
        salesOrder: {
          id: "so-seam",
          number: "SO-SEAM",
          settingsVersionId: null,
          deliveryAddress: "1 Seam Street",
          terms: seam.terms,
          buyerPoNo: null,
          customer: { name: "Seam Customer", address: null },
          contact: null,
          quote: null,
        },
      }),
    },
    quoteItem: { findMany: async () => [] },
    billing: { findMany: async () => [] },
  },
}));

vi.mock("@/lib/settings", async () => {
  const { DEFAULT_SETTINGS } = await import("@/lib/settings/defaults");
  const snapshot = () => ({
    settings: {
      ...DEFAULT_SETTINGS,
      wording: { ...DEFAULT_SETTINGS.wording, termsPoint2Cod: seam.codText },
    },
  });
  return {
    getSettingsSnapshot: async () => snapshot(),
    getSettingsVersion: async () => snapshot(),
  };
});

const root = process.cwd();
const src = (p: string) => readFileSync(join(root, p), "utf8");

describe("S-64 attachment sheet", () => {
  it("splits comma-separated serials and drops blanks", () => {
    expect(splitSerials("SN-1, SN-2,, SN-3")).toEqual(["SN-1", "SN-2", "SN-3"]);
    expect(splitSerials(null)).toEqual([]);
    expect(splitSerials("")).toEqual([]);
  });

  it("formats linked SI numbers, blank when none yet", () => {
    expect(formatSiNumbers(["123", "124"])).toBe("123, 124");
    expect(formatSiNumbers([])).toBe("___");
    expect(formatSiNumbers(["  ", ""])).toBe("___");
  });

  it("is titled as an attachment, never a DR or SI, with both disclaimer lines", () => {
    const doc = src("src/components/docs/PackingListDocument.tsx");
    // The title stacks in two lines since the 2026-11-09 redesign mock v2
    // ("Packing List" + "& Delivery Details"); together they are the title.
    expect(doc).toContain("Packing List");
    expect(doc).toContain("&amp; Delivery Details");
    expect(doc).toContain("Attachment to DR No.");
    // The disclaimer lines render the sheet's wording fields, sourced
    // from Settings wording (Company Profile slice 2) seeded verbatim
    // from the PACKING_LIST_DISCLAIMER / INPUT_TAX_DISCLAIMER constants
    // (BIR-WORDING.md rule 2); the exact texts are pinned in
    // tests/settings.test.ts and tests/print-documents.test.ts.
    expect(doc).toContain("sheet.packingDisclaimer");
    expect(doc).toContain("sheet.inputTaxDisclaimer");
    expect(doc).toContain("Computer-generated. Always issued with the manual BIR DR/SI.");
    // The policies URL prints once, inside the version line — the bare
    // policiesUrl line duplicated it (owner-approved redesign 2026-11-09,
    // the same dedup rule the professional documents follow since v8).
    expect(doc).not.toContain("sheet.policiesUrl");
    expect(doc).toContain("versionLine");
  });

  it("warranty falls back from the quote to Settings", () => {
    const model = src("src/lib/print/attachment.ts");
    expect(model).toContain("so.quote?.warrantyNotes?.trim() || settings.print.warrantyNotes?.trim() || null");
    // Task 5.3: the sheet carries no payment block — the per-kind pins
    // live in tests/print-bank-block-census.test.ts.
    expect(model).not.toContain("paymentInstructionsFromSettings");
  });

  it("the SO page links each delivery to its attachment print", () => {
    expect(src("src/components/sales-orders/DeliverySection.tsx")).toContain("/print/deliveries/${d.id}/attachment");
    expect(src("src/app/print/deliveries/[id]/attachment/page.tsx")).toContain("getAttachmentSheetModel");
  });

  it("serials ride on S-48's copied migration (merge S-48 first at sync)", () => {
    const migration = src("prisma/migrations/20261104200000_s48_serial_numbers/migration.sql");
    expect(migration).toContain("ADD COLUMN `serialNumbers` TEXT NULL");
    expect(src("prisma/schema.prisma")).toContain("serialNumbers");
  });
});

// VR1 D16/D17/D22: the packing list showed a lot as one opaque row, had
// no contact person or phone for the driver, and printed quantities
// with decimals ("2.00 pc").
describe("S-64 attachment sheet — lot parts, contact, whole quantities", () => {
  const model = src("src/lib/print/attachment.ts");

  it("loads lot components with the description + qty + unit only select", () => {
    expect(model).toContain("components: {");
    // D18 extended the select with the component's catalog identity
    // (brand/model/SKU) — still no supplier or cost fields.
    expect(model).toContain("item: { select: { brand: true, model: true, sku: true } }");
    expect(model).toContain("description: true,");
    expect(model).toContain("qty: true,");
    expect(model).toContain("unit: true,");
    // Supplier and cost must never reach this sheet.
    expect(model).not.toContain("unitCost");
    expect(model).not.toContain("supplierId");
  });

  it("loads the sales order's contact name and phone", () => {
    expect(model).toContain("contact: { select: { name: true, phone: true } }");
    expect(model).toContain("contactName: so.contact?.name ?? null");
    expect(model).toContain("contactPhone: so.contact?.phone ?? null");
  });

  it("strips the trailing .00 from whole quantities", () => {
    expect(model).toContain('replace(/\\.00$/, "")');
  });

  function sheetFixture(overrides: Partial<AttachmentSheet> = {}): AttachmentSheet {
    return {
      deliveryId: "del-1",
      salesOrderId: "so-1",
      salesOrderNumber: "SO-2026-0001",
      drNumber: "10452",
      siNumbers: "10",
      deliveryDate: "November 21, 2026",
      receivedBy: "Juan Dela Cruz",
      customerName: "Acme Corporation",
      customerAddress: "123 Gate Street, Pasig",
      quoteNumber: "QT-2026-0007",
      buyerPoNumber: "PO-BUYER-441",
      codCollectionLine: null,
      contactName: "Maria Santos",
      contactPhone: "0917 123 4567",
      items: [
        {
          description: "ICT Bundle",
          meta: null,
          qty: "1 lot",
          serials: [],
          note: null,
          isLot: true,
          parts: [
            { description: "Laptop unit", qty: "2 pc", meta: "SKU LT-100 · Lenovo · ThinkPad T14" },
            { description: "Docking station", qty: "1.50 pc", meta: null },
          ],
        },
        {
          description: "HDMI cable",
          meta: "SKU CB-9 · Ugreen · 4K 2m",
          qty: "3 pc",
          serials: ["SN-9"],
          note: null,
          isLot: false,
          parts: [],
        },
      ],
      warrantyNotes: null,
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
      packingDisclaimer: "PACKING LIST / ATTACHMENT ONLY — NOT A BIR-REGISTERED SALES INVOICE, DELIVERY RECEIPT, OR COLLECTION/OFFICIAL RECEIPT. Not valid for claiming input tax; must accompany the official HACIEN Non-VAT Sales Invoice or BIR-registered Delivery Receipt.",
      inputTaxDisclaimer: "THIS DOCUMENT IS NOT VALID FOR CLAIM OF INPUT TAX.",
      footerLine: "HACIEN Information Technology Solutions · sales@haciensolutions.com · haciensolutions.com",
      footerMark: "■ HACIEN",
      missing: [],
      ...overrides,
    };
  }

  it("QR caption says what the scan does — view our policies, never verify (finding 1646)", () => {
    const html = renderToStaticMarkup(createElement(PackingListDocument, { sheet: sheetFixture() }));
    expect(QR_CAPTION).toBe("Scan to view our policies");
    expect(html).toContain(QR_CAPTION);
    expect(html).not.toContain("Scan to verify");
  });

  it("renders the contact person and phone in the customer box", () => {
    const html = renderToStaticMarkup(createElement(PackingListDocument, { sheet: sheetFixture() }));
    expect(html).toContain("Attn: ");
    expect(html).toContain("Maria Santos");
    expect(html).toContain("0917 123 4567");
  });

  it("renders no Attn line when the order has no contact", () => {
    const html = renderToStaticMarkup(
      createElement(PackingListDocument, { sheet: sheetFixture({ contactName: null, contactPhone: null }) }),
    );
    expect(html).not.toContain("Attn: ");
  });

  it("renders lot parts as sub-lines with their quantities, and whole quantities without decimals", () => {
    const html = renderToStaticMarkup(createElement(PackingListDocument, { sheet: sheetFixture() }));
    expect(html).toContain("Laptop unit");
    expect(html).toContain("2 pc");
    expect(html).toContain("Docking station");
    expect(html).toContain("1.50 pc");
    expect(html).toContain("3 pc");
    expect(html).not.toContain("2.00 pc");
    expect(html).not.toContain("3.00 pc");
  });

  it("renders the quote number and buyer PO in the meta strip (findings 173/190)", () => {
    const html = renderToStaticMarkup(createElement(PackingListDocument, { sheet: sheetFixture() }));
    expect(html).toContain("Quote no.");
    expect(html).toContain("QT-2026-0007");
    expect(html).toContain("Buyer PO no.");
    expect(html).toContain("PO-BUYER-441");
  });

  it("renders clean blanks (no meta cells) when quote and buyer PO are absent", () => {
    const html = renderToStaticMarkup(
      createElement(PackingListDocument, { sheet: sheetFixture({ quoteNumber: null, buyerPoNumber: null }) }),
    );
    expect(html).not.toContain("Quote no.");
    expect(html).not.toContain("Buyer PO no.");
  });

  it("renders the COD collection line for the driver only when the sheet carries one (finding 190)", () => {
    const cod = renderToStaticMarkup(
      createElement(PackingListDocument, { sheet: sheetFixture({ codCollectionLine: codCollectionLine("COD") }) }),
    );
    expect(cod).toContain("Collect on delivery (COD): ");
    expect(cod).toContain("100% Cash on Delivery (COD)");
    expect(cod).toContain("authorized delivery representative");
    // The driver sheet prints no bank account and takes no prepayment:
    // neither sentence may ride along in the collection line.
    expect(cod).not.toContain("bank transfer");
    expect(cod).not.toContain("account printed");
    expect(cod).not.toContain("Software and special orders");
    const plain = renderToStaticMarkup(createElement(PackingListDocument, { sheet: sheetFixture() }));
    expect(plain).not.toContain("Collect on delivery (COD)");
  });
});

// VR1 D18: brand/model/SKU reached no print. The packing list now prints
// the catalog identity as a muted sub-line where a line links to a
// catalog Item (top-level lines via their quote line; lot components
// directly). Free-text lines print exactly as before.
describe("S-64 attachment sheet — catalog identity (D18)", () => {
  const model = src("src/lib/print/attachment.ts");

  it("formats the meta in the editor caption's format, SKU first", () => {
    expect(itemMetaText({ sku: "LT-100", brand: "Lenovo", model: "ThinkPad T14" })).toBe(
      "SKU LT-100 · Lenovo · ThinkPad T14",
    );
    expect(itemMetaText({ sku: null, brand: "Ugreen", model: null })).toBe("Ugreen");
    expect(itemMetaText({ sku: "CB-9", brand: null, model: null })).toBe("SKU CB-9");
    expect(itemMetaText({ sku: null, brand: null, model: null })).toBeNull();
    expect(itemMetaText(null)).toBeNull();
    expect(itemMetaText(undefined)).toBeNull();
  });

  it("threads the item through the quote line for top-level lines, and directly for components", () => {
    expect(model).toContain("quoteItemId: true");
    expect(model).toContain("db.quoteItem.findMany");
    expect(model).toContain("itemByQuoteItemId");
    expect(model).toContain("meta: itemMetaText(c.item)");
  });

  it("renders the meta sub-line for linked lines and parts, and nothing for free-text lines", () => {
    const sheet: AttachmentSheet = {
      deliveryId: "del-1",
      salesOrderId: "so-1",
      salesOrderNumber: "SO-2026-0001",
      quoteNumber: null,
      buyerPoNumber: null,
      codCollectionLine: null,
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
          description: "ICT Bundle",
          meta: null,
          qty: "1 lot",
          serials: [],
          note: null,
          isLot: true,
          parts: [{ description: "Laptop unit", qty: "2 pc", meta: "SKU LT-100 · Lenovo · ThinkPad T14" }],
        },
        {
          description: "HDMI cable",
          meta: "SKU CB-9 · Ugreen · 4K 2m",
          qty: "3 pc",
          serials: [],
          note: null,
          isLot: false,
          parts: [],
        },
        { description: "Free-text labour", meta: null, qty: "1 lot", serials: [], note: null, isLot: false, parts: [] },
      ],
      warrantyNotes: null,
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
      packingDisclaimer: "PACKING LIST / ATTACHMENT ONLY — NOT A BIR-REGISTERED SALES INVOICE, DELIVERY RECEIPT, OR COLLECTION/OFFICIAL RECEIPT. Not valid for claiming input tax; must accompany the official HACIEN Non-VAT Sales Invoice or BIR-registered Delivery Receipt.",
      inputTaxDisclaimer: "THIS DOCUMENT IS NOT VALID FOR CLAIM OF INPUT TAX.",
      footerLine: "HACIEN Information Technology Solutions · sales@haciensolutions.com · haciensolutions.com",
      footerMark: "■ HACIEN",
      missing: [],
    };
    const html = renderToStaticMarkup(createElement(PackingListDocument, { sheet }));
    // Top-level linked line and linked lot part both show their identity.
    expect(html).toContain("SKU CB-9 · Ugreen · 4K 2m");
    expect(html).toContain("SKU LT-100 · Lenovo · ThinkPad T14");
    // Exactly two meta lines print — the free-text line adds none.
    expect(html.split("SKU ").length - 1).toBe(2);
    expect(html).toContain("Free-text labour");
  });
});

// Owner-approved print mock v2 enrichment (Jerwin 2026-11-21; VR1
// Driver F3): the Received by block was one unlabelled line — no
// printed name, designation or time, and no condition-of-goods
// wording — too weak as proof of delivery.
describe("S-64 attachment sheet — Received by block (mock v2 fields)", () => {
  function receivedSheet(receivedBy: string | null): AttachmentSheet {
    return {
      deliveryId: "del-1",
      salesOrderId: "so-1",
      salesOrderNumber: "SO-2026-0001",
      quoteNumber: null,
      buyerPoNumber: null,
      codCollectionLine: null,
      drNumber: "10452",
      siNumbers: "10",
      deliveryDate: "November 21, 2026",
      receivedBy,
      customerName: "Acme Corporation",
      customerAddress: "123 Gate Street, Pasig",
      contactName: null,
      contactPhone: null,
      items: [],
      warrantyNotes: null,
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
      packingDisclaimer: "PACKING LIST / ATTACHMENT ONLY — NOT A BIR-REGISTERED SALES INVOICE, DELIVERY RECEIPT, OR COLLECTION/OFFICIAL RECEIPT. Not valid for claiming input tax; must accompany the official HACIEN Non-VAT Sales Invoice or BIR-registered Delivery Receipt.",
      inputTaxDisclaimer: "THIS DOCUMENT IS NOT VALID FOR CLAIM OF INPUT TAX.",
      footerLine: "HACIEN Information Technology Solutions · sales@haciensolutions.com · haciensolutions.com",
      footerMark: "■ HACIEN",
      missing: [],
    };
  }

  it("prints the labelled Printed name / Designation / Date & time fields and the condition line", () => {
    const html = renderToStaticMarkup(createElement(PackingListDocument, { sheet: receivedSheet(null) }));
    expect(html).toContain("Printed name: ");
    expect(html).toContain("Designation: ");
    expect(html).toContain("Date &amp; time: ");
    expect(html).toContain("Received in good condition unless noted here:");
    expect(html).toContain("pp-condition-line");
    // The signature line itself stays.
    expect(html).toContain("pp-sign-line");
  });

  it("fills the recorded name and delivery date into the fields when the receipt is recorded", () => {
    const html = renderToStaticMarkup(createElement(PackingListDocument, { sheet: receivedSheet("Juan Dela Cruz") }));
    const nameAt = html.indexOf("Printed name: ");
    expect(html.slice(nameAt, nameAt + 60)).toContain("Juan Dela Cruz");
    const timeAt = html.indexOf("Date &amp; time: ");
    expect(html.slice(timeAt, timeAt + 60)).toContain("November 21, 2026");
  });

  it("leaves the fields blank for handwriting when no receipt is recorded yet", () => {
    const html = renderToStaticMarkup(createElement(PackingListDocument, { sheet: receivedSheet(null) }));
    const timeAt = html.indexOf("Date &amp; time: ");
    // Nothing fills the Date & time field (the meta strip's own
    // "Delivery date" cell is a different, earlier part of the sheet).
    expect(html.slice(timeAt, timeAt + 40)).not.toContain("November 21, 2026");
    expect(html).not.toContain("Juan Dela Cruz");
  });
});

// Step 5 task 5.8 (findings 173/190): COD line + model wiring.
//
// RE-DERIVED FIX (PR #458, replacing fix rounds 1\u20133): the packing
// list's COD line is a dedicated pinned constant in attachment.ts,
// independent of the Settings Point-2 wording. Rounds 1\u20133 derived
// the line from that shared, admin-editable wording (blacklist filter
// \u2192 sentence whitelist \u2192 whitelist + clause strip) and three
// cold delta re-reviews each found the next variation of the same
// harm: the wording is free text written for documents where the bank
// account prints, so any derivation from it can point this sheet's
// receiver at payment details this sheet does not print. The pins
// below state the new contract.
describe("S-64 attachment sheet \u2014 COD line (task 5.8, re-derived pinned line)", () => {
  const model = src("src/lib/print/attachment.ts");

  // The pinned line, stated here as a test-local literal INDEPENDENT of
  // the production constant (never imported as its own expectation):
  // if either text drifts, these pins fail.
  const COD_COLLECTION_LINE =
    "Payment: 100% Cash on Delivery (COD) upon release of goods (checks clear before payment is final). " +
    "Pay by cash or check payable to the name on this document only to our authorized delivery representative " +
    "(against an official HACIEN Sales Invoice or Collection Receipt).";

  it("COD line is the pinned line for a COD-structured term, null for every other term", () => {
    expect(codCollectionLine("COD")).toBe(COD_COLLECTION_LINE);
    expect(codCollectionLine("cod")).toBe(COD_COLLECTION_LINE);
    expect(codCollectionLine("Net 30 (approved accounts only)")).toBeNull();
    expect(codCollectionLine("50% down, 50% on delivery")).toBeNull();
    expect(codCollectionLine(null)).toBeNull();
    expect(codCollectionLine("")).toBeNull();
  });

  it("the pinned line is collection-only \u2014 no bank pointer, no software prepayment", () => {
    const line = codCollectionLine("COD");
    expect(line).toContain("100% Cash on Delivery (COD) upon release of goods");
    expect(line).toContain("authorized delivery representative");
    expect(line).not.toContain("bank transfer");
    expect(line).not.toContain("account printed");
    expect(line).not.toContain("Software and special orders");
    // The shared Point-2 paragraph itself is untouched \u2014 it still
    // carries its bank-transfer sentence for the documents that print
    // the bank block; only this sheet no longer derives from it.
    expect(COD_POINT2_TEXT).toContain("bank transfer");
  });

  it("the Settings point-2 wording no longer feeds the sheet \u2014 no derivation seam remains in the model source", () => {
    expect(model).not.toContain("termsPoint2Cod");
    expect(model).not.toContain("collectionOnlyCodText");
    expect(model).not.toContain("whitelistedCodSentences");
    expect(model).toContain("codCollectionLine: codCollectionLine(so.terms)");
  });

  it("hostile Settings point-2 wordings cannot reach the sheet's COD line (real model builder, hostile snapshot)", async () => {
    const proportion =
      "Payment: 100% Cash on Delivery (COD) upon release of goods (checks clear before payment is final).";
    const payTo =
      "Pay by cash or check payable to the name on this document only to our authorized delivery representative " +
      "(against an official HACIEN Sales Invoice or Collection Receipt)";
    const hostile: [string, string][] = [
      // The full default paragraph, bank-transfer sentence included.
      ["full default paragraph", COD_POINT2_TEXT],
      // Delta re-review 2 probe K: wire-transfer pay-to clause.
      ["probe K wire transfer", `${proportion} ${payTo}, or by wire transfer to the bank details printed on this document.`],
      // Delta re-review 3 Finding 2: GCash pointer, no bank vocabulary.
      ["GCash pointer", `${proportion} ${payTo}, or via GCash to the number printed on this document.`],
      // Delta re-review 3 Finding 3: pointer clause mid-sentence.
      [
        "mid-sentence pointer",
        `${proportion} Pay by cash or check payable to the name on this document, or by wire transfer to the bank details printed on this document, only to our authorized delivery representative (against an official HACIEN Sales Invoice or Collection Receipt).`,
      ],
      // Software-only wording: no collection sentence at all.
      ["software-only wording", "Software and special orders: 100% before we order."],
      // Empty wording.
      ["empty wording", ""],
    ];
    for (const [label, wording] of hostile) {
      seam.codText = wording;
      seam.terms = "COD";
      const sheet = await getAttachmentSheetModel("delivery-seam");
      expect(sheet?.codCollectionLine, label).toBe(COD_COLLECTION_LINE);
    }
    // With the same hostile snapshot, a non-COD term prints no line.
    seam.codText = COD_POINT2_TEXT;
    seam.terms = "Net 30 (approved accounts only)";
    const netSheet = await getAttachmentSheetModel("delivery-seam");
    expect(netSheet?.codCollectionLine).toBeNull();
  });

  it("buyer PO falls back to the quote's value when the SO's is blank (fix round, finding 3)", () => {
    expect(firstNonEmpty("PO-SO-1", "PO-Q-2")).toBe("PO-SO-1");
    expect(firstNonEmpty("", "PO-Q-2")).toBe("PO-Q-2");
    expect(firstNonEmpty("   ", "PO-Q-2")).toBe("PO-Q-2");
    expect(firstNonEmpty(null, "PO-Q-2")).toBe("PO-Q-2");
    expect(firstNonEmpty("", null)).toBeNull();
    expect(firstNonEmpty(null, undefined)).toBeNull();
  });

  it("model loads quote number, buyer PO (SO first, quote fallback) and SO terms", () => {
    expect(model).toContain("quote: { select: { number: true, buyerPoNo: true, deliveryNotes: true, warrantyNotes: true } }");
    expect(model).toContain("quoteNumber: so.quote?.number ?? null");
    expect(model).toContain("buyerPoNumber: firstNonEmpty(so.buyerPoNo, so.quote?.buyerPoNo)");
    expect(model).toContain("codCollectionLine: codCollectionLine(so.terms)");
  });
});
