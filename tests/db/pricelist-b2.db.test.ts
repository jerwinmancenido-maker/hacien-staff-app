// Pricelist plan S2 (build item B2) — importer staging, end to end.
//
// B2 is parse / staging / diff ONLY (phase map S2; plan §7A.2 B2):
// a staged import writes a private batch + staged rows and a diff
// report. It NEVER applies: no Item is created, no cost record is
// written, no catalogue field moves (apply is B3). This suite pins
// AT-I4 (exact-MPN match; name-only = suggestion; near-match listed;
// no auto-create) and AT-I5 (quote-born draft Items matched) against
// the real staging service, plus the staging guards: admin-only,
// same-hash refusal (§3.1.1(c)), and --dry-run writes nothing (the
// seed command's house discipline).

import { afterAll, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));

import { db } from "@/lib/db";
import { formatImportReport, pricelistImportStaging } from "@/lib/pricelist/import/stage";
import { PricelistRuleError } from "@/lib/pricelist/errors";
import { resolveQuoteCatalog } from "@/lib/services/quote-catalog";
import { makeUser, tag } from "./fixtures";

const hasDb = env.hasDb;
const TODAY = new Date("2027-01-10T00:00:00Z");
const HEADER = "Part Number,Description,DP,Quote Date,Valid Until,Stock\n";

function csvBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

async function stageCsv(
  actor: Awaited<ReturnType<typeof makeUser>>,
  text: string,
  overrides: Record<string, unknown> & { salt?: boolean } = {},
) {
  const { salt = true, ...rest } = overrides;
  // The same-hash guard keys on the file bytes, and this suite shares
  // one test DB across runs — salt each call's bytes with a unique
  // trailing section line (a lone cell parses as a section header and
  // yields no rows) so re-runs never trip the guard on their own
  // leftovers. The same-hash test itself opts out with salt: false.
  const body = salt ? `${text}RUN-${tag()},,,,\n` : text;
  return pricelistImportStaging.stage(
    {
      supplierCode: `CANON-${tag()}`,
      vendorBrand: "Canon",
      listDate: new Date("2027-01-05T00:00:00Z"),
      validUntil: new Date("2027-01-31T00:00:00Z"),
      sourceFileName: "canon-jan.csv",
      bytes: csvBytes(body),
      today: TODAY,
      ...rest,
    },
    actor,
  );
}

async function makeItem(overrides: Record<string, unknown> = {}) {
  const t = tag();
  return db.item.create({
    data: {
      name: `B2 Widget ${t}`,
      brand: "Canon",
      model: `W-${t}`,
      category: "Tools",
      sku: `B2-${t}`,
      unit: "pc",
      kind: "GOODS",
      active: true,
      ...overrides,
    },
  });
}

describe.skipIf(!hasDb)("pricelist B2 — staging writes a batch + staged rows, and nothing else", () => {
  it("stages a CSV: batch STAGED with counts, rows classified, audit written", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem({ sku: "C-EXV-280" });
    const report = await stageCsv(
      admin,
      HEADER +
        "C-EXV-280,Canon Toner 070,1600,2027-01-05,2027-01-31,On stock\n" +
        "NEW-1,Brand New Product,2500,2027-01-05,2027-01-31,\n",
    );
    expect(report.dryRun).toBe(false);
    expect(report.batchId).toBeTruthy();

    const batch = await db.pricelistImportBatch.findUniqueOrThrow({ where: { id: report.batchId! } });
    expect(batch.status).toBe("STAGED");
    expect(batch.newCount).toBe(1);
    expect(batch.sourceFileHash).toMatch(/^[0-9a-f]{64}$/);

    const rows = await db.pricelistImportRow.findMany({ where: { batchId: batch.id }, orderBy: { rowNumber: "asc" } });
    expect(rows).toHaveLength(2);
    expect(rows[0]!.classification).toBe("MATCHED_CHANGED"); // first record for this Item from this list
    expect(rows[0]!.matchedItemId).toBe(item.id);
    expect(rows[1]!.classification).toBe("CANDIDATE");

    const audits = await db.auditLog.findMany({
      where: { entityType: "PricelistImportBatch", entityId: batch.id },
    });
    expect(audits.length).toBeGreaterThanOrEqual(1);
    expect(audits[0]!.userId).toBe(admin.id);
  });

  it("creates NO Items and NO cost records — staging is not apply (B3's fence)", async () => {
    const admin = await makeUser("costs");
    const itemsBefore = await db.item.count();
    const recordsBefore = await db.itemCostRecord.count();
    await stageCsv(admin, HEADER + "FRESH-1,Never Seen Before,900,2027-01-05,2027-01-31,\n");
    expect(await db.item.count()).toBe(itemsBefore);
    expect(await db.itemCostRecord.count()).toBe(recordsBefore);
  });

  it("a dry run reports the same classes and writes nothing at all", async () => {
    const admin = await makeUser("costs");
    const batchesBefore = await db.pricelistImportBatch.count();
    const report = await stageCsv(admin, HEADER + "DRY-1,Dry Run Product,900,2027-01-05,2027-01-31,\n", {
      dryRun: true,
    });
    expect(report.dryRun).toBe(true);
    expect(report.batchId).toBeNull();
    expect(report.counts.CANDIDATE).toBe(1);
    expect(await db.pricelistImportBatch.count()).toBe(batchesBefore);
  });

  it("refuses a non-admin actor", async () => {
    const staff = await makeUser("staff");
    await expect(stageCsv(staff, HEADER + "X-1,Widget,100,2027-01-05,2027-01-31,\n")).rejects.toBeInstanceOf(
      PricelistRuleError,
    );
  });

  it("refuses a same-hash re-import, naming the first batch (§3.1.1(c))", async () => {
    const admin = await makeUser("costs");
    const text = HEADER + `HASH-${tag()},Hash Product,100,2027-01-05,2027-01-31,\n`;
    const first = await stageCsv(admin, text, { salt: false });
    await expect(stageCsv(admin, text, { salt: false })).rejects.toThrow(
      new RegExp(`duplicate of batch ${first.batchId}`, "i"),
    );
  });

  it("diffs against the previous APPLIED batch: price change, dates-only and removed rows", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `CANON-${tag()}`;
    const itemA = await makeItem({ sku: "DIFF-A" });
    const itemB = await makeItem({ sku: "DIFF-B" });
    const itemC = await makeItem({ sku: "DIFF-C" });
    const prev = await db.pricelistImportBatch.create({
      data: {
        supplierCode,
        vendorBrand: "Canon",
        sourceFileName: "canon-dec.csv",
        sourceFileHash: `prev-${tag()}`,
        listDate: new Date("2026-12-01T00:00:00Z"),
        validUntil: new Date("2026-12-31T00:00:00Z"),
        status: "APPLIED",
        createdById: admin.id,
        appliedById: admin.id,
        appliedAt: new Date("2026-12-02T00:00:00Z"),
      },
    });
    const mkRecord = (itemId: string, mpn: string, dp: string) =>
      db.itemCostRecord.create({
        data: {
          itemId,
          batchId: prev.id,
          supplierCode,
          normalizedMpn: mpn,
          dp,
          quoteDate: new Date("2026-12-01T00:00:00Z"),
          validUntil: new Date("2026-12-31T00:00:00Z"),
          createdById: admin.id,
        },
      });
    await mkRecord(itemA.id, "DIFFA", "100.00");
    await mkRecord(itemB.id, "DIFFB", "200.00");
    await mkRecord(itemC.id, "DIFFC", "300.00");

    const report = await stageCsv(
      admin,
      HEADER +
        "DIFF-A,Product A,120,2027-01-05,2027-01-31,\n" + // price change
        "DIFF-B,Product B,200,2027-01-05,2027-01-31,\n", // dates only
      { supplierCode },
    );
    const rows = await db.pricelistImportRow.findMany({ where: { batchId: report.batchId! } });
    const byClass = new Map(rows.map((r) => [r.classification, r]));
    expect(byClass.get("MATCHED_CHANGED")!.matchedItemId).toBe(itemA.id);
    expect(byClass.get("DATES_ONLY")!.matchedItemId).toBe(itemB.id);
    expect(byClass.get("REMOVED")!.matchedItemId).toBe(itemC.id);

    const batch = await db.pricelistImportBatch.findUniqueOrThrow({ where: { id: report.batchId! } });
    expect(batch.changedCount).toBe(1);
    expect(batch.datesOnlyCount).toBe(1);
    expect(batch.removedCount).toBe(1);
  });
});

describe.skipIf(!hasDb)("pricelist B2 — AT-I4 / AT-I5 matching against real Items", () => {
  it("AT-I5: a quote-born draft Item (auto-created by the quote resolver, hidden draft) is matched, not duplicated", async () => {
    const admin = await makeUser("costs");
    const t = tag();
    const sku = `QB-${t}`;
    const created = await db.$transaction(async (tx) => {
      const { resolved } = await resolveQuoteCatalog(
        tx,
        [
          {
            description: `Quote Born Toner ${t}`,
            kind: "GOODS",
            unit: "pc",
            unitPrice: "1500",
            newCatalog: { sku, brand: "Canon" },
          },
        ],
        { actorId: admin.id, quoteId: `b2-test-${t}` },
      );
      return resolved[0]!.itemId!;
    });
    const born = await db.item.findUniqueOrThrow({
      where: { id: created },
      include: { storeCatalogueItem: true },
    });
    expect(born.sku).toBe(sku);
    // The quote-born Item carries the hidden catalogue auto-draft (§5 of
    // the typed-product plan): it exists, unpublished — exactly the
    // population §3.1.1(a)(4) says matching must reach.
    expect(born.storeCatalogueItem?.publishedAt ?? null).toBeNull();

    const itemsBefore = await db.item.count();
    const report = await stageCsv(admin, HEADER + `${sku},Quote Born Toner ${t},1600,2027-01-05,2027-01-31,\n`);
    const rows = await db.pricelistImportRow.findMany({ where: { batchId: report.batchId! } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.matchedItemId).toBe(created);
    expect(await db.item.count()).toBe(itemsBefore);
  });

  it("AT-I4: name-only hit stages as SUGGESTED_MATCH and the report shows it as a suggestion", async () => {
    const admin = await makeUser("costs");
    const t = tag();
    const item = await makeItem({ name: `Suggestible Toner ${t}`, sku: `OTHER-${t}` });
    const report = await stageCsv(admin, HEADER + `NOMP-${t},Suggestible Toner ${t},800,2027-01-05,2027-01-31,\n`);
    const rows = await db.pricelistImportRow.findMany({ where: { batchId: report.batchId! } });
    expect(rows[0]!.classification).toBe("SUGGESTED_MATCH");
    expect(rows[0]!.matchedItemId).toBeNull();
    const text = formatImportReport(report);
    expect(text).toMatch(/suggestion/i);
    expect(text).toContain(item.name);
  });

  it("the report neutralises formula-leading text from the file (AT-I2, report surface)", async () => {
    const admin = await makeUser("costs");
    const report = await stageCsv(admin, HEADER + "EVIL-1,=2+5+cmd,100,2027-01-05,2027-01-31,\n");
    const text = formatImportReport(report);
    expect(text).not.toMatch(/^=2\+5\+cmd/m);
    expect(text).toContain("'=2+5+cmd");
  });
});

afterAll(async () => {
  await db.$disconnect();
});
