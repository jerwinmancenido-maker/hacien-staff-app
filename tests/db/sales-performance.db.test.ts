// Sales Performance loader checks against TEST_DATABASE_URL: lot-line category
// resolution through SalesOrderItemComponent and full-billing Collected rule.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

import { db } from "@/lib/db";
import { loadSalesPerformance } from "@/lib/sales-performance/load";
import { freshYear, makeCustomer, makeUser, tag } from "./fixtures";

describe.skipIf(!env.hasDb)("sales performance loader (db)", () => {
  let admin: Awaited<ReturnType<typeof makeUser>>;

  beforeAll(async () => {
    admin = await makeUser("costs");
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  async function makeOrder(opts: {
    year: number;
    customerId: string;
    category: string | null;
    contractPrice: string;
    billedAmount: string;
  }) {
    const t = tag();
    const settings = await db.settingsVersion.findFirstOrThrow({ orderBy: { version: "desc" } });
    const item = await db.item.create({
      data: { name: `Lot component ${t}`, unit: "pc", category: opts.category },
    });
    const so = await db.salesOrder.create({
      data: {
        number: `SO-${opts.year}-${t}`.slice(0, 40),
        customerId: opts.customerId,
        date: new Date(Date.UTC(opts.year, 2, 2)),
        status: "OPEN",
        settingsVersionId: settings.id,
        withholding: {},
        contractPrice: opts.contractPrice,
        createdById: admin.id,
        updatedById: admin.id,
        items: {
          create: [
            {
              sortOrder: 0,
              description: "Lot bundle",
              kind: "GOODS",
              qty: "1",
              unit: "lot",
              unitPrice: opts.contractPrice,
              total: opts.contractPrice,
              supplierTotal: "0",
              isLot: true,
              components: {
                create: [
                  {
                    sortOrder: 0,
                    itemId: item.id,
                    description: "Component product",
                    qty: "1",
                    unit: "pc",
                    unitCost: "0",
                  },
                ],
              },
            },
          ],
        },
      },
    });
    const lastBill = await db.billing.findFirst({ orderBy: { invoiceNo: "desc" }, select: { invoiceNo: true } });
    const billing = await db.billing.create({
      data: {
        number: `SI-TEST-${t}`.slice(0, 40),
        salesOrderId: so.id,
        customerId: opts.customerId,
        invoiceNo: (lastBill?.invoiceNo ?? 0) + 1,
        invoiceDate: new Date(Date.UTC(opts.year, 2, 5)),
        dueDate: new Date(Date.UTC(opts.year, 2, 20)),
        amount: opts.billedAmount,
        netExpected: opts.billedAmount,
        createdById: admin.id,
        updatedById: admin.id,
      },
    });
    const collection = await db.collection.create({
      data: {
        number: `CR-TEST-${t}`.slice(0, 40),
        customerId: opts.customerId,
        date: new Date(Date.UTC(opts.year, 2, 10)),
        method: "CASH",
        amountReceived: opts.billedAmount,
        createdById: admin.id,
      },
    });
    await db.collectionAllocation.create({
      data: { collectionId: collection.id, billingId: billing.id, cashApplied: opts.billedAmount },
    });
    return so;
  }

  it("resolves lot categories through components and requires full billing plus zero balance for Collected", async () => {
    const year = await freshYear();
    const now = new Date(Date.UTC(year, 5, 1));
    const customer = await makeCustomer();
    const before = await loadSalesPerformance({ user: admin, period: "ytd", now });
    await makeOrder({
      year,
      customerId: customer.id,
      category: "Laptops & desktops",
      contractPrice: "1000.00",
      billedAmount: "400.00",
    });
    await makeOrder({
      year,
      customerId: customer.id,
      category: null,
      contractPrice: "1000.00",
      billedAmount: "1000.00",
    });
    const after = await loadSalesPerformance({ user: admin, period: "ytd", now });
    const catAmount = (model: typeof after.model, label: string) => {
      const row = model.categories.rows.find((r) => r.label === label);
      return Number(row?.amount ?? 0);
    };
    expect(catAmount(after.model, "Laptops & desktops") - catAmount(before.model, "Laptops & desktops")).toBe(1000);
    expect(catAmount(after.model, "Uncategorised") - catAmount(before.model, "Uncategorised")).toBe(1000);
    const stage = (model: typeof after.model, key: string) => model.lifecycle.stages.find((s) => s.key === key)!;
    expect(stage(after.model, "invoiced").count - stage(before.model, "invoiced").count).toBe(1);
    expect(Number(stage(after.model, "invoiced").amount) - Number(stage(before.model, "invoiced").amount)).toBe(1000);
    expect(stage(after.model, "collected").count - stage(before.model, "collected").count).toBe(1);
    expect(Number(stage(after.model, "collected").amount) - Number(stage(before.model, "collected").amount)).toBe(1000);
  });
});
