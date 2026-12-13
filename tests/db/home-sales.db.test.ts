// Home Sales section against MySQL (TEST_DATABASE_URL). Sales counts
// confirmed SOs (OPEN/CLOSED, own-company) by SO date; the Billed figures
// keep matching the Non-VAT meter; voids excluded; Staff without
// manage_billing sees no Sales.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

import { db } from "@/lib/db";
import { loadHomeDashboard } from "@/lib/home/dashboard";
import { loadHomeSales } from "@/lib/home/sales-data";
import { billedOfConfirmedSalesLabel, manilaMonthKey, shiftMonthKey } from "@/lib/home/sales";
import { getSettingsSnapshot } from "@/lib/settings";
import { getGrossSalesYtd, getNonVatMeter } from "@/lib/services/non-vat";
import { recordBilling, voidBilling } from "@/lib/services/billings";
import { approveQuote, convertQuoteToSalesOrder, createQuote, type DocActor } from "@/lib/services/quotes";
import { customerDeliveryAddressId, makeCustomer, makeSupplier, makeUser, tag } from "./fixtures";

describe.skipIf(!env.hasDb)("home sales (MySQL)", () => {
  let admin: DocActor;
  let staff: DocActor;
  let invoiceSeq = 0;
  const nextInvoice = () => ++invoiceSeq;

  beforeAll(async () => {
    admin = await makeUser("costs");
    staff = await makeUser("staff");
    await ensureWideBooklet();
    // Stay clear of booklet numbers already used on the shared test DB.
    const maxNo = await db.billing.aggregate({ _max: { invoiceNo: true } });
    invoiceSeq = Math.max(1_000_000, Number(maxNo._max.invoiceNo ?? 0)) + Math.floor(Math.random() * 100);
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  async function ensureWideBooklet() {
    const wide = { seriesFrom: 1, seriesTo: 9_999_999, label: "Test booklet home-sales" };
    for (let attempt = 0; attempt < 5; attempt++) {
      const snap = await getSettingsSnapshot();
      if (snap.settings.invoiceBooklet.seriesTo >= 9_999_999) return;
      const latest = await db.settingsVersion.findFirstOrThrow({ orderBy: { version: "desc" } });
      try {
        await db.settingsVersion.create({
          data: {
            version: latest.version + 1,
            data: { ...snap.settings, invoiceBooklet: wide } as never,
            changedKey: "invoiceBooklet",
            before: snap.settings.invoiceBooklet,
            after: wide,
            createdById: admin.id,
          },
        });
        return;
      } catch {
        // version race
      }
    }
  }

  async function setTaxYear(year: number) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const snap = await getSettingsSnapshot();
      if (snap.settings.taxYear.year === year) return;
      const latest = await db.settingsVersion.findFirstOrThrow({ orderBy: { version: "desc" } });
      const next = { ...snap.settings.taxYear, year };
      try {
        await db.settingsVersion.create({
          data: {
            version: latest.version + 1,
            data: { ...snap.settings, taxYear: next } as never,
            changedKey: "taxYear",
            before: snap.settings.taxYear,
            after: next,
            createdById: admin.id,
          },
        });
        return;
      } catch {
        // version race
      }
    }
    throw new Error("setTaxYear: could not write a new settings version");
  }

  async function openSo(year: number, unitPrice: string, customerName?: string) {
    const customer = customerName
      ? await db.customer.create({
          data: {
            name: customerName,
            withholdingType: "TOP_WITHHOLDING_AGENT",
            address: "Test",
            defaultWithholding: ["GOODS_1"],
            contacts: { create: [{ name: `Buyer ${tag()}`, email: `b-${tag()}@test.example.com`, isMain: true }] },
          },
          include: { contacts: true },
        })
      : await makeCustomer(["GOODS_1"]);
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
            description: `Goods ${tag()}`,
            kind: "GOODS",
            qty: "1",
            unit: "lot",
            supplierId: supplier.id,
            supplierUnitCost: "1.00",
            unitPrice,
          },
        ],
      },
      admin,
    );
    await approveQuote(q.id, admin);
    const deliveryAddressId = await customerDeliveryAddressId(customer.id);
    const so = await convertQuoteToSalesOrder(q.id, { buyerPoNo: `PO-${tag()}`, deliveryAddressId }, admin, {
      date: new Date(Date.UTC(year, 2, 2)),
    });
    return { customer, so };
  }

  async function bill(soId: string, amount: string, invoiceDate: Date) {
    await ensureWideBooklet();
    return recordBilling(
      {
        salesOrderId: soId,
        amount,
        invoiceNo: nextInvoice(),
        invoiceDate,
        dueDate: new Date(invoiceDate.getTime() + 30 * 86_400_000),
        notes: null,
      },
      admin,
    );
  }

  it("hides Sales without billing access; Admin sees it", async () => {
    const now = new Date();
    expect(await loadHomeSales(staff, { now })).toBeNull();
    const adminSales = await loadHomeSales(admin, { now });
    expect(adminSales).not.toBeNull();
    expect(adminSales!.months).toHaveLength(12);
    expect(adminSales!.monthsNarrow).toHaveLength(6);

    const dashStaff = await loadHomeDashboard(staff, { now });
    expect(dashStaff.sales).toBeNull();
    expect(dashStaff.kpis).toBeNull();
    expect(dashStaff.header.newQuoteHref).toBe("/quotes/new");
    expect(dashStaff.header.newBillingHref).toBe("/billing/billings/new");

    const dashAdmin = await loadHomeDashboard(admin, { now });
    expect(dashAdmin.kpis).not.toBeNull();
    expect(dashAdmin.header.newBillingHref).toBe("/billing/billings/new");
    expect(dashAdmin.header.newQuoteHref).toBe("/quotes/new");
  });

  it("Sales counts the confirmed SO by SO date; Billed (Year) still matches Non-VAT; voids excluded from billed", async () => {
    const snap = await getSettingsSnapshot();
    const taxYear = snap.settings.taxYear.year;
    const now = new Date(Date.UTC(taxYear, 9, 15)); // mid-Oct of tax year
    const monthKey = manilaMonthKey(now);
    const [y, m] = monthKey.split("-").map(Number) as [number, number];
    const invoiceDate = new Date(Date.UTC(y, m - 1, 10));

    const t = tag();
    // openSo dates the SO Mar 2 of the tax year; contract price = unitPrice.
    const { customer, so } = await openSo(taxYear, "9999999.00", `Sales Void Cust ${t}`);
    const keep = await bill(so.id, "250000.00", invoiceDate);
    const gone = await bill(so.id, "8000.00", invoiceDate);
    await voidBilling(gone.id, "Wrong amount", admin);

    const sales = await loadHomeSales(admin, { now });
    const meter = (await getNonVatMeter(snap.settings.taxYear, now))!;
    expect(sales).not.toBeNull();
    // Sales is SO-based now: the March bar carries the order's gross total,
    // and the SO YTD total includes it — neither follows the billing meter.
    const marKey = `${taxYear}-03`;
    const mar = sales!.months.find((row) => row.key === marKey);
    expect(Number(mar!.amount)).toBeGreaterThanOrEqual(9_999_999);
    expect(Number(sales!.thisYear)).toBeGreaterThanOrEqual(9_999_999);
    // Top customers are SO-based: our customer's total is the order gross.
    const ours = sales!.topCustomers.find((c) => c.customerId === customer.id);
    if (ours) expect(Number(ours.amount)).toBe(9_999_999);

    // The Non-VAT lockstep now applies ONLY to Billed (Year) on the KPI strip.
    const dash = await loadHomeDashboard(admin, { now });
    expect(Number(dash.kpis!.billedThisYear.amount)).toBe(meter.used);
    expect(Number(sales!.billedThisYear)).toBe(meter.used);
    expect(await getGrossSalesYtd(taxYear, now)).toBe(meter.used);
    // Billed (Mon) counts the kept October billing; the voided ₱8k is out.
    expect(Number(sales!.billedThisMonth)).toBeGreaterThanOrEqual(250_000);

    const kept = await db.billing.aggregate({
      where: { customerId: customer.id, status: { not: "VOID" } },
      _sum: { amount: true },
    });
    expect(Number(kept._sum.amount ?? 0)).toBe(250_000);
    expect(keep.status).not.toBe("VOID");
  });

  it("counts a confirmed SO in its SO-date month (11:30 PM PHT on the last day still that month)", async () => {
    // SO date is @db.Date — calendar day. 11:30 PM PHT on the last day is still
    // that Manila calendar day; the DATE column stores that day at 00:00 UTC.
    const snap = await getSettingsSnapshot();
    const taxYear = snap.settings.taxYear.year;
    // Use March (31 days) of the tax year; openSo dates the SO Mar 2.
    const now = new Date(Date.UTC(taxYear, 2, 31, 15, 30, 0)); // Mar 31 23:30 PHT
    expect(manilaMonthKey(now)).toBe(`${taxYear}-03`);

    await openSo(taxYear, "50000.00");

    const sales = await loadHomeSales(admin, { now });
    const mar = sales!.months.find((m) => m.key === `${taxYear}-03`);
    expect(Number(mar!.amount)).toBeGreaterThanOrEqual(50_000);
    expect(mar!.isCurrent).toBe(true);
    expect(mar!.isPartial).toBe(true);
  });

  it("Billed (Year) equals the Non-VAT meter; Sales year total is the SO total", async () => {
    const snap = await getSettingsSnapshot();
    const taxYear = snap.settings.taxYear.year;
    const now = new Date(Date.UTC(taxYear, 5, 20)); // June
    const thisKey = manilaMonthKey(now);
    const lastKey = shiftMonthKey(thisKey, -1);
    const [ty, tm] = thisKey.split("-").map(Number) as [number, number];
    const [ly, lm] = lastKey.split("-").map(Number) as [number, number];

    const { so } = await openSo(taxYear, "200000.00");
    await bill(so.id, "1500.00", new Date(Date.UTC(ty, tm - 1, 5)));
    await bill(so.id, "500.00", new Date(Date.UTC(ly, lm - 1, 5)));

    const sales = await loadHomeSales(admin, { now });
    const meter = (await getNonVatMeter(snap.settings.taxYear, now))!;
    // Billed (Year) keeps the lockstep; Sales YTD counts the order itself.
    expect(Number(sales!.billedThisYear)).toBe(meter.used);
    expect(Number(sales!.thisYear)).toBeGreaterThanOrEqual(200_000);
    expect(sales!.change.label === "—" || /%/.test(sales!.change.label)).toBe(true);
  });

  it("top customers this year: top 3, fewer when short, name links", async () => {
    const snap = await getSettingsSnapshot();
    const taxYear = snap.settings.taxYear.year;
    const now = new Date(Date.UTC(taxYear, 8, 10));
    const t = tag();
    const a = await openSo(taxYear, "500000.00", `TopA ${t}`);
    const b = await openSo(taxYear, "500000.00", `TopB ${t}`);
    const c = await openSo(taxYear, "500000.00", `TopC ${t}`);
    const d = await openSo(taxYear, "500000.00", `TopD ${t}`);
    const day = new Date(Date.UTC(taxYear, 7, 1));
    await bill(a.so.id, "9000.00", day);
    await bill(b.so.id, "7000.00", day);
    await bill(c.so.id, "5000.00", day);
    await bill(d.so.id, "1000.00", day);

    const sales = await loadHomeSales(admin, { now });
    const ours = sales!.topCustomers.filter((c) => c.name.includes(t));
    // Top customers are SO-based now: each of our four orders is ₱500,000
    // gross regardless of the billed amounts above (₱9k/₱7k/₱5k/₱1k).
    // Assert shape: at most 3, hrefs point at customer pages, amounts descending.
    expect(sales!.topCustomers.length).toBeLessThanOrEqual(3);
    for (let i = 1; i < sales!.topCustomers.length; i++) {
      expect(Number(sales!.topCustomers[i - 1]!.amount)).toBeGreaterThanOrEqual(
        Number(sales!.topCustomers[i]!.amount),
      );
    }
    for (const row of sales!.topCustomers) {
      expect(row.href).toBe(`/customers/${row.customerId}`);
    }
    for (const row of ours) {
      expect(Number(row.amount)).toBe(500_000);
    }
    // Equal SO totals tie-break by name: TopA before TopB before TopC.
    if (ours.length >= 3) {
      expect(ours[0]!.name).toContain("TopA");
    }
    expect(a.customer.id).toBeTruthy();
  });

  it("empty chart when no confirmed SOs fall in the 12-month window", async () => {
    // Far-future now: chart months are all zero → empty UI (rows hidden).
    // Top customers / year still follow the settings tax year (Non-VAT window).
    const far = new Date(Date.UTC(2800, 5, 15));
    const sales = await loadHomeSales(admin, { now: far });
    expect(sales).not.toBeNull();
    expect(sales!.empty).toBe(true);
    expect(sales!.months.every((m) => Number(m.amount) === 0)).toBe(true);
    expect(sales!.monthsNarrow).toHaveLength(6);
    expect(sales!.change.label).toBe("—");

    const dash = await loadHomeDashboard(admin, { now: far });
    expect(dash.kpis).not.toBeNull();
    expect(dash.sales!.empty).toBe(true);
    expect(dash.kpis!.billedThisMonth.change.label).toBe("—");
  });

  it("KPI overdue chip and vs caption for Admin with billing access", async () => {
    const now = new Date();
    const dash = await loadHomeDashboard(admin, { now });
    expect(dash.kpis).not.toBeNull();
    // Same-days MTD: "vs ₱X in the same days last month, by Oct 15", the honest
    // "no amount in the same days last month, by Oct 15" when prior is ₱0, or empty
    // when both MTD and prior same-days are ₱0.
    const vs = dash.kpis!.billedThisMonth.vsCaption;
    expect(vs === "" || /^(vs ₱[\d,]+|no amount) in the same days last month, by [A-Z][a-z]{2} \d{1,2}$/.test(vs)).toBe(true);
    expect(dash.kpis!.owedByCustomers.billingCountLabel).toMatch(/\d[\d,]* billings?$/);
    if (dash.kpis!.owedByCustomers.overdueChip) {
      expect(dash.kpis!.owedByCustomers.overdueChip.tone).toBe("overdue");
      expect(dash.kpis!.owedByCustomers.overdueChip.label).toMatch(/^(All overdue|\d+ overdue)$/);
    }
  });

  it("Sales YTD follows the calendar year even when the settings tax year lags a year behind", async () => {
    const snap = await getSettingsSnapshot();
    const originalYear = snap.settings.taxYear.year;
    // Fixed "now" in mid-October of the current calendar year, so the
    // March SO below sits inside both the YTD window and the chart.
    const calYear = Number(manilaMonthKey(new Date()).slice(0, 4));
    const fixedNow = new Date(Date.UTC(calYear, 9, 15));
    expect(manilaMonthKey(fixedNow)).toBe(`${calYear}-10`);

    const t = tag();
    // openSo dates the SO Mar 2 of the given (calendar) year.
    const { customer } = await openSo(calYear, "777777.00", `CalYear Cust ${t}`);

    try {
      // The settings tax year lags one year behind the calendar year --
      // the state the app sits in every January until someone rolls the
      // setting over. Sales must not follow it (only Billed (Year) does).
      await setTaxYear(calYear - 1);

      const sales = await loadHomeSales(admin, { now: fixedNow });
      expect(sales).not.toBeNull();
      expect(Number(sales!.thisYear)).toBeGreaterThanOrEqual(777_777);
      const mar = sales!.months.find((row) => row.key === `${calYear}-03`);
      expect(mar).toBeDefined();
      expect(Number(mar!.amount)).toBeGreaterThanOrEqual(777_777);
      const ours = sales!.topCustomers.find((c) => c.customerId === customer.id);
      if (ours) expect(Number(ours.amount)).toBe(777_777);
    } finally {
      await setTaxYear(originalYear);
    }
  });

  it("Billed (Year) percent uses the tax-year window on BOTH sides when the setting lags", async () => {
    const snap = await getSettingsSnapshot();
    const originalYear = snap.settings.taxYear.year;
    const calYear = Number(manilaMonthKey(new Date()).slice(0, 4));
    const taxYear = calYear - 1;
    // Mid-October of the calendar year: the lagged tax year is fully past,
    // so its totals can only move by the rows this test adds.
    const fixedNow = new Date(Date.UTC(calYear, 9, 15));
    expect(manilaMonthKey(fixedNow)).toBe(`${calYear}-10`);

    try {
      await setTaxYear(taxYear);
      const base = await loadHomeSales(admin, { now: fixedNow });
      expect(base).not.toBeNull();
      const baseTaxSales = Number(base!.salesYtdTaxYear);
      const baseBilled = Number(base!.billedThisYear);

      const t = tag();
      // Order + billing fully inside the lagged tax year (March).
      const taxSide = await openSo(taxYear, "400000.00", `TaxWin Cust ${t}`);
      await bill(taxSide.so.id, "100000.00", new Date(Date.UTC(taxYear, 2, 10)));
      // A calendar-year order: Sales card YTD material, never part of the
      // Billed (Year) compare while the setting lags.
      await openSo(calYear, "900000.00", `CalWin Cust ${t}`);

      const sales = await loadHomeSales(admin, { now: fixedNow });
      expect(sales).not.toBeNull();
      // Denominator moved by the tax-year order ONLY (exact delta) — the
      // calendar-year order did not leak into the tax-year window.
      expect(Number(sales!.salesYtdTaxYear)).toBe(baseTaxSales + 400_000);
      // Numerator is the Non-VAT meter figure for the tax year.
      expect(Number(sales!.billedThisYear)).toBe(baseBilled + 100_000);
      expect(Number(sales!.billedThisYear)).toBe(await getGrossSalesYtd(taxYear, fixedNow));
      // The Sales card still counts the calendar year (PR #396 behaviour).
      expect(Number(sales!.thisYear)).toBeGreaterThanOrEqual(900_000);

      // The composed card line describes ONE period: the tax year.
      const dash = await loadHomeDashboard(admin, { now: fixedNow });
      const expected = billedOfConfirmedSalesLabel(sales!.billedThisYear, sales!.salesYtdTaxYear);
      expect(dash.kpis!.billedThisYear.amount).toBe(sales!.billedThisYear);
      expect(dash.kpis!.billedThisYear.ofSalesLabel).toBe(expected);
      // …and it is NOT the old mixed-window label (calendar denominator).
      expect(dash.kpis!.billedThisYear.ofSalesLabel).not.toBe(
        billedOfConfirmedSalesLabel(sales!.billedThisYear, sales!.thisYear),
      );
    } finally {
      await setTaxYear(originalYear);
    }
  });
});

