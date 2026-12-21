// Centavos regression guard — Record Collection must be centavo-exact
// end to end. Pins the proven behaviour at main 96241489: the typed
// amount string is stored verbatim into Collection.amountReceived
// Decimal(15,2), cash is applied verbatim, and the unapplied residue
// is computed in BigInt centavos (src/lib/billing/status.ts), so a
// collection of 90364.80 against a balance of 90364.80 leaves exactly
// 0.00 — never a whole-peso-rounded 0.20 residue.
// Runs on MySQL 8 (TEST_DATABASE_URL); skipped locally.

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
import { customerCreditBalance, recordCollection } from "@/lib/services/collections";
import { customerDeliveryAddressId, freshYear, makeCustomer, makeUser, quoteInput } from "./fixtures";

async function ensureWideBooklet(adminId: string) {
  const wide = { seriesFrom: 1, seriesTo: 9_999_999, label: "Test booklet centavos" };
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

describe.skipIf(!env.hasDb)("record collection — centavo-exact (MySQL)", () => {
  let admin: DocActor;
  let invoiceSeq = 0;
  let receiptSeq = 0;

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
    process.env.UPLOAD_DIR = mkdtempSync(path.join(tmpdir(), "hacien-centavos-uploads-"));
    admin = await makeUser("costs");
    await ensureWideBooklet(admin.id);
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  async function makeOpenBilling(amount: string) {
    const year = await freshYear();
    const customer = await makeCustomer();
    const q = await createQuote(
      quoteInput(customer.id, year, {
        items: [
          {
            id: null,
            description: "Widget Centavos",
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
    const so = await convertQuoteToSalesOrder(q.id, { buyerPoNo: "PO-CENT", deliveryAddressId }, admin);
    for (let attempt = 0; attempt < 5; attempt++) {
      const invoiceNo = await nextInvoice();
      try {
        const billing = await recordBilling(
          {
            salesOrderId: so.id,
            amount,
            invoiceNo,
            invoiceDate: new Date(),
            dueDate: new Date(),
            notes: null,
          },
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

  async function collect(customerId: string, billingId: string, received: string, cashApplied: string) {
    receiptSeq += 1;
    return recordCollection(
      {
        customerId,
        date: new Date(),
        method: "CASH",
        reference: null,
        checkBank: null,
        checkDate: null,
        receiptNo: `OR-CENT-${receiptSeq}`,
        amountReceived: received,
        notes: null,
        isDeposit: false,
        allocations: [{ billingId, cashApplied, withholdingApplied: "0.00" }],
      },
      admin,
    );
  }

  async function storedCollection(id: string) {
    const c = await db.collection.findUniqueOrThrow({ where: { id }, include: { allocations: true } });
    return c;
  }

  it("90364.80 against a 90364.80 balance stores, applies and settles exactly — residue 0.00", async () => {
    const { customer, billing } = await makeOpenBilling("90364.80");
    const collection = await collect(customer.id, billing.id, "90364.80", "90364.80");
    const stored = await storedCollection(collection.id);
    expect(stored.amountReceived.toFixed(2)).toBe("90364.80");
    expect(stored.allocations).toHaveLength(1);
    expect(stored.allocations[0]!.cashApplied.toFixed(2)).toBe("90364.80");
    expect(
      unappliedCash(
        stored.amountReceived.toFixed(2),
        stored.allocations.map((a) => a.cashApplied.toFixed(2)),
      ),
    ).toBe("0.00");
    expect(await customerCreditBalance(customer.id)).toBe("0.00");
    const after = await db.billing.findUniqueOrThrow({ where: { id: billing.id } });
    expect(after.status).toBe("PAID");
    expect(
      billingBalance(after.amount.toFixed(2), { cashApplied: "90364.80", withholdingApplied: "0.00" }),
    ).toBe("0.00");
  });

  it("0.01 records and applies exactly", async () => {
    const { customer, billing } = await makeOpenBilling("0.01");
    const collection = await collect(customer.id, billing.id, "0.01", "0.01");
    const stored = await storedCollection(collection.id);
    expect(stored.amountReceived.toFixed(2)).toBe("0.01");
    expect(stored.allocations[0]!.cashApplied.toFixed(2)).toBe("0.01");
    expect(await customerCreditBalance(customer.id)).toBe("0.00");
    const after = await db.billing.findUniqueOrThrow({ where: { id: billing.id } });
    expect(after.status).toBe("PAID");
  });

  it("0.99 records and applies exactly", async () => {
    const { customer, billing } = await makeOpenBilling("0.99");
    const collection = await collect(customer.id, billing.id, "0.99", "0.99");
    const stored = await storedCollection(collection.id);
    expect(stored.amountReceived.toFixed(2)).toBe("0.99");
    expect(stored.allocations[0]!.cashApplied.toFixed(2)).toBe("0.99");
    expect(await customerCreditBalance(customer.id)).toBe("0.00");
    const after = await db.billing.findUniqueOrThrow({ where: { id: billing.id } });
    expect(after.status).toBe("PAID");
  });

  it("a partial application with centavos leaves the exact centavo residue (100.99 of 200.01 -> 99.02)", async () => {
    const { customer, billing } = await makeOpenBilling("200.01");
    const collection = await collect(customer.id, billing.id, "100.99", "100.99");
    const stored = await storedCollection(collection.id);
    expect(stored.amountReceived.toFixed(2)).toBe("100.99");
    expect(stored.allocations[0]!.cashApplied.toFixed(2)).toBe("100.99");
    expect(await customerCreditBalance(customer.id)).toBe("0.00");
    const after = await db.billing.findUniqueOrThrow({ where: { id: billing.id } });
    expect(after.status).toBe("PARTIALLY_PAID");
    expect(
      billingBalance(after.amount.toFixed(2), {
        cashApplied: stored.allocations[0]!.cashApplied.toFixed(2),
        withholdingApplied: "0.00",
      }),
    ).toBe("99.02");
  });

  it("an overpayment with centavos creates the exact centavo credit (150.25 on 100.00 -> 50.25)", async () => {
    const { customer, billing } = await makeOpenBilling("100.00");
    const collection = await collect(customer.id, billing.id, "150.25", "100.00");
    const stored = await storedCollection(collection.id);
    expect(stored.amountReceived.toFixed(2)).toBe("150.25");
    expect(stored.allocations[0]!.cashApplied.toFixed(2)).toBe("100.00");
    expect(
      unappliedCash(
        stored.amountReceived.toFixed(2),
        stored.allocations.map((a) => a.cashApplied.toFixed(2)),
      ),
    ).toBe("50.25");
    expect(await customerCreditBalance(customer.id)).toBe("50.25");
    const after = await db.billing.findUniqueOrThrow({ where: { id: billing.id } });
    expect(after.status).toBe("PAID");
  });
});
