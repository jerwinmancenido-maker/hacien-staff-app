// Statement-of-account walk: settlement-only shares settled INSIDE the
// printed period (follow-on to PRs #398/#399).
// Runs on MySQL 8 (TEST_DATABASE_URL); skipped locally.
//
// PR #398 made placed settlement-only deduction shares (OTHER,
// cashAffecting=false, billingId set, POSTED collections) settle a
// billing; PR #399 counted them in the balance rollups and in the
// statement's OPENING balance (shares whose collection dates before
// `from`). The dated ledger walk itself had no settlement line: a share
// placed by a collection INSIDE the period never reduced the running
// balance, so the printed closing balance overstated what the customer
// still owed by exactly the share. This suite proves the walk now
// carries a "Settled without cash" line — dated at the collection's
// date, naming its receipt number — and the printed closing balance
// equals the billing's true remaining balance, while the collection
// line's cash stays cash-only.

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
import { getSettingsSnapshot } from "@/lib/settings";
import { approveQuote, convertQuoteToSalesOrder, createQuote, type DocActor } from "@/lib/services/quotes";
import { recordBilling } from "@/lib/services/billings";
import { recordCollection } from "@/lib/services/collections";
import { createCashAccount } from "@/lib/services/cash-accounts";
import { getStatement } from "@/lib/billing/views";
import { getCustomerStatementPrintModel } from "@/lib/print/views";
import { customerDeliveryAddressId, freshYear, makeCustomer, makeUser, quoteInput, tag } from "./fixtures";

async function ensureWideBooklet(adminId: string) {
  const wide = { seriesFrom: 1, seriesTo: 9_999_999, label: "Test booklet statement settlement line" };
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

describe.skipIf(!env.hasDb)("statement walk carries settlement-only shares (MySQL)", () => {
  let admin: DocActor;
  let invoiceSeq = 0;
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
    process.env.UPLOAD_DIR = mkdtempSync(path.join(tmpdir(), "hacien-stmtline-uploads-"));
    admin = await makeUser("costs");
    await ensureWideBooklet(admin.id);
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
        name: `Stmtline account-${tag()}`,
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

  function collectionInput(
    customerId: string,
    extra: Record<string, unknown> = {},
  ): Parameters<typeof recordCollection>[0] {
    return {
      customerId,
      date: new Date(),
      method: "GCASH",
      reference: "STMT-REF-1",
      checkBank: null,
      checkDate: null,
      receiptNo: null,
      amountReceived: "9000.00",
      notes: null,
      allocations: [],
      ...extra,
    } as Parameters<typeof recordCollection>[0];
  }

  const JAN_FROM = new Date(Date.UTC(2026, 0, 1));
  const JAN_TO = new Date(Date.UTC(2026, 0, 31));
  const INVOICE_DATE = new Date(Date.UTC(2026, 0, 5));
  const DUE_DATE = new Date(Date.UTC(2026, 1, 4));
  const COLLECTION_DATE = new Date(Date.UTC(2026, 0, 10));

  it("share inside the period: the walk subtracts it on its own line and the printed closing is the true ₱2,000", async () => {
    const year = await freshYear();
    const customer = await makeCustomer();
    const { billing } = await makeBillingFor(customer.id, year, "10000.00", DUE_DATE, INVOICE_DATE);
    const account = await makeAccount();

    await recordCollection(
      collectionInput(customer.id, {
        cashAccountId: account.id,
        date: COLLECTION_DATE,
        receiptNo: "CR-2026-9001",
        amountReceived: "5000.00",
        allocations: [{ billingId: billing.id, cashApplied: "5000.00", withholdingApplied: "0.00" }],
        deductions: [
          { kind: "OTHER", label: "Short payment — damaged box", amount: "3000.00", cashAffecting: false },
        ],
      }),
      admin,
    );
    expect((await db.billing.findUniqueOrThrow({ where: { id: billing.id } })).status).toBe("PARTIALLY_PAID");

    const stmt = await getStatement(customer.id, JAN_FROM, JAN_TO);
    expect(stmt).not.toBeNull();
    expect(stmt!.openingBalance).toBe("0.00");
    expect(stmt!.closingBalance).toBe("2000.00");
    expect(stmt!.lines.map((l) => l.kind)).toEqual(["billing", "collection", "settlement"]);

    const settled = stmt!.lines.find((l) => l.kind === "settlement");
    expect(settled).toBeDefined();
    if (settled?.kind === "settlement") {
      expect(settled.date).toBe("2026-01-10");
      expect(settled.amount).toBe("3000.00");
      expect(settled.receiptNo).toBe("CR-2026-9001");
      expect(settled.runningBalance).toBe("2000.00");
    }
    const coll = stmt!.lines.find((l) => l.kind === "collection");
    if (coll?.kind === "collection") {
      // The collection line still counts cash only — the settled share is
      // not cash and must not inflate it.
      expect(coll.cash).toBe("5000.00");
      expect(coll.runningBalance).toBe("5000.00");
    }

    const print = await getCustomerStatementPrintModel(customer.id, JAN_FROM, JAN_TO);
    expect(print).not.toBeNull();
    const ledger = print!.doc.ledger!;
    expect(ledger.openingBalance).toBe("0.00");
    expect(ledger.closingBalance).toBe("2000.00");
    const settledPrint = ledger.lines.find((l) => l.description.startsWith("Settled without cash"));
    expect(settledPrint).toBeDefined();
    expect(settledPrint!.description).toBe("Settled without cash · CR-2026-9001");
    expect(settledPrint!.credits).toBe("3000.00");
    expect(settledPrint!.charges).toBeNull();
    expect(settledPrint!.balance).toBe("2000.00");
  });

  it("full settlement inside the period (₱9,000 cash + ₱1,000 settled): the printed closing is ₱0.00", async () => {
    const year = await freshYear();
    const customer = await makeCustomer();
    const { billing } = await makeBillingFor(customer.id, year, "10000.00", DUE_DATE, INVOICE_DATE);
    const account = await makeAccount();

    await recordCollection(
      collectionInput(customer.id, {
        cashAccountId: account.id,
        date: COLLECTION_DATE,
        receiptNo: "CR-2026-9002",
        amountReceived: "9000.00",
        allocations: [{ billingId: billing.id, cashApplied: "9000.00", withholdingApplied: "0.00" }],
        deductions: [
          { kind: "OTHER", label: "Short payment — price adjustment", amount: "1000.00", cashAffecting: false },
        ],
      }),
      admin,
    );
    expect((await db.billing.findUniqueOrThrow({ where: { id: billing.id } })).status).toBe("PAID");

    const stmt = await getStatement(customer.id, JAN_FROM, JAN_TO);
    expect(stmt!.closingBalance).toBe("0.00");
    const print = await getCustomerStatementPrintModel(customer.id, JAN_FROM, JAN_TO);
    const ledger = print!.doc.ledger!;
    expect(ledger.closingBalance).toBe("0.00");
    const settledPrint = ledger.lines.find((l) => l.description.startsWith("Settled without cash"));
    expect(settledPrint!.credits).toBe("1000.00");
    expect(settledPrint!.balance).toBe("0.00");
  });

  it("share settled before the period: opening is already net, no settlement line walks, closing stays ₱2,000", async () => {
    const year = await freshYear();
    const customer = await makeCustomer();
    const { billing } = await makeBillingFor(customer.id, year, "10000.00", DUE_DATE, INVOICE_DATE);
    const account = await makeAccount();

    await recordCollection(
      collectionInput(customer.id, {
        cashAccountId: account.id,
        date: COLLECTION_DATE,
        receiptNo: "CR-2026-9003",
        amountReceived: "5000.00",
        allocations: [{ billingId: billing.id, cashApplied: "5000.00", withholdingApplied: "0.00" }],
        deductions: [
          { kind: "OTHER", label: "Short payment — damaged box", amount: "3000.00", cashAffecting: false },
        ],
      }),
      admin,
    );

    const from = new Date(Date.UTC(2026, 1, 1));
    const stmt = await getStatement(customer.id, from, null);
    expect(stmt).not.toBeNull();
    expect(stmt!.openingBalance).toBe("2000.00");
    expect(stmt!.closingBalance).toBe("2000.00");
    expect(stmt!.lines.some((l) => l.kind === "settlement")).toBe(false);

    const print = await getCustomerStatementPrintModel(customer.id, from, null);
    const ledger = print!.doc.ledger!;
    expect(ledger.openingBalance).toBe("2000.00");
    expect(ledger.closingBalance).toBe("2000.00");
    expect(ledger.lines.some((l) => l.description.startsWith("Settled without cash"))).toBe(false);
  });

  it("no-share control: a plain cash collection walks exactly as before (no settlement line)", async () => {
    const year = await freshYear();
    const customer = await makeCustomer();
    const { billing } = await makeBillingFor(customer.id, year, "10000.00", DUE_DATE, INVOICE_DATE);
    const account = await makeAccount();

    await recordCollection(
      collectionInput(customer.id, {
        cashAccountId: account.id,
        date: COLLECTION_DATE,
        receiptNo: "CR-2026-9004",
        amountReceived: "4000.00",
        allocations: [{ billingId: billing.id, cashApplied: "4000.00", withholdingApplied: "0.00" }],
      }),
      admin,
    );

    const stmt = await getStatement(customer.id, JAN_FROM, JAN_TO);
    expect(stmt!.lines.map((l) => l.kind)).toEqual(["billing", "collection"]);
    expect(stmt!.closingBalance).toBe("6000.00");
    const print = await getCustomerStatementPrintModel(customer.id, JAN_FROM, JAN_TO);
    const ledger = print!.doc.ledger!;
    expect(ledger.closingBalance).toBe("6000.00");
    expect(ledger.lines.some((l) => l.description.startsWith("Settled without cash"))).toBe(false);
  });
});
