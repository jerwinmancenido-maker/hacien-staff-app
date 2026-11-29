// Void guard for collection-linked expenses (Bugbot High on PRs
// #354/#362). Runs on MySQL 8 (TEST_DATABASE_URL); skipped locally.
// Proves, against the real services: an expense a collection posted
// (its feeExpenseId link, or a CollectionDeduction row's expense) can
// NOT be voided directly through voidExpense — the refusal names the
// collection and the expense stays POSTED — while an unlinked expense
// still voids normally and voiding the collection itself still
// reverses the linked expense inline.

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
import { recordBilling } from "@/lib/services/billings";
import { recordCollection, voidCollection } from "@/lib/services/collections";
import { recordExpense, voidExpense } from "@/lib/services/expenses";
import { createCashAccount } from "@/lib/services/cash-accounts";
import { customerDeliveryAddressId, freshYear, makeCustomer, makeUser, quoteInput, tag } from "./fixtures";

async function ensureWideBooklet(adminId: string) {
  const wide = { seriesFrom: 1, seriesTo: 9_999_999, label: "Test booklet void guard" };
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

describe.skipIf(!env.hasDb)("voidExpense collection-link guard (MySQL)", () => {
  let admin: DocActor;
  let categoryId: string;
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
    process.env.UPLOAD_DIR = mkdtempSync(path.join(tmpdir(), "hacien-voidguard-uploads-"));
    admin = await makeUser("costs");
    await ensureWideBooklet(admin.id);
    const cat = await db.expenseCategory.findFirstOrThrow({ where: { active: true }, orderBy: { sortOrder: "asc" } });
    categoryId = cat.id;
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  async function makeAccount() {
    return createCashAccount(
      {
        name: `Void guard account-${tag()}`,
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
        return { customer, so, billing };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/already used|spoiled/i.test(msg) && attempt < 4) continue;
        throw err;
      }
    }
    throw new Error("Failed to record billing: unable to allocate unused SI number after retries");
  }

  function collectionInput(
    customerId: string,
    extra: Record<string, unknown> = {},
  ): Parameters<typeof recordCollection>[0] {
    return {
      customerId,
      date: new Date(),
      method: "GCASH",
      reference: "GUARD-REF-1",
      checkBank: null,
      checkDate: null,
      receiptNo: null,
      amountReceived: "300.00",
      notes: null,
      allocations: [],
      ...extra,
    } as Parameters<typeof recordCollection>[0];
  }

  it("(a) a fee-linked expense (Collection.feeExpenseId) refuses a direct void and stays POSTED", async () => {
    const year = await freshYear();
    const { customer, billing } = await makeOpenBilling(year);
    const account = await makeAccount();

    const col = await recordCollection(
      collectionInput(customer.id, {
        amountReceived: "300.00",
        feeAmount: "25.00",
        cashAccountId: account.id,
        allocations: [{ billingId: billing.id, cashApplied: "300.00", withholdingApplied: "0.00" }],
      }),
      admin,
    );
    const stored = await db.collection.findUniqueOrThrow({ where: { id: col.id } });
    expect(stored.feeExpenseId).toBeTruthy();
    const expenseId = stored.feeExpenseId!;

    await expect(voidExpense(expenseId, "Void the fee on its own.", admin)).rejects.toThrow(
      `This expense belongs to collection ${col.number} — void it from the collection so the fee reverses with it.`,
    );

    const expense = await db.expense.findUniqueOrThrow({ where: { id: expenseId } });
    expect(expense.status).toBe("POSTED");
    expect(expense.voidedAt).toBeNull();
    const collectionAfter = await db.collection.findUniqueOrThrow({ where: { id: col.id } });
    expect(collectionAfter.status).toBe("POSTED");
    expect(money(collectionAfter.feeAmount)).toBe("25.00");
  });

  it("(b) a deduction-linked expense (CollectionDeduction.expenseId only) refuses a direct void", async () => {
    const year = await freshYear();
    const { customer, billing } = await makeOpenBilling(year);
    const account = await makeAccount();

    const col = await recordCollection(
      collectionInput(customer.id, {
        amountReceived: "1000.00",
        cashAccountId: account.id,
        allocations: [{ billingId: billing.id, cashApplied: "1000.00", withholdingApplied: "0.00" }],
        deductions: [{ kind: "OTHER", label: "Transfer charge", amount: "20.00", cashAffecting: true }],
      }),
      admin,
    );
    // No FEE row: the legacy fee link stays empty, so this expense is
    // reachable ONLY through its deduction row.
    const stored = await db.collection.findUniqueOrThrow({ where: { id: col.id } });
    expect(stored.feeExpenseId).toBeNull();
    const row = await db.collectionDeduction.findFirstOrThrow({ where: { collectionId: col.id } });
    expect(row.expenseId).toBeTruthy();
    const expenseId = row.expenseId!;

    await expect(voidExpense(expenseId, "Void the deduction on its own.", admin)).rejects.toThrow(
      `This expense belongs to collection ${col.number} — void it from the collection so the fee reverses with it.`,
    );

    const expense = await db.expense.findUniqueOrThrow({ where: { id: expenseId } });
    expect(expense.status).toBe("POSTED");
    expect(expense.voidedAt).toBeNull();
  });

  it("(c) an unlinked expense still voids normally", async () => {
    // Funded account: recordExpense refuses to overdraw a ₱0 account.
    const account = await createCashAccount(
      {
        name: `Void guard funded-${tag()}`,
        type: "BANK",
        bankName: "Test Bank",
        accountHintLast4: "1234",
        openingBalance: "10000.00",
        openingDate: new Date(Date.UTC(2026, 0, 1)),
        active: true,
      },
      admin,
    );
    const exp = await recordExpense(
      {
        date: new Date(),
        supplierId: null,
        payeeText: `Standalone payee ${tag()}`,
        categoryId,
        amount: "350.00",
        withholdingApplied: "0",
        cashAccountId: account.id,
        receiptNo: null,
        notes: null,
      } as Parameters<typeof recordExpense>[0],
      admin,
    );
    const voided = await voidExpense(exp.id, "Wrong payee — reverse.", admin);
    expect(voided.status).toBe("VOID");
    const stored = await db.expense.findUniqueOrThrow({ where: { id: exp.id } });
    expect(stored.status).toBe("VOID");
    expect(stored.voidReason).toBe("Wrong payee — reverse.");
  });

  it("(d) voiding the collection still reverses its fee expense inline", async () => {
    const year = await freshYear();
    const { customer, billing } = await makeOpenBilling(year);
    const account = await makeAccount();

    const col = await recordCollection(
      collectionInput(customer.id, {
        amountReceived: "300.00",
        feeAmount: "25.00",
        cashAccountId: account.id,
        allocations: [{ billingId: billing.id, cashApplied: "300.00", withholdingApplied: "0.00" }],
      }),
      admin,
    );
    const stored = await db.collection.findUniqueOrThrow({ where: { id: col.id } });
    const expenseId = stored.feeExpenseId!;

    await voidCollection(col.id, "Recorded against the wrong payment.", admin);

    const expense = await db.expense.findUniqueOrThrow({ where: { id: expenseId } });
    expect(expense.status).toBe("VOID");
    expect(expense.voidReason).toContain(`Voided with collection ${col.number}`);
    const collectionAfter = await db.collection.findUniqueOrThrow({ where: { id: col.id } });
    expect(collectionAfter.status).toBe("VOID");
  });
});
