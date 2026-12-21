// The §6 fence (auto-Item plan, test 8): auto-resolution lives in the
// quote service only. Sales orders behave exactly as today — an SO edit
// with free-text lines creates no Items, and quote→SO conversion output
// keeps its shape (text + quoteItemId provenance; lot components carry
// their Item link across, as today).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});
import { db } from "@/lib/db";
import { approveQuote, convertQuoteToSalesOrder, createQuote, type DocActor } from "@/lib/services/quotes";
import { updateSalesOrder } from "@/lib/services/sales-orders";
import { getSalesOrderView } from "@/lib/quotes/views";
import { customerDeliveryAddressId, freshYear, makeCustomer, makeUser, quoteInput, tag } from "./fixtures";
import type { QuoteInput } from "@/lib/validation/quotes";

type Line = QuoteInput["items"][number];

const line = (description: string, extra: Partial<Line> = {}): Line =>
  ({
    id: null,
    description,
    kind: "GOODS",
    qty: "1",
    unit: "pc",
    supplierId: null,
    supplierUnitCost: "0",
    unitPrice: "1000",
    ...extra,
  }) as Line;

describe.skipIf(!env.hasDb)("auto-Item SO fence (db)", () => {
  let admin: DocActor;
  let year: number;

  beforeAll(async () => {
    admin = await makeUser("costs");
    year = await freshYear();
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  it("8. conversion keeps its shape, and an SO edit with a free-text line creates no Item", async () => {
    const customer = await makeCustomer();
    const t = tag();
    const goodsName = `Fence Goods ${t}`;
    const compName = `Fence Part ${t}`;
    const q = await createQuote(
      quoteInput(customer.id, year, {
        items: [
          line(goodsName, { unitPrice: "2000" }),
          line(`Fence Bundle ${t}`, {
            isLot: true,
            kind: "SERVICES",
            unit: "lot",
            unitPrice: "9000",
            components: [{ id: null, itemId: null, description: compName, qty: "1", unit: "pc", supplierId: null, unitCost: "100" }],
          }),
        ],
      }),
      admin,
    );
    const quoteLines = await db.quoteItem.findMany({
      where: { quoteId: q.id, removedAt: null },
      orderBy: { sortOrder: "asc" },
      include: { components: { where: { removedAt: null } } },
    });
    const compItem = await db.item.findFirstOrThrow({ where: { name: compName } });
    expect(quoteLines[1]!.components[0]!.itemId).toBe(compItem.id);

    await approveQuote(q.id, admin);
    const deliveryAddressId = await customerDeliveryAddressId(customer.id);
    const so = await convertQuoteToSalesOrder(
      q.id,
      { buyerPoNo: `BP-${t}`, deliveryAddressId },
      admin,
      { date: new Date(Date.UTC(year, 2, 2)) },
    );
    const soLines = await db.salesOrderItem.findMany({
      where: { salesOrderId: so.id },
      orderBy: { sortOrder: "asc" },
      include: { components: true },
    });
    expect(soLines).toHaveLength(2);
    // Provenance: each SO line points at its quote line, as today.
    expect(soLines[0]!.quoteItemId).toBe(quoteLines[0]!.id);
    expect(soLines[1]!.quoteItemId).toBe(quoteLines[1]!.id);
    expect(soLines[0]!.description).toBe(goodsName);
    // Lot components carry their Item link across conversion, as today.
    expect(soLines[1]!.components[0]!.itemId).toBe(compItem.id);

    // SO edit: retype one line as a brand-new free-text product. The SO
    // path must not resolve it — no Item is created, the line stores as
    // text exactly as today.
    const view = await getSalesOrderView(so.id, admin);
    expect(view).not.toBeNull();
    const freshName = `Fence Fresh ${t}`;
    const payload = {
      ...view!,
      items: view!.items.map((i, idx) =>
        idx === 0
          ? {
              id: i.id,
              description: freshName,
              kind: i.kind,
              qty: i.qty,
              unit: i.unit,
              supplierId: i.supplierId,
              supplierUnitCost: i.supplierUnitCost,
              unitPrice: i.unitPrice,
              withholdingRate: i.withholdingRate,
              withholdingAtc: i.withholdingAtc,
              withholdingOverride: i.withholdingOverride,
            }
          : {
              id: i.id,
              description: i.description,
              kind: i.kind,
              qty: i.qty,
              unit: i.unit,
              supplierId: i.supplierId,
              supplierUnitCost: i.supplierUnitCost,
              unitPrice: i.unitPrice,
              withholdingRate: i.withholdingRate,
              withholdingAtc: i.withholdingAtc,
              withholdingOverride: i.withholdingOverride,
            },
      ),
      updatedAt: view!.updatedAt,
    };
    await updateSalesOrder(so.id, payload as never, admin);
    expect(await db.item.findFirst({ where: { name: freshName } })).toBeNull();
    const afterLines = await db.salesOrderItem.findMany({ where: { salesOrderId: so.id }, orderBy: { sortOrder: "asc" } });
    expect(afterLines[0]!.description).toBe(freshName);
  });
});
