// M5 — listCatalogueRows must do CONSTANT work regardless of row count.
//
// Before the fix, listCatalogueRows ran one interactive transaction that,
// per record, fired three child queries (specs/photos/faqs) plus — inside
// computeIssues — a floor check (cost records + settings), a served-SKU
// holder query, a vocabulary settings read, a slug-held pair of queries
// and a supplier-names query: ~8 serial queries per record inside
// Prisma's default 5s interactive-transaction timeout. Fine at 5 live
// rows; a timeout risk at the ~835 rows the P4 pass creates.
//
// This suite seeds 300 Shelf-1 records exercising the expensive limbs
// (priced FIRM/INDICATIVE with governing cost records, a served-SKU
// collision pair, a retired-slug collision, photos/specs/faqs, price-
// bearing audit rows, a supplier-name scrub hit) and proves:
//  - listCatalogueRows completes and returns every seeded row;
//  - the row shape is intact;
//  - the query count (measured through a query-logging Prisma client
//    threaded into listCatalogueRows) at 300 seeded records is
//    (near-)the same as at 50 — constant, not per-record;
//  - spot-checked issue verdicts equal the single-record publishIssues
//    verdicts for the same records (semantics-equality proof).

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

import { Prisma, PrismaClient } from "@prisma/client";
import { db } from "@/lib/db";
import { storeCatalogueService as svc } from "@/lib/store-catalogue";
import { listCatalogueRows } from "@/lib/store-catalogue/views";
import { getVocabularyEditorState, saveVocabulary } from "@/lib/store-catalogue/vocabulary";
import { makeUser, tag } from "./fixtures";

const hasDb = env.hasDb;

const RUN = tag();
const CAT = `m5perf${RUN}`;
const SHARED_SKU = `M5P-${RUN}-SHARED`;
const SUPPLIER_NAME = `M5Perf Supplier ${RUN}`;

let admin: Awaited<ReturnType<typeof makeUser>>;
let batchId: string;

/** Record ids in global seeding order (index = variant selector). */
const seededIds: string[] = [];
const itemIdByIndex = new Map<number, string>();

function dayOffset(days: number): Date {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

async function seedBatch(start: number, count: number): Promise<void> {
  // Items first (ids needed for the catalogue rows).
  for (let g = start; g < start + count; g++) {
    const item = await db.item.create({
      data: {
        name: `M5Perf Widget ${RUN}-${g}`,
        brand: "Acme",
        model: `W-${g}`,
        category: "Tools",
        sku: g === 0 || g === 1 ? SHARED_SKU : `M5P-${RUN}-${g}`,
        unit: "pc",
        kind: "GOODS",
        active: true,
      },
    });
    itemIdByIndex.set(g, item.id);
  }

  const now = new Date();
  const recordData = [];
  for (let g = start; g < start + count; g++) {
    const onQuotation = g % 5 === 4;
    recordData.push({
      itemId: itemIdByIndex.get(g)!,
      shelf: "PRODUCTS" as const,
      sellingPrice: onQuotation ? null : new Prisma.Decimal("1000.00"),
      priceState: onQuotation ? ("ON_QUOTATION" as const) : g % 3 === 0 ? ("INDICATIVE" as const) : ("FIRM" as const),
      availability: "ORDERABLE" as const,
      specSource: onQuotation ? null : "Supplier price list, 2026-12",
      publicShortDescription: g === 5 ? `Made by ${SUPPLIER_NAME} today.` : "A sturdy M5Perf widget.",
      publicLongDescription: "The long M5Perf story.",
      storeCategorySlug: CAT,
      seoTitle: `M5Perf Widget ${g} — HACIEN`,
      seoDescription: "Buy the M5Perf widget from HACIEN.",
      productSlug: `m5p-${RUN}-${g}`,
      publishedAt: g === 0 || g % 4 === 0 ? now : null,
      showOnWebsite: g === 0 || g % 4 === 0,
    });
  }
  await db.storeCatalogueItem.createMany({ data: recordData });
  const records = await db.storeCatalogueItem.findMany({
    where: { itemId: { in: [...itemIdByIndex.values()] } },
    select: { id: true, itemId: true },
  });
  const idByItem = new Map(records.map((r) => [r.itemId!, r.id]));
  for (let g = start; g < start + count; g++) seededIds[g] = idByItem.get(itemIdByIndex.get(g)!)!;

  // Children: one highlight spec, one primary photo with alt text, one
  // FAQ per record — except every 7th record, which has no photo
  // (photo_missing limb).
  const specs = [];
  const photos = [];
  const faqs = [];
  for (let g = start; g < start + count; g++) {
    const id = seededIds[g]!;
    specs.push({ catalogueItemId: id, label: "Voltage", value: "220 V", sortOrder: 0, isHighlight: true });
    if (g % 7 !== 0) {
      photos.push({
        catalogueItemId: id,
        sortOrder: 0,
        isPrimary: true,
        externalUrl: "https://cdn.example.com/widget.png",
        altText: "M5Perf widget photo",
      });
    }
    faqs.push({ catalogueItemId: id, question: "Is it sturdy?", answer: "Yes.", sortOrder: 0 });
  }
  await db.storeCatalogueSpec.createMany({ data: specs });
  if (photos.length) await db.storeCataloguePhoto.createMany({ data: photos });
  await db.storeCatalogueFaq.createMany({ data: faqs });

  // Governing cost records for the below-floor records (g % 20 === 2):
  // DP ₱2,000 against a ₱1,000 price clears nothing at divisor 0.95.
  const costData = [];
  for (let g = start; g < start + count; g++) {
    if (g % 20 !== 2) continue;
    costData.push({
      itemId: itemIdByIndex.get(g)!,
      batchId,
      supplierCode: `SUP-${RUN}`,
      normalizedMpn: `MPN-${RUN}-${g}`,
      dp: new Prisma.Decimal("2000.00"),
      quoteDate: dayOffset(-5),
      validUntil: dayOffset(20),
      status: "ACTIVE" as const,
      createdById: "m5perf-fixture",
    });
  }
  if (costData.length) await db.itemCostRecord.createMany({ data: costData });

  // Retired-slug collision: record 2 retired the slug record 3 now holds.
  if (start === 0) {
    await db.storeCatalogueSlugHistory.create({
      data: { catalogueItemId: seededIds[2]!, slug: `m5p-${RUN}-3`, consumedAt: null },
    });
  }

  // Price-bearing audit rows (40 days old) for even records: the
  // revalidation limb reads these.
  const auditData = [];
  for (let g = start; g < start + count; g++) {
    if (g % 2 !== 0) continue;
    auditData.push({
      userId: admin.id,
      entityType: "StoreCatalogueItem",
      entityId: seededIds[g]!,
      action: "update" as const,
      before: { sellingPrice: "900.00" },
      after: { sellingPrice: "1000.00" },
      at: dayOffset(-40),
    });
  }
  if (auditData.length) await db.auditLog.createMany({ data: auditData });
}

function makeCountingClient() {
  let count = 0;
  const client = new PrismaClient({
    datasourceUrl: process.env.DATABASE_URL,
    log: [{ emit: "event", level: "query" }],
  });
  (client as unknown as { $on: (e: string, cb: () => void) => void }).$on("query", () => {
    count += 1;
  });
  return { client, getCount: () => count, reset: () => { count = 0; } };
}

describe.skipIf(!hasDb)("store catalogue list performance (M5)", () => {
  const counting = makeCountingClient();

  beforeAll(async () => {
    admin = await makeUser("costs");
    await db.supplier.create({ data: { name: SUPPLIER_NAME, taxType: "VAT" } });
    const batch = await db.pricelistImportBatch.create({
      data: {
        supplierCode: `SUP-${RUN}`,
        vendorBrand: "Acme",
        sourceFileName: `m5perf-${RUN}.csv`,
        sourceFileHash: `hash-${RUN}-${tag()}`,
        listDate: dayOffset(-5),
        status: "APPLIED",
        createdById: admin.id,
      },
    });
    batchId = batch.id;
    const vocab = await getVocabularyEditorState();
    if (!vocab.slugs.includes(CAT)) {
      await saveVocabulary(admin as never, [...vocab.slugs, CAT], vocab.baseVersionId);
    }
    await seedBatch(0, 50);
  }, 120_000);

  afterAll(async () => {
    await counting.client.$disconnect();
    await db.$disconnect();
  });

  it("query count is constant as the seeded set grows 50 → 300, and verdicts match publishIssues", async () => {
    counting.reset();
    const t50start = Date.now();
    const rows50 = await listCatalogueRows({}, counting.client as never);
    const t50 = Date.now() - t50start;
    const queries50 = counting.getCount();
    const seeded50 = rows50.filter((r) => seededIds.slice(0, 50).includes(r.record.id));
    expect(seeded50.length).toBe(50);

    await seedBatch(50, 250);

    counting.reset();
    const t300start = Date.now();
    const rows = await listCatalogueRows({}, counting.client as never);
    const t300 = Date.now() - t300start;
    const queries300 = counting.getCount();

    // eslint-disable-next-line no-console
    console.log(`M5PERF queries50=${queries50} wall50ms=${t50} queries300=${queries300} wall300ms=${t300} totalRows=${rows.length}`);

    const seeded = rows.filter((r) => seededIds.includes(r.record.id));
    expect(seeded.length).toBe(300);

    // Constant work: the 300-record call may not spend materially more
    // queries than the 50-record call (pre-fix this grew ~8 per record).
    expect(queries300).toBeGreaterThan(0);
    expect(queries300).toBeLessThanOrEqual(queries50 + 10);
    expect(queries300).toBeLessThan(80);

    // Row shape intact.
    const sample = seeded.find((r) => r.record.id === seededIds[10])!;
    expect(sample.record).toHaveProperty("item");
    expect(sample.record._count).toEqual({ specs: 1, photos: 1 });
    expect(sample.issues).toHaveProperty("blocking");
    expect(sample.issues).toHaveProperty("warnings");
    expect(sample).toHaveProperty("collisionChip");
    expect(sample).toHaveProperty("lastChangedByName");
    expect(sample).toHaveProperty("lastPriceChangeAt");
    expect(sample).toHaveProperty("priceDueForRevalidation");

    // Ordering: updatedAt desc across the whole list.
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i - 1]!.record.updatedAt.getTime()).toBeGreaterThanOrEqual(rows[i]!.record.updatedAt.getTime());
    }

    // Filter semantics still applied post-computation.
    const withIssues = await listCatalogueRows({ hasIssues: true }, counting.client as never);
    expect(withIssues.every((r) => r.issues.blocking.length > 0)).toBe(true);
    expect(withIssues.some((r) => seededIds.includes(r.record.id))).toBe(true);

    // Semantics equality: list verdicts == single-record publishIssues
    // verdicts for a sample spanning every expensive limb.
    const sampleIndexes = [0, 1, 2, 3, 5, 7, 22, 42, 100, 101, 202, 299];
    const byId = new Map(seeded.map((r) => [r.record.id, r]));
    for (const g of sampleIndexes) {
      const row = byId.get(seededIds[g]!)!;
      const single = await svc.publishIssues(seededIds[g]!);
      expect(row.issues, `record index ${g}`).toEqual(single);
    }

    // Named verdicts for the special limbs.
    const codes = (g: number) => byId.get(seededIds[g]!)!.issues.blocking.map((i) => i.code);
    expect(codes(1)).toContain("sku_served_collision");
    expect(codes(0)).not.toContain("sku_served_collision");
    expect(codes(3)).toContain("slug_taken");
    expect(codes(2)).toContain("price_below_floor");
    expect(codes(5)).toContain("scrub_hit");
    expect(codes(7)).toContain("photo_missing");
  }, 120_000);
});
