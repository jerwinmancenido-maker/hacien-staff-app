// Pricelist plan S1 (build item B1) — the private data model.
//
// The settled plan (pricelist-plan-FINAL-settled-2026-12-12.md §3.1,
// §3.3, §7A.2 B1) adds ERP-private pricelist tables: import batches,
// per-Item cost/source records, and committed-source designations. None
// of it may ever reach a public surface. This suite pins B1's three
// acceptance tests:
//   AT-D1 — private fields never appear in the public sync feed (the
//           feed is the one public path out of the catalogue; the scan
//           uses the plan §8.1 token discipline: the SKU's exact DP
//           value, the supplier code, the source file name, and the
//           private field names as JSON keys).
//   AT-D2 — designation records are audited and revocable.
//   (AT-D3, migration up/down on a clone, is a rehearsal recorded in
//   the S1 PR, not a vitest case.)
// It also pins the §11 item 4 data-model decisions: the review flag is
// a separate flag on the catalogue record (never a priceState), and
// price_valid_until lives on the catalogue record.

import { afterAll, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));

import { db } from "@/lib/db";
import { storeCatalogueService as svc } from "@/lib/store-catalogue";
import { getStoreCatalogFeed, type FeedRecord } from "@/lib/store-catalogue/sync-feed";
import { committedSourceDesignations } from "@/lib/pricelist/designations";
import { PricelistRuleError } from "@/lib/pricelist/errors";
import { clearReviewFlag, setReviewFlag } from "@/lib/pricelist/review-flag";
import { makeUser, tag } from "./fixtures";

const hasDb = env.hasDb;

async function makeBatch(overrides: Record<string, unknown> = {}) {
  const t = tag();
  return db.pricelistImportBatch.create({
    data: {
      supplierCode: `SUP-${t}`,
      vendorBrand: "Canon",
      sourceFileName: `canon-list-${t}.xlsx`,
      sourceFileHash: `hash-${t}`,
      listDate: new Date("2027-01-05T00:00:00Z"),
      validUntil: new Date("2027-01-31T00:00:00Z"),
      createdById: "b1-test",
      ...overrides,
    },
  });
}

async function makeItem(overrides: Record<string, unknown> = {}) {
  const t = tag();
  return db.item.create({
    data: {
      name: `Pricelist Widget ${t}`,
      brand: "Canon",
      model: `W-${t}`,
      category: "Tools",
      sku: `SKU-${t}`,
      unit: "pc",
      kind: "GOODS",
      active: true,
      ...overrides,
    },
  });
}

describe.skipIf(!hasDb)("pricelist B1 — batches and cost records persist privately", () => {
  it("a batch stores its counts and starts STAGED; a cost record starts ACTIVE", async () => {
    const batch = await makeBatch({ newCount: 12, changedCount: 3, conflictCount: 1 });
    expect(batch.status).toBe("STAGED");
    expect(batch.newCount).toBe(12);
    expect(batch.changedCount).toBe(3);
    expect(batch.datesOnlyCount).toBe(0);
    expect(batch.conflictCount).toBe(1);

    const item = await makeItem();
    const record = await db.itemCostRecord.create({
      data: {
        itemId: item.id,
        batchId: batch.id,
        supplierCode: batch.supplierCode,
        distributorPartCode: "DIST-PART-1",
        normalizedMpn: "CANON-WIDGET-1",
        dp: "123456.78",
        vatIncluded: true,
        vatUnsure: false,
        orderBasis: false,
        quoteDate: new Date("2027-01-05T00:00:00Z"),
        validUntil: new Date("2027-01-31T00:00:00Z"),
        createdById: "b1-test",
      },
    });
    expect(record.status).toBe("ACTIVE");
    expect(record.dp.toFixed(2)).toBe("123456.78");

    const fetched = await db.item.findUniqueOrThrow({
      where: { id: item.id },
      include: { costRecords: true },
    });
    expect(fetched.costRecords.map((r) => r.id)).toEqual([record.id]);
  });

  it("supplier holds-stock flag + hold length round-trip (K9, supplier level)", async () => {
    const t = tag();
    const supplier = await db.supplier.create({
      data: {
        name: `B1 Supplier ${t}`,
        taxType: "VAT",
        holdsStockWithoutPayment: true,
        stockHoldDays: 1,
      },
    });
    const fetched = await db.supplier.findUniqueOrThrow({ where: { id: supplier.id } });
    expect(fetched.holdsStockWithoutPayment).toBe(true);
    expect(fetched.stockHoldDays).toBe(1);
  });

  it("price_valid_until and the staff-set quantity maximum live on the catalogue record", async () => {
    const item = await makeItem();
    const record = await svc.createRecord({ itemId: item.id } as never, await makeUser("costs"));
    const until = new Date("2027-01-20T00:00:00Z");
    await db.storeCatalogueItem.update({
      where: { id: record.id },
      data: { priceValidUntil: until, maxOrderQuantity: 5 },
    });
    const fetched = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    expect(fetched.priceValidUntil?.toISOString()).toBe(until.toISOString());
    expect(fetched.maxOrderQuantity).toBe(5);
    // The review flag defaults off and is NOT a priceState.
    expect(fetched.reviewFlag).toBe(false);
    expect(fetched.priceState).toBe("ON_QUOTATION");
  });
});

describe.skipIf(!hasDb)("pricelist B1 — review flag primitives (§3.1.2, §11 item 4)", () => {
  it("set then clear moves only the flag fields", async () => {
    const item = await makeItem();
    const actor = await makeUser("costs");
    const record = await svc.createRecord({ itemId: item.id } as never, actor);
    const batch = await makeBatch();

    await db.$transaction(async (tx) => {
      await setReviewFlag(tx, record.id, batch.id);
    });
    let fetched = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    expect(fetched.reviewFlag).toBe(true);
    expect(fetched.reviewFlagBatchId).toBe(batch.id);
    expect(fetched.reviewFlaggedAt).not.toBeNull();
    // Setting the flag never touches the price state — demotion is a
    // separate act (B3/B5), never a side effect of the flag itself.
    expect(fetched.priceState).toBe("ON_QUOTATION");

    await db.$transaction(async (tx) => {
      await clearReviewFlag(tx, record.id);
    });
    fetched = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    expect(fetched.reviewFlag).toBe(false);
    expect(fetched.reviewFlagBatchId).toBeNull();
    expect(fetched.reviewFlaggedAt).toBeNull();
  });
});

describe.skipIf(!hasDb)("pricelist B1 — AT-D2 designations are audited and revocable", () => {
  it("designate writes the record and an audit row; a second active designation is refused", async () => {
    const admin = await makeUser("costs");
    const batch = await makeBatch();
    const created = await committedSourceDesignations.designate(
      { batchId: batch.id, evidenceRef: "main chat 2026-12-13 00:16 PHT", scope: "all rows" },
      admin,
    );
    expect(created.designatedById).toBe(admin.id);
    expect(created.revokedAt).toBeNull();

    const audits = await db.auditLog.findMany({
      where: { entityType: "CommittedSourceDesignation", entityId: created.id, action: "create" },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]!.userId).toBe(admin.id);

    const active = await committedSourceDesignations.activeForBatch(batch.id);
    expect(active?.id).toBe(created.id);

    await expect(
      committedSourceDesignations.designate(
        { batchId: batch.id, evidenceRef: "again", scope: "all rows" },
        admin,
      ),
    ).rejects.toBeInstanceOf(PricelistRuleError);
  });

  it("revoke stamps the revocation, writes an audit row, and frees the batch for a new designation", async () => {
    const admin = await makeUser("costs");
    const batch = await makeBatch();
    const created = await committedSourceDesignations.designate(
      { batchId: batch.id, evidenceRef: "main chat 2026-12-13 00:16 PHT", scope: "all rows" },
      admin,
    );
    const revoked = await committedSourceDesignations.revoke(created.id, admin, "List superseded by the February list.");
    expect(revoked.revokedById).toBe(admin.id);
    expect(revoked.revokedAt).not.toBeNull();
    expect(revoked.revokeReason).toContain("superseded");

    const audits = await db.auditLog.findMany({
      where: { entityType: "CommittedSourceDesignation", entityId: created.id, action: "update" },
    });
    expect(audits).toHaveLength(1);

    expect(await committedSourceDesignations.activeForBatch(batch.id)).toBeNull();
    await expect(
      committedSourceDesignations.revoke(created.id, admin, "again"),
    ).rejects.toBeInstanceOf(PricelistRuleError);

    const redesignated = await committedSourceDesignations.designate(
      { batchId: batch.id, evidenceRef: "main chat 2026-12-14 09:00 PHT", scope: "all rows" },
      admin,
    );
    expect(redesignated.id).not.toBe(created.id);
  });

  it("a non-admin cannot designate (the act is recorded by an admin on Jerwin's word, §3.3)", async () => {
    const staff = await makeUser("staff");
    const batch = await makeBatch();
    await expect(
      committedSourceDesignations.designate(
        { batchId: batch.id, evidenceRef: "main chat", scope: "all rows" },
        staff,
      ),
    ).rejects.toBeInstanceOf(PricelistRuleError);
    expect(await committedSourceDesignations.activeForBatch(batch.id)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// AT-D1 — the leak scan over the public sync feed.
// ---------------------------------------------------------------------------

const tempDirs: string[] = [];
afterAll(async () => {
  for (const dir of tempDirs) await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
});

type CounterSnap = { epoch: string; value: bigint; floorSeq: bigint };
async function snapshotCounter(): Promise<CounterSnap> {
  const c = await db.storeCatalogueSyncCounter.findUniqueOrThrow({ where: { id: "singleton" } });
  return { epoch: c.epoch, value: c.value, floorSeq: c.floorSeq };
}
async function restoreCounter(snap: CounterSnap): Promise<void> {
  const maxEntry = await db.storeCatalogueItem.aggregate({ _max: { syncSeq: true } });
  const maxChange = await db.storeCatalogueChange.aggregate({ _max: { syncSeq: true } });
  const head = [snap.value, maxEntry._max.syncSeq ?? 0n, maxChange._max.syncSeq ?? 0n].reduce((a, b) => (a > b ? a : b));
  await db.storeCatalogueSyncCounter.update({
    where: { id: "singleton" },
    data: { epoch: snap.epoch, value: head, floorSeq: snap.floorSeq },
  });
}

async function fullSync(dir: string): Promise<FeedRecord[]> {
  const changes: FeedRecord[] = [];
  let since: string | null = null;
  for (let page = 0; page < 100; page++) {
    const res = await getStoreCatalogFeed({ since, limit: 500, dir });
    if (res.type !== "ok") throw new Error(`full sync refused on page ${page}`);
    changes.push(...res.data.changes);
    if (!res.data.hasMore) return changes;
    since = res.data.cursor;
  }
  throw new Error("full sync did not terminate");
}

describe.skipIf(!hasDb)("pricelist B1 — AT-D1 private data never reaches the sync feed", () => {
  it("a served record backed by cost records and a designation leaks no private token", async () => {
    const admin = await makeUser("costs");
    const snap = await snapshotCounter();
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pricelist-b1-leak-"));
    tempDirs.push(dir);
    try {
      const item = await makeItem();
      const record = await svc.createRecord(
        {
          itemId: item.id,
          publicShortDescription: "A sturdy widget for everyday work.",
          publicLongDescription: "The long story of the widget.",
          storeCategorySlug: "tools",
          seoTitle: "Canon Widget — HACIEN",
          seoDescription: "Buy the Canon widget from HACIEN.",
          availability: "ORDERABLE",
          priceState: "INDICATIVE",
          sellingPrice: "1500.00",
          productSlug: `widget-${tag()}`,
        } as never,
        admin,
      );
      await svc.upsertPhoto(
        record.id,
        { storageKey: `c${tag()}${tag()}${tag()}${tag()}`, altText: "The widget on a bench", mime: "image/jpeg" },
        admin,
      );
      const pub = await svc.explicitPublish(record.id, admin);
      expect(pub.published).toBe(true);

      // Attach the private side: a batch, a cost record carrying a
      // distinctive DP, and an active committed-source designation.
      const batch = await makeBatch({ supplierCode: `ZZLEAK-${tag()}`, sourceFileName: `zzleak-${tag()}.xlsx` });
      await db.itemCostRecord.create({
        data: {
          itemId: item.id,
          batchId: batch.id,
          supplierCode: batch.supplierCode,
          distributorPartCode: "ZZLEAK-PART",
          normalizedMpn: "ZZLEAK-MPN",
          dp: "123456.78",
          quoteDate: new Date("2027-01-05T00:00:00Z"),
          validUntil: new Date("2027-01-31T00:00:00Z"),
          createdById: "b1-test",
        },
      });
      await committedSourceDesignations.designate(
        { batchId: batch.id, evidenceRef: "zzleak evidence ref", scope: "all rows" },
        admin,
      );

      const changes = await fullSync(dir);
      const mine = changes.filter((c) => c.lifecycle === "live" && c.sku === item.sku);
      expect(mine).toHaveLength(1); // the scan below is not vacuous

      const wire = JSON.stringify(changes);
      // The SKU's exact DP, in every formatting the plan names.
      expect(wire).not.toContain("123456.78");
      expect(wire).not.toContain("123,456.78");
      expect(wire).not.toContain("12345678");
      // Supplier code, source file name, part codes.
      expect(wire).not.toContain(batch.supplierCode);
      expect(wire).not.toContain(batch.sourceFileName);
      expect(wire).not.toContain("ZZLEAK");
      // Private field names as JSON keys (§8.1 token set).
      for (const key of ['"dp":', '"cost":', '"dealer":', '"margin":', '"supplier":', '"sourceFile', '"validUntil":', '"vatUnsure":', '"priceValidUntil":', '"reviewFlag', '"maxOrderQuantity":']) {
        expect(wire).not.toContain(key);
      }
    } finally {
      await restoreCounter(snap);
    }
  });
});

// ---------------------------------------------------------------------------
// §3.3 one-active invariant under concurrency (fix round on PR #566).
// designate() serialises on the batch row (FOR UPDATE) before its
// active-designation check, and revoke() takes the same lock and re-reads
// under it — these pins hold the invariant against racing calls, the way
// the scenario hunt probed it (5/5 rounds double-designated pre-fix).
// ---------------------------------------------------------------------------

describe.skipIf(!hasDb)("pricelist B1 — designation concurrency (§3.3 one-active invariant)", () => {
  it("two concurrent designate() calls on one batch: exactly one succeeds, exactly one active designation remains", async () => {
    const admin = await makeUser("costs");
    // Three rounds on fresh batches: the race is timing-shaped, so one
    // lucky round must not be able to carry this pin on broken code.
    for (let round = 0; round < 3; round++) {
      const batch = await makeBatch();
      const attempt = () =>
        committedSourceDesignations.designate(
          { batchId: batch.id, evidenceRef: "main chat 2026-12-13 00:16 PHT", scope: "all rows" },
          admin,
        );
      const results = await Promise.allSettled([attempt(), attempt()]);
      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r) => r.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(PricelistRuleError);
      const activeRows = await db.committedSourceDesignation.count({
        where: { batchId: batch.id, revokedAt: null },
      });
      expect(activeRows).toBe(1);
      const active = await committedSourceDesignations.activeForBatch(batch.id);
      expect(active?.id).toBe((fulfilled[0] as PromiseFulfilledResult<{ id: string }>).value.id);
    }
  });

  it("designate racing revoke on one batch serialises: never two active, never a designation over a live one", async () => {
    const admin = await makeUser("costs");
    const batch = await makeBatch();
    const original = await committedSourceDesignations.designate(
      { batchId: batch.id, evidenceRef: "main chat 2026-12-13 00:16 PHT", scope: "all rows" },
      admin,
    );
    const [designateResult, revokeResult] = await Promise.allSettled([
      committedSourceDesignations.designate(
        { batchId: batch.id, evidenceRef: "main chat 2026-12-13 01:00 PHT", scope: "all rows" },
        admin,
      ),
      committedSourceDesignations.revoke(original.id, admin, "List superseded."),
    ]);
    // The revoke always lands; the designate lands only if it serialised
    // after the revoke — either serial order is legal, a double-active
    // state is not.
    expect(revokeResult.status).toBe("fulfilled");
    const activeRows = await db.committedSourceDesignation.count({
      where: { batchId: batch.id, revokedAt: null },
    });
    if (designateResult.status === "fulfilled") {
      expect(activeRows).toBe(1);
      const active = await committedSourceDesignations.activeForBatch(batch.id);
      expect(active?.id).toBe(designateResult.value.id);
    } else {
      expect(designateResult.reason).toBeInstanceOf(PricelistRuleError);
      expect(activeRows).toBe(0);
    }
    const originalNow = await db.committedSourceDesignation.findUnique({ where: { id: original.id } });
    expect(originalNow?.revokedAt).not.toBeNull();
  });

  it("two concurrent revoke() calls on one designation: one succeeds, the loser is refused as already revoked", async () => {
    const admin = await makeUser("costs");
    const batch = await makeBatch();
    const created = await committedSourceDesignations.designate(
      { batchId: batch.id, evidenceRef: "main chat 2026-12-13 00:16 PHT", scope: "all rows" },
      admin,
    );
    const results = await Promise.allSettled([
      committedSourceDesignations.revoke(created.id, admin, "First revocation."),
      committedSourceDesignations.revoke(created.id, admin, "Second revocation."),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(PricelistRuleError);
    const audits = await db.auditLog.findMany({
      where: { entityType: "CommittedSourceDesignation", entityId: created.id, action: "update" },
    });
    expect(audits).toHaveLength(1);
  });
});
