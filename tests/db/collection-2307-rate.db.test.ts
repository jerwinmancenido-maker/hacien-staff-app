// Finding 1664 (Step 5 task 3.3), service layer: recordCollection is the
// only writer of collection 2307 lines, and direct service callers bypass
// the form schema — so the service itself must fail closed when a 2307
// line carries an amount but no rate, including the resolved fallback
// line (SO with no withholding codes resolves to rate 0.0000 today).
// Runs on MySQL 8 (TEST_DATABASE_URL); skipped without it.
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
import { customerDeliveryAddressId, freshYear, makeCustomer, makeUser, quoteInput } from "./fixtures";

async function ensureWideBooklet(adminId: string) {
  const wide = { seriesFrom: 1, seriesTo: 9_999_999, label: "Test booklet 2307 rate" };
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
      // Unique version race with another suite — retry.
    }
  }
}

describe.skipIf(!env.hasDb)("collection 2307 rate fail-closed (MySQL)", () => {
  let admin: DocActor;
  let invoiceSeq = 0;

  async function nextInvoice(): Promise<number> {
    if (invoiceSeq === 0) {
      const [maxBilling, maxSpoiled, maxClaim] = await Promise.all([
        db.billing.aggregate({ _max: { invoiceNo: true } }),
        db.spoiledBookletNumber.aggregate({ _max: { number: true }, where: { type: "SI" } }),
        db.bookletSerialClaim.aggregate({ _max: { number: true }, where: { type: "SI" } }),
      ]);
      const maxUsed = Math.max(
        880_000,
        Number(maxBilling._max.invoiceNo ?? 0),
        Number(maxSpoiled._max.number ?? 0),
        Number(maxClaim._max.number ?? 0),
      );
      invoiceSeq = maxUsed + Math.floor(Math.random() * 500) + 1;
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
    throw new Error("Could not allocate unused SI number after 500 attempts");
  }

  beforeAll(async () => {
    process.env.UPLOAD_DIR = mkdtempSync(path.join(tmpdir(), "hacien-2307rate-uploads-"));
    admin = await makeUser("costs");
    await ensureWideBooklet(admin.id);
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  // A billing whose SO carries no withholding codes — the fallback rate
  // for a bare withholding allocation resolves to 0.0000 today.
  async function makeOpenBilling(year: number) {
    const customer = await makeCustomer();
    const q = await createQuote(
      quoteInput(customer.id, year, {
        items: [
          {
            id: null,
            description: "Widget A",
            kind: "GOODS",
            qty: "1",
            unit: "pc",
            supplierId: null,
            supplierUnitCost: "0",
            unitPrice: "1000",
          },
        ],
      }),
      admin,
    );
    await approveQuote(q.id, admin);
    const deliveryAddressId = await customerDeliveryAddressId(customer.id);
    const so = await convertQuoteToSalesOrder(q.id, { buyerPoNo: "PO-1", deliveryAddressId }, admin);
    for (let attempt = 0; attempt < 5; attempt++) {
      const invoiceNo = await nextInvoice();
      try {
        const billing = await recordBilling(
          {
            salesOrderId: so.id,
            amount: "1000.00",
            invoiceNo,
            invoiceDate: new Date(),
            dueDate: new Date(),
            notes: null,
          },
          admin,
        );
        return { customer, billing };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/already used|spoiled/i.test(msg) && attempt < 4) continue;
        throw err;
      }
    }
    throw new Error("Failed to record billing after retries");
  }

  function collectionInput(
    customerId: string,
    allocation: Record<string, unknown>,
  ): Parameters<typeof recordCollection>[0] {
    return {
      customerId,
      date: new Date(),
      method: "GCASH",
      reference: "RATE-REF-1",
      checkBank: null,
      checkDate: null,
      receiptNo: null,
      amountReceived: "1000.00",
      notes: null,
      allocations: [allocation],
    } as Parameters<typeof recordCollection>[0];
  }

  it("refuses a posted 2307 line whose rate is 0 and writes nothing", async () => {
    const year = await freshYear();
    const { customer, billing } = await makeOpenBilling(year);
    const before = await db.collection.count({ where: { customerId: customer.id } });
    await expect(
      recordCollection(
        collectionInput(customer.id, {
          billingId: billing.id,
          cashApplied: "900.00",
          withholdingApplied: "100.00",
          codes: [{ rate: "0.0000", atcCode: "WB080", amount: "100.00" }],
        }),
        admin,
      ),
    ).rejects.toThrow(/withholding rate/i);
    expect(await db.collection.count({ where: { customerId: customer.id } })).toBe(before);
    expect(await db.withholding2307.count({ where: { billingId: billing.id } })).toBe(0);
  });

  it("refuses withholding with an ATC but no codes and no rate when the SO has no codes (fallback was 0.0000)", async () => {
    const year = await freshYear();
    const { customer, billing } = await makeOpenBilling(year);
    await expect(
      recordCollection(
        collectionInput(customer.id, {
          billingId: billing.id,
          cashApplied: "900.00",
          withholdingApplied: "100.00",
          atcCode: "WB080",
        }),
        admin,
      ),
    ).rejects.toThrow(/withholding rate/i);
    expect(await db.withholding2307.count({ where: { billingId: billing.id } })).toBe(0);
  });

  it("posts withholding when a rate is present and stores that rate on the 2307 line", async () => {
    const year = await freshYear();
    const { customer, billing } = await makeOpenBilling(year);
    const col = await recordCollection(
      collectionInput(customer.id, {
        billingId: billing.id,
        cashApplied: "900.00",
        withholdingApplied: "100.00",
        withholdingRate: "0.0100",
        atcCode: "WB080",
      }),
      admin,
    );
    expect(col.id).toBeTruthy();
    const lines = await db.withholding2307Line.findMany({
      where: { withholding2307: { billingId: billing.id } },
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]?.atcCode).toBe("WB080");
    expect(Number(lines[0]?.rate)).toBe(0.01);
    expect(Number(lines[0]?.amount)).toBe(100);
  });

  it("posts a collection with no withholding at all (amount-0 lines unaffected)", async () => {
    const year = await freshYear();
    const { customer, billing } = await makeOpenBilling(year);
    const col = await recordCollection(
      collectionInput(customer.id, {
        billingId: billing.id,
        cashApplied: "1000.00",
        withholdingApplied: "0.00",
      }),
      admin,
    );
    expect(col.id).toBeTruthy();
    expect(await db.withholding2307.count({ where: { billingId: billing.id } })).toBe(0);
  });
});
