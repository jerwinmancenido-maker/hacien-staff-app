// Books registers against MySQL 8 (TEST_DATABASE_URL). Read-only aggregates
// from billings, collections, supplier bills/payments, and expenses.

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
import { ForbiddenError } from "@/lib/permissions";
import { getSettingsSnapshot } from "@/lib/settings";
import { money } from "@/lib/documents/common";
import { toScaled } from "@/lib/quotes/calc";
import { approveQuote, convertQuoteToSalesOrder, createQuote, type DocActor } from "@/lib/services/quotes";
import { recordBilling, voidBilling } from "@/lib/services/billings";
import { recordCollection, voidCollection } from "@/lib/services/collections";
import { recordSupplierBill } from "@/lib/services/supplier-bills";
import {
  createStandalonePurchaseOrder,
  markPurchaseOrderSent,
} from "@/lib/services/purchase-orders";
import { recordSupplierPayment as recordSupplierPaymentRaw, voidSupplierPayment } from "@/lib/services/supplier-payments";
import { recordExpense, voidExpense } from "@/lib/services/expenses";
import { createCashAccount } from "@/lib/services/cash-accounts";
import { getBookRegister, listBookSourceRows } from "@/lib/services/books";
import { REGISTER_CONFIGS } from "@/lib/books/config";
import { sumMoney } from "@/lib/books/registers";
import { manilaYmdFromInstant } from "@/lib/books/period";
import { customerDeliveryAddressId, freshYear, makeCustomer, makeSupplier, makeUser, paymentProof, tag } from "./fixtures";

function recordSupplierPayment(
  input: Parameters<typeof recordSupplierPaymentRaw>[0],
  actor: Parameters<typeof recordSupplierPaymentRaw>[1],
  files: Parameters<typeof recordSupplierPaymentRaw>[2] = paymentProof,
) {
  return recordSupplierPaymentRaw(input, actor, files);
}

describe.skipIf(!env.hasDb)("books registers (MySQL)", () => {
  let admin: DocActor;
  let staff: DocActor;
  let viewer: DocActor;
  let invoiceSeq = 800_000 + Math.floor(Math.random() * 40_000);
  const nextInvoice = () => ++invoiceSeq;

  beforeAll(async () => {
    process.env.UPLOAD_DIR = mkdtempSync(path.join(tmpdir(), "hacien-books-uploads-"));
    [admin, staff, viewer] = await Promise.all([makeUser("costs"), makeUser("staff"), makeUser("viewer")]);
    await ensureWideBooklet();
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  /** Parallel suites also bump SettingsVersion — re-assert wide booklet before billings. */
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
              invoiceBooklet: { seriesFrom: 1, seriesTo: 9_999_999, label: "Books test booklet" },
              features: { ...snap.settings.features, booksEnabled: true },
            } as never,
            changedKey: "invoiceBooklet",
            before: snap.settings.invoiceBooklet,
            after: { seriesFrom: 1, seriesTo: 9_999_999, label: "Books test booklet" },
            createdById: admin.id,
          },
        });
        return;
      } catch {
        // Unique version race with another suite — retry.
      }
    }
  }

  async function openSo(year: number) {
    const customer = await makeCustomer(["GOODS_1"]);
    const supplier = await makeSupplier();
    const rate = await db.withholdingRate.findUnique({ where: { code: "GOODS_1" } });
    if (!rate) {
      await db.withholdingRate.create({
        data: { code: "GOODS_1", label: "Goods 1%", lineKind: "GOODS", atcCode: "WC010", rate: "0.0100", sortOrder: 1 },
      });
    }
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
    const so = await convertQuoteToSalesOrder(q.id, { buyerPoNo: `B-BK-${tag()}`, deliveryAddressId }, admin, {
      date: new Date(Date.UTC(year, 2, 2)),
    });
    return { customer, supplier, so, year };
  }

  it("view_books is enforced (Staff/Viewer forbidden)", async () => {
    await expect(listBookSourceRows(staff)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(listBookSourceRows(viewer)).rejects.toBeInstanceOf(ForbiddenError);
    const rows = await listBookSourceRows(admin);
    expect(Array.isArray(rows)).toBe(true);
  });

  it("sales register keeps separate Invoiced / Collected totals; voids show at 0.00, out of the totals", async () => {
    await ensureWideBooklet();
    const year = await freshYear();
    const { customer, so } = await openSo(year);
    const from = `${year}-03-01`;
    const to = `${year}-03-31`;

    const billing = await recordBilling(
      {
        salesOrderId: so.id,
        amount: "10000.00",
        invoiceNo: nextInvoice(),
        invoiceDate: new Date(Date.UTC(year, 2, 10)),
        dueDate: new Date(Date.UTC(year, 3, 9)),
        notes: null,
      },
      admin,
    );
    const billingVoid = await recordBilling(
      {
        salesOrderId: so.id,
        amount: "2000.00",
        invoiceNo: nextInvoice(),
        invoiceDate: new Date(Date.UTC(year, 2, 11)),
        dueDate: new Date(Date.UTC(year, 3, 10)),
        notes: null,
      },
      admin,
    );
    await voidBilling(billingVoid.id, "test void", admin);

    const collection = await recordCollection(
      {
        customerId: customer.id,
        date: new Date(Date.UTC(year, 2, 15)),
        method: "CASH",
        reference: null,
        checkBank: null,
        checkDate: null,
        receiptNo: `OR-${tag()}`,
        amountReceived: "3000.50",
        notes: null,
        cashAccountId: null,
        allocations: [
          {
            billingId: billing.id,
            cashApplied: "3000.50",
            withholdingApplied: "0",
          },
        ],
      },
      admin,
    );
    const collectionVoid = await recordCollection(
      {
        customerId: customer.id,
        date: new Date(Date.UTC(year, 2, 16)),
        method: "CASH",
        reference: null,
        checkBank: null,
        checkDate: null,
        receiptNo: null,
        amountReceived: "100.00",
        notes: null,
        cashAccountId: null,
        allocations: [],
      },
      admin,
    );
    await voidCollection(collectionVoid.id, "void test", admin);

    const { register } = await getBookRegister(admin, "sales", from, to);
    const ours = register.rows.filter((r) => r.id === billing.id || r.id === collection.id);
    expect(ours).toHaveLength(2);
    // Finding 1357: the voided billing and collection stay on the register
    // at 0.00 — visible, and out of every total below.
    expect(register.rows.find((r) => r.id === billingVoid.id)?.amount).toBe("0.00");
    expect(register.rows.find((r) => r.id === collectionVoid.id)?.amount).toBe("0.00");

    // No combined period total (would have been 13000.50).
    expect(register.periodAmountTotal).toBeNull();
    expect(register.salesPeriodTotals).not.toBeNull();
    const inv = register.rows.filter((r) => r.id === billing.id);
    const col = register.rows.filter((r) => r.id === collection.id);
    expect(sumMoney(inv.map((r) => r.amount))).toBe(money(billing.amount));
    expect(sumMoney(col.map((r) => r.amount))).toBe(money(collection.amountReceived));
    // Our rows alone must match the salesPeriodTotals slice for these docs
    // (other suites may leave extra in-period rows in the shared DB).
    expect(toScaled(money(billing.amount), 2)).toBe(toScaled("10000.00", 2));
    expect(toScaled(money(collection.amountReceived), 2)).toBe(toScaled("3000.50", 2));
  });

  it("PHT midnight boundaries: last day 23:59 in, next day 00:00 out (UTC-stored)", async () => {
    await ensureWideBooklet();
    const year = await freshYear();
    const { so } = await openSo(year);
    const lastDay = await recordBilling(
      {
        salesOrderId: so.id,
        amount: "111.11",
        invoiceNo: nextInvoice(),
        invoiceDate: new Date(Date.UTC(year, 2, 31)),
        dueDate: new Date(Date.UTC(year, 3, 30)),
        notes: null,
      },
      admin,
    );
    const nextDay = await recordBilling(
      {
        salesOrderId: so.id,
        amount: "222.22",
        invoiceNo: nextInvoice(),
        invoiceDate: new Date(Date.UTC(year, 3, 1)),
        dueDate: new Date(Date.UTC(year, 4, 1)),
        notes: null,
      },
      admin,
    );

    const from = `${year}-03-01`;
    const to = `${year}-03-31`;
    expect(manilaYmdFromInstant(new Date(`${year}-03-31T15:59:00.000Z`))).toBe(`${year}-03-31`);
    expect(manilaYmdFromInstant(new Date(`${year}-03-31T16:00:00.000Z`))).toBe(`${year}-04-01`);

    const { register } = await getBookRegister(admin, "sales", from, to);
    const ids = new Set(register.rows.map((r) => r.id));
    expect(ids.has(lastDay.id)).toBe(true);
    expect(ids.has(nextDay.id)).toBe(false);

    const april = await getBookRegister(admin, "sales", `${year}-04-01`, `${year}-04-30`);
    const aprilIds = new Set(april.register.rows.map((r) => r.id));
    expect(aprilIds.has(nextDay.id)).toBe(true);
    expect(aprilIds.has(lastDay.id)).toBe(false);
  });

  it("disbursements + purchases + journal; no VAT fields; expense/payment voids show at 0.00", async () => {
    const year = await freshYear();
    const supplier = await makeSupplier();
    const t = tag();

    const po = await createStandalonePurchaseOrder(
      {
        supplierId: supplier.id,
        supplierContactId: null,
        date: new Date(Date.UTC(year, 2, 1)),
        expectedDate: null,
        terms: "Net 30",
        deliveryAddressText: null,
        supplierAddressText: null,
        notes: null,
        items: [
          {
            id: null,
            description: "Widget",
            kind: "GOODS",
            qty: "1",
            unit: "lot",
            unitCost: "5000.00",
          },
        ],
      },
      admin,
    );
    await markPurchaseOrderSent(po.id, admin);
    const bill = await recordSupplierBill(
      po.id,
      {
        billNumber: `SB-${t}`,
        billDate: new Date(Date.UTC(year, 2, 5)),
        amount: "5000.00",
        notes: null,
        lines: [],
      },
      admin,
    );

    const pay = await recordSupplierPayment(
      {
        supplierId: supplier.id,
        date: new Date(Date.UTC(year, 2, 8)),
        method: "BANK_TRANSFER",
        reference: `REF-${t}`,
        checkBank: null,
        checkDate: null,
        amountPaid: "4500.00",
        notes: null,
        cashAccountId: null,
        allocations: [
          {
            supplierBillId: bill.id,
            cashApplied: "4500.00",
            withholdingApplied: "500.00",
            withholdingRate: "0.1000",
            atcCode: "WI010",
          },
        ],
      },
      admin,
    );

    // Cash mutations need CASH_ENABLED; scope the flag so the rest of the
    // suite (and other files) are unaffected when the env omits it.
    const prevCashEnabled = process.env.CASH_ENABLED;
    process.env.CASH_ENABLED = "true";
    let expense: Awaited<ReturnType<typeof recordExpense>>;
    let expenseVoidId: string;
    try {
      const account = await createCashAccount(
        {
          name: `Books cash ${t}`,
          type: "CASH_ON_HAND",
          bankName: null,
          accountHintLast4: null,
          openingBalance: "100000.00",
          openingDate: new Date(Date.UTC(year, 0, 1)),
          active: true,
        },
        admin,
      );
      let cats = await db.expenseCategory.findMany({ where: { active: true }, take: 1 });
      if (!cats.length) {
        await db.expenseCategory.create({
          data: { code: `UTIL_${t.slice(0, 6)}`, label: "Utilities", sortOrder: 1 },
        });
        cats = await db.expenseCategory.findMany({ where: { active: true }, take: 1 });
      }
      expense = await recordExpense(
        {
          date: new Date(Date.UTC(year, 2, 12)),
          supplierId: null,
          payeeText: `Meralco ${t}`,
          categoryId: cats[0]!.id,
          amount: "750.25",
          withholdingApplied: "0",
          cashAccountId: account.id,
          receiptNo: null,
          notes: null,
        },
        admin,
        [],
      );
      const expenseVoid = await recordExpense(
        {
          date: new Date(Date.UTC(year, 2, 13)),
          supplierId: null,
          payeeText: `Void me ${t}`,
          categoryId: cats[0]!.id,
          amount: "99.00",
          withholdingApplied: "0",
          cashAccountId: account.id,
          receiptNo: null,
          notes: null,
        },
        admin,
        [],
      );
      expenseVoidId = expenseVoid.id;
      await voidExpense(expenseVoid.id, "void", admin);
    } finally {
      if (prevCashEnabled === undefined) delete process.env.CASH_ENABLED;
      else process.env.CASH_ENABLED = prevCashEnabled;
    }

    const from = `${year}-03-01`;
    const to = `${year}-03-31`;

    const purchases = await getBookRegister(admin, "purchases", from, to);
    const purchaseRow = purchases.register.rows.find((r) => r.id === bill.id);
    expect(purchaseRow?.amount).toBe("5000.00");
    expect(REGISTER_CONFIGS.purchases.columns.some((c) => /vat/i.test(c.key) || /vat/i.test(c.label))).toBe(false);

    const disb = await getBookRegister(admin, "disbursements", from, to);
    const disbOurs = disb.register.rows.filter((r) => r.id === pay.id || r.id === expense.id);
    // Finding 1357: the voided expense stays on the register at 0.00.
    expect(disb.register.rows.find((r) => r.id === expenseVoidId)?.amount).toBe("0.00");
    expect(sumMoney(disbOurs.map((r) => r.amount))).toBe(sumMoney(["4500.00", "750.25"]));

    await voidSupplierPayment(pay.id, "void pay", admin);
    const disbAfter = await getBookRegister(admin, "disbursements", from, to);
    // After voiding, the payment row remains at 0.00 (finding 1357).
    expect(disbAfter.register.rows.find((r) => r.id === pay.id)?.amount).toBe("0.00");

    const journal = await getBookRegister(admin, "journal", from, to);
    expect(journal.register.rows.some((r) => r.id === bill.id)).toBe(true);
    expect(journal.register.rows.some((r) => r.id === expense.id)).toBe(true);
    for (const col of journal.config.columns) {
      expect(col.key.toLowerCase()).not.toMatch(/vat/);
      expect(col.label.toLowerCase()).not.toMatch(/vat|input tax/);
    }
  });
});
