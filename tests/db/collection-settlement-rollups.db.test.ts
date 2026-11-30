// Settlement-only shares in the balance rollups (follow-on to PR #398).
// Runs on MySQL 8 (TEST_DATABASE_URL); skipped locally.
//
// PR #398 made recomputeBillingStatus count placed settlement-only
// deduction shares (OTHER, cashAffecting=false, POSTED collections)
// toward a billing's PAID / PARTIALLY_PAID status. The DISPLAY rollups
// still derived from allocations only, so a PARTIALLY_PAID billing
// carrying a share showed an overstated remaining balance. This suite
// proves, against the real services, that every balance surface now
// subtracts the placed share exactly as the status recompute does —
// while collected-cash figures (account, SO collected, email applied
// totals) keep counting cash + 2307 only.
//
// Shapes: a ₱10,000 billing settled ₱5,000 cash + ₱3,000 settlement-only
// reads ₱2,000 remaining everywhere; a ₱10,000 billing settled ₱9,000
// cash + ₱1,000 settlement-only reads ₱0 everywhere (and its fully
// delivered SO closes); collected figures stay ₱5,000 / ₱9,000.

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
import { setMailer, type Mail } from "@/lib/mailer";
import { getSettingsSnapshot, saveSettings } from "@/lib/settings";
import { approveQuote, convertQuoteToSalesOrder, createQuote, type DocActor } from "@/lib/services/quotes";
import { recordBilling, soBillingSummary } from "@/lib/services/billings";
import { applyCreditSimple, applyCustomerCredit, customerCreditBalance, recordCollection } from "@/lib/services/collections";
import { recordDelivery } from "@/lib/services/deliveries";
import { cashAccountBalance, createCashAccount } from "@/lib/services/cash-accounts";
import { arAgingSummary, customerArSnapshot, getBillingView, getStatement, listBillings } from "@/lib/billing/views";
import { salesOrderMoney } from "@/lib/billing/status";
import { customerExposure } from "@/lib/billing/customer-exposure";
import { getNotifications } from "@/lib/notifications";
import { listTransactions } from "@/lib/services/transactions";
import { customerDeliveryAddressId, freshYear, makeCustomer, makeUser, quoteInput, tag } from "./fixtures";

async function ensureWideBooklet(adminId: string) {
  const wide = { seriesFrom: 1, seriesTo: 9_999_999, label: "Test booklet settlement rollups" };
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

async function ensureWideDrBooklet(adminId: string) {
  const typeWide = {
    atpNo: "",
    atpDate: "",
    printer: "",
    seriesFrom: 1,
    seriesTo: 9_999_999,
    bookletCount: 10,
    setsPerBooklet: 50,
    isNonVat: true,
  };
  for (let attempt = 0; attempt < 5; attempt++) {
    const snap = await getSettingsSnapshot();
    const ib = snap.settings.invoiceBooklet;
    if ((ib.deliveryReceipt?.seriesTo ?? 0) >= 9_999_999) return;
    const latest = await db.settingsVersion.findFirstOrThrow({ orderBy: { version: "desc" } });
    const section = { ...ib, deliveryReceipt: { ...typeWide } };
    try {
      await db.settingsVersion.create({
        data: {
          version: latest.version + 1,
          data: { ...(latest.data as object), invoiceBooklet: section } as never,
          changedKey: "invoiceBooklet",
          before: ib,
          after: section,
          createdById: adminId,
        },
      });
      return;
    } catch {
      // Unique version race with another suite — retry.
    }
  }
}

async function setPaymentEmail(admin: DocActor, on: boolean) {
  const snap = await getSettingsSnapshot();
  const saved = await saveSettings({
    key: "features",
    value: { ...snap.settings.features, customerPaymentEmailEnabled: on },
    userId: admin.id,
    baseVersionId: snap.versionId,
  });
  expect(saved.ok).toBe(true);
}

describe.skipIf(!env.hasDb)("settlement-only shares in the balance rollups (MySQL)", () => {
  let admin: DocActor;
  let invoiceSeq = 0;
  let drSeq = 930_000 + Math.floor(Math.random() * 50_000);
  const nextDr = () => String(++drSeq);
  const sent: Mail[] = [];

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
    process.env.UPLOAD_DIR = mkdtempSync(path.join(tmpdir(), "hacien-rollups-uploads-"));
    admin = await makeUser("costs");
    await ensureWideBooklet(admin.id);
    await ensureWideDrBooklet(admin.id);
    setMailer({
      async send(mail) {
        sent.push(mail);
      },
    });
  });

  afterAll(async () => {
    setMailer(null);
    await db.$disconnect();
  });

  async function makeAccount() {
    return createCashAccount(
      {
        name: `Rollups account-${tag()}`,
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
    invoiceDate: Date = new Date(),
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
            invoiceDate,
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
      reference: "ROLL-REF-1",
      checkBank: null,
      checkDate: null,
      receiptNo: null,
      amountReceived: "9000.00",
      notes: null,
      allocations: [],
      ...extra,
    } as Parameters<typeof recordCollection>[0];
  }

  /** The SO page's own money call: salesOrderMoney over soBillingSummary aggregates. */
  async function pageMoney(soId: string, soStatus: "OPEN" | "VOID" | "CLOSED") {
    const summary = await soBillingSummary(soId);
    expect(summary).not.toBeNull();
    const moneySnap = salesOrderMoney(soStatus, summary!.contractPrice, [
      {
        status: "OPEN",
        amount: summary!.billed,
        cashApplied: summary!.cashCollected,
        withholdingApplied: summary!.withholdingCollected,
        settledApplied: summary!.settledApplied,
      },
    ]);
    return { summary: summary!, moneySnap };
  }

  it("partial settlement (₱5,000 cash + ₱3,000 settled): every balance surface reads ₱2,000, collected stays ₱5,000", async () => {
    const year = await freshYear();
    const { customer, so, billing } = await makeOpenBilling(year, "10000.00");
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

    // SO rollup: balance excludes the settled share; collected stays cash-only.
    const { summary, moneySnap } = await pageMoney(so.id, "OPEN");
    expect(summary.balance).toBe("2000.00");
    expect(summary.settledApplied).toBe("3000.00");
    expect(summary.cashCollected).toBe("5000.00");
    expect(summary.collected).toBe("5000.00");
    expect(summary.withholdingCollected).toBe("0.00");
    // SO page money (salesOrderMoney): unpaid ₱2,000, total paid stays ₱5,000.
    expect(moneySnap.unpaidBilled).toBe("2000.00");
    expect(moneySnap.totalPaid).toBe("5000.00");
    expect(moneySnap.cashCollected).toBe("5000.00");
    expect(moneySnap.completed).toBe(false);

    // Billing list + billing detail views.
    const list = await listBillings({ salesOrderId: so.id });
    expect(list.find((r) => r.id === billing.id)?.balance).toBe("2000.00");
    const view = await getBillingView(billing.id);
    expect(view?.balance).toBe("2000.00");
    expect(view?.applied.cashApplied).toBe("5000.00");
    expect(view?.applied.settledApplied).toBe("3000.00");

    // Customer AR snapshot + global aging (this customer's bucket).
    const ar = await customerArSnapshot(customer.id);
    expect(ar.balanceDue).toBe("2000.00");
    expect(ar.aging.total).toBe("2000.00");
    const aging = await arAgingSummary();
    expect(aging.byCustomer.find((r) => r.customerId === customer.id)?.aging.total).toBe("2000.00");

    // Credit exposure: AR outstanding excludes the settled share.
    const exposure = await customerExposure(db, customer.id);
    expect(exposure.arOutstanding).toBe("2000.00");
    expect(exposure.totalExposure).toBe("2000.00");

    // Customer transactions list: the billing row's total is its balance.
    const txns = await listTransactions({ kind: "customer", id: customer.id }, { type: "BILLING" }, admin);
    expect(txns.rows.find((r) => r.id === billing.id)?.total).toBe("2000.00");
  });

  it("full settlement (₱9,000 cash + ₱1,000 settled): every balance reads ₱0, collected stays ₱9,000, the delivered SO closes", async () => {
    const year = await freshYear();
    const { customer, so, billing } = await makeOpenBilling(year, "10000.00");
    const account = await makeAccount();

    // Deliver in full first: the SO may close only once it is also paid.
    const item = await db.salesOrderItem.findFirstOrThrow({ where: { salesOrderId: so.id, removedAt: null } });
    await recordDelivery(
      so.id,
      {
        drNumber: nextDr(),
        deliveryDate: new Date(),
        receivedBy: "Juan Dela Cruz",
        idSightChecked: false,
        items: [{ salesOrderItemId: item.id, qty: "1.00" }],
      },
      admin,
    );
    expect((await db.salesOrder.findUniqueOrThrow({ where: { id: so.id } })).status).toBe("OPEN");

    await recordCollection(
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

    // The close-state refresh (salesOrderMoney via refreshSalesOrderCloseState)
    // now sees ₱0 unpaid, so the fully delivered order closes.
    expect((await db.salesOrder.findUniqueOrThrow({ where: { id: so.id } })).status).toBe("CLOSED");

    const { summary, moneySnap } = await pageMoney(so.id, "CLOSED");
    expect(summary.balance).toBe("0.00");
    expect(summary.settledApplied).toBe("1000.00");
    expect(summary.cashCollected).toBe("9000.00");
    expect(summary.collected).toBe("9000.00");
    expect(moneySnap.unpaidBilled).toBe("0.00");
    expect(moneySnap.totalPaid).toBe("9000.00");
    expect(moneySnap.completed).toBe(false); // status is CLOSED, not OPEN — completed is the OPEN-order flag

    const list = await listBillings({ salesOrderId: so.id });
    expect(list.find((r) => r.id === billing.id)?.balance).toBe("0.00");
    const view = await getBillingView(billing.id);
    expect(view?.balance).toBe("0.00");
    expect(view?.applied.settledApplied).toBe("1000.00");

    const ar = await customerArSnapshot(customer.id);
    expect(ar.balanceDue).toBe("0.00");
    const aging = await arAgingSummary();
    expect(aging.byCustomer.find((r) => r.customerId === customer.id)).toBeUndefined();

    const exposure = await customerExposure(db, customer.id);
    expect(exposure.arOutstanding).toBe("0.00");

    const txns = await listTransactions({ kind: "customer", id: customer.id }, { type: "BILLING" }, admin);
    expect(txns.rows.find((r) => r.id === billing.id)?.total).toBe("0.00");

    // Bell: a billing settled in full (partly without cash) and due this
    // week must NOT raise a payment reminder.
    const sections = await getNotifications(admin);
    const dueSoon = sections.find((s) => s.key === "due-soon");
    expect(dueSoon?.items.some((i) => i.href === `/billing/billings/${billing.id}`) ?? false).toBe(false);
  });

  it("the payment-received email states the settled-aware balance", async () => {
    await setPaymentEmail(admin, true);
    const year = await freshYear();

    // Partial: the email must say ₱2,000 remaining, not ₱5,000.
    const partial = await makeOpenBilling(year, "10000.00");
    const accountA = await makeAccount();
    const beforeA = sent.length;
    await recordCollection(
      collectionInput(partial.customer.id, {
        cashAccountId: accountA.id,
        amountReceived: "5000.00",
        allocations: [{ billingId: partial.billing.id, cashApplied: "5000.00", withholdingApplied: "0.00" }],
        deductions: [
          { kind: "OTHER", label: "Short payment — damaged box", amount: "3000.00", cashAffecting: false },
        ],
      }),
      admin,
    );
    const mailA = sent.slice(beforeA).find((m) => m.to === partial.customer.contacts[0]!.email);
    expect(mailA).toBeDefined();
    expect(mailA!.text).toContain("Remaining balance on this billing: ₱2,000.00");
    expect(mailA!.text).not.toContain("paid in full");

    // Full: the email must say paid in full, not ₱1,000 remaining.
    const full = await makeOpenBilling(year, "10000.00");
    const accountB = await makeAccount();
    const beforeB = sent.length;
    await recordCollection(
      collectionInput(full.customer.id, {
        cashAccountId: accountB.id,
        allocations: [{ billingId: full.billing.id, cashApplied: "9000.00", withholdingApplied: "0.00" }],
        deductions: [
          { kind: "OTHER", label: "Short payment — price adjustment", amount: "1000.00", cashAffecting: false },
        ],
      }),
      admin,
    );
    const mailB = sent.slice(beforeB).find((m) => m.to === full.customer.contacts[0]!.email);
    expect(mailB).toBeDefined();
    expect(mailB!.text).toContain("paid in full");
    expect(mailB!.text).not.toContain("Remaining balance");
  });

  it("statement opening balance excludes shares placed before the period", async () => {
    const year = await freshYear();
    const customer = await makeCustomer();
    const { billing } = await makeBillingFor(
      customer.id,
      year,
      "10000.00",
      new Date(Date.UTC(2026, 1, 4)),
      new Date(Date.UTC(2026, 0, 5)),
    );
    const account = await makeAccount();

    await recordCollection(
      collectionInput(customer.id, {
        cashAccountId: account.id,
        date: new Date(Date.UTC(2026, 0, 10)),
        amountReceived: "5000.00",
        allocations: [{ billingId: billing.id, cashApplied: "5000.00", withholdingApplied: "0.00" }],
        deductions: [
          { kind: "OTHER", label: "Short payment — damaged box", amount: "3000.00", cashAffecting: false },
        ],
      }),
      admin,
    );

    const statement = await getStatement(customer.id, new Date(Date.UTC(2026, 1, 1)), null);
    expect(statement).not.toBeNull();
    expect(statement!.openingBalance).toBe("2000.00");
    expect(statement!.closingBalance).toBe("2000.00");
  });

  it("applyCreditSimple cannot apply past the settled-aware balance", async () => {
    const year = await freshYear();
    const { customer, so, billing } = await makeOpenBilling(year, "10000.00");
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

    // A ₱2,500 deposit gives the customer applicable credit.
    await recordCollection(
      collectionInput(customer.id, {
        cashAccountId: account.id,
        amountReceived: "2500.00",
        isDeposit: true,
        allocations: [],
      }),
      admin,
    );

    // ₱2,000.01 exceeds the true open balance (₱2,000) — the settled
    // ₱3,000 must count in the guard.
    await expect(applyCreditSimple(customer.id, billing.id, "2000.01", admin)).rejects.toThrow(/open balance/);

    // Exactly the remainder applies and settles the billing.
    await applyCreditSimple(customer.id, billing.id, "2000.00", admin);
    expect((await db.billing.findUniqueOrThrow({ where: { id: billing.id } })).status).toBe("PAID");
    const summary = await soBillingSummary(so.id);
    expect(summary?.balance).toBe("0.00");
    // Collected cash is now the ₱5,000 collection + ₱2,000 applied credit;
    // the settled ₱3,000 is still not cash.
    expect(summary?.cashCollected).toBe("7000.00");
    expect(summary?.collected).toBe("7000.00");
    expect(summary?.settledApplied).toBe("3000.00");
  });

  it("applyCustomerCredit cannot apply past the settled-aware balance", async () => {
    const year = await freshYear();
    const { customer, so, billing } = await makeOpenBilling(year, "10000.00");
    const account = await makeAccount();

    // ₱5,000 cash + ₱1,000 settlement-only share on a ₱10,000 billing:
    // the true remaining room for credit is ₱4,000, not ₱5,000.
    await recordCollection(
      collectionInput(customer.id, {
        cashAccountId: account.id,
        amountReceived: "5000.00",
        allocations: [{ billingId: billing.id, cashApplied: "5000.00", withholdingApplied: "0.00" }],
        deductions: [
          { kind: "OTHER", label: "Short payment — damaged box", amount: "1000.00", cashAffecting: false },
        ],
      }),
      admin,
    );
    expect((await db.billing.findUniqueOrThrow({ where: { id: billing.id } })).status).toBe("PARTIALLY_PAID");

    // A ₱9,000 deposit gives the customer plenty of unapplied credit, so
    // the billing-room guard — not the credit guard — is what must refuse.
    const deposit = await recordCollection(
      collectionInput(customer.id, {
        cashAccountId: account.id,
        amountReceived: "9000.00",
        isDeposit: true,
        allocations: [],
      }),
      admin,
    );
    const accountBefore = await cashAccountBalance(account.id);
    expect(accountBefore).toBe("14000.00");

    // ₱5,000 of credit exceeds the ₱4,000 truly still owed — refused,
    // and the refusal consumes no credit.
    await expect(
      applyCustomerCredit(
        {
          customerId: customer.id,
          allocations: [{ collectionId: deposit.id, billingId: billing.id, cashApplied: "5000.00", withholdingApplied: "0.00" }],
        },
        admin,
      ),
    ).rejects.toThrow(/remaining balance on a billing \(\u20b14000\.00 left\)/);
    expect(await customerCreditBalance(customer.id)).toBe("9000.00");
    expect((await db.billing.findUniqueOrThrow({ where: { id: billing.id } })).status).toBe("PARTIALLY_PAID");

    // Exactly the remaining ₱4,000 applies and turns the billing PAID.
    await applyCustomerCredit(
      {
        customerId: customer.id,
        allocations: [{ collectionId: deposit.id, billingId: billing.id, cashApplied: "4000.00", withholdingApplied: "0.00" }],
      },
      admin,
    );
    expect((await db.billing.findUniqueOrThrow({ where: { id: billing.id } })).status).toBe("PAID");
    expect(await customerCreditBalance(customer.id)).toBe("5000.00");

    const summary = await soBillingSummary(so.id);
    expect(summary?.balance).toBe("0.00");
    // Collected cash is the ₱5,000 collection + ₱4,000 applied credit;
    // the settled ₱1,000 is still not cash, and the credit apply moved
    // no money on the cash account.
    expect(summary?.cashCollected).toBe("9000.00");
    expect(summary?.collected).toBe("9000.00");
    expect(summary?.settledApplied).toBe("1000.00");
    expect(await cashAccountBalance(account.id)).toBe(accountBefore);
  });

  it("applyCustomerCredit without settlement shares: the ordinary room applies in full (control)", async () => {
    const year = await freshYear();
    const { customer, so, billing } = await makeOpenBilling(year, "10000.00");
    const account = await makeAccount();

    await recordCollection(
      collectionInput(customer.id, {
        cashAccountId: account.id,
        amountReceived: "5000.00",
        allocations: [{ billingId: billing.id, cashApplied: "5000.00", withholdingApplied: "0.00" }],
      }),
      admin,
    );
    const deposit = await recordCollection(
      collectionInput(customer.id, {
        cashAccountId: account.id,
        amountReceived: "9000.00",
        isDeposit: true,
        allocations: [],
      }),
      admin,
    );

    // No settled share: the room is the full ₱5,000, as before the fix.
    await expect(
      applyCustomerCredit(
        {
          customerId: customer.id,
          allocations: [{ collectionId: deposit.id, billingId: billing.id, cashApplied: "5000.01", withholdingApplied: "0.00" }],
        },
        admin,
      ),
    ).rejects.toThrow(/remaining balance/);
    await applyCustomerCredit(
      {
        customerId: customer.id,
        allocations: [{ collectionId: deposit.id, billingId: billing.id, cashApplied: "5000.00", withholdingApplied: "0.00" }],
      },
      admin,
    );
    expect((await db.billing.findUniqueOrThrow({ where: { id: billing.id } })).status).toBe("PAID");
    const summary = await soBillingSummary(so.id);
    expect(summary?.balance).toBe("0.00");
    expect(summary?.cashCollected).toBe("10000.00");
    expect(summary?.settledApplied).toBe("0.00");
  });
});
