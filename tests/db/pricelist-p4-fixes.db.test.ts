// P4 fix build — the two adjudicated defects at the database seam.
//
// (A) NEAR_MATCH re-basing (adjudication 2026-12-22: 2 ALIAS / 24
// DISTINCT): a governing row whose near-match target is a DIFFERENT
// product (PF-10 0861C001AA vs PF-06 2352C001AB) must survive
// re-classification as a NEAR_MATCH with no matched Item, then
// create its OWN Item + cost record at apply — the target Item's
// record keeps its own price. An adjudicated ALIAS pair (MC-30
// 1156C002AA -> 1156C002AB, identical name + price, trailing-letter
// variant code) keeps the re-base path onto the matched Item.
//
// (B) WAP coverage-duration identity (batch cmxopcbju00000ttgdlmdrhnt
// shape): part 815ZZ721 in two model configurations x two coverage
// durations is FOUR products. Both durations validate and apply as
// separate Items at their own prices; a genuine same-identity
// different-price pair still refuses at review.

import { describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));

import { db } from "@/lib/db";
import { pricelistImportStaging } from "@/lib/pricelist/import/stage";
import { pricelistLineage } from "@/lib/pricelist/lineage";
import { pricelistApply, type ApplyDecisions, type RowDecision } from "@/lib/pricelist/apply";
import { makeUser, tag } from "./fixtures";

const hasDb = env.hasDb;
const TODAY = new Date("2027-01-10T00:00:00Z");
const HEADER = "Part Number,Description,Configuration,DP,Quote Date,Valid Until,Stock\n";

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
      bytes: new TextEncoder().encode(`${text}RUN-${tag()},,,,,,\n`),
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

function decisionsFor(rows: StagedRow[], overrides: Record<string, Partial<RowDecision>> = {}): ApplyDecisions {
  const out: RowDecision[] = [];
  for (const row of rows) {
    const base: RowDecision = { rowId: row.id, action: "apply" };
    if (row.classification === "REJECTED" || row.classification === "MATCHED_UNCHANGED" || row.classification === "REMOVED") {
      base.action = "skip";
    }
    if (row.classification === "CANDIDATE" || row.classification === "NEAR_MATCH") {
      base.createItem = { unit: "pc" };
    }
    out.push({ ...base, ...(overrides[row.id] ?? {}) });
  }
  return { rows: out };
}

async function reviewAndApply(actor: Awaited<ReturnType<typeof makeUser>>, batchId: string, decisions: ApplyDecisions) {
  await pricelistApply.reviewBatch(batchId, decisions, actor);
  return pricelistApply.applyBatch(batchId, decisions, actor, { today: TODAY });
}

const WAP_1Y = "Standard Warranty + one (1) year Additional Warranty";
const WAP_2Y = "Standard Warranty + two (2) years Additional Warranty";
const WAP_CFG_A = "TX-5420/5330/5430";
const WAP_CFG_B = "TX-5130/5331/5441 (MFP Models includes Z36)";

describe.skipIf(!hasDb)("pricelist P4 — adjudicated fixes end to end", () => {
  it("(B) the WAP both-apply set validates and applies as four distinct Items at their own prices", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `P4WAP-${tag()}`;
    const staged = await stageCsv(
      admin,
      HEADER +
        `815ZZ721,${WAP_1Y},${WAP_CFG_A},38700,2027-01-05,2027-01-31,\n` +
        `815ZZ721,${WAP_2Y},${WAP_CFG_A},99100,2027-01-05,2027-01-31,\n` +
        `815ZZ721,${WAP_1Y},${WAP_CFG_B},57100,2027-01-05,2027-01-31,\n` +
        `815ZZ721,${WAP_2Y},${WAP_CFG_B},114100,2027-01-05,2027-01-31,\n`,
      { supplierCode },
    );
    const rows = (await rowsOf(staged.batchId!)).filter((r) => r.distributorPartCode === "815ZZ721");
    expect(rows).toHaveLength(4);
    // No in-batch conflict between the durations: all four are
    // candidates with distinct composed identities.
    expect(rows.map((r) => r.classification)).toEqual(["CANDIDATE", "CANDIDATE", "CANDIDATE", "CANDIDATE"]);

    const applied = await reviewAndApply(admin, staged.batchId!, decisionsFor(await rowsOf(staged.batchId!)));
    expect(applied.status).toBe("APPLIED");
    expect(applied.itemsCreated).toBe(4);

    const records = await db.itemCostRecord.findMany({
      where: { batchId: staged.batchId! },
      include: { item: true },
    });
    expect(records).toHaveLength(4);
    expect(new Set(records.map((r) => r.itemId)).size).toBe(4);
    expect(new Set(records.map((r) => r.item.sku)).size).toBe(4);
    expect(records.map((r) => r.dp.toFixed(2)).sort()).toEqual(["114100.00", "38700.00", "57100.00", "99100.00"]);
    // Each Item carries its own row's price — the 1-year TX-5420
    // Item is the ₱38,700 one, the 2-year the ₱99,100 one.
    const byName = new Map(records.map((r) => [r.item.name, r.dp.toFixed(2)]));
    const oneYearA = [...byName.entries()].find(([n]) => n.includes("one (1) year") && n.includes("TX-5420"));
    const twoYearA = [...byName.entries()].find(([n]) => n.includes("two (2) years") && n.includes("TX-5420"));
    expect(oneYearA?.[1]).toBe("38700.00");
    expect(twoYearA?.[1]).toBe("99100.00");
  });

  it("(B) a genuine same-identity different-price pair still refuses both-apply at review", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `P4WAPX-${tag()}`;
    const staged = await stageCsv(
      admin,
      HEADER +
        `815ZZ721,${WAP_1Y},${WAP_CFG_A},38700,2027-01-05,2027-01-31,\n` +
        `815ZZ721,${WAP_1Y},${WAP_CFG_A},40000,2027-01-05,2027-01-31,\n`,
      { supplierCode },
    );
    const rows = (await rowsOf(staged.batchId!)).filter((r) => r.distributorPartCode === "815ZZ721");
    // The first row may primary-match the WAP Item the earlier test
    // created (brand-scoped identity) — the pin is the CONFLICT on
    // the second, same-identity, different-price row.
    expect(rows[1]!.classification).toBe("CONFLICT");
    await expect(
      pricelistApply.reviewBatch(staged.batchId!, decisionsFor(await rowsOf(staged.batchId!)), admin),
    ).rejects.toThrow(/same part number at different prices/);
  });

  it("(A) PF-10 stays NEAR_MATCH through re-classification and creates its OWN Item; PF-06 keeps its price", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `P4PF-${tag()}`;
    const first = await stageCsv(admin, HEADER + "2352C001AB,Print Head PF-06,,24930,2027-01-05,2027-01-31,\n", { supplierCode });
    await reviewAndApply(admin, first.batchId!, decisionsFor(await rowsOf(first.batchId!)));
    const pf06 = await db.itemCostRecord.findFirstOrThrow({ where: { distributorPartCode: "2352C001AB" } });

    const successor = await stageCsv(admin, HEADER + "0861C001AA,Print Head PF-10,,31120,2027-01-05,2027-01-31,\n", {
      supplierCode,
      sourceFileName: "canon-feb.csv",
      listDate: new Date("2027-01-08T00:00:00Z"),
      confirmDifferentFileName: true,
    });
    const before = (await rowsOf(successor.batchId!)).find((r) => r.distributorPartCode === "0861C001AA")!;
    expect(before.classification).toBe("NEAR_MATCH");
    expect(before.matchedItemId).toBeNull();

    await pricelistLineage.reclassify(successor.batchId!, admin);
    const healed = (await rowsOf(successor.batchId!)).find((r) => r.distributorPartCode === "0861C001AA")!;
    // The defect: re-classification re-based this row onto PF-06's
    // record (MATCHED_CHANGED, matchedItemId = PF-06's Item). The
    // fix: a different-code near-match is a DISTINCT product — the
    // row keeps its honest NEAR_MATCH class and null matched ids.
    expect(healed.classification).toBe("NEAR_MATCH");
    expect(healed.matchedItemId).toBeNull();
    expect(healed.matchedCostRecordId).toBeNull();

    const applied = await reviewAndApply(admin, successor.batchId!, decisionsFor(await rowsOf(successor.batchId!)));
    expect(applied.status).toBe("APPLIED");
    const pf10 = await db.itemCostRecord.findFirstOrThrow({ where: { distributorPartCode: "0861C001AA" } });
    expect(pf10.itemId).not.toBe(pf06.itemId);
    expect(pf10.dp.toFixed(2)).toBe("31120.00");
    const pf06Now = await db.itemCostRecord.findUniqueOrThrow({ where: { id: pf06.id } });
    expect(pf06Now.status).toBe("ACTIVE");
    expect(pf06Now.dp.toFixed(2)).toBe("24930.00");
  });

  it("(A) UNVERIFIABLE: NPG-71 BA/BB are co-listed in one staged batch — the BA row never re-bases onto the BB Item", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `P4NPG-${tag()}`;
    // The co-listing evidence: one staged batch (left unapplied)
    // lists BA and BB as separate line items of one sheet population.
    await stageCsv(
      admin,
      HEADER +
        "0488C001BA,NPG-71 DRUM UNIT,,58100,2027-01-05,2027-01-31,\n" +
        "0488C001BB,NPG-71 DRUM UNIT,,58100,2027-01-05,2027-01-31,\n",
      { supplierCode },
    );
    // The BB product gets its own Item + record from its own batch.
    const bbBatch = await stageCsv(admin, HEADER + "0488C001BB,NPG-71 DRUM UNIT,,58100,2027-01-05,2027-01-31,\n", {
      supplierCode,
      sourceFileName: "canon-feb.csv",
      listDate: new Date("2027-01-08T00:00:00Z"),
      confirmDifferentFileName: true,
    });
    await reviewAndApply(admin, bbBatch.batchId!, decisionsFor(await rowsOf(bbBatch.batchId!)));
    const bbRecord = await db.itemCostRecord.findFirstOrThrow({ where: { distributorPartCode: "0488C001BB" } });

    // A later BA row (no BA Item exists) must NOT land on the BB Item:
    // co-listed codes are separate products unless a person attaches.
    const successor = await stageCsv(admin, HEADER + "0488C001BA,NPG-71 DRUM UNIT,,58100,2027-01-05,2027-01-31,\n", {
      supplierCode,
      sourceFileName: "canon-mar.csv",
      listDate: new Date("2027-01-12T00:00:00Z"),
      confirmDifferentFileName: true,
    });
    await pricelistLineage.reclassify(successor.batchId!, admin);
    const baRow = (await rowsOf(successor.batchId!)).find((r) => r.distributorPartCode === "0488C001BA")!;
    expect(baRow.matchedItemId).toBeNull();
    expect(baRow.matchedCostRecordId).toBeNull();
    expect(["NEAR_MATCH", "SUGGESTED_MATCH"]).toContain(baRow.classification);
    const bbNow = await db.itemCostRecord.findUniqueOrThrow({ where: { id: bbRecord.id } });
    expect(bbNow.status).toBe("ACTIVE");
    expect(bbNow.dp.toFixed(2)).toBe("58100.00");
  });

  it("(A) ALIAS: MC-30 1156C002AA re-bases onto the 1156C002AB Item — no duplicate Item at apply", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `P4MC-${tag()}`;
    const first = await stageCsv(admin, HEADER + "1156C002AB,Maintenance Cartridge MC-30,,3610,2027-01-05,2027-01-31,\n", {
      supplierCode,
    });
    await reviewAndApply(admin, first.batchId!, decisionsFor(await rowsOf(first.batchId!)));
    const abRecord = await db.itemCostRecord.findFirstOrThrow({ where: { distributorPartCode: "1156C002AB" } });

    const successor = await stageCsv(admin, HEADER + "1156C002AA,Maintenance Cartridge MC-30,,3610,2027-01-05,2027-01-31,\n", {
      supplierCode,
      sourceFileName: "canon-feb.csv",
      listDate: new Date("2027-01-08T00:00:00Z"),
      confirmDifferentFileName: true,
    });
    await pricelistLineage.reclassify(successor.batchId!, admin);
    const aliasRow = (await rowsOf(successor.batchId!)).find((r) => r.distributorPartCode === "1156C002AA")!;
    // The alias keeps the re-base path: the row lands on the AB
    // Item (never a create of a duplicate MC-30 Item).
    expect(aliasRow.matchedItemId).toBe(abRecord.itemId);
    expect(["MATCHED_UNCHANGED", "MATCHED_CHANGED", "DATES_ONLY"]).toContain(aliasRow.classification);

    const applied = await reviewAndApply(admin, successor.batchId!, decisionsFor(await rowsOf(successor.batchId!)));
    expect(applied.status).toBe("APPLIED");
    expect(applied.itemsCreated).toBe(0);
    const mcItems = await db.itemCostRecord.findMany({
      where: { distributorPartCode: { in: ["1156C002AA", "1156C002AB"] } },
      select: { itemId: true },
    });
    expect(new Set(mcItems.map((r) => r.itemId)).size).toBe(1);
  });
});
