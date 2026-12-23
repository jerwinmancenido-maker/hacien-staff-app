// Pricelist plan S5 (build item B5) — §5.1 freshness, event demotion,
// the §3.1.2 review-and-restore act, and the §3.1.1(a)(5) bulk-confirm
// act, against the test database.
//
// Pins:
//   AT-S2 (service half) — a FIRM restore is refused unless EVERY
//     governing record sits on a committed list; a price INCREASE on
//     restore needs the same committed footing (§3.1.2).
//   AT-S4 — apply, rollback AND designation revoke demote immediately,
//     in the same transaction as the event (apply/rollback are B3's
//     AT-A6; the revoke limb lands here, §3.3 + §5.3 step 1).
//   The §3.1.2 restore act — floor + readiness gates, one audit row
//     per restored Item, price_valid_until re-stamped on re-confirm.
//   The dates-only boundary (carried item from S3/S4): a DATES_ONLY
//     row whose dates move a record back inside the governing window
//     is still NOT affected — §3.1.2's fast path — while a real DP
//     change in the same shape still demotes.
//   The §3.1.1(a)(5) bulk-confirm — one action confirms many exact-MPN
//     matches, an audit row each; everything else is recorded as a
//     skip decision in the same review.
//   price_valid_until writers — the G-2 attach and a manual catalogue
//     price save both stamp the K5 horizon.

import { describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));

import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { storeCatalogueService as svc } from "@/lib/store-catalogue";
import { pricelistImportStaging } from "@/lib/pricelist/import/stage";
import { pricelistApply, type ApplyDecisions, type RowDecision } from "@/lib/pricelist/apply";
import { committedSourceDesignations } from "@/lib/pricelist/designations";
import { pricelistFreshness, computePriceValidUntil } from "@/lib/pricelist/freshness";
import { pricelistRestore } from "@/lib/pricelist/restore";
import { pricelistLineage } from "@/lib/pricelist/lineage";
import { pricelistConfirm } from "@/lib/pricelist/confirm";
import { PricelistRuleError } from "@/lib/pricelist/errors";
import { makeUser, tag } from "./fixtures";

const hasDb = env.hasDb;
const pesos = (v: unknown): string | null => (v == null ? null : new Prisma.Decimal(String(v)).toFixed(2));
const TODAY = new Date("2027-01-10T00:00:00Z");
const HEADER = "Part Number,Description,DP,Quote Date,Valid Until,Stock\n";

async function makeItem(overrides: Record<string, unknown> = {}) {
  const t = tag();
  return db.item.create({
    data: {
      name: `B5 Widget ${t}`,
      brand: "Canon",
      model: `W-${t}`,
      category: "Tools",
      sku: `B5-${t}`,
      unit: "pc",
      kind: "GOODS",
      active: true,
      ...overrides,
    },
  });
}

async function stageCsv(
  actor: Awaited<ReturnType<typeof makeUser>>,
  text: string,
  overrides: Record<string, unknown> = {},
) {
  return pricelistImportStaging.stage(
    {
      supplierCode: `CANON-${tag()}`,
      vendorBrand: "Canon",
      listDate: new Date("2027-01-05T00:00:00Z"),
      validUntil: new Date("2027-01-31T00:00:00Z"),
      sourceFileName: "canon-jan.csv",
      bytes: new TextEncoder().encode(`${text}RUN-${tag()},,,,,\n`),
      today: TODAY,
      ...overrides,
    },
    actor,
  );
}

type StagedRow = Awaited<ReturnType<typeof rowsOf>>[number];
async function rowsOf(batchId: string) {
  return db.pricelistImportRow.findMany({
    where: { batchId },
    orderBy: [{ rowNumber: "asc" }, { createdAt: "asc" }],
  });
}

function defaultDecisions(rows: StagedRow[], overrides: Record<string, Partial<RowDecision>> = {}): ApplyDecisions {
  const out: RowDecision[] = [];
  for (const row of rows) {
    const base: RowDecision = { rowId: row.id, action: "apply" };
    switch (row.classification) {
      case "REJECTED":
      case "MATCHED_UNCHANGED":
        base.action = "skip";
        break;
      case "CANDIDATE":
      case "NEAR_MATCH":
        base.createItem = { unit: "pc" };
        break;
      case "SUGGESTED_MATCH": {
        const s = (row.suggestions as { itemId: string }[] | null)?.[0];
        if (s) base.attachToItemId = s.itemId;
        break;
      }
      default:
        break;
    }
    out.push({ ...base, ...(overrides[row.id] ?? {}) });
  }
  return { rows: out };
}

async function reviewAndApply(
  actor: Awaited<ReturnType<typeof makeUser>>,
  batchId: string,
  decisions: ApplyDecisions,
  today: Date = TODAY,
) {
  await pricelistApply.reviewBatch(batchId, decisions, actor);
  return pricelistApply.applyBatch(batchId, decisions, actor, { today });
}

/** Make a catalogue record genuinely publish-ready (the readiness
 * gate's facts: photo with alt text, public copy, category, SEO pair,
 * slug) so a restore's readiness limb can pass for a published row. */
async function makeReady(
  actor: Awaited<ReturnType<typeof makeUser>>,
  catId: string,
  item: Awaited<ReturnType<typeof makeItem>>,
) {
  await svc.updateRecord(
    catId,
    {
      publicShortDescription: "A B5 test widget.",
      storeCategorySlug: "tools",
      seoTitle: "B5 Widget",
      seoDescription: "B5 widget used by the pricelist restore tests.",
      productSlug: item.sku!.toLowerCase(),
    },
    actor,
  );
  await db.storeCataloguePhoto.create({
    data: {
      catalogueItemId: catId,
      externalUrl: "https://example.invalid/widget.jpg",
      altText: "Widget photo",
      isPrimary: true,
      sortOrder: 0,
    },
  });
}

async function catOf(itemId: string) {
  return db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId } });
}

/** Stage + (optionally) designate + apply a one-row list whose row
 * matches `item` by MPN (item.sku). Returns the batch. */
async function applyListFor(
  actor: Awaited<ReturnType<typeof makeUser>>,
  item: Awaited<ReturnType<typeof makeItem>>,
  opts: {
    dp: string;
    quoteDate: string;
    validUntil: string;
    designate?: boolean;
    firm?: boolean;
    today?: Date;
    listDate?: string;
    supplierCode?: string;
  },
) {
  const staged = await stageCsv(
    actor,
    HEADER + `${item.sku!},Widget,${opts.dp},${opts.quoteDate},${opts.validUntil},In stock\n`,
    {
      listDate: new Date(`${opts.listDate ?? opts.quoteDate}T00:00:00Z`),
      ...(opts.supplierCode ? { supplierCode: opts.supplierCode } : {}),
    },
  );
  if (opts.designate) {
    await committedSourceDesignations.designate(
      { batchId: staged.batchId!, evidenceRef: "B5 fixture — designation on record", scope: "all rows" },
      actor,
    );
  }
  const rows = await rowsOf(staged.batchId!);
  const decisions = defaultDecisions(rows, {
    [rows[0]!.id]: opts.firm ? { firm: true } : {},
  });
  await reviewAndApply(actor, staged.batchId!, decisions, opts.today ?? TODAY);
  return db.pricelistImportBatch.findUniqueOrThrow({ where: { id: staged.batchId! } });
}

describe.skipIf(!hasDb)("pricelist B5 — AT-S4: revoking a designation flags and demotes dependents in the same act", () => {
  it("a published priced dependent demotes; an unpublished dependent is flagged only", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    await svc.createRecord({ itemId: item.id }, admin);
    const batch = await applyListFor(admin, item, {
      dp: "2000",
      quoteDate: "2027-01-05",
      validUntil: "2027-01-31",
      designate: true,
      firm: true,
    });
    let cat = await catOf(item.id);
    expect(cat.priceState).toBe("FIRM");
    expect(pesos(cat.sellingPrice)).toBe("2570.00");
    // B5: the attach stamps the K5 horizon — set 2027-01-10, +15 days
    // beats the February refresh and the supplier valid_until.
    expect(cat.priceValidUntil?.toISOString()).toBe("2027-01-25T00:00:00.000Z");
    await db.storeCatalogueItem.update({ where: { id: cat.id }, data: { publishedAt: new Date("2027-01-10T00:00:00Z") } });

    // A second dependent of the same batch, priced but unpublished.
    const item2 = await makeItem();
    const cat2 = await svc.createRecord({ itemId: item2.id }, admin);
    await db.itemCostRecord.create({
      data: {
        itemId: item2.id,
        batchId: batch.id,
        supplierCode: batch.supplierCode,
        normalizedMpn: `MPN-${tag()}`,
        dp: "1500.00",
        quoteDate: new Date("2027-01-05T00:00:00Z"),
        validUntil: new Date("2027-01-31T00:00:00Z"),
        status: "ACTIVE",
        createdById: admin.id,
      },
    });
    await svc.updateRecord(cat2.id, { sellingPrice: "2000.00", priceState: "INDICATIVE" }, admin);

    const designation = await committedSourceDesignations.activeForBatch(batch.id);
    expect(designation).not.toBeNull();
    await committedSourceDesignations.revoke(designation!.id, admin, "B5 AT-S4 fixture revocation");

    cat = await catOf(item.id);
    expect(cat.reviewFlag).toBe(true);
    expect(cat.reviewFlagBatchId).toBe(batch.id);
    expect(cat.sellingPrice).toBeNull();
    expect(cat.priceState).toBe("ON_QUOTATION");

    const cat2After = await catOf(item2.id);
    expect(cat2After.reviewFlag).toBe(true);
    expect(pesos(cat2After.sellingPrice)).toBe("2000.00");
    expect(cat2After.priceState).toBe("INDICATIVE");
  });
});

describe.skipIf(!hasDb)("pricelist B5 — the classifier over real rows (AT-S1/S2, DB loader)", () => {
  it("firm eligibility follows the designation; the state follows the records", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    await svc.createRecord({ itemId: item.id }, admin);
    const batch = await applyListFor(admin, item, {
      dp: "2000",
      quoteDate: "2027-01-05",
      validUntil: "2027-01-31",
      designate: true,
      firm: true,
    });
    const fresh = await pricelistFreshness.classifyItem(item.id, { today: new Date("2027-01-12T00:00:00Z") });
    expect(fresh.itemState).toBe("FRESH");
    expect(fresh.governingDp?.toFixed(2)).toBe("2000.00");
    expect(fresh.firmEligible).toBe(true);

    const designation = await committedSourceDesignations.activeForBatch(batch.id);
    await committedSourceDesignations.revoke(designation!.id, admin, "B5 loader fixture");
    const after = await pricelistFreshness.classifyItem(item.id, { today: new Date("2027-01-12T00:00:00Z") });
    expect(after.firmEligible).toBe(false);
    expect(after.mappedPriceState).toBe("ON_QUOTATION"); // review-flagged by the revoke
  });
});

describe.skipIf(!hasDb)("pricelist B5 — §3.1.2 review-and-restore (AT-S2 + the restore gates)", () => {
  it("the queue shows old/new figures; restore is gated by floor, committed footing, then lands with its own audit row", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const supplierCode = `CANON-${tag()}`;
    const created = await svc.createRecord({ itemId: item.id }, admin);
    await makeReady(admin, created.id, item);
    await applyListFor(admin, item, { dp: "2000", quoteDate: "2027-01-05", validUntil: "2027-01-31", supplierCode });
    let cat = await catOf(item.id);
    expect(pesos(cat.sellingPrice)).toBe("2570.00"); // INDICATIVE attach
    await db.storeCatalogueItem.update({ where: { id: cat.id }, data: { publishedAt: new Date("2027-01-10T00:00:00Z") } });

    // A second list raises the DP 2,000 → 3,000: affected → demote + flag.
    const batch2 = await applyListFor(admin, item, {
      dp: "3000",
      quoteDate: "2027-01-08",
      validUntil: "2027-02-28",
      listDate: "2027-01-08",
      supplierCode,
    });
    cat = await catOf(item.id);
    expect(cat.reviewFlag).toBe(true);
    expect(cat.reviewFlagBatchId).toBe(batch2.id);
    expect(cat.sellingPrice).toBeNull();

    const queue = await pricelistRestore.listReviewQueue(batch2.id, { today: new Date("2027-01-12T00:00:00Z") });
    expect(queue).toHaveLength(1);
    const row = queue[0]!;
    expect(row.itemId).toBe(item.id);
    expect(row.oldGoverningDp).toBe("2000.00");
    expect(row.newGoverningDp).toBe("3000.00");
    expect(row.oldProposedPrice).toBe("2570.00");
    expect(row.newProposedPrice).toBe("3850.00");
    expect(row.floorPrice).toBe("3157.90");
    expect(row.proposedClearsFloor).toBe(true);
    expect(row.committed).toBe(false);
    expect(row.freshnessState).toBe("FRESH");
    expect(row.beforePrice).toBe("2570.00");

    const restoreOpts = { today: new Date("2027-01-12T00:00:00Z") };
    // Below the new floor (3,000 ÷ 0.95 = 3,157.90): refused.
    await expect(
      pricelistRestore.restore(batch2.id, [{ itemId: item.id, price: "2570.00" }], admin, restoreOpts),
    ).rejects.toBeInstanceOf(PricelistRuleError);
    // The proposed price is an INCREASE over ₱2,570 on an uncommitted
    // list: refused (AT-S2's family — increases need committed footing).
    await expect(
      pricelistRestore.restore(batch2.id, [{ itemId: item.id }], admin, restoreOpts),
    ).rejects.toThrow(/committed/i);
    // FIRM on an uncommitted list: refused outright (AT-S2).
    await expect(
      pricelistRestore.restore(batch2.id, [{ itemId: item.id, firm: true }], admin, restoreOpts),
    ).rejects.toThrow(/committed/i);
    cat = await catOf(item.id);
    expect(cat.reviewFlag).toBe(true); // nothing moved

    // Designate the second list: the same restore now lands.
    await committedSourceDesignations.designate(
      { batchId: batch2.id, evidenceRef: "B5 fixture — designation on record", scope: "all rows" },
      admin,
    );
    const auditsBefore = await db.auditLog.count({ where: { entityType: "StoreCatalogueItem", entityId: cat.id } });
    const result = await pricelistRestore.restore(batch2.id, [{ itemId: item.id }], admin, restoreOpts);
    expect(result.restored).toHaveLength(1);
    cat = await catOf(item.id);
    expect(cat.reviewFlag).toBe(false);
    expect(pesos(cat.sellingPrice)).toBe("3850.00");
    expect(cat.priceState).toBe("INDICATIVE");
    // Re-confirmation re-stamps the horizon: set 2027-01-12 → +15 days.
    expect(cat.priceValidUntil?.toISOString()).toBe("2027-01-27T00:00:00.000Z");
    const auditsAfter = await db.auditLog.count({ where: { entityType: "StoreCatalogueItem", entityId: cat.id } });
    expect(auditsAfter).toBe(auditsBefore + 1); // its own audit row
  });

  it("a FIRM restore lands on a committed list; a bulk restore writes one audit row per Item and refuses as a whole", async () => {
    const admin = await makeUser("costs");
    const items: Awaited<ReturnType<typeof makeItem>>[] = [];
    for (let i = 0; i < 2; i++) {
      const item = await makeItem();
      items.push(item);
      const created = await svc.createRecord({ itemId: item.id }, admin);
      await makeReady(admin, created.id, item);
      await applyListFor(admin, item, { dp: "2000", quoteDate: "2027-01-05", validUntil: "2027-01-31", designate: true, firm: true });
      const cat = await catOf(item.id);
      await db.storeCatalogueItem.update({ where: { id: cat.id }, data: { publishedAt: new Date("2027-01-10T00:00:00Z") } });
    }
    // One shared second list demotes both (two rows, one batch).
    const staged = await stageCsv(
      admin,
      HEADER +
        items.map((i) => `${i.sku!},Widget,2400,2027-01-08,2027-02-28,In stock\n`).join(""),
      { listDate: new Date("2027-01-08T00:00:00Z") },
    );
    await committedSourceDesignations.designate(
      { batchId: staged.batchId!, evidenceRef: "B5 fixture — designation on record", scope: "all rows" },
      admin,
    );
    const rows = await rowsOf(staged.batchId!);
    await reviewAndApply(admin, staged.batchId!, defaultDecisions(rows));
    for (const item of items) {
      const cat = await catOf(item.id);
      expect(cat.reviewFlag).toBe(true);
      expect(cat.sellingPrice).toBeNull();
    }
    const restoreOpts = { today: new Date("2027-01-12T00:00:00Z") };
    // A mixed bulk call with one below-floor row refuses as a whole.
    await expect(
      pricelistRestore.restore(
        staged.batchId!,
        [
          { itemId: items[0]!.id, firm: true },
          { itemId: items[1]!.id, price: "100.00" },
        ],
        admin,
        restoreOpts,
      ),
    ).rejects.toBeInstanceOf(PricelistRuleError);
    for (const item of items) {
      expect((await catOf(item.id)).reviewFlag).toBe(true);
    }
    // The clean bulk FIRM restore lands both, one audit row each.
    const counts = new Map<string, number>();
    for (const item of items) {
      const cat = await catOf(item.id);
      counts.set(item.id, await db.auditLog.count({ where: { entityType: "StoreCatalogueItem", entityId: cat.id } }));
    }
    const result = await pricelistRestore.restore(
      staged.batchId!,
      items.map((item) => ({ itemId: item.id, firm: true })),
      admin,
      restoreOpts,
    );
    expect(result.restored).toHaveLength(2);
    for (const item of items) {
      const cat = await catOf(item.id);
      expect(cat.reviewFlag).toBe(false);
      expect(cat.priceState).toBe("FIRM");
      expect(pesos(cat.sellingPrice)).toBe("3080.00"); // 2,400 ÷ 0.78 → ₱3,080
      const after = await db.auditLog.count({ where: { entityType: "StoreCatalogueItem", entityId: cat.id } });
      expect(after).toBe((counts.get(item.id) ?? 0) + 1);
    }
  });

  it("a flagged unpublished Item restores by clearing the flag — no price is forced onto it", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const supplierCode = `CANON-${tag()}`;
    await svc.createRecord({ itemId: item.id }, admin);
    await applyListFor(admin, item, { dp: "2000", quoteDate: "2027-01-05", validUntil: "2027-01-31", supplierCode });
    const batch2 = await applyListFor(admin, item, {
      dp: "3000",
      quoteDate: "2027-01-08",
      validUntil: "2027-02-28",
      listDate: "2027-01-08",
      supplierCode,
    });
    let cat = await catOf(item.id);
    expect(cat.reviewFlag).toBe(true);
    expect(pesos(cat.sellingPrice)).toBe("2570.00"); // unpublished: flagged, price untouched
    const result = await pricelistRestore.restore(
      batch2.id,
      [{ itemId: item.id, price: null }],
      admin,
      { today: new Date("2027-01-12T00:00:00Z") },
    );
    expect(result.restored).toHaveLength(1);
    cat = await catOf(item.id);
    expect(cat.reviewFlag).toBe(false);
    expect(pesos(cat.sellingPrice)).toBe("2570.00");
  });
});

describe.skipIf(!hasDb)("pricelist B5 — the dates-only boundary, reconciled (carried item)", () => {
  it("a DATES_ONLY row that moves a record back inside the governing window is NOT affected; a DP change still is", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const supplierCode = `CANON-${tag()}`;
    await svc.createRecord({ itemId: item.id }, admin);
    const batch1 = await applyListFor(admin, item, { dp: "2000", quoteDate: "2027-01-05", validUntil: "2027-01-31", supplierCode });
    let cat = await catOf(item.id);
    // The first apply flags the Item (record-added is affected). The
    // person reviews it — through B5's own restore act — and the
    // listing is published with its attached price.
    expect(cat.reviewFlag).toBe(true);
    await pricelistRestore.restore(batch1.id, [{ itemId: item.id, price: null }], admin, { today: TODAY });
    cat = await catOf(item.id);
    expect(cat.reviewFlag).toBe(false);
    await db.storeCatalogueItem.update({ where: { id: cat.id }, data: { publishedAt: new Date("2027-01-10T00:00:00Z") } });

    // By 2027-02-05 the first record's valid_until (2027-01-31) has
    // passed — outside the governing window. The new list carries the
    // same DP and flags with both dates moved forward: DATES_ONLY.
    const staged = await stageCsv(
      admin,
      HEADER + `${item.sku!},Widget,2000,2027-02-01,2027-03-31,In stock\n`,
      {
        listDate: new Date("2027-02-01T00:00:00Z"),
        validUntil: new Date("2027-03-31T00:00:00Z"),
        supplierCode,
        today: new Date("2027-02-05T00:00:00Z"),
      },
    );
    const rows = await rowsOf(staged.batchId!);
    expect(rows[0]!.classification).toBe("DATES_ONLY");
    await reviewAndApply(admin, staged.batchId!, defaultDecisions(rows), new Date("2027-02-05T00:00:00Z"));
    cat = await catOf(item.id);
    // §3.1.2's fast path: not affected — no flag, no demotion, the
    // published price is untouched; only the dates moved (logged).
    expect(cat.reviewFlag).toBe(false);
    expect(pesos(cat.sellingPrice)).toBe("2570.00");
    expect(cat.priceState).toBe("INDICATIVE");
    const record = await db.itemCostRecord.findFirstOrThrow({ where: { itemId: item.id, status: "ACTIVE" } });
    expect(record.validUntil?.toISOString()).toBe("2027-03-31T00:00:00.000Z");

    // Control: a DP change in the same shape DOES flag and demote.
    // Hash-guard amendment: the dates-only carry above left the
    // record standing in batch1, so this batch — classified against
    // batch2, which carries no record — holds an untouched
    // record-added row over a standing record: limb (iii) refuses
    // the first apply as stale (the older-batch standing-record
    // case), the batch re-classifies (the row re-bases on the
    // standing record), and the re-reviewed apply then flags and
    // demotes exactly as before.
    const staged3 = await stageCsv(
      admin,
      HEADER + `${item.sku!},Widget,2100,2027-02-01,2027-03-31,In stock\n`,
      {
        listDate: new Date("2027-02-01T00:00:00Z"),
        validUntil: new Date("2027-03-31T00:00:00Z"),
        supplierCode,
        today: new Date("2027-02-05T00:00:00Z"),
      },
    );
    const rows3 = await rowsOf(staged3.batchId!);
    const decisions3 = defaultDecisions(rows3);
    await pricelistApply.reviewBatch(staged3.batchId!, decisions3, admin);
    await expect(
      pricelistApply.applyBatch(staged3.batchId!, decisions3, admin, { today: new Date("2027-02-05T00:00:00Z") }),
    ).rejects.toBeInstanceOf(PricelistRuleError);
    const stale3 = await db.pricelistImportBatch.findUniqueOrThrow({ where: { id: staged3.batchId! } });
    expect(stale3.classificationStale).toBe(true);
    expect(stale3.status).toBe("STAGED");
    await pricelistLineage.reclassify(staged3.batchId!, admin);
    const rows3b = await rowsOf(staged3.batchId!);
    expect(rows3b[0]!.classification).toBe("MATCHED_CHANGED");
    expect(rows3b[0]!.matchedCostRecordId).toBe(record.id);
    await reviewAndApply(admin, staged3.batchId!, defaultDecisions(rows3b), new Date("2027-02-05T00:00:00Z"));
    cat = await catOf(item.id);
    expect(cat.reviewFlag).toBe(true);
    expect(cat.sellingPrice).toBeNull();
    expect(cat.priceState).toBe("ON_QUOTATION");
  });
});

describe.skipIf(!hasDb)("pricelist B5 — §3.1.1(a)(5) bulk-confirm", () => {
  it("one action confirms many exact-MPN matches (an audit row each); the rest are recorded skips", async () => {
    const admin = await makeUser("costs");
    const itemA = await makeItem();
    const itemB = await makeItem();
    const staged = await stageCsv(
      admin,
      HEADER +
        `${itemA.sku!},Widget A,2000,2027-01-05,2027-01-31,In stock\n` +
        `${itemB.sku!},Widget B,3000,2027-01-05,2027-01-31,In stock\n` +
        `NEWMPN-${tag()},Brand new thing,5000,2027-01-05,2027-01-31,In stock\n`,
    );
    const rows = await rowsOf(staged.batchId!);
    const rowA = rows.find((r) => r.distributorPartCode === itemA.sku)!;
    const rowB = rows.find((r) => r.distributorPartCode === itemB.sku)!;
    const rowNew = rows.find((r) => r.classification === "CANDIDATE")!;
    expect(rowA.classification).toBe("MATCHED_CHANGED");

    const surface = await pricelistConfirm.listConfirmable(staged.batchId!);
    const surfaceA = surface.find((r) => r.rowId === rowA.id)!;
    expect(surfaceA.exactMpn).toBe(true);
    expect(surfaceA.matchedItem?.kind).toBe("GOODS");
    expect(surfaceA.matchedItem?.unit).toBe("pc");
    expect(surfaceA.rowNumber).toBe(rowA.rowNumber);

    // A candidate row is not an exact-MPN match: refused.
    await expect(pricelistConfirm.confirmMatches(staged.batchId!, [rowNew.id], admin)).rejects.toBeInstanceOf(
      PricelistRuleError,
    );

    const result = await pricelistConfirm.confirmMatches(staged.batchId!, [rowA.id], admin);
    expect(result.confirmedRowIds).toEqual([rowA.id]);
    const batch = await db.pricelistImportBatch.findUniqueOrThrow({ where: { id: staged.batchId! } });
    expect(batch.status).toBe("REVIEWED");
    const audits = await db.auditLog.findMany({ where: { entityType: "PricelistImportRow", entityId: rowA.id } });
    expect(audits).toHaveLength(1);

    // Applying with the journal's own reviewed decisions lands only
    // the confirmed row; the unconfirmed match was a recorded skip.
    const journal = batch.applyJournal as { review: { decisions: RowDecision[] } };
    await pricelistApply.applyBatch(staged.batchId!, { rows: journal.review.decisions }, admin, { today: TODAY });
    expect(await db.itemCostRecord.count({ where: { itemId: itemA.id } })).toBe(1);
    expect(await db.itemCostRecord.count({ where: { itemId: itemB.id } })).toBe(0);
    expect(rowB.id).not.toBe(rowA.id);
  });
});

describe.skipIf(!hasDb)("pricelist B5 — a manual catalogue price save stamps price_valid_until", () => {
  it("writeRecord stamps the K5 horizon when a price is set by hand", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const batch = await db.pricelistImportBatch.create({
      data: {
        supplierCode: `CANON-${tag()}`,
        vendorBrand: "Canon",
        sourceFileName: `list-${tag()}.csv`,
        sourceFileHash: `hash-${tag()}-${tag()}`,
        listDate: new Date(),
        status: "APPLIED",
        createdById: admin.id,
      },
    });
    const now = new Date();
    const vu = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 20));
    const qd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 5));
    await db.itemCostRecord.create({
      data: {
        itemId: item.id,
        batchId: batch.id,
        supplierCode: batch.supplierCode,
        normalizedMpn: `MPN-${tag()}`,
        dp: "1600.00",
        quoteDate: qd,
        validUntil: vu,
        status: "ACTIVE",
        createdById: admin.id,
      },
    });
    const cat = await svc.createRecord({ itemId: item.id }, admin);
    const saved = await svc.updateRecord(cat.id, { sellingPrice: "1700.00", priceState: "INDICATIVE" }, admin);
    expect(saved.priceValidUntil).not.toBeNull();
    const expected = computePriceValidUntil(new Date(), [vu]);
    expect(saved.priceValidUntil?.toISOString().slice(0, 10)).toBe(expected.toISOString().slice(0, 10));
  });
});

describe.skipIf(!hasDb)("pricelist B5 fix round — Major 1: a date disappearance is fully affected, never dates-only", () => {
  it("a row that drops its valid-until (no batch fallback) while moving its quote date forward flags and demotes the published price", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const supplierCode = `CANON-${tag()}`;
    await svc.createRecord({ itemId: item.id }, admin);
    const batch1 = await applyListFor(admin, item, {
      dp: "2000",
      quoteDate: "2027-01-05",
      validUntil: "2027-01-31",
      supplierCode,
    });
    let cat = await catOf(item.id);
    expect(pesos(cat.sellingPrice)).toBe("2570.00");
    // Clear the first-apply flag (the queue act) and publish, mirroring
    // the dates-only boundary test's setup.
    await pricelistRestore.restore(batch1.id, [{ itemId: item.id, price: null }], admin, { today: TODAY });
    cat = await catOf(item.id);
    expect(cat.reviewFlag).toBe(false);
    await db.storeCatalogueItem.update({ where: { id: cat.id }, data: { publishedAt: new Date("2027-01-10T00:00:00Z") } });

    // The new list carries the same DP and flags and a LATER quote
    // date — and DROPS its valid-until entirely (the batch supplies
    // no fallback valid-until, so the staged row's date is null).
    // A vanished date is not a date that moved forward: §5.1 rule 1
    // makes the record Unpriced. (The mirror shape — a dropped quote
    // date — cannot arise through the file pipeline, whose parser
    // falls back to the batch list date; it is pinned at the
    // classifier unit level in pricelist-import-match.test.ts.)
    const staged = await stageCsv(admin, HEADER + `${item.sku!},Widget,2000,2027-01-08,,In stock\n`, {
      listDate: new Date("2027-01-08T00:00:00Z"),
      validUntil: null,
      supplierCode,
      today: TODAY,
    });
    const rows = await rowsOf(staged.batchId!);
    expect(rows[0]!.classification).toBe("MATCHED_CHANGED");
    await reviewAndApply(admin, staged.batchId!, defaultDecisions(rows), TODAY);

    const record = await db.itemCostRecord.findFirstOrThrow({ where: { itemId: item.id, status: "ACTIVE" } });
    expect(record.validUntil).toBeNull();
    cat = await catOf(item.id);
    expect(cat.reviewFlag).toBe(true);
    expect(cat.reviewFlagBatchId).toBe(staged.batchId);
    expect(cat.sellingPrice).toBeNull();
    expect(cat.priceState).toBe("ON_QUOTATION");
  });
});

describe.skipIf(!hasDb)("pricelist B5 fix round — Major 2: the restored list governs again after a rollback", () => {
  it("classifier, floor and the restore queue agree after rollback; a price restore lands through the queue", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const supplierCode = `CANON-${tag()}`;
    const created = await svc.createRecord({ itemId: item.id }, admin);
    await makeReady(admin, created.id, item);
    await applyListFor(admin, item, { dp: "2000", quoteDate: "2027-01-05", validUntil: "2027-01-31", supplierCode });
    let cat = await catOf(item.id);
    await db.storeCatalogueItem.update({ where: { id: cat.id }, data: { publishedAt: new Date("2027-01-10T00:00:00Z") } });
    const batch2 = await applyListFor(admin, item, {
      dp: "2400",
      quoteDate: "2027-01-08",
      validUntil: "2027-02-28",
      listDate: "2027-01-08",
      supplierCode,
    });
    cat = await catOf(item.id);
    expect(cat.reviewFlag).toBe(true);
    expect(cat.sellingPrice).toBeNull();

    const at = { today: new Date("2027-01-12T00:00:00Z") };
    const before = await pricelistFreshness.classifyItem(item.id, at);
    expect(before.governingDp?.toFixed(2)).toBe("2400.00");

    await pricelistApply.rollbackBatch(batch2.id, admin);

    // The rolled-back batch keeps its appliedAt stamp but must never
    // govern again: batch1's restored record is the governing set.
    const after = await pricelistFreshness.classifyItem(item.id, at);
    expect(after.governingDp?.toFixed(2)).toBe("2000.00");
    expect(after.itemState).toBe("FRESH");
    const { itemFloor } = await import("@/lib/pricelist/floor");
    const floor = await db.$transaction((tx) => itemFloor(tx, item.id, at));
    expect(floor?.governingDp.toFixed(2)).toBe("2000.00");

    // The rollback third of the queue is alive: the queue reads FRESH
    // and a price restore lands.
    const queue = await pricelistRestore.listReviewQueue(batch2.id, at);
    expect(queue).toHaveLength(1);
    expect(queue[0]!.freshnessState).toBe("FRESH");
    const result = await pricelistRestore.restore(batch2.id, [{ itemId: item.id, price: "2570.00" }], admin, at);
    expect(result.restored).toHaveLength(1);
    cat = await catOf(item.id);
    expect(cat.reviewFlag).toBe(false);
    expect(pesos(cat.sellingPrice)).toBe("2570.00");
    expect(cat.priceState).toBe("INDICATIVE");
  });
});

describe.skipIf(!hasDb)("pricelist B5 fix round — Major 3: the publish gate sees the review flag (§5.3 step 1)", () => {
  it("a flagged unpublished record cannot publish by any path; clearing the flag restores publishability", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const created = await svc.createRecord({ itemId: item.id }, admin);
    await makeReady(admin, created.id, item);
    const batch = await applyListFor(admin, item, {
      dp: "2000",
      quoteDate: "2027-01-05",
      validUntil: "2027-01-31",
      designate: true,
      firm: true,
    });
    let cat = await catOf(item.id);
    expect(cat.priceState).toBe("FIRM");
    expect(pesos(cat.sellingPrice)).toBe("2570.00");
    expect(cat.publishedAt).toBeNull();

    // Revoke: demotion flags the record; by design the unpublished
    // record's stored FIRM price stays in place. §5.3 step 1 must
    // still keep it off the store until a person reviews it.
    const designation = await committedSourceDesignations.activeForBatch(batch.id);
    await committedSourceDesignations.revoke(designation!.id, admin, "Major 3 pin revocation");
    cat = await catOf(item.id);
    expect(cat.reviewFlag).toBe(true);
    expect(pesos(cat.sellingPrice)).toBe("2570.00");

    const issues = await svc.publishIssues(cat.id);
    expect(issues.blocking.map((i) => i.code)).toContain("review_flag");
    const explicit = await svc.explicitPublish(cat.id, admin);
    expect(explicit.published).toBe(false);
    const plain = await svc.publish(cat.id, admin);
    expect(plain.published).toBe(false);
    cat = await catOf(item.id);
    expect(cat.publishedAt).toBeNull();

    // The person's review (clear-only) restores publishability.
    await pricelistRestore.restore(batch.id, [{ itemId: item.id, price: null }], admin, {
      today: new Date("2027-01-12T00:00:00Z"),
    });
    const landed = await svc.explicitPublish(cat.id, admin);
    expect(landed.published).toBe(true);
  });

  it("a flagged published record cannot unhide until the review is done", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const supplierCode = `CANON-${tag()}`;
    const created = await svc.createRecord({ itemId: item.id }, admin);
    await makeReady(admin, created.id, item);
    const batch1 = await applyListFor(admin, item, {
      dp: "2000",
      quoteDate: "2027-01-05",
      validUntil: "2027-01-31",
      supplierCode,
    });
    await pricelistRestore.restore(batch1.id, [{ itemId: item.id, price: null }], admin, { today: TODAY });
    let cat = await catOf(item.id);
    const published = await svc.explicitPublish(cat.id, admin);
    expect(published.published).toBe(true);

    const batch2 = await applyListFor(admin, item, {
      dp: "3000",
      quoteDate: "2027-01-08",
      validUntil: "2027-02-28",
      listDate: "2027-01-08",
      supplierCode,
    });
    cat = await catOf(item.id);
    expect(cat.reviewFlag).toBe(true);
    expect(cat.publishedAt).not.toBeNull();

    await svc.updateRecord(cat.id, { availability: "HIDDEN" }, admin);
    await expect(svc.updateRecord(cat.id, { availability: "ORDERABLE" }, admin)).rejects.toThrow(/stays hidden/i);
    cat = await catOf(item.id);
    expect(cat.availability).toBe("HIDDEN");

    await pricelistRestore.restore(batch2.id, [{ itemId: item.id, price: null }], admin, {
      today: new Date("2027-01-12T00:00:00Z"),
    });
    const unhidden = await svc.updateRecord(cat.id, { availability: "ORDERABLE" }, admin);
    expect(unhidden.availability).toBe("ORDERABLE");
  });
});

describe.skipIf(!hasDb)("pricelist B5 fix round — Major 4: restore re-validates under the write lock", () => {
  it("a revocation landing between validation and write refuses the FIRM restore — never FIRM-live-unflagged on a revoked source", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const supplierCode = `CANON-${tag()}`;
    const created = await svc.createRecord({ itemId: item.id }, admin);
    await makeReady(admin, created.id, item);
    await applyListFor(admin, item, {
      dp: "2000",
      quoteDate: "2027-01-05",
      validUntil: "2027-01-31",
      designate: true,
      firm: true,
      supplierCode,
    });
    let cat = await catOf(item.id);
    await db.storeCatalogueItem.update({ where: { id: cat.id }, data: { publishedAt: new Date("2027-01-10T00:00:00Z") } });
    const batch2 = await applyListFor(admin, item, {
      dp: "2400",
      quoteDate: "2027-01-08",
      validUntil: "2027-02-28",
      listDate: "2027-01-08",
      supplierCode,
    });
    cat = await catOf(item.id);
    expect(cat.reviewFlag).toBe(true);
    expect(cat.sellingPrice).toBeNull();
    await committedSourceDesignations.designate(
      { batchId: batch2.id, evidenceRef: "Major 4 pin — designation on record", scope: "all rows" },
      admin,
    );
    const designation2 = await committedSourceDesignations.activeForBatch(batch2.id);
    expect(designation2).not.toBeNull();

    // Deterministic interleave: restore reads publishIssues between
    // its validation phase and its write phase (published rows only) —
    // land the revocation exactly in that gap.
    const original = svc.publishIssues.bind(svc);
    let revoked = false;
    const spy = vi.spyOn(svc, "publishIssues").mockImplementation(async (id, opts) => {
      if (!revoked) {
        revoked = true;
        await committedSourceDesignations.revoke(designation2!.id, admin, "Major 4 interleave revocation");
      }
      return original(id, opts);
    });
    try {
      await expect(
        pricelistRestore.restore(batch2.id, [{ itemId: item.id, firm: true }], admin, {
          today: new Date("2027-01-12T00:00:00Z"),
        }),
      ).rejects.toBeInstanceOf(PricelistRuleError);
    } finally {
      spy.mockRestore();
    }
    expect(revoked).toBe(true);
    cat = await catOf(item.id);
    expect(cat.reviewFlag).toBe(true);
    expect(cat.sellingPrice).toBeNull();
    expect(cat.priceState).toBe("ON_QUOTATION");
  });
});

describe.skipIf(!hasDb)("pricelist B5 fix round — Minor (a): a revoke-flagged row carries its set-aside price", () => {
  it("the queue shows the price demotion set aside, and the increase gate binds on it", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const created = await svc.createRecord({ itemId: item.id }, admin);
    await makeReady(admin, created.id, item);
    const batch = await applyListFor(admin, item, {
      dp: "2000",
      quoteDate: "2027-01-05",
      validUntil: "2027-01-31",
      designate: true,
      firm: true,
    });
    let cat = await catOf(item.id);
    expect(pesos(cat.sellingPrice)).toBe("2570.00");
    await db.storeCatalogueItem.update({ where: { id: cat.id }, data: { publishedAt: new Date("2027-01-10T00:00:00Z") } });

    const designation = await committedSourceDesignations.activeForBatch(batch.id);
    await committedSourceDesignations.revoke(designation!.id, admin, "Minor (a) pin revocation");
    cat = await catOf(item.id);
    expect(cat.reviewFlag).toBe(true);
    expect(cat.sellingPrice).toBeNull();

    const at = { today: new Date("2027-01-12T00:00:00Z") };
    const queue = await pricelistRestore.listReviewQueue(batch.id, at);
    expect(queue).toHaveLength(1);
    expect(queue[0]!.beforePrice).toBe("2570.00");

    // An increase over the set-aside price on a now-uncommitted list
    // is refused — the gate has its baseline.
    await expect(
      pricelistRestore.restore(batch.id, [{ itemId: item.id, price: "2600.00" }], admin, at),
    ).rejects.toThrow(/committed/i);
    // Restoring AT the set-aside price lands (INDICATIVE — the list
    // is no longer committed, so FIRM is not on offer).
    const result = await pricelistRestore.restore(batch.id, [{ itemId: item.id, price: "2570.00" }], admin, at);
    expect(result.restored).toHaveLength(1);
    cat = await catOf(item.id);
    expect(cat.reviewFlag).toBe(false);
    expect(pesos(cat.sellingPrice)).toBe("2570.00");
    expect(cat.priceState).toBe("INDICATIVE");
  });
});

describe.skipIf(!hasDb)("pricelist B5 fix round — Minor (b): demotion audit and coverage gaps", () => {
  it("re-pointing an already-flagged dependent's flag writes its own audit row", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    await svc.createRecord({ itemId: item.id }, admin);
    const batch = await applyListFor(admin, item, {
      dp: "2000",
      quoteDate: "2027-01-05",
      validUntil: "2027-01-31",
      designate: true,
    });
    let cat = await catOf(item.id);
    expect(cat.reviewFlag).toBe(true); // flagged by the first apply
    expect(pesos(cat.sellingPrice)).toBe("2570.00"); // unpublished: price stands

    const designation = await committedSourceDesignations.activeForBatch(batch.id);
    const auditsBefore = await db.auditLog.count({ where: { entityType: "StoreCatalogueItem", entityId: cat.id } });
    await committedSourceDesignations.revoke(designation!.id, admin, "Minor (b) pin revocation");
    const auditsAfter = await db.auditLog.count({ where: { entityType: "StoreCatalogueItem", entityId: cat.id } });
    expect(auditsAfter).toBe(auditsBefore + 1);
    cat = await catOf(item.id);
    expect(cat.reviewFlag).toBe(true);
    expect(cat.reviewFlagBatchId).toBe(batch.id);
  });

  it("dependents on inactive Items are flagged too (§3.3: every Item that depends on it)", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    await svc.createRecord({ itemId: item.id }, admin);
    const batch = await applyListFor(admin, item, {
      dp: "2000",
      quoteDate: "2027-01-05",
      validUntil: "2027-01-31",
      designate: true,
    });
    await db.item.update({ where: { id: item.id }, data: { active: false } });
    let cat = await catOf(item.id);
    // A person's review had already cleared the apply's flag.
    await db.storeCatalogueItem.update({
      where: { id: cat.id },
      data: { reviewFlag: false, reviewFlagBatchId: null, reviewFlaggedAt: null },
    });
    const designation = await committedSourceDesignations.activeForBatch(batch.id);
    await committedSourceDesignations.revoke(designation!.id, admin, "Minor (b) inactive pin revocation");
    cat = await catOf(item.id);
    expect(cat.reviewFlag).toBe(true);
    expect(cat.reviewFlagBatchId).toBe(batch.id);
  });
});

describe.skipIf(!hasDb)("pricelist B5 fix round — Minor (d): the confirm surface reads live Item state", () => {
  it("listConfirmable reports matchedItemActive from the Item as it stands now, not the staging snapshot", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const staged = await stageCsv(admin, HEADER + `${item.sku!},Widget A,2000,2027-01-05,2027-01-31,In stock\n`);
    const rows = await rowsOf(staged.batchId!);
    const row = rows.find((r) => r.distributorPartCode === item.sku)!;
    const before = await pricelistConfirm.listConfirmable(staged.batchId!);
    expect(before.find((r) => r.rowId === row.id)!.matchedItemActive).toBe(true);
    await db.item.update({ where: { id: item.id }, data: { active: false } });
    const after = await pricelistConfirm.listConfirmable(staged.batchId!);
    expect(after.find((r) => r.rowId === row.id)!.matchedItemActive).toBe(false);
  });
});

describe.skipIf(!hasDb)("pricelist B5 fix round — Minor (e): clearing the price pair clears its horizon", () => {
  it("a save to ON_QUOTATION clears a stale price_valid_until (the sentinel horizon is gone)", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const batch = await db.pricelistImportBatch.create({
      data: {
        supplierCode: `CANON-${tag()}`,
        vendorBrand: "Canon",
        sourceFileName: `list-${tag()}.csv`,
        sourceFileHash: `hash-${tag()}-${tag()}`,
        listDate: new Date(),
        status: "APPLIED",
        appliedAt: new Date(),
        createdById: admin.id,
      },
    });
    const now = new Date();
    const vu = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 20));
    const qd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 5));
    await db.itemCostRecord.create({
      data: {
        itemId: item.id,
        batchId: batch.id,
        supplierCode: batch.supplierCode,
        normalizedMpn: `MPN-${tag()}`,
        dp: "1600.00",
        quoteDate: qd,
        validUntil: vu,
        status: "ACTIVE",
        createdById: admin.id,
      },
    });
    const cat = await svc.createRecord({ itemId: item.id }, admin);
    const priced = await svc.updateRecord(cat.id, { sellingPrice: "1700.00", priceState: "INDICATIVE" }, admin);
    expect(priced.priceValidUntil).not.toBeNull();
    await db.storeCatalogueItem.update({
      where: { id: cat.id },
      data: { priceValidUntil: new Date("2020-06-15T00:00:00Z") },
    });
    const cleared = await svc.updateRecord(cat.id, { priceState: "ON_QUOTATION" }, admin);
    expect(cleared.sellingPrice).toBeNull();
    expect(cleared.priceValidUntil).toBeNull();
    const reread = await svc.getRecord(cat.id);
    expect(reread!.priceValidUntil).toBeNull();
  });
});

describe.skipIf(!hasDb)("pricelist restore — centavo guard on the typed price override", () => {
  it("a >2dp typed price is rejected before any write; 2dp and 1dp prices store exactly", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const created = await svc.createRecord({ itemId: item.id }, admin);
    await makeReady(admin, created.id, item);
    const batch = await applyListFor(admin, item, {
      dp: "2000",
      quoteDate: "2027-01-05",
      validUntil: "2027-01-31",
      designate: true,
      firm: true,
    });
    let cat = await catOf(item.id);
    expect(pesos(cat.sellingPrice)).toBe("2570.00");
    await db.storeCatalogueItem.update({ where: { id: cat.id }, data: { publishedAt: new Date("2027-01-10T00:00:00Z") } });
    const designation = await committedSourceDesignations.activeForBatch(batch.id);
    await committedSourceDesignations.revoke(designation!.id, admin, "Centavo guard fixture revocation");
    cat = await catOf(item.id);
    expect(cat.reviewFlag).toBe(true);
    expect(cat.sellingPrice).toBeNull();

    const at = { today: new Date("2027-01-12T00:00:00Z") };
    // 100.005-style: more than 2 decimals must be refused with the
    // money validation message, and nothing may be written — the
    // Decimal(15,2) column must never silently round a typed price.
    await expect(
      pricelistRestore.restore(batch.id, [{ itemId: item.id, price: "100.005" }], admin, at),
    ).rejects.toThrow(/up to 2 decimals/);
    await expect(
      pricelistRestore.restore(batch.id, [{ itemId: item.id, price: "2570.005" }], admin, at),
    ).rejects.toThrow(/up to 2 decimals/);
    cat = await catOf(item.id);
    expect(cat.reviewFlag).toBe(true); // nothing moved
    expect(cat.sellingPrice).toBeNull();

    // A normal 2dp typed price lands and stores exactly.
    const result = await pricelistRestore.restore(batch.id, [{ itemId: item.id, price: "2570.00" }], admin, at);
    expect(result.restored).toHaveLength(1);
    expect(result.restored[0]!.sellingPrice).toBe("2570.00");
    cat = await catOf(item.id);
    expect(cat.reviewFlag).toBe(false);
    expect(pesos(cat.sellingPrice)).toBe("2570.00");
  });

  it("a 1dp typed price (100.5 style) is accepted and stored exactly as 2570.50", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    await svc.createRecord({ itemId: item.id }, admin);
    const batch = await applyListFor(admin, item, {
      dp: "2000",
      quoteDate: "2027-01-05",
      validUntil: "2027-01-31",
      designate: true,
    });
    let cat = await catOf(item.id);
    expect(cat.reviewFlag).toBe(true); // flagged by the apply
    expect(pesos(cat.sellingPrice)).toBe("2570.00"); // unpublished: price stands

    const result = await pricelistRestore.restore(batch.id, [{ itemId: item.id, price: "2570.5" }], admin, { today: TODAY });
    expect(result.restored).toHaveLength(1);
    expect(result.restored[0]!.sellingPrice).toBe("2570.50");
    cat = await catOf(item.id);
    expect(cat.reviewFlag).toBe(false);
    expect(pesos(cat.sellingPrice)).toBe("2570.50");
  });

  it("the normal restore flow is unaffected: no typed price restores the proposed formula price", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    await svc.createRecord({ itemId: item.id }, admin);
    const batch = await applyListFor(admin, item, {
      dp: "2000",
      quoteDate: "2027-01-05",
      validUntil: "2027-01-31",
      designate: true,
    });
    const cat = await catOf(item.id);
    expect(cat.reviewFlag).toBe(true);
    const result = await pricelistRestore.restore(batch.id, [{ itemId: item.id }], admin, { today: TODAY });
    expect(result.restored).toHaveLength(1);
    expect(result.restored[0]!.sellingPrice).toBe("2570.00");
    const after = await catOf(item.id);
    expect(after.reviewFlag).toBe(false);
    expect(pesos(after.sellingPrice)).toBe("2570.00");
  });
});
