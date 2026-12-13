// Tax category print semantics against a real MySQL 8 database
// (TEST_DATABASE_URL) — tax-category-setting plan sections 2.7/5:
// a PINNED-kind document (quote) keeps the label of the settings
// version it was created under after the category flips, while a
// LATEST-class document (billing) follows the CURRENT category on
// reprint. The suite flips the shared test DB's category only inside
// try/finally and always restores non-VAT.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const hasDb = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL=<redacted>
  return !!url;
});

import { db } from "@/lib/db";
import { getSettingsSnapshot, saveSettings } from "@/lib/settings";
import type { Settings } from "@/lib/settings/schema";
import { seedBase } from "@/lib/seed-base";
import {
  approveQuote,
  convertQuoteToSalesOrder,
  createQuote,
  type DocActor,
} from "@/lib/services/quotes";
import { recordBilling } from "@/lib/services/billings";
import { getBillingPrintModel, getQuotePrintModel } from "@/lib/print/views";
import { customerDeliveryAddressId, freshYear, makeCustomer, makeSupplier, makeUser, quoteInput } from "./fixtures";

describe.skipIf(!hasDb)("tax category print semantics (MySQL)", () => {
  let admin: DocActor;

  async function setVat(isVatRegistered: boolean) {
    const snap = await getSettingsSnapshot();
    if (snap.settings.taxYear.isVatRegistered === isVatRegistered) return;
    const res = await saveSettings({
      key: "taxYear",
      value: { ...snap.settings.taxYear, isVatRegistered } satisfies Settings["taxYear"],
      userId: admin.id,
      baseVersionId: snap.versionId,
    });
    expect(res.ok).toBe(true);
  }

  /** Parallel suites can republish settings with the default 1-500 booklet (billing suite's helper). */
  async function ensureWideBooklet() {
    const wide = { seriesFrom: 1, seriesTo: 9_999_999, label: "Test booklet billing" };
    for (let attempt = 0; attempt < 5; attempt++) {
      const snap = await getSettingsSnapshot();
      if (snap.settings.invoiceBooklet.seriesTo >= 9_999_999) return;
      const latest = await db.settingsVersion.findFirstOrThrow({ orderBy: { version: "desc" } });
      try {
        await db.settingsVersion.create({
          data: {
            version: latest.version + 1,
            data: { ...(latest.data as object), invoiceBooklet: wide } as never,
            changedKey: "invoiceBooklet",
            before: snap.settings.invoiceBooklet,
            after: wide,
            createdById: admin.id,
          },
        });
        return;
      } catch {
        // Unique version race with another suite — retry.
      }
    }
  }

  let invoiceSeq = 810_000 + Math.floor(Math.random() * 50_000);
  const nextInvoice = () => ++invoiceSeq;

  beforeAll(async () => {
    await seedBase(db);
    admin = await makeUser("costs");
    await setVat(false);
  });

  afterAll(async () => {
    await setVat(false);
    await db.$disconnect();
  });

  it("pinned kind: a quote keeps its creation-version label after the flip; a new quote follows the flip", async () => {
    const customer = await makeCustomer();
    const year = await freshYear();
    const before = await createQuote(quoteInput(customer.id, year), admin);
    expect((await getQuotePrintModel(before.id))?.doc.company.nonVatLabel).toBe("NON-VAT");
    try {
      await setVat(true);
      // The already-created quote is pinned: its label does NOT move.
      expect((await getQuotePrintModel(before.id))?.doc.company.nonVatLabel).toBe("NON-VAT");
      // A quote created after the flip derives from the new category.
      const after = await createQuote(quoteInput(customer.id, year), admin);
      expect((await getQuotePrintModel(after.id))?.doc.company.nonVatLabel).toBe("");
    } finally {
      await setVat(false);
    }
    expect((await getQuotePrintModel(before.id))?.doc.company.nonVatLabel).toBe("NON-VAT");
  });

  it("latest class: a billing print follows the CURRENT category on reprint", async () => {
    await ensureWideBooklet();
    const customer = await makeCustomer(["GOODS_1"]);
    const supplier = await makeSupplier();
    const rate = await db.withholdingRate.findUnique({ where: { code: "GOODS_1" } });
    if (!rate) {
      await db.withholdingRate.create({
        data: { code: "GOODS_1", label: "Goods 1%", lineKind: "GOODS", atcCode: "WC010", rate: "0.0100", sortOrder: 1 },
      });
    }
    const year = await freshYear();
    const q = await createQuote(
      {
        customerId: customer.id,
        contactId: customer.contacts[0]!.id,
        date: new Date(Date.UTC(year, 2, 1)),
        validUntil: undefined,
        terms: "Net 30",
        notes: null,
        items: [
          {
            id: null,
            description: "Goods",
            kind: "GOODS",
            qty: "1",
            unit: "lot",
            supplierId: supplier.id,
            supplierUnitCost: "80000",
            unitPrice: "100000",
          },
        ],
      },
      admin,
    );
    await approveQuote(q.id, admin);
    const deliveryAddressId = await customerDeliveryAddressId(customer.id);
    const so = await convertQuoteToSalesOrder(q.id, { buyerPoNo: "TC-1", deliveryAddressId }, admin, {
      date: new Date(Date.UTC(year, 2, 2)),
    });
    const billing = await recordBilling(
      {
        salesOrderId: so.id,
        amount: "10000.00",
        invoiceDate: new Date(Date.UTC(year, 2, 5)),
        dueDate: new Date(Date.UTC(year, 3, 4)),
        notes: null,
        invoiceNo: nextInvoice(),
      },
      admin,
    );
    expect((await getBillingPrintModel(billing.id))?.doc.company.nonVatLabel).toBe("NON-VAT");
    try {
      await setVat(true);
      // Billing prints read the LATEST settings: the reprint follows.
      expect((await getBillingPrintModel(billing.id))?.doc.company.nonVatLabel).toBe("");
    } finally {
      await setVat(false);
    }
    expect((await getBillingPrintModel(billing.id))?.doc.company.nonVatLabel).toBe("NON-VAT");
  });
});
