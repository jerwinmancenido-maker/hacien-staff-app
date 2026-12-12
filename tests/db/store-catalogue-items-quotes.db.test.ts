// Store Catalogue PR 1 — Item-service call sites, the quotes create path,
// and the CSV import census (MySQL).
// Catalogue plan §3.4 (SKU immutability, the reactivation gate, the two SKU
// guards) + detail plan §4 (auto-draft, the kind-edit rule) and §9 E1's
// C5 replacement assertion.

import { afterAll, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

import { db } from "@/lib/db";
import { confirmItemsImport } from "@/lib/items/import-service";
import { storeCatalogueService as svc } from "@/lib/store-catalogue";
import { saveItem, setItemActiveWithReport } from "@/lib/services/items";
import { createQuote, type DocActor } from "@/lib/services/quotes";
import { freshYear, makeCustomer, makeUser, quoteInput, tag } from "./fixtures";

const hasDb = env.hasDb;

function itemInput(overrides: Record<string, unknown> = {}) {
  const t = tag();
  return {
    name: `Form Widget ${t}`,
    brand: "Acme",
    model: `F-${t}`,
    category: "Tools",
    sku: `FORM-${t}`,
    unit: "pc",
    kind: "GOODS",
    details: null,
    defaultUnitPrice: null,
    ...overrides,
  } as never;
}

const FULL = {
  publicShortDescription: "A sturdy widget for everyday work.",
  publicLongDescription: "The long story of the widget.",
  storeCategorySlug: "tools",
  seoTitle: "Acme Widget — HACIEN",
  seoDescription: "Buy the Acme widget from HACIEN.",
  availability: "ORDERABLE" as const,
  priceState: "INDICATIVE" as const,
  sellingPrice: "1500.00",
};

async function publishableFor(itemId: string, actor: DocActor) {
  const record = await svc.createRecord({ itemId, ...FULL } as never, actor);
  await svc.upsertPhoto(record.id, { storageKey: `c${tag()}${tag()}${tag()}${tag()}`, altText: "Front view" }, actor);
  return svc.getRecord(record.id);
}

describe.skipIf(!hasDb)("Store catalogue PR 1 — Item form creates + kind edits", () => {
  it("a GOODS form create mints exactly one unpublished auto-draft under catalogue_auto_draft; a SERVICES create mints none", async () => {
    const admin = await makeUser("costs");
    const goods = await saveItem(null, itemInput(), admin.id);
    const draft = await db.storeCatalogueItem.findUnique({ where: { itemId: goods.id } });
    expect(draft).not.toBeNull();
    expect(draft!.publishedAt).toBeNull();
    expect(draft!.showOnWebsite).toBe(false);
    expect(draft!.priceState).toBe("ON_QUOTATION");
    expect(draft!.availability).toBe("QUOTE_ONLY");
    expect(draft!.draftDisposition).toBe("in_preparation");
    const rows = await db.auditLog.findMany({ where: { entityType: "StoreCatalogueItem", entityId: draft!.id } });
    expect(rows.map((r) => r.action)).toContain("catalogue_auto_draft");

    const services = await saveItem(null, itemInput({ kind: "SERVICES" }), admin.id);
    const none = await db.storeCatalogueItem.findUnique({ where: { itemId: services.id } });
    expect(none).toBeNull();
  });

  it("GOODS→SERVICES with an unpublished draft retires it in the same audited action; SERVICES→GOODS mints nothing and leaves it ignored (noted item m2)", async () => {
    const admin = await makeUser("costs");
    const item = await saveItem(null, itemInput(), admin.id);
    const edited = await saveItem(item.id, itemInput({ name: item.name, sku: item.sku, kind: "SERVICES" }), admin.id);
    expect(edited.kind).toBe("SERVICES");
    let draft = await db.storeCatalogueItem.findUnique({ where: { itemId: item.id } });
    expect(draft!.draftDisposition).toBe("ignored");
    expect(draft!.ignoreReason).toBe("kind changed to SERVICES");
    expect(draft!.showOnWebsite).toBe(false);
    // Round-trip back to GOODS: no new draft, disposition and reason stay.
    const back = await saveItem(item.id, itemInput({ name: item.name, sku: item.sku, kind: "GOODS" }), admin.id);
    expect(back.kind).toBe("GOODS");
    draft = await db.storeCatalogueItem.findUnique({ where: { itemId: item.id } });
    expect(draft!.draftDisposition).toBe("ignored");
    expect(draft!.ignoreReason).toBe("kind changed to SERVICES");
    const all = await db.storeCatalogueItem.findMany({ where: { itemId: item.id } });
    expect(all).toHaveLength(1);
  });

  it("GOODS→SERVICES while the record is published refuses the whole save (noted item m3)", async () => {
    const admin = await makeUser("costs");
    const item = await saveItem(null, itemInput(), admin.id);
    // Replace the auto-draft with a publishable record.
    const auto = await db.storeCatalogueItem.findUnique({ where: { itemId: item.id } });
    await svc.updateRecord(auto!.id, { ...FULL } as never, admin);
    await svc.upsertPhoto(auto!.id, { storageKey: `c${tag()}${tag()}${tag()}${tag()}`, altText: "Front view" }, admin);
    const pub = await svc.explicitPublish(auto!.id, admin);
    expect(pub.published).toBe(true);
    await expect(saveItem(item.id, itemInput({ name: "Renamed too", sku: item.sku, kind: "SERVICES" }), admin.id)).rejects.toThrow(
      /Unpublish the listing first/,
    );
    const fresh = await db.item.findUnique({ where: { id: item.id } });
    expect(fresh!.kind).toBe("GOODS");
    expect(fresh!.name).toBe(item.name);
  });
});

describe.skipIf(!hasDb)("Store catalogue PR 1 — SKU immutability + the reactivation gate", () => {
  it("a SKU change or clear on a published record's Item is refused; after unpublish it succeeds and re-publish serves the new SKU", async () => {
    const admin = await makeUser("costs");
    const item = await saveItem(null, itemInput(), admin.id);
    // The form create already minted the auto-draft; complete it in place.
    const autoDraft = await db.storeCatalogueItem.findUnique({ where: { itemId: item.id } });
    await svc.updateRecord(autoDraft!.id, { ...FULL } as never, admin);
    await svc.upsertPhoto(autoDraft!.id, { storageKey: `c${tag()}${tag()}${tag()}${tag()}`, altText: "Front view" }, admin);
    const record = await svc.getRecord(autoDraft!.id);
    const pub = await svc.explicitPublish(record!.id, admin);
    expect(pub.published).toBe(true);
    await expect(saveItem(item.id, itemInput({ name: item.name, sku: `NEW-${tag()}` }), admin.id)).rejects.toThrow(
      /locked while its store listing is published/,
    );
    await expect(saveItem(item.id, itemInput({ name: item.name, sku: null }), admin.id)).rejects.toThrow(/locked while/);
    await svc.unpublish(record!.id, admin);
    const edited = await saveItem(item.id, itemInput({ name: item.name, sku: `NEW-${tag()}` }), admin.id);
    expect(edited.sku).toContain("NEW-");
    const rePub = await svc.explicitPublish(record!.id, admin);
    expect(rePub.published).toBe(true);
  });

  it("the reactivation gate: reactivation proceeds, the record is force-unpublished in the same transaction, the audit carries the reason + holder, and the result reports it", async () => {
    const admin = await makeUser("costs");
    const sku = `LEGACY-${tag()}`;
    // Fixtures write duplicate-SKU Items DIRECTLY, bypassing the service —
    // they model legacy rows, since assertSkuFree refuses to create them.
    const first = await db.item.create({
      data: { name: `Legacy One ${tag()}`, brand: "Acme", model: "L1", category: "Tools", sku, unit: "pc", kind: "GOODS", active: true },
    });
    const second = await db.item.create({
      data: { name: `Legacy Two ${tag()}`, brand: "Acme", model: "L2", category: "Tools", sku, unit: "pc", kind: "GOODS", active: true },
    });
    const recFirst = await publishableFor(first.id, admin);
    const pubFirst = await svc.explicitPublish(recFirst!.id, admin);
    expect(pubFirst.published).toBe(true);
    // Deactivate the first: its record leaves the served set, stays published.
    await setItemActiveWithReport(first.id, false, admin.id);
    const recSecond = await publishableFor(second.id, admin);
    const pubSecond = await svc.explicitPublish(recSecond!.id, admin);
    expect(pubSecond.published).toBe(true);
    // Reactivate the first: trading proceeds; its record is unpublished.
    const result = await setItemActiveWithReport(first.id, true, admin.id);
    expect(result.item.active).toBe(true);
    expect(result.forcedUnpublish).not.toBeNull();
    expect(result.forcedUnpublish!.holderCatalogueItemId).toBe(recSecond!.id);
    expect(result.forcedUnpublish!.sku).toBe(sku);
    const freshFirst = await svc.getRecord(recFirst!.id);
    expect(freshFirst!.publishedAt).toBeNull();
    const served = await db.storeCatalogueItem.findMany({
      where: { publishedAt: { not: null }, availability: { not: "HIDDEN" }, item: { sku, active: true } },
    });
    expect(served.map((r) => r.id)).toEqual([recSecond!.id]);
    // The audit row carries the machine-readable reason + holder id.
    const rows = await db.auditLog.findMany({ where: { entityType: "StoreCatalogueItem", entityId: recFirst!.id }, orderBy: { at: "desc" } });
    const collision = rows.find((r) => (r.after as { unpublishReason?: string } | null)?.unpublishReason === "sku-collision");
    expect(collision).toBeDefined();
    expect((collision!.after as { skuCollisionHolderId?: string }).skuCollisionHolderId).toBe(recSecond!.id);
  });
});

describe.skipIf(!hasDb)("Store catalogue PR 1 — quotes create path", () => {
  function newCatalogLine(sku: string | null, overrides: Record<string, unknown> = {}) {
    return {
      id: null,
      description: `Quoted Widget ${tag()}`,
      kind: "GOODS",
      qty: "1",
      unit: "pc",
      supplierId: null,
      supplierUnitCost: "100",
      unitPrice: "200",
      itemId: null,
      newCatalog: { brand: "Acme", model: "Q1", category: "Tools", sku: sku ?? "", details: "" },
      ...overrides,
    };
  }

  it("C5 replacement: a quote-created GOODS Item has exactly one unpublished draft; a SERVICES line creates none", async () => {
    const admin = await makeUser("costs");
    const customer = await makeCustomer();
    const year = await freshYear();
    const quote = await createQuote(
      quoteInput(customer.id, year, {
        items: [
          newCatalogLine(`QGOODS-${tag()}`),
          newCatalogLine(null, { kind: "SERVICES", description: `Quoted Service ${tag()}`, newCatalog: { brand: "", model: "", category: "", sku: "", details: "" } }),
        ] as never,
      }),
      admin,
    );
    const lines = await db.quoteItem.findMany({ where: { quoteId: quote.id }, orderBy: { sortOrder: "asc" } });
    const goodsItemId = lines[0]!.itemId!;
    const servicesItemId = lines[1]!.itemId!;
    expect(goodsItemId).toBeTruthy();
    expect(servicesItemId).toBeTruthy();
    const drafts = await db.storeCatalogueItem.findMany({ where: { itemId: goodsItemId } });
    expect(drafts).toHaveLength(1);
    expect(drafts[0]!.publishedAt).toBeNull();
    const audit = await db.auditLog.findMany({ where: { entityType: "StoreCatalogueItem", entityId: drafts[0]!.id } });
    expect(audit.map((a) => a.action)).toContain("catalogue_auto_draft");
    const servicesDrafts = await db.storeCatalogueItem.findMany({ where: { itemId: servicesItemId } });
    expect(servicesDrafts).toHaveLength(0);
  });

  it("a pre-existing SKU holder refuses the WHOLE quote save, naming the SKU and the holder", async () => {
    const admin = await makeUser("costs");
    const customer = await makeCustomer();
    const year = await freshYear();
    const sku = `HELD-${tag()}`;
    const holder = await db.item.create({
      data: { name: `Holder Product ${tag()}`, unit: "pc", kind: "GOODS", sku, active: true },
    });
    void holder;
    await expect(
      createQuote(quoteInput(customer.id, year, { items: [newCatalogLine(sku)] as never }), admin),
    ).rejects.toThrow(new RegExp(`${sku}.*Holder Product`));
    const quotes = await db.quote.findMany({ where: { customerId: customer.id } });
    expect(quotes).toHaveLength(0);
  });

  it("two same-SKU lines in one save resolve onto the single Item the first line created", async () => {
    const admin = await makeUser("costs");
    const customer = await makeCustomer();
    const year = await freshYear();
    const sku = `GROUP-${tag()}`;
    const first = newCatalogLine(sku);
    const second = newCatalogLine(sku.toLowerCase(), { description: first.description });
    const quote = await createQuote(quoteInput(customer.id, year, { items: [first, second] as never }), admin);
    const lines = await db.quoteItem.findMany({ where: { quoteId: quote.id }, orderBy: { sortOrder: "asc" } });
    expect(lines[0]!.itemId).toBeTruthy();
    expect(lines[1]!.itemId).toBe(lines[0]!.itemId);
    const items = await db.item.findMany({ where: { sku: { equals: sku } } });
    expect(items).toHaveLength(1);
  });

  it("diverging lines save whole with NO confirmation (auto-Item plan §3): the first line's fields win, later lines link and their differing fields are discarded", async () => {
    const admin = await makeUser("costs");
    const customer = await makeCustomer();
    const year = await freshYear();
    const sku = `DIVERGE-${tag()}`;
    const first = newCatalogLine(sku);
    const second = newCatalogLine(sku, { description: first.description, newCatalog: { brand: "OtherBrand", model: "Q1", category: "Tools", sku, details: "" } });
    // No confirmation exists any more: the save just succeeds.
    const quote = await createQuote(quoteInput(customer.id, year, { items: [first, second] as never }), admin);
    const lines = await db.quoteItem.findMany({ where: { quoteId: quote.id }, orderBy: { sortOrder: "asc" } });
    expect(lines[1]!.itemId).toBe(lines[0]!.itemId);
    const item = await db.item.findUnique({ where: { id: lines[0]!.itemId! } });
    // The first line's fields win; the second line's differing brand was discarded.
    expect(item!.brand).toBe("Acme");
    expect(await db.item.findMany({ where: { sku } })).toHaveLength(1);
    // The old divergence marker is gone with the gate.
    const audit = await db.auditLog.findMany({ where: { entityType: "Item", entityId: item!.id, action: "create" } });
    const marker = audit.find((a) => (a.after as { skuDivergenceWarningConfirmed?: unknown } | null)?.skuDivergenceWarningConfirmed);
    expect(marker).toBeUndefined();
  });

  it("divergence on category alone, and on kind alone, also saves whole (auto-Item plan §3 grouping)", async () => {
    const admin = await makeUser("costs");
    const customer = await makeCustomer();
    const year = await freshYear();
    const skuA = `DIVCAT-${tag()}`;
    const a1 = newCatalogLine(skuA);
    const a2 = newCatalogLine(skuA, { description: a1.description, newCatalog: { brand: "Acme", model: "Q1", category: "Garden", sku: skuA, details: "" } });
    const quoteA = await createQuote(quoteInput(customer.id, year, { items: [a1, a2] as never }), admin);
    const linesA = await db.quoteItem.findMany({ where: { quoteId: quoteA.id }, orderBy: { sortOrder: "asc" } });
    expect(linesA[1]!.itemId).toBe(linesA[0]!.itemId);
    const itemA = await db.item.findUnique({ where: { id: linesA[0]!.itemId! } });
    expect(itemA!.category).toBe("Tools");
    const skuB = `DIVKIND-${tag()}`;
    const b1 = newCatalogLine(skuB);
    const b2 = newCatalogLine(skuB, { description: b1.description, kind: "SERVICES" });
    const quoteB = await createQuote(quoteInput(customer.id, year, { items: [b1, b2] as never }), admin);
    const linesB = await db.quoteItem.findMany({ where: { quoteId: quoteB.id }, orderBy: { sortOrder: "asc" } });
    expect(linesB[1]!.itemId).toBe(linesB[0]!.itemId);
    const itemB = await db.item.findUnique({ where: { id: linesB[0]!.itemId! } });
    expect(itemB!.kind).toBe("GOODS");
  });

  it("two SKU-less new-product lines each create their own Item, ungrouped", async () => {
    const admin = await makeUser("costs");
    const customer = await makeCustomer();
    const year = await freshYear();
    const quote = await createQuote(
      quoteInput(customer.id, year, { items: [newCatalogLine(null), newCatalogLine(null)] as never }),
      admin,
    );
    const lines = await db.quoteItem.findMany({ where: { quoteId: quote.id }, orderBy: { sortOrder: "asc" } });
    expect(lines[0]!.itemId).toBeTruthy();
    expect(lines[1]!.itemId).toBeTruthy();
    expect(lines[1]!.itemId).not.toBe(lines[0]!.itemId);
  });

  it("the worklist aggregate counts the Item's lines on SENT/WON/LOST quotes only", async () => {
    const admin = await makeUser("costs");
    const customer = await makeCustomer();
    const year = await freshYear();
    const quote = await createQuote(
      quoteInput(customer.id, year, { items: [newCatalogLine(`WORKLIST-${tag()}`)] as never }),
      admin,
    );
    const line = await db.quoteItem.findFirst({ where: { quoteId: quote.id } });
    const draft = await db.storeCatalogueItem.findUnique({ where: { itemId: line!.itemId! } });
    expect(draft).not.toBeNull();
    // The quote is still DRAFT: it does not count yet.
    let list = await svc.listDraftWorklist();
    let mine = list.find((d) => d.record.id === draft!.id);
    expect(mine!.timesQuoted).toBe(0);
    await db.quote.update({ where: { id: quote.id }, data: { status: "SENT" } });
    list = await svc.listDraftWorklist();
    mine = list.find((d) => d.record.id === draft!.id);
    expect(mine!.timesQuoted).toBe(1);
    expect(mine!.lastQuotedAt).not.toBeNull();
  });
});

describe.skipIf(!hasDb)("Store catalogue PR 1 — CSV import census", () => {
  it("an import run consumes no sequence positions and creates no catalogue entries", async () => {
    const admin = await makeUser("costs");
    const counterBefore = (await db.storeCatalogueSyncCounter.findUnique({ where: { id: "singleton" } }))!.value;
    const marker = tag();
    const csv = [
      "name,unit,brand,model,category,sku,kind,details,defaultUnitPrice",
      `Import Widget ${marker} 0,pc,Acme,W-0,Tools,IMPCAT-${marker}-0,Goods,,100.00`,
      `Import Widget ${marker} 1,pc,Acme,W-1,Tools,IMPCAT-${marker}-1,Goods,,100.00`,
    ].join("\n");
    const result = await confirmItemsImport(csv, admin.id);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const counterAfter = (await db.storeCatalogueSyncCounter.findUnique({ where: { id: "singleton" } }))!.value;
    expect(counterAfter).toBe(counterBefore);
    const drafts = await db.storeCatalogueItem.findMany({ where: { itemId: { in: result.itemIds } } });
    expect(drafts).toHaveLength(0);
  });
});

afterAll(async () => {
  await db.$disconnect();
});
