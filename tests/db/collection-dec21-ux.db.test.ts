// Dec 21 usage report — DB-level checks for the new collection behaviour:
//  - 2307 period + Received-in-one-pass persisted on the Withholding2307 row
//    when recording a collection with a centavo-exact amount and a PDF;
//  - attachments added to a POSTED collection afterwards without touching the
//    ledger, allocations, receipt number or status, with audit + permission.
// Runs on MySQL 8 (TEST_DATABASE_URL); skipped locally without a DB.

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
import { billingBalance, unappliedCash } from "@/lib/billing/status";
import { approveQuote, convertQuoteToSalesOrder, createQuote, type DocActor } from "@/lib/services/quotes";
import { recordBilling } from "@/lib/services/billings";
import {
  addCollectionAttachments,
  customerCreditBalance,
  recordCollection,
} from "@/lib/services/collections";
import { customerDeliveryAddressId, freshYear, makeCustomer, makeUser, quoteInput } from "./fixtures";

const PDF = new TextEncoder().encode(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
);
const pdfFile = { name: "bir-2307-scan.pdf", size: PDF.byteLength, bytes: PDF };

async function ensureWideBooklet(adminId: string) {
  const wide = { seriesFrom: 1, seriesTo: 9_999_999, label: "Test booklet dec21 ux" };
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
          createdById: adminId,
        },
      });
      return;
    } catch {
      // unique version race with another suite — retry
    }
  }
}

describe.skipIf(!env.hasDb)("Dec 21 collection UX (MySQL)", () => {
  let admin: DocActor;
  let viewer: DocActor;
  let invoiceSeq = 0;

  async function nextInvoice(): Promise<number> {
    if (invoiceSeq === 0) {
      const [maxBilling, maxSpoiled, maxClaim] = await Promise.all([
        db.billing.aggregate({ _max: { invoiceNo: true } }),
        db.spoiledBookletNumber.aggregate({ _max: { number: true }, where: { type: "SI" } }),
        db.bookletSerialClaim.aggregate({ _max: { number: true }, where: { type: "SI" } }),
      ]);
      invoiceSeq =
        Math.max(
          910_000,
          Number(maxBilling._max.invoiceNo ?? 0),
          Number(maxSpoiled._max.number ?? 0),
          Number(maxClaim._max.number ?? 0),
        ) +
        Math.floor(Math.random() * 500) +
        1;
    }
    for (let attempt = 0; attempt < 500; attempt++) {
      const candidate = ++invoiceSeq;
      const [takenBilling, spoiled, takenClaim] = await Promise.all([
        db.billing.findFirst({ where: { invoiceNo: candidate }, select: { id: true } }),
        db.spoiledBookletNumber.findFirst({ where: { type: "SI", number: candidate }, select: { id: true } }),
        db.bookletSerialClaim.findFirst({ where: { type: "SI", number: candidate }, select: { number: true } }),
      ]);
      if (!takenBilling && !spoiled && !takenClaim) return candidate;
    }
    throw new Error("Could not allocate unused SI number");
  }

  beforeAll(async () => {
    process.env.UPLOAD_DIR = mkdtempSync(path.join(tmpdir(), "hacien-dec21-uploads-"));
    admin = await makeUser("costs");
    viewer = await makeUser("viewer");
    await ensureWideBooklet(admin.id);
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  async function openBilling(amount: string) {
    const year = await freshYear();
    const customer = await makeCustomer();
    const q = await createQuote(
      quoteInput(customer.id, year, {
        items: [
          {
            id: null,
            description: "Widget Dec21",
            kind: "GOODS",
            qty: "1",
            unit: "pc",
            supplierId: null,
            supplierUnitCost: "0",
            unitPrice: amount,
          },
        ],
      }),
      admin,
    );
    await approveQuote(q.id, admin);
    const deliveryAddressId = await customerDeliveryAddressId(customer.id);
    const so = await convertQuoteToSalesOrder(q.id, { buyerPoNo: "PO-DEC21", deliveryAddressId }, admin);
    for (let attempt = 0; attempt < 5; attempt++) {
      const invoiceNo = await nextInvoice();
      try {
        const billing = await recordBilling(
          { salesOrderId: so.id, amount, invoiceNo, invoiceDate: new Date(), dueDate: new Date(), notes: null },
          admin,
        );
        return { customer, so, billing };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/already used|spoiled/i.test(msg) && attempt < 4) continue;
        throw err;
      }
    }
    throw new Error("Failed to record billing after retries");
  }

  it("90364.80 cash + 150.00 2307 on 90514.80 billing: exact storage, RECEIVED + period in one pass, PDF attached, unapplied 0.00", async () => {
    const { customer, billing } = await openBilling("90514.80");
    const collection = await recordCollection(
      {
        customerId: customer.id,
        date: new Date("2026-12-21T00:00:00.000Z"),
        method: "CASH",
        reference: null,
        checkBank: null,
        checkDate: null,
        receiptNo: "OR-DEC21-0001",
        amountReceived: "90364.80",
        notes: null,
        isDeposit: false,
        w2307PeriodFrom: new Date("2026-10-01T00:00:00.000Z"),
        w2307PeriodTo: new Date("2026-12-31T00:00:00.000Z"),
        w2307Received: true,
        w2307ReceivedAt: new Date("2026-12-21T00:00:00.000Z"),
        allocations: [
          {
            billingId: billing.id,
            cashApplied: "90364.80",
            withholdingApplied: "150.00",
            withholdingRate: "0.0100",
            atcCode: "WI158",
            codes: [{ rate: "0.0100", atcCode: "WI158", amount: "150.00" }],
          },
        ],
      },
      admin,
      [pdfFile],
    );

    const stored = await db.collection.findUniqueOrThrow({
      where: { id: collection.id },
      include: { allocations: true, withholdings: true, attachments: true },
    });
    expect(stored.status).toBe("POSTED");
    expect(stored.receiptNo).toBe("OR-DEC21-0001");
    expect(stored.amountReceived.toFixed(2)).toBe("90364.80");
    expect(stored.allocations).toHaveLength(1);
    expect(stored.allocations[0]!.cashApplied.toFixed(2)).toBe("90364.80");
    expect(stored.allocations[0]!.withholdingApplied.toFixed(2)).toBe("150.00");
    expect(
      unappliedCash(
        stored.amountReceived.toFixed(2),
        stored.allocations.map((a) => a.cashApplied.toFixed(2)),
      ),
    ).toBe("0.00");
    expect(await customerCreditBalance(customer.id)).toBe("0.00");
    expect(stored.attachments.map((a) => a.fileName)).toContain("bir-2307-scan.pdf");

    expect(stored.withholdings).toHaveLength(1);
    const w = stored.withholdings[0]!;
    expect(w.amount.toFixed(2)).toBe("150.00");
    expect(w.status).toBe("RECEIVED");
    expect(w.receivedAt?.toISOString().slice(0, 10)).toBe("2026-12-21");
    expect(w.periodFrom?.toISOString().slice(0, 10)).toBe("2026-10-01");
    expect(w.periodTo?.toISOString().slice(0, 10)).toBe("2026-12-31");

    const after = await db.billing.findUniqueOrThrow({ where: { id: billing.id } });
    expect(after.status).toBe("PAID");
    expect(
      billingBalance(after.amount.toFixed(2), { cashApplied: "90364.80", withholdingApplied: "150.00" }),
    ).toBe("0.00");

    const wAudit = await db.auditLog.findFirst({
      where: { entityType: "Withholding2307", entityId: w.id, userId: admin.id },
      orderBy: { at: "desc" },
    });
    expect(wAudit).not.toBeNull();
  });

  it("default (no period / no received flag) keeps the 2307 PENDING as before", async () => {
    const { customer, billing } = await openBilling("1000.00");
    const collection = await recordCollection(
      {
        customerId: customer.id,
        date: new Date("2026-12-22T00:00:00.000Z"),
        method: "CASH",
        reference: null,
        checkBank: null,
        checkDate: null,
        receiptNo: "OR-DEC21-0002",
        amountReceived: "900.00",
        notes: null,
        isDeposit: false,
        allocations: [
          {
            billingId: billing.id,
            cashApplied: "900.00",
            withholdingApplied: "100.00",
            withholdingRate: "0.0100",
            atcCode: "WI158",
            codes: [{ rate: "0.0100", atcCode: "WI158", amount: "100.00" }],
          },
        ],
      },
      admin,
    );
    const w = await db.withholding2307.findFirstOrThrow({ where: { collectionId: collection.id } });
    expect(w.status).toBe("PENDING");
    expect(w.receivedAt).toBeNull();
    expect(w.periodFrom).toBeNull();
    expect(w.periodTo).toBeNull();
  });

  it("addCollectionAttachments adds files after posting without changing status, OR, allocations or ledger; audited; viewer refused", async () => {
    const { customer, billing } = await openBilling("500.00");
    const collection = await recordCollection(
      {
        customerId: customer.id,
        date: new Date("2026-12-23T00:00:00.000Z"),
        method: "CASH",
        reference: null,
        checkBank: null,
        checkDate: null,
        receiptNo: "OR-DEC21-0003",
        amountReceived: "500.00",
        notes: null,
        isDeposit: false,
        allocations: [{ billingId: billing.id, cashApplied: "500.00", withholdingApplied: "0.00" }],
      },
      admin,
    );
    const before = await db.collection.findUniqueOrThrow({ where: { id: collection.id }, include: { allocations: true } });

    await expect(addCollectionAttachments(collection.id, [pdfFile], viewer)).rejects.toThrow();
    const added = await addCollectionAttachments(collection.id, [pdfFile], admin);
    expect(added.attached).toBe(1);

    const after = await db.collection.findUniqueOrThrow({
      where: { id: collection.id },
      include: { allocations: true, attachments: { where: { archivedAt: null } } },
    });
    expect(after.status).toBe(before.status);
    expect(after.receiptNo).toBe(before.receiptNo);
    expect(after.amountReceived.toFixed(2)).toBe(before.amountReceived.toFixed(2));
    expect(after.feeAmount.toFixed(2)).toBe(before.feeAmount.toFixed(2));
    expect(after.allocations.map((a) => [a.cashApplied.toFixed(2), a.withholdingApplied.toFixed(2)])).toEqual(
      before.allocations.map((a) => [a.cashApplied.toFixed(2), a.withholdingApplied.toFixed(2)]),
    );
    expect(after.attachments).toHaveLength(1);
    expect(after.attachments[0]!.fileName).toBe("bir-2307-scan.pdf");
    expect(after.attachments[0]!.uploadedById).toBe(admin.id);

    const audit = await db.auditLog.findFirst({
      where: { entityType: "Collection", entityId: collection.id, userId: admin.id, action: "update" },
      orderBy: { at: "desc" },
    });
    expect(audit).not.toBeNull();
    const attAudit = await db.auditLog.findFirst({
      where: { entityType: "DocumentAttachment", entityId: after.attachments[0]!.id, userId: admin.id },
    });
    expect(attAudit).not.toBeNull();
  });

  it("addCollectionAttachments refuses a VOID collection", async () => {
    const { customer } = await openBilling("10.00");
    const collection = await recordCollection(
      {
        customerId: customer.id,
        date: new Date("2026-12-24T00:00:00.000Z"),
        method: "CASH",
        reference: null,
        checkBank: null,
        checkDate: null,
        receiptNo: "OR-DEC21-0004",
        amountReceived: "10.00",
        notes: null,
        isDeposit: true,
        allocations: [],
      },
      admin,
    );
    const { voidCollection } = await import("@/lib/services/collections");
    await voidCollection(collection.id, "Test void for attachment refusal", admin);
    await expect(addCollectionAttachments(collection.id, [pdfFile], admin)).rejects.toThrow(/void collection/i);
  });
});
