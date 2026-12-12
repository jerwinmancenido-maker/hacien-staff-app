// PR-D guards against MySQL 8 (TEST_DATABASE_URL). Fake data only.
// 119 guard: the worksheets expose the distinct blank-TIN records.
// 134 guard: the quote view and quote editor flag an incomplete default
// BILLING address, judged on that record alone (never the OFFICE fallback).

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { db } from "@/lib/db";
import { getSettingsSnapshot } from "@/lib/settings";
import { approveQuote, convertQuoteToSalesOrder, createQuote, type DocActor } from "@/lib/services/quotes";
import { recordBilling } from "@/lib/services/billings";
import { recordCollection } from "@/lib/services/collections";
import { recordSupplierBill } from "@/lib/services/supplier-bills";
import { createStandalonePurchaseOrder, markPurchaseOrderSent } from "@/lib/services/purchase-orders";
import { recordSupplierPayment as recordSupplierPaymentRaw } from "@/lib/services/supplier-payments";
import { getCustomer2307Worksheet, getSupplierEwtWorksheet } from "@/lib/services/tax-worksheets";
import { customer2307ToSawtCsv, supplierEwtToQapCsv } from "@/lib/tax/csv";
import { getQuoteView } from "@/lib/quotes/views";
import { editorCustomers } from "@/app/(app)/quotes/editor-data";
import { customerDeliveryAddressId, freshYear, makeCustomer, makeSupplier, makeUser, paymentProof, tag } from "./fixtures";

function recordSupplierPayment(
  input: Parameters<typeof recordSupplierPaymentRaw>[0],
  actor: Parameters<typeof recordSupplierPaymentRaw>[1],
  files: Parameters<typeof recordSupplierPaymentRaw>[2] = paymentProof,
) {
  return recordSupplierPaymentRaw(input, actor, files);
}

describe.skipIf(!env.hasDb)("PR-D guards (MySQL)", () => {
  let admin: DocActor;
  let invoiceSeq = 0;
  const nextInvoice = () => ++invoiceSeq;

  beforeAll(async () => {
    process.env.UPLOAD_DIR = mkdtempSync(path.join(tmpdir(), "hacien-prd-uploads-"));
    admin = await makeUser("costs");
    await ensureWideBooklet();
    const max = await db.billing.aggregate({ _max: { invoiceNo: true } });
    invoiceSeq = Math.max(900_000, Number(max._max.invoiceNo ?? 0)) + Math.floor(Math.random() * 100);
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  async function ensureWideBooklet() {
    for (let attempt = 0; attempt < 5; attempt++) {
      const snap = await getSettingsSnapshot();
      const booklet = snap.settings.invoiceBooklet;
      if (booklet.seriesFrom <= 1 && booklet.seriesTo >= 9_999_999) return;
      const latest = await db.settingsVersion.findFirstOrThrow({ orderBy: { version: "desc" } });
      try {
        await db.settingsVersion.create({
          data: {
            version: latest.version + 1 + attempt,
            data: {
              ...snap.settings,
              invoiceBooklet: { seriesFrom: 1, seriesTo: 9_999_999, label: "PR-D test booklet" },
              features: { ...snap.settings.features, booksEnabled: true },
            } as never,
            changedKey: "invoiceBooklet",
            before: snap.settings.invoiceBooklet,
            after: { seriesFrom: 1, seriesTo: 9_999_999, label: "PR-D test booklet" },
            createdById: admin.id,
          },
        });
        return;
      } catch {
        // Unique version race — retry.
      }
    }
  }

  async function ensureGoodsRate() {
    const rate = await db.withholdingRate.findUnique({ where: { code: "GOODS_1" } });
    if (!rate) {
      await db.withholdingRate.create({
        data: { code: "GOODS_1", label: "Goods 1%", lineKind: "GOODS", atcCode: "WC010", rate: "0.0100", sortOrder: 1 },
      });
    }
  }

  // A customer who billed 10,000 and collected with 100.00 withheld (Q1).
  async function collectWithWithholding(year: number, opts: { tin?: string; name?: string }) {
    await ensureGoodsRate();
    const customer = await makeCustomer(["GOODS_1"]);
    const patch: { tin?: string; name?: string } = {};
    if (opts.tin !== undefined) patch.tin = opts.tin;
    if (opts.name !== undefined) patch.name = opts.name;
    if (Object.keys(patch).length > 0) {
      await db.customer.update({ where: { id: customer.id }, data: patch });
      if (patch.name) customer.name = patch.name;
    }
    const supplier = await makeSupplier();
    const q = await createQuote(
      {
        customerId: customer.id,
        contactId: customer.contacts[0]!.id,
        date: new Date(Date.UTC(year, 0, 15)),
        validUntil: undefined,
        terms: "Net 30",
        notes: null,
        items: [
          {
            id: null,
            description: "Fake goods for PR-D worksheet test",
            kind: "GOODS",
            qty: "1",
            unit: "lot",
            supplierId: supplier.id,
            supplierUnitCost: "8000",
            unitPrice: "10000",
          },
        ],
      },
      admin,
    );
    await approveQuote(q.id, admin);
    const deliveryAddressId = await customerDeliveryAddressId(customer.id);
    const so = await convertQuoteToSalesOrder(q.id, { buyerPoNo: "B-PRD-" + tag(), deliveryAddressId }, admin, {
      date: new Date(Date.UTC(year, 0, 16)),
    });
    const billing = await recordBilling(
      {
        salesOrderId: so.id,
        amount: "10000.00",
        invoiceNo: nextInvoice(),
        invoiceDate: new Date(Date.UTC(year, 1, 8)),
        dueDate: new Date(Date.UTC(year, 2, 10)),
        notes: null,
      },
      admin,
    );
    await recordCollection(
      {
        customerId: customer.id,
        date: new Date(Date.UTC(year, 1, 15)),
        method: "BANK_TRANSFER",
        reference: "PRD-COL-" + tag(),
        checkBank: null,
        checkDate: null,
        receiptNo: "OR-PRD-" + tag(),
        amountReceived: "9900.00",
        notes: null,
        cashAccountId: null,
        allocations: [{ billingId: billing.id, cashApplied: "9900.00", withholdingApplied: "100.00" }],
      },
      admin,
    );
    return customer;
  }

  // A supplier paid in February with 100.00 EWT withheld.
  async function payWithEwt(year: number, opts: { tin?: string; name?: string }) {
    const supplier = await makeSupplier();
    const patch: { tin?: string; name?: string } = {};
    if (opts.tin !== undefined) patch.tin = opts.tin;
    if (opts.name !== undefined) patch.name = opts.name;
    if (Object.keys(patch).length > 0) {
      await db.supplier.update({ where: { id: supplier.id }, data: patch });
      if (patch.name) supplier.name = patch.name;
    }
    const t = tag();
    const po = await createStandalonePurchaseOrder(
      {
        supplierId: supplier.id,
        supplierContactId: null,
        date: new Date(Date.UTC(year, 0, 1)),
        expectedDate: null,
        terms: "Net 30",
        deliveryAddressText: null,
        supplierAddressText: null,
        notes: null,
        items: [{ id: null, description: "Fake widget", kind: "GOODS", qty: "1", unit: "lot", unitCost: "10000.00" }],
      },
      admin,
    );
    await markPurchaseOrderSent(po.id, admin);
    const bill = await recordSupplierBill(
      po.id,
      { billNumber: "SB-PRD-" + t, billDate: new Date(Date.UTC(year, 0, 5)), amount: "10000.00", notes: null, lines: [] },
      admin,
    );
    await recordSupplierPayment(
      {
        supplierId: supplier.id,
        date: new Date(Date.UTC(year, 1, 10)),
        method: "BANK_TRANSFER",
        reference: "EWT-PRD-" + t,
        checkBank: null,
        checkDate: null,
        amountPaid: "9900.00",
        notes: null,
        cashAccountId: null,
        allocations: [
          { supplierBillId: bill.id, cashApplied: "9900.00", withholdingApplied: "100.00", withholdingRate: "0.0100", atcCode: "WC010" },
        ],
      },
      admin,
    );
    return supplier;
  }

  describe("119 guard — customer 2307 worksheet", () => {
    it("lists the TIN-less payor with its record link; the TIN-bearing payor is not listed; totals unchanged", async () => {
      const year = await freshYear();
      const noTin = await collectWithWithholding(year, { name: "No Tin Customer " + tag() });
      const withTin = await collectWithWithholding(year, { tin: "010-123-456-00001", name: "Tin Customer " + tag() });

      const sheet = await getCustomer2307Worksheet(admin, year, 1);
      const missing = sheet.missingTinRecords.filter((r) => r.id === noTin.id || r.id === withTin.id);
      expect(missing).toEqual([{ id: noTin.id, name: noTin.name, href: "/customers/" + noTin.id }]);
      // Both collections still count in full — the warning changes no figure.
      expect(sheet.totalTax).toBe("200.00");
      expect(sheet.totalIncome).toBe("20000.00");
      // The filed SAWT output carries no warning text.
      const csv = customer2307ToSawtCsv(sheet.rows, { year, quarter: 1 });
      expect(csv).not.toContain("No TIN on file");
      expect(csv).not.toContain("missingTin");
    });

    it("two same-named customers: only the TIN-less one is listed", async () => {
      const year = await freshYear();
      const sharedName = "Twin Customer " + tag();
      const noTin = await collectWithWithholding(year, { name: sharedName });
      const withTin = await collectWithWithholding(year, { name: sharedName, tin: "010-123-456-00002" });

      const sheet = await getCustomer2307Worksheet(admin, year, 1);
      const missing = sheet.missingTinRecords.filter((r) => r.name === sharedName);
      expect(missing.map((r) => r.id)).toEqual([noTin.id]);
      expect(missing[0]!.href).toBe("/customers/" + noTin.id);
      expect(withTin.id).not.toBe(noTin.id);
    });

    it("junk TINs with no digits (---, N/A) are listed as missing; a digit-bearing TIN is not", async () => {
      // PR-D fix round: TIN saves store the raw form string, so punctuation
      // and placeholder values are storable. Blank means NO DIGITS (the
      // shared tinHasDigits test) — the same definition the digit mask
      // uses — so both junk shapes surface in the warning.
      const year = await freshYear();
      const dashes = await collectWithWithholding(year, { tin: "---", name: "Dash Tin Customer " + tag() });
      const na = await collectWithWithholding(year, { tin: "N/A", name: "NA Tin Customer " + tag() });
      const real = await collectWithWithholding(year, { tin: "010-123-456-00009", name: "Real Tin Customer " + tag() });

      const sheet = await getCustomer2307Worksheet(admin, year, 1);
      const missing = sheet.missingTinRecords.filter((r) => r.id === dashes.id || r.id === na.id || r.id === real.id);
      expect(missing).toEqual([
        { id: dashes.id, name: dashes.name, href: "/customers/" + dashes.id },
        { id: na.id, name: na.name, href: "/customers/" + na.id },
      ]);
      // All three collections still count in full.
      expect(sheet.totalTax).toBe("300.00");
      expect(sheet.totalIncome).toBe("30000.00");
    });
  });

  describe("119 guard — supplier EWT worksheet", () => {
    it("lists the TIN-less supplier with its record link; the TIN-bearing supplier is not listed; totals unchanged", async () => {
      const year = await freshYear();
      const noTin = await payWithEwt(year, { name: "No Tin Supplier " + tag() });
      const withTin = await payWithEwt(year, { tin: "010-123-456-00003", name: "Tin Supplier " + tag() });

      const sheet = await getSupplierEwtWorksheet(admin, year, 1);
      const missing = sheet.missingTinRecords.filter((r) => r.id === noTin.id || r.id === withTin.id);
      expect(missing).toEqual([{ id: noTin.id, name: noTin.name, href: "/suppliers/" + noTin.id }]);
      expect(sheet.totalTax).toBe("200.00");
      expect(sheet.totalBase).toBe("20000.00");
      const csv = supplierEwtToQapCsv(sheet.rows, { year, quarter: 1 });
      expect(csv).not.toContain("No TIN on file");
      expect(csv).not.toContain("missingTin");
    });

    it("a junk TIN with no digits (none) is listed as missing; a digit-bearing TIN is not", async () => {
      const year = await freshYear();
      const junk = await payWithEwt(year, { tin: "none", name: "Junk Tin Supplier " + tag() });
      const real = await payWithEwt(year, { tin: "010-123-456-00010", name: "Real Tin Supplier " + tag() });

      const sheet = await getSupplierEwtWorksheet(admin, year, 1);
      const missing = sheet.missingTinRecords.filter((r) => r.id === junk.id || r.id === real.id);
      expect(missing).toEqual([{ id: junk.id, name: junk.name, href: "/suppliers/" + junk.id }]);
      expect(sheet.totalTax).toBe("200.00");
      expect(sheet.totalBase).toBe("20000.00");
    });
  });

  describe("134 guard — billing completeness flags", () => {
    const COMPLETE = { street: "12 Rizal St", barangay: "San Juan", cityMunicipality: "Cainta", province: "Rizal", zip: "1900" };

    async function addAddress(customerId: string, kind: "BILLING" | "OFFICE", fields: Partial<typeof COMPLETE>) {
      await db.address.create({
        data: {
          customerId,
          kind,
          label: kind + " (PR-D test)",
          street: fields.street ?? "",
          barangay: fields.barangay ?? "",
          cityMunicipality: fields.cityMunicipality ?? "",
          province: fields.province ?? "",
          zip: fields.zip ?? "",
          isDefault: true,
        },
      });
    }

    async function flagsFor(customerId: string) {
      const customer = await db.customer.findUniqueOrThrow({ where: { id: customerId }, include: { contacts: true } });
      const supplier = await makeSupplier();
      const q = await createQuote(
        {
          customerId,
          contactId: customer.contacts[0]!.id,
          date: new Date(Date.UTC(2026, 0, 15)),
          validUntil: undefined,
          terms: "Net 30",
          notes: null,
          items: [
            {
              id: null,
              description: "Fake goods for PR-D address test",
              kind: "GOODS",
              qty: "1",
              unit: "lot",
              supplierId: supplier.id,
              supplierUnitCost: "8000",
              unitPrice: "10000",
            },
          ],
        },
        admin,
      );
      const view = await getQuoteView(q.id, admin);
      const editor = (await editorCustomers({ id: customerId })).find((c) => c.id === customerId);
      return { viewFlag: view!.customer.billingAddressIncomplete, editorFlag: editor!.billingAddressIncomplete };
    }

    it("complete default BILLING -> no nudge on either surface", async () => {
      const customer = await makeCustomer();
      await addAddress(customer.id, "BILLING", COMPLETE);
      const flags = await flagsFor(customer.id);
      expect(flags).toEqual({ viewFlag: false, editorFlag: false });
    });

    it("incomplete default BILLING (missing ZIP) -> nudge on both surfaces", async () => {
      const customer = await makeCustomer();
      await addAddress(customer.id, "BILLING", { ...COMPLETE, zip: "" });
      const flags = await flagsFor(customer.id);
      expect(flags).toEqual({ viewFlag: true, editorFlag: true });
    });

    it("no default BILLING but a complete OFFICE -> NO nudge (the fallback is never judged)", async () => {
      const customer = await makeCustomer();
      await addAddress(customer.id, "OFFICE", COMPLETE);
      const flags = await flagsFor(customer.id);
      expect(flags).toEqual({ viewFlag: false, editorFlag: false });
    });

    it("incomplete BILLING with a complete OFFICE -> nudge fires (the fallback never suppresses)", async () => {
      const customer = await makeCustomer();
      await addAddress(customer.id, "BILLING", { ...COMPLETE, street: "" });
      await addAddress(customer.id, "OFFICE", COMPLETE);
      const flags = await flagsFor(customer.id);
      expect(flags).toEqual({ viewFlag: true, editorFlag: true });
    });
  });
});
