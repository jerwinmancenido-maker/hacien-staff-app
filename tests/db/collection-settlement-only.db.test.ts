// Settlement-only collection deductions (Bugbot Medium, collections.ts —
// the settlement-only OTHER row never settled). Runs on MySQL 8
// (TEST_DATABASE_URL); skipped locally. Proves, against the real
// services: a billing of ₱10,000 paid ₱9,000 cash + ₱1,000 settlement-only
// reaches PAID with the account up exactly ₱9,000 and no expense; the
// stored row carries its billing; voiding the collection reopens the
// billing in full; a partial settlement leaves the billing PARTIALLY_PAID
// with the true remaining balance (a follow-up collection can apply no
// more than the remainder); a settlement-only total spanning two billings
// splits oldest-first; and collected-cash figures (account + SO rollup)
// never count the settled-without-cash amount.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  process.env.CASH_ENABLED = "true";
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { db } from "@/lib/db";
import { money } from "@/lib/documents/common";
import { getSettingsSnapshot } from "@/lib/settings";
import { approveQuote, convertQuoteToSalesOrder, createQuote, type DocActor } from "@/lib/services/quotes";
import { recordBilling, soBillingSummary } from "@/lib/services/billings";
import { recordCollection, voidCollection } from "@/lib/services/collections";
import { cashAccountBalance, createCashAccount } from "@/lib/services/cash-accounts";
import { customerDeliveryAddressId, freshYear, makeCustomer, makeUser, quoteInput, tag } from "./fixtures";

async function ensureWideBooklet(adminId: string) {
  const wide = { seriesFrom: 1, seriesTo: 9_999_999, label: "Test booklet settlement-only" };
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

describe.skipIf(!env.hasDb)("settlement-only deductions settle (MySQL)", () => {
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
    process.env.UPLOAD_DIR = mkdtempSync(path.join(tmpdir(), "hacien-settleonly-uploads-"));
    admin = await makeUser("costs");
    await ensureWideBooklet(admin.id);
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  async function makeAccount() {
    return createCashAccount(
      {
        name: `Settlement account-${tag()}`,
        type: "BANK",
        bankName: "Test Bank",
        accountHintLast4: "1234",
        openingBalance: "0.00",
        openingDate: new Date(Date.UTC(2026, 0, 1)),
        active: true,
      },
      admin,
    );
  }

  async function makeBillingFor(
    customerId: string,
    year: number,
    amount: string,
    dueDate: Date,
  ) {
    const q = await createQuote(
      quoteInput(customerId, year, {
        items: [
          {
            id: null,
            description: "Widget A",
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
    const deliveryAddressId = await customerDeliveryAddressId(customerId);
    const so = await convertQuoteToSalesOrder(q.id, { buyerPoNo: "PO-1", deliveryAddressId }, admin);
    for (let attempt = 0; attempt < 5; attempt++) {
      const invoiceNo = await nextInvoice();
      try {
        const billing = await recordBilling(
          {
            salesOrderId: so.id,
            amount,
            invoiceNo,
            invoiceDate: new Date(),
            dueDate,
            notes: null,
          },
          admin,
        );
        return { so, billing };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/already used|spoiled/i.test(msg) && attempt < 4) continue;
        throw err;
      }
    }
    throw new Error("Failed to record billing: unable to allocate unused SI number after retries");
  }

  async function makeOpenBilling(year: number, amount: string) {
    const customer = await makeCustomer();
    const { so, billing } = await makeBillingFor(customer.id, year, amount, new Date());
    return { customer, so, billing };
  }

  function collectionInput(
    customerId: string,
    extra: Record<string, unknown> = {},
  ): Parameters<typeof recordCollection>[0] {
    return {
      customerId,
      date: new Date(),
      method: "GCASH",
      reference: "SET-REF-1",
      checkBank: null,
      checkDate: null,
      receiptNo: null,
      amountReceived: "9000.00",
      notes: null,
      allocations: [],
      ...extra,
    } as Parameters<typeof recordCollection>[0];
  }

  it("₱10,000 billing + ₱9,000 cash + ₱1,000 settlement-only → PAID, account +₱9,000, no expense", async () => {
    const year = await freshYear();
    const { customer, so, billing } = await makeOpenBilling(year, "10000.00");
    const account = await makeAccount();

    const col = await recordCollection(
      collectionInput(customer.id, {
        cashAccountId: account.id,
        allocations: [{ billingId: billing.id, cashApplied: "9000.00", withholdingApplied: "0.00" }],
        deductions: [
          { kind: "OTHER", label: "Short payment — price adjustment", amount: "1000.00", cashAffecting: false },
        ],
      }),
      admin,
    );

    const after = await db.billing.findUniqueOrThrow({ where: { id: billing.id } });
    expect(after.status).toBe("PAID");

    // The stored settlement-only row names the billing it settled and
    // posted no expense.
    const rows = await db.collectionDeduction.findMany({ where: { collectionId: col.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.kind).toBe("OTHER");
    expect(rows[0]!.cashAffecting).toBe(false);
    expect(money(rows[0]!.amount)).toBe("1000.00");
    expect(rows[0]!.billingId).toBe(billing.id);
    expect(rows[0]!.expenseId).toBeNull();
    expect(await db.expense.count({ where: { salesOrderId: so.id } })).toBe(0);

    // The account landed exactly the cash received — the settled ₱1,000
    // is not cash and never touches the account.
    expect(await cashAccountBalance(account.id)).toBe("9000.00");

    // Collected-cash figures exclude the settled-without-cash amount:
    // the SO rollup counts ₱9,000 collected, not ₱10,000.
    const summary = await soBillingSummary(so.id);
    expect(summary?.cashCollected).toBe("9000.00");
    expect(summary?.collected).toBe("9000.00");
  });

  it("voiding the collection reopens the billing in full and restores the account", async () => {
    const year = await freshYear();
    const { customer, billing } = await makeOpenBilling(year, "10000.00");
    const account = await makeAccount();

    const col = await recordCollection(
      collectionInput(customer.id, {
        cashAccountId: account.id,
        allocations: [{ billingId: billing.id, cashApplied: "9000.00", withholdingApplied: "0.00" }],
        deductions: [
          { kind: "OTHER", label: "Short payment — price adjustment", amount: "1000.00", cashAffecting: false },
        ],
      }),
      admin,
    );
    expect((await db.billing.findUniqueOrThrow({ where: { id: billing.id } })).status).toBe("PAID");
    expect(await cashAccountBalance(account.id)).toBe("9000.00");

    await voidCollection(col.id, "Recorded against the wrong payment.", admin);

    expect((await db.billing.findUniqueOrThrow({ where: { id: billing.id } })).status).toBe("OPEN");
    expect(await cashAccountBalance(account.id)).toBe("0.00");

    // The full ₱10,000 is collectable again — the settled share unwound
    // with the void, so a plain cash collection settles the billing.
    await recordCollection(
      collectionInput(customer.id, {
        cashAccountId: account.id,
        amountReceived: "10000.00",
        allocations: [{ billingId: billing.id, cashApplied: "10000.00", withholdingApplied: "0.00" }],
      }),
      admin,
    );
    expect((await db.billing.findUniqueOrThrow({ where: { id: billing.id } })).status).toBe("PAID");
    expect(await cashAccountBalance(account.id)).toBe("10000.00");
  });

  it("partial settlement: ₱5,000 cash + ₱3,000 settlement-only → PARTIALLY_PAID, ₱2,000 truly remaining", async () => {
    const year = await freshYear();
    const { customer, billing } = await makeOpenBilling(year, "10000.00");
    const account = await makeAccount();

    await recordCollection(
      collectionInput(customer.id, {
        cashAccountId: account.id,
        amountReceived: "5000.00",
        allocations: [{ billingId: billing.id, cashApplied: "5000.00", withholdingApplied: "0.00" }],
        deductions: [
          { kind: "OTHER", label: "Short payment — damaged box", amount: "3000.00", cashAffecting: false },
        ],
      }),
      admin,
    );
    expect((await db.billing.findUniqueOrThrow({ where: { id: billing.id } })).status).toBe("PARTIALLY_PAID");
    expect(await cashAccountBalance(account.id)).toBe("5000.00");

    // ₱2,000.01 more cash exceeds the true remaining balance (₱2,000) —
    // the settled ₱3,000 must count in the remaining-balance gate.
    await expect(
      recordCollection(
        collectionInput(customer.id, {
          cashAccountId: account.id,
          amountReceived: "2000.01",
          allocations: [{ billingId: billing.id, cashApplied: "2000.01", withholdingApplied: "0.00" }],
        }),
        admin,
      ),
    ).rejects.toThrow(/remaining balance/);

    // Exactly the remainder settles it.
    await recordCollection(
      collectionInput(customer.id, {
        cashAccountId: account.id,
        amountReceived: "2000.00",
        allocations: [{ billingId: billing.id, cashApplied: "2000.00", withholdingApplied: "0.00" }],
      }),
      admin,
    );
    expect((await db.billing.findUniqueOrThrow({ where: { id: billing.id } })).status).toBe("PAID");
    expect(await cashAccountBalance(account.id)).toBe("7000.00");
  });

  it("a settlement-only total spanning two billings splits oldest-first by due date", async () => {
    const year = await freshYear();
    const customer = await makeCustomer();
    const older = await makeBillingFor(customer.id, year, "6000.00", new Date(Date.UTC(2026, 0, 10)));
    const newer = await makeBillingFor(customer.id, year, "6000.00", new Date(Date.UTC(2026, 1, 10)));
    const account = await makeAccount();

    // Allocations are listed newest-first on purpose: the split follows
    // due-date order, not input order. Cash ₱9,000 (₱5,000 + ₱4,000)
    // leaves room ₱1,000 on the older billing and ₱2,000 on the newer;
    // the ₱1,500 settlement fills the older billing first.
    const col = await recordCollection(
      collectionInput(customer.id, {
        cashAccountId: account.id,
        allocations: [
          { billingId: newer.billing.id, cashApplied: "4000.00", withholdingApplied: "0.00" },
          { billingId: older.billing.id, cashApplied: "5000.00", withholdingApplied: "0.00" },
        ],
        deductions: [
          { kind: "OTHER", label: "Short payment — goodwill", amount: "1500.00", cashAffecting: false },
        ],
      }),
      admin,
    );

    expect((await db.billing.findUniqueOrThrow({ where: { id: older.billing.id } })).status).toBe("PAID");
    expect((await db.billing.findUniqueOrThrow({ where: { id: newer.billing.id } })).status).toBe("PARTIALLY_PAID");

    const rows = await db.collectionDeduction.findMany({
      where: { collectionId: col.id },
      orderBy: { amount: "desc" },
    });
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => [r.billingId, money(r.amount)]).sort()).toEqual(
      [
        [newer.billing.id, "500.00"],
        [older.billing.id, "1000.00"],
      ].sort(),
    );
    expect(rows.every((r) => r.expenseId === null && r.cashAffecting === false)).toBe(true);
    expect(await cashAccountBalance(account.id)).toBe("9000.00");
  });
});
