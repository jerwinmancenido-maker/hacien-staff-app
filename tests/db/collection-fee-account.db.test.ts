// Collection fee / cash-affecting deduction needs a cash account
// (Bugbot: "Unassigned fee overstates cash position"). Runs on MySQL 8
// (TEST_DATABASE_URL); skipped locally. Proves, against the real
// services: while cash is on, a cash-affecting deduction (the legacy
// feeAmount or a cash-affecting OTHER row) with NO cash account picked
// is refused and records nothing — the linked expense would land
// account-less, invisible to the cash position, while the full amount
// received still counts as unassigned inflow, so the position would
// read high by exactly the deduction. With an account picked the pair
// nets on that account and the unassigned net does not move.
// Settlement-only rows move no cash and stay allowed with no account,
// and a deduction-free collection with no account behaves exactly as
// before (its full amount lands in the unassigned net).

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
import { fromScaled, toScaled } from "@/lib/quotes/calc";
import { getSettingsSnapshot } from "@/lib/settings";
import { approveQuote, convertQuoteToSalesOrder, createQuote, type DocActor } from "@/lib/services/quotes";
import { recordBilling } from "@/lib/services/billings";
import { recordCollection } from "@/lib/services/collections";
import { cashAccountBalance, cashPositionSummary, createCashAccount } from "@/lib/services/cash-accounts";
import { customerDeliveryAddressId, freshYear, makeCustomer, makeUser, quoteInput, tag } from "./fixtures";

const REFUSAL =
  "Pick the cash account the fee or deduction came out of — it can't sit on an unassigned collection.";

async function ensureWideBooklet(adminId: string) {
  const wide = { seriesFrom: 1, seriesTo: 9_999_999, label: "Test booklet collection fee account" };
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

function unassignedDelta(before: string, after: string): string {
  return fromScaled(toScaled(after, 2) - toScaled(before, 2), 2);
}

describe.skipIf(!env.hasDb)("collection fee needs a cash account (MySQL)", () => {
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
    process.env.UPLOAD_DIR = mkdtempSync(path.join(tmpdir(), "hacien-collfeeacct-uploads-"));
    admin = await makeUser("costs");
    await ensureWideBooklet(admin.id);
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  async function makeAccount() {
    return createCashAccount(
      {
        name: `Fee account-${tag()}`,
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
      reference: "FEEACCT-REF-1",
      checkBank: null,
      checkDate: null,
      receiptNo: null,
      amountReceived: "1000.00",
      notes: null,
      allocations: [],
      ...extra,
    } as Parameters<typeof recordCollection>[0];
  }

  it("a fee with no cash account is refused and records nothing", async () => {
    const year = await freshYear();
    const { customer, billing } = await makeOpenBilling(year);

    await expect(
      recordCollection(
        collectionInput(customer.id, {
          feeAmount: "25.00",
          allocations: [{ billingId: billing.id, cashApplied: "1000.00", withholdingApplied: "0.00" }],
        }),
        admin,
      ),
    ).rejects.toThrow(REFUSAL);

    expect(await db.collection.count({ where: { customerId: customer.id } })).toBe(0);
    expect(await db.expense.count({ where: { salesOrderId: billing.salesOrderId } })).toBe(0);
    expect(
      await db.collectionDeduction.count({ where: { collection: { customerId: customer.id } } }),
    ).toBe(0);
  });

  it("a cash-affecting OTHER deduction with no cash account is refused and records nothing", async () => {
    const year = await freshYear();
    const { customer, billing } = await makeOpenBilling(year);

    await expect(
      recordCollection(
        collectionInput(customer.id, {
          allocations: [{ billingId: billing.id, cashApplied: "1000.00", withholdingApplied: "0.00" }],
          deductions: [{ kind: "OTHER", label: "Transfer charge", amount: "10.00", cashAffecting: true }],
        }),
        admin,
      ),
    ).rejects.toThrow(REFUSAL);

    expect(await db.collection.count({ where: { customerId: customer.id } })).toBe(0);
    expect(await db.expense.count({ where: { salesOrderId: billing.salesOrderId } })).toBe(0);
  });

  it("a fee with an account posts: the account lands net of the fee and the unassigned net does not move", async () => {
    const year = await freshYear();
    const { customer, billing } = await makeOpenBilling(year);
    const account = await makeAccount();

    const before = await cashPositionSummary();
    const col = await recordCollection(
      collectionInput(customer.id, {
        feeAmount: "25.00",
        cashAccountId: account.id,
        allocations: [{ billingId: billing.id, cashApplied: "1000.00", withholdingApplied: "0.00" }],
      }),
      admin,
    );
    const after = await cashPositionSummary();

    const stored = await db.collection.findUniqueOrThrow({ where: { id: col.id } });
    expect(money(stored.feeAmount)).toBe("25.00");
    expect(stored.cashAccountId).toBe(account.id);
    const expense = await db.expense.findUniqueOrThrow({ where: { id: stored.feeExpenseId! } });
    expect(expense.cashAccountId).toBe(account.id);
    // Received 1,000 − fee 25 lands on the account; nothing enters the
    // unassigned side, so the unassigned net is exactly unchanged.
    expect(await cashAccountBalance(account.id)).toBe("975.00");
    expect(unassignedDelta(before.unassignedNet, after.unassignedNet)).toBe("0.00");
  });

  it("a settlement-only deduction with no cash account still records, and posts no expense", async () => {
    const year = await freshYear();
    const { customer, billing } = await makeOpenBilling(year);

    const col = await recordCollection(
      collectionInput(customer.id, {
        amountReceived: "900.00",
        allocations: [{ billingId: billing.id, cashApplied: "900.00", withholdingApplied: "0.00" }],
        deductions: [{ kind: "OTHER", label: "Short payment", amount: "100.00", cashAffecting: false }],
      }),
      admin,
    );

    const stored = await db.collection.findUniqueOrThrow({ where: { id: col.id } });
    expect(stored.cashAccountId).toBeNull();
    const rows = await db.collectionDeduction.findMany({ where: { collectionId: col.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.cashAffecting).toBe(false);
    expect(rows[0]!.expenseId).toBeNull();
    expect(await db.expense.count({ where: { salesOrderId: billing.salesOrderId } })).toBe(0);
  });

  it("a deduction-free collection with no cash account behaves exactly as before", async () => {
    const year = await freshYear();
    const { customer, billing } = await makeOpenBilling(year);

    const before = await cashPositionSummary();
    const col = await recordCollection(
      collectionInput(customer.id, {
        amountReceived: "300.00",
        allocations: [{ billingId: billing.id, cashApplied: "300.00", withholdingApplied: "0.00" }],
      }),
      admin,
    );
    const after = await cashPositionSummary();

    const stored = await db.collection.findUniqueOrThrow({ where: { id: col.id } });
    expect(stored.cashAccountId).toBeNull();
    expect(money(stored.feeAmount)).toBe("0.00");
    expect(stored.feeExpenseId).toBeNull();
    // The full amount still lands in the unassigned net, as before.
    expect(unassignedDelta(before.unassignedNet, after.unassignedNet)).toBe("300.00");
  });
});
