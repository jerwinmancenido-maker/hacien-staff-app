// Pricelist plan slice P2 — identity at the database seam (plan §4).
//
// End-to-end through the real staging and apply services:
// - two configuration variants of one part code stage with their
//   identity components stored (rowClass + configKey), classify as
//   two CANDIDATEs, and apply as TWO Items with distinct composed
//   SKUs and discriminator-carrying names, each holding a cost
//   record that carries the full identity (§4.2);
// - a successor list touching only one variant moves only that
//   variant's record — the sibling is never overwritten, never
//   retired by the other's apply;
// - a CS HW-shaped staging (part code in the Model column, product
//   name in the Configuration column) dissolves name-groups into
//   per-code identities: same name + different codes stage as
//   distinct candidates, while a true same-identity price
//   disagreement still conflicts. (Fixture-only, in the test DB —
//   the programme's own staging is slice P3.)

import { describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));

import { db } from "@/lib/db";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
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

describe.skipIf(!hasDb)("pricelist P2 — composed identity end to end", () => {
  it("two configuration variants apply as two Items with composed SKUs, names and identity-carrying records", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `CANON-${tag()}`;
    const report = await stageCsv(
      admin,
      HEADER +
        "P2CODE-1,Variant Widget,Alpha Config,100.00,2027-01-05,2027-01-31,\n" +
        "P2CODE-1,Variant Widget,Beta Config,120.00,2027-01-05,2027-01-31,\n",
      { supplierCode },
    );
    const rows = (await rowsOf(report.batchId!)).filter((r) => r.distributorPartCode === "P2CODE-1");
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.classification)).toEqual(["CANDIDATE", "CANDIDATE"]);
    expect(rows.map((r) => r.rowClass)).toEqual(["unit", "unit"]);
    expect(rows.map((r) => r.configKey)).toEqual(["alpha config", "beta config"]);

    await reviewAndApply(admin, report.batchId!, decisionsFor(await rowsOf(report.batchId!)));

    const records = await db.itemCostRecord.findMany({
      where: { batchId: report.batchId! },
      include: { item: true },
      orderBy: { configuration: "asc" },
    });
    expect(records).toHaveLength(2);
    const [alpha, beta] = records;
    expect(alpha!.configuration).toBe("Alpha Config");
    expect(alpha!.rowClass).toBe("unit");
    expect(alpha!.item.name).toBe("Variant Widget — Alpha Config");
    expect(alpha!.item.sku).toBe("P2CODE1-ALPHA-CONFIG");
    expect(beta!.configuration).toBe("Beta Config");
    expect(beta!.item.name).toBe("Variant Widget — Beta Config");
    expect(beta!.item.sku).toBe("P2CODE1-BETA-CONFIG");
    expect(alpha!.itemId).not.toBe(beta!.itemId);

    // Successor list: only the Alpha variant, at a new price. The
    // Beta sibling must come through untouched.
    const successor = await stageCsv(
      admin,
      HEADER + "P2CODE-1,Variant Widget,Alpha Config,110.00,2027-01-08,2027-01-31,\n",
      { supplierCode, listDate: new Date("2027-01-08T00:00:00Z"), validUntil: new Date("2027-01-31T00:00:00Z") },
    );
    const sRows = await rowsOf(successor.batchId!);
    const sAlpha = sRows.find((r) => r.configuration === "Alpha Config")!;
    expect(sAlpha.classification).toBe("MATCHED_CHANGED");
    expect(sAlpha.matchedItemId).toBe(alpha!.itemId);
    const sRemoved = sRows.find((r) => r.classification === "REMOVED");
    expect(sRemoved?.configuration).toBe("Beta Config");

    await reviewAndApply(admin, successor.batchId!, decisionsFor(sRows));

    const alphaNow = await db.itemCostRecord.findFirstOrThrow({
      where: { batchId: successor.batchId!, itemId: alpha!.itemId },
    });
    expect(alphaNow.dp.toFixed(2)).toBe("110.00");
    expect(alphaNow.status).toBe("ACTIVE");
    const betaNow = await db.itemCostRecord.findUniqueOrThrow({ where: { id: beta!.id } });
    expect(betaNow.status).toBe("ACTIVE");
    expect(betaNow.dp.toFixed(2)).toBe("120.00");
    const itemCount = await db.item.count({ where: { id: { in: [alpha!.itemId, beta!.itemId] } } });
    expect(itemCount).toBe(2);
  });

  it("a CS HW-shaped staging dissolves name-groups into per-code identities", async () => {
    const admin = await makeUser("costs");
    const CS_HEADER = "Model,Configuration,DP,Quote Date,Valid Until,Stock\n";
    const report = await pricelistImportStaging.stage(
      {
        supplierCode: `CANON-${tag()}`,
        vendorBrand: "Canon",
        listDate: new Date("2027-01-05T00:00:00Z"),
        validUntil: new Date("2027-01-31T00:00:00Z"),
        sourceFileName: "cs-hw-fixture.csv",
        bytes: new TextEncoder().encode(
          CS_HEADER +
            "AAAA0001AA,iR-ADV DX C3935i,500000,2027-01-05,2027-01-31,\n" +
            "BBBB0002AA,iR-ADV DX C3935i,510000,2027-01-05,2027-01-31,\n" +
            "CCCC0003AA,iR-ADV DX C3935i,520000,2027-01-05,2027-01-31,\n" +
            "DDDD0004AA,iR-ADV DX C3930i,400000,2027-01-05,2027-01-31,\n" +
            "DDDD0004AA,iR-ADV DX C3930i,405000,2027-01-05,2027-01-31,\n" +
            `RUN-${tag()},,,,,\n`,
        ),
        today: TODAY,
        mapping: { partCode: "Model", name: "Configuration" },
      },
      admin,
    );
    const rows = (await rowsOf(report.batchId!)).filter((r) => r.rowNumber !== null && r.name?.startsWith("iR-ADV"));
    expect(rows).toHaveLength(5);
    const candidates = rows.filter((r) => r.classification === "CANDIDATE");
    const conflicts = rows.filter((r) => r.classification === "CONFLICT");
    // Same name, three different codes: three distinct products,
    // plus the first of the DDDD pair (the later row carries the
    // CONFLICT, per the pair semantics).
    expect(candidates).toHaveLength(4);
    // Under the operator pin (name ← the "Configuration" column),
    // P1's settled capture rule also reads that column as the
    // configuration field — so configKey carries the name text.
    // The identity still dissolves by part code: the code leads
    // the key, and no two codes merge.
    expect(new Set(candidates.map((r) => r.configKey))).toEqual(
      new Set(["ir-adv dx c3935i", "ir-adv dx c3930i"]),
    );
    expect(new Set(candidates.map((r) => r.distributorPartCode)).size).toBe(4);
    // Same code AND same identity at two prices: a true conflict.
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.distributorPartCode).toBe("DDDD0004AA");
    expect(conflicts[0]!.conflict).toMatchObject({ kind: "in-batch" });
  });

  it("S-H1 pin: a folded sibling in a NEW lineage never supersedes the other variant's record", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `CANON-${tag()}`;
    // Lineage 1: both variants applied (two Items, two records).
    const first = await stageCsv(
      admin,
      HEADER +
        "P2CODE-1,Variant Widget,Alpha Config,100.00,2027-01-05,2027-01-31,\n" +
        "P2CODE-1,Variant Widget,Beta Config,120.00,2027-01-05,2027-01-31,\n",
      { supplierCode },
    );
    await reviewAndApply(admin, first.batchId!, decisionsFor(await rowsOf(first.batchId!)));
    const recs1 = await db.itemCostRecord.findMany({ where: { batchId: first.batchId! }, orderBy: { configuration: "asc" } });
    const [alphaRec, betaRec] = recs1;
    // A NEW lineage (different file name) of the same pair, carrying
    // only the Beta variant at a new price.
    const second = await stageCsv(
      admin,
      HEADER + "P2CODE-1,Variant Widget,Beta Config,125.00,2027-01-08,2027-01-31,\n",
      { supplierCode, sourceFileName: "canon-feb.csv", listDate: new Date("2027-01-08T00:00:00Z"), confirmDifferentFileName: true },
    );
    const sRows = await rowsOf(second.batchId!);
    const sBeta = sRows.find((r) => r.configuration === "Beta Config")!;
    // The Beta row reaches its OWN Item (identity match), never the sibling's.
    expect(sBeta.matchedItemId).toBe(betaRec!.itemId);
    await reviewAndApply(admin, second.batchId!, decisionsFor(sRows));
    const alphaNow = await db.itemCostRecord.findUniqueOrThrow({ where: { id: alphaRec!.id } });
    expect(alphaNow.status).toBe("ACTIVE");
    expect(alphaNow.dp.toFixed(2)).toBe("100.00");
    const betaOld = await db.itemCostRecord.findUniqueOrThrow({ where: { id: betaRec!.id } });
    expect(betaOld.status).toBe("SUPERSEDED");
    const betaNew = await db.itemCostRecord.findFirstOrThrow({ where: { batchId: second.batchId!, itemId: betaRec!.itemId } });
    expect(betaNew.dp.toFixed(2)).toBe("125.00");
    expect(betaNew.status).toBe("ACTIVE");
  });

  it("S-H3 pin: a same-batch folded CONFLICT winner never resolves onto the sibling Item created earlier in the apply", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `CANON-${tag()}`;
    const MH = "Part Number,Description,Model,Configuration,DP,Quote Date,Valid Until,Stock\n";
    // One batch, one folded code: variant Model One as a CANDIDATE
    // (creates its Item first, in row order) and variant Model Two
    // as an in-batch conflict pair with a decided winner. No
    // pre-existing Items for either variant.
    const batch = await stageCsv(
      admin,
      MH +
        "P2CODE-9,Folded Widget,Model One,Standard,100.00,2027-01-05,2027-01-31,\n" +
        "P2CODE-9,Folded Widget,Model Two,Standard,121.00,2027-01-05,2027-01-31,\n" +
        "P2CODE-9,Folded Widget,Model Two,Standard,122.00,2027-01-05,2027-01-31,\n",
      { supplierCode },
    );
    const rows = await rowsOf(batch.batchId!);
    const rowA = rows.find((r) => r.model === "Model One")!;
    const rowB1 = rows.find((r) => r.model === "Model Two" && r.dp?.toFixed(2) === "121.00")!;
    const rowB2 = rows.find((r) => r.model === "Model Two" && r.dp?.toFixed(2) === "122.00")!;
    expect(rowA.classification).toBe("CANDIDATE");
    expect(rowB2.classification).toBe("CONFLICT");
    const decisions: ApplyDecisions = {
      rows: [
        { rowId: rowA.id, action: "apply", createItem: { unit: "pc" } },
        { rowId: rowB1.id, action: "skip" },
        { rowId: rowB2.id, action: "apply", createItem: { unit: "pc" } },
        // The RUN row and any other staged rows are skipped.
        ...rows
          .filter((r) => ![rowA.id, rowB1.id, rowB2.id].includes(r.id))
          .map((r) => ({ rowId: r.id, action: "skip" as const })),
      ],
    };
    await reviewAndApply(admin, batch.batchId!, decisions);
    const batchRecords = await db.itemCostRecord.findMany({ where: { batchId: batch.batchId! }, include: { item: true } });
    expect(batchRecords).toHaveLength(2);
    const recA = batchRecords.find((r) => r.model === "Model One")!;
    const recB = batchRecords.find((r) => r.model === "Model Two")!;
    expect(recB.dp.toFixed(2)).toBe("122.00");
    // The winner's record sits on its OWN Item — never on the
    // sibling Item created earlier in the same apply.
    expect(recB.itemId).not.toBe(recA.itemId);
    expect(recA.item.sku).toContain("MODEL-ONE");
    expect(recB.item.sku).toContain("MODEL-TWO");
  });

  it("N1 pin: a folded variant whose composed name collides with its sibling's never attaches to the sibling Item created in the same apply", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `P2N1-${tag()}`;
    const MH2 = "Part Number,Description,Model,Configuration,DP,Quote Date,Valid Until,Stock\n";
    const staged = await stageCsv(
      admin,
      MH2 +
        "P2CODE-7,Series Widget 4125 4135 Standard,4125,Standard,100,2027-01-05,2027-01-31,\n" +
        "P2CODE-7,Series Widget 4125 4135 Standard,4135,Standard,200,2027-01-05,2027-01-31,\n",
      { supplierCode },
    );
    const rows = await rowsOf(staged.batchId!);
    expect(rows.map((r) => r.classification)).toEqual(["CANDIDATE", "CANDIDATE"]);
    const applied = await reviewAndApply(admin, staged.batchId!, {
      rows: [
        { rowId: rows[0]!.id, action: "apply", createItem: { unit: "unit" } },
        { rowId: rows[1]!.id, action: "apply", createItem: { unit: "unit" } },
      ],
    });
    expect(applied.status).toBe("APPLIED");
    expect(applied.itemsCreated).toBe(2);
    const records = await db.itemCostRecord.findMany({
      where: { distributorPartCode: "P2CODE-7" },
      include: { item: true },
    });
    expect(records).toHaveLength(2);
    expect(new Set(records.map((r) => r.itemId)).size).toBe(2);
    const skus = records.map((r) => r.item.sku ?? "").sort();
    expect(skus[0]).toContain("4125");
    expect(skus[1]).toContain("4135");
  });

  it("N4 pin: reclassification never strips a section-derived configKey (the M3 carry-through)", async () => {
    const dirs = [
      "/srv/muse/hacien/audit-srv/rehearsal-lists",
      join(homedir(), "workspace/hacien/rehearsal-lists-2026-12-13"),
    ];
    const dir = dirs.find((d) => existsSync(join(d, "canon-copiers-and-consumables-dec2026.xlsx")));
    if (!dir) return; // fixture not present in this environment
    const admin = await makeUser("costs");
    const bytes = readFileSync(join(dir, "canon-copiers-and-consumables-dec2026.xlsx"));
    const staged = await pricelistImportStaging.stage(
      {
        supplierCode: `P2N4-${tag()}`,
        vendorBrand: "Canon",
        listDate: new Date("2026-12-01T00:00:00Z"),
        validUntil: new Date("2026-12-31T00:00:00Z"),
        sourceFileName: "canon-copiers-and-consumables-dec2026.xlsx",
        sheet: "iF 1440",
        headerRow: 10,
        profile: "configurator",
        bytes,
        today: TODAY,
      },
      admin,
    );
    const before = await rowsOf(staged.batchId!);
    const unit = before.find((r) => r.distributorPartCode === "7188C003AA");
    expect(unit?.configKey).toBe("single tray configuration");
    await pricelistLineage.reclassify(staged.batchId!, admin);
    const after = await rowsOf(staged.batchId!);
    const unitAfter = after.find((r) => r.distributorPartCode === "7188C003AA");
    expect(unitAfter?.configKey).toBe("single tray configuration");
  });

  it("H-M3 pin: a configured successor matches its pre-P2 record (identity fields NULL) — no duplicate Item, no spurious REMOVED", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `P2HM3-${tag()}`;
    const first = await stageCsv(admin, HEADER + "P2-OLD-9,Legacy Widget,,100,2027-01-05,2027-01-31,\n", { supplierCode });
    await reviewAndApply(admin, first.batchId!, decisionsFor(await rowsOf(first.batchId!)));
    const legacy = await db.itemCostRecord.findFirstOrThrow({ where: { distributorPartCode: "P2-OLD-9" } });
    await db.itemCostRecord.update({
      where: { id: legacy.id },
      data: { model: null, configuration: null, rowClass: null },
    });
    const MH3 = "Part Number,Description,Model,Configuration,DP,Quote Date,Valid Until,Stock\n";
    const successor = await stageCsv(
      admin,
      MH3 + "P2-OLD-9,Legacy Widget,,2P 1U,110,2027-01-05,2027-01-31,\n",
      { supplierCode, listDate: new Date("2027-01-08T00:00:00Z") },
    );
    const sRows = await rowsOf(successor.batchId!);
    const product = sRows.find((r) => r.distributorPartCode === "P2-OLD-9");
    expect(product?.classification).toBe("MATCHED_CHANGED");
    expect(product?.matchedItemId).toBe(legacy.itemId);
    expect(sRows.some((r) => r.classification === "REMOVED")).toBe(false);
    const applied = await reviewAndApply(admin, successor.batchId!, decisionsFor(sRows));
    expect(applied.itemsCreated).toBe(0);
    const now = await db.itemCostRecord.findFirstOrThrow({
      where: { itemId: legacy.itemId, status: "ACTIVE" },
    });
    expect(now.configuration).toBe("2P 1U");
    expect(now.dp.toFixed(2)).toBe("110.00");
  });

  it("H-M1 pin: a sibling sheet staged after review never changes what the reviewed batch's apply composes", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `P2HM1-${tag()}`;
    const MH4 = "Part Number,Description,Model,Configuration,DP,Quote Date,Valid Until,Stock\n";
    const batchA = await stageCsv(admin, MH4 + "P2CODE-11,Solo Widget,Model One,Standard,100,2027-01-05,2027-01-31,\n", { supplierCode });
    const aRow = await db.pricelistImportBatch.findUniqueOrThrow({ where: { id: batchA.batchId! } });
    const scopeKey = `${supplierCode}|Canon|P2CODE11`;
    expect((aRow.foldedCodeKeys as string[] | null) ?? []).not.toContain(scopeKey);
    await pricelistApply.reviewBatch(batchA.batchId!, decisionsFor(await rowsOf(batchA.batchId!)), admin);
    // A sibling sheet (a second model for the same code) is staged
    // AFTER the review — under a recomputed folded set this would
    // flip the code to folded and change batch A's composed SKU.
    const batchB = await stageCsv(admin, MH4 + "P2CODE-11,Solo Widget,Model One,Standard,100,2027-01-05,2027-01-31,\n" + "P2CODE-11,Solo Widget,Model Two,Standard,200,2027-01-05,2027-01-31,\n", {
      supplierCode,
      sourceFileName: "canon-feb.csv",
      listDate: new Date("2027-01-08T00:00:00Z"),
      confirmDifferentFileName: true,
    });
    const bRow = await db.pricelistImportBatch.findUniqueOrThrow({ where: { id: batchB.batchId! } });
    expect((bRow.foldedCodeKeys as string[] | null) ?? []).toContain(scopeKey);
    const applied = await pricelistApply.applyBatch(batchA.batchId!, decisionsFor(await rowsOf(batchA.batchId!)), admin, { today: TODAY });
    expect(applied.status).toBe("APPLIED");
    const rec = await db.itemCostRecord.findFirstOrThrow({ where: { distributorPartCode: "P2CODE-11", status: "ACTIVE" } });
    const item = await db.item.findUniqueOrThrow({ where: { id: rec.itemId } });
    expect(item.sku).toBe("P2CODE11-STANDARD");
  });

  it("H-M6 pin: a model-less row on a folded code is refused at apply — never a guessed product", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `P2HM6-${tag()}`;
    const MH5 = "Part Number,Description,Model,Configuration,DP,Quote Date,Valid Until,Stock\n";
    const pair = await stageCsv(
      admin,
      MH5 +
        "P2CODE-13,HM6 Folded Widget,Model One,Standard,100,2027-01-05,2027-01-31,\n" +
        "P2CODE-13,HM6 Folded Widget,Model Two,Standard,200,2027-01-05,2027-01-31,\n",
      { supplierCode },
    );
    await reviewAndApply(admin, pair.batchId!, decisionsFor(await rowsOf(pair.batchId!)));
    const blind = await stageCsv(admin, MH5 + "P2CODE-13,HM6 Folded Widget Renewal,,Standard,150,2027-01-05,2027-01-31,\n", {
      supplierCode,
      sourceFileName: "canon-feb.csv",
      listDate: new Date("2027-01-08T00:00:00Z"),
      confirmDifferentFileName: true,
    });
    const blindRows = await rowsOf(blind.batchId!);
    const blindRow = blindRows.find((r) => r.distributorPartCode === "P2CODE-13")!;
    expect(blindRow.classification).toBe("NEAR_MATCH");
    await expect(
      reviewAndApply(admin, blind.batchId!, {
        rows: [{ rowId: blindRow.id, action: "apply", createItem: { unit: "unit" } }],
      }),
    ).rejects.toThrow(/shared by several models/);
    const items = await db.itemCostRecord.findMany({ where: { distributorPartCode: "P2CODE-13" }, select: { itemId: true } });
    expect(new Set(items.map((r) => r.itemId)).size).toBe(2);
  });

  it("N-H1 pin: a model-less row on a folded code with only one sibling Item present is not silently matched onto it", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `P2H8-${tag()}`;
    const MH6 = "Part Number,Description,Model,Configuration,DP,Quote Date,Valid Until,Stock\n";
    // Two models share one code (folded). Only Model One's batch is
    // applied, so only Model One's Item exists.
    const first = await stageCsv(admin, MH6 + "P2H8-1,P2H8 Folded Widget,Model One,Standard,100,2027-01-05,2027-01-31,\n", {
      supplierCode,
    });
    await reviewAndApply(admin, first.batchId!, decisionsFor(await rowsOf(first.batchId!)));
    const recA = await db.itemCostRecord.findFirstOrThrow({ where: { distributorPartCode: "P2H8-1" } });
    // The successor list still carries the second model (the code
    // stays folded in this classification universe: Model One's
    // record + the Model Two row), plus a model-less row for the
    // same code. The model-less row's only candidate is Model
    // One's Item — but the row could be Model Two's product, so it
    // must surface for a person's decision, never a clean match.
    const successor = await stageCsv(
      admin,
      MH6 +
        "P2H8-1,P2H8 Folded Widget,Model Two,Standard,200,2027-01-05,2027-01-31,\n" +
        "P2H8-1,P2H8 Folded Widget Renewal,,Standard,150,2027-01-05,2027-01-31,\n",
      { supplierCode, sourceFileName: "canon-feb.csv", listDate: new Date("2027-01-08T00:00:00Z"), confirmDifferentFileName: true },
    );
    const sRows = await rowsOf(successor.batchId!);
    const blindRow = sRows.find((r) => r.name === "P2H8 Folded Widget Renewal")!;
    expect(blindRow.classification).toBe("NEAR_MATCH");
    expect(blindRow.matchedItemId).toBeNull();
    const near = (blindRow.nearMatches as { itemId: string; reason: string }[] | null) ?? [];
    const nearA = near.find((n) => n.itemId === recA.itemId);
    expect(nearA).toBeDefined();
    expect(nearA!.reason).toContain("carries no model to tell them apart");
    // A create decision must not silently write onto Model One's
    // Item either: the H-M6 apply-side fence refuses it.
    await expect(
      reviewAndApply(admin, successor.batchId!, {
        rows: sRows.map((r) =>
          r.id === blindRow.id
            ? { rowId: r.id, action: "apply" as const, createItem: { unit: "unit" } }
            : { rowId: r.id, action: "skip" as const },
        ),
      }),
    ).rejects.toThrow(/shared by several models/);
    const records = await db.itemCostRecord.findMany({ where: { distributorPartCode: "P2H8-1" } });
    expect(records).toHaveLength(1);
    expect(records[0]!.id).toBe(recA.id);
    expect(records[0]!.status).toBe("ACTIVE");
    expect(records[0]!.dp.toFixed(2)).toBe("100.00");
  });

  it("H-M7 pin: a REMOVED row never retires the record a sibling row created inside the same apply", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `P2HM7-${tag()}`;
    const first = await stageCsv(admin, HEADER + "P2H7-OLD,Shared Widget,,100,2027-01-05,2027-01-31,\n", { supplierCode });
    await reviewAndApply(admin, first.batchId!, decisionsFor(await rowsOf(first.batchId!)));
    const shared = await db.itemCostRecord.findFirstOrThrow({ where: { distributorPartCode: "P2H7-OLD" } });
    const successor = await stageCsv(admin, HEADER + "P2H7-NEW,Shared Widget,,150,2027-01-05,2027-01-31,\n", {
      supplierCode,
      listDate: new Date("2027-01-08T00:00:00Z"),
    });
    const sRows = await rowsOf(successor.batchId!);
    const writer = sRows.find((r) => r.distributorPartCode === "P2H7-NEW")!;
    const removed = sRows.find((r) => r.classification === "REMOVED")!;
    expect(writer.classification).toBe("SUGGESTED_MATCH");
    const applied = await reviewAndApply(admin, successor.batchId!, {
      rows: [
        { rowId: writer.id, action: "apply", attachToItemId: shared.itemId },
        { rowId: removed.id, action: "apply" },
      ],
    });
    expect(applied.status).toBe("APPLIED");
    const fresh = await db.itemCostRecord.findFirstOrThrow({ where: { distributorPartCode: "P2H7-NEW" } });
    expect(fresh.status).toBe("ACTIVE");
    const old = await db.itemCostRecord.findUniqueOrThrow({ where: { id: shared.id } });
    expect(old.status).toBe("SUPERSEDED");
    expect(applied.recordsRetired).toBe(0);
  });

  it("N-H2 pin 1 (P2H9): a model-less successor row is NEAR_MATCH when the second model exists only as another batch's STAGED rows", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `P2H9A-${tag()}`;
    const MH9 = "Part Number,Description,Model,Configuration,DP,Quote Date,Valid Until,Stock\n";
    // Model One: staged + applied — the sole Item/record for the code.
    const first = await stageCsv(admin, MH9 + "P2H9-1,P2H9 Folded Widget,Model One,Standard,100,2027-01-05,2027-01-31,\n", {
      supplierCode,
    });
    await reviewAndApply(admin, first.batchId!, decisionsFor(await rowsOf(first.batchId!)));
    const recA = await db.itemCostRecord.findFirstOrThrow({ where: { distributorPartCode: "P2H9-1" } });
    expect(recA.model).toBe("Model One");
    // Model Two: staged in a SECOND batch (same supplier+brand) and
    // left STAGED — it exists nowhere else: no Item, no record.
    const second = await stageCsv(admin, MH9 + "P2H9-1,P2H9 Folded Widget,Model Two,Standard,200,2027-01-05,2027-01-31,\n", {
      supplierCode,
      listDate: new Date("2027-01-06T00:00:00Z"),
    });
    const secondBatch = await db.pricelistImportBatch.findUniqueOrThrow({ where: { id: second.batchId! } });
    expect(secondBatch.status).toBe("STAGED");
    // Successor batch: ONLY a model-less row for the code, price differs.
    const successor = await stageCsv(admin, MH9 + "P2H9-1,P2H9 Folded Widget Renewal,,Standard,150,2027-01-08,2027-01-31,\n", {
      supplierCode,
      listDate: new Date("2027-01-08T00:00:00Z"),
    });
    const sRows = await rowsOf(successor.batchId!);
    const blindRow = sRows.find((r) => r.name === "P2H9 Folded Widget Renewal")!;
    // The other batch's staged Model Two row folds the code in THIS
    // classification too: the blind row can never silently match.
    expect(blindRow.classification).toBe("NEAR_MATCH");
    expect(blindRow.matchedItemId).toBeNull();
    const near = (blindRow.nearMatches as { itemId: string; reason: string }[] | null) ?? [];
    const nearA = near.find((n) => n.itemId === recA.itemId);
    expect(nearA).toBeDefined();
    expect(nearA!.reason).toContain("carries no model to tell them apart");
    // A create decision is refused by the H-M6 fence (the batch
    // snapshot now binds the wider folded set).
    await expect(
      reviewAndApply(admin, successor.batchId!, {
        rows: sRows.map((r) =>
          r.id === blindRow.id
            ? { rowId: r.id, action: "apply" as const, createItem: { unit: "unit" } }
            : { rowId: r.id, action: "skip" as const },
        ),
      }),
    ).rejects.toThrow(/shared by several models/);
    // Model One's record is untouched.
    const recNow = await db.itemCostRecord.findUniqueOrThrow({ where: { id: recA.id } });
    expect(recNow.status).toBe("ACTIVE");
    expect(recNow.dp.toFixed(2)).toBe("100.00");
    const records = await db.itemCostRecord.findMany({ where: { distributorPartCode: "P2H9-1" } });
    expect(records).toHaveLength(1);
  });

  it("N-H2 pin 2 (P2H9): the DATES_ONLY variant — identical price, strictly forward dates — is still NEAR_MATCH, never DATES_ONLY", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `P2H9B-${tag()}`;
    const MH9 = "Part Number,Description,Model,Configuration,DP,Quote Date,Valid Until,Stock\n";
    const first = await stageCsv(admin, MH9 + "P2H9-2,P2H9 Dates Widget,Model One,Standard,100,2027-01-05,2027-01-31,\n", {
      supplierCode,
    });
    await reviewAndApply(admin, first.batchId!, decisionsFor(await rowsOf(first.batchId!)));
    const recA = await db.itemCostRecord.findFirstOrThrow({ where: { distributorPartCode: "P2H9-2" } });
    const second = await stageCsv(admin, MH9 + "P2H9-2,P2H9 Dates Widget,Model Two,Standard,200,2027-01-05,2027-01-31,\n", {
      supplierCode,
      listDate: new Date("2027-01-06T00:00:00Z"),
    });
    const secondBatch = await db.pricelistImportBatch.findUniqueOrThrow({ where: { id: second.batchId! } });
    expect(secondBatch.status).toBe("STAGED");
    // Model-less successor row: SAME price, quote date strictly forward.
    const successor = await stageCsv(admin, MH9 + "P2H9-2,P2H9 Dates Widget Renewal,,Standard,100,2027-01-08,2027-01-31,\n", {
      supplierCode,
      listDate: new Date("2027-01-08T00:00:00Z"),
    });
    const sRows = await rowsOf(successor.batchId!);
    const blindRow = sRows.find((r) => r.name === "P2H9 Dates Widget Renewal")!;
    expect(blindRow.classification).toBe("NEAR_MATCH");
    expect(blindRow.matchedItemId).toBeNull();
    const recNow = await db.itemCostRecord.findUniqueOrThrow({ where: { id: recA.id } });
    expect(recNow.status).toBe("ACTIVE");
    expect(recNow.dp.toFixed(2)).toBe("100.00");
    expect(recNow.quoteDate?.toISOString().slice(0, 10)).toBe("2027-01-05");
    expect(recNow.validUntil?.toISOString().slice(0, 10)).toBe("2027-01-31");
  });

  it("N-H2 pin 3 (P2H9): a second model present only in a ROLLED_BACK batch does NOT fold — the model-less row matches Model One normally", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `P2H9C-${tag()}`;
    const MH9 = "Part Number,Description,Model,Configuration,DP,Quote Date,Valid Until,Stock\n";
    const first = await stageCsv(admin, MH9 + "P2H9-3,P2H9 Exclusion Widget,Model One,Standard,100,2027-01-05,2027-01-31,\n", {
      supplierCode,
    });
    await reviewAndApply(admin, first.batchId!, decisionsFor(await rowsOf(first.batchId!)));
    const recA = await db.itemCostRecord.findFirstOrThrow({ where: { distributorPartCode: "P2H9-3" } });
    // Model Two staged, then its batch is rolled back — the
    // apply.ts fallback mirror excludes ROLLED_BACK batches, so
    // this model must not fold the code.
    const second = await stageCsv(admin, MH9 + "P2H9-3,P2H9 Exclusion Widget,Model Two,Standard,200,2027-01-05,2027-01-31,\n", {
      supplierCode,
      listDate: new Date("2027-01-06T00:00:00Z"),
    });
    await db.pricelistImportBatch.update({ where: { id: second.batchId! }, data: { status: "ROLLED_BACK" } });
    const successor = await stageCsv(admin, MH9 + "P2H9-3,P2H9 Exclusion Widget Renewal,,Standard,150,2027-01-08,2027-01-31,\n", {
      supplierCode,
      listDate: new Date("2027-01-08T00:00:00Z"),
    });
    const sRows = await rowsOf(successor.batchId!);
    const blindRow = sRows.find((r) => r.name === "P2H9 Exclusion Widget Renewal")!;
    expect(blindRow.classification).toBe("MATCHED_CHANGED");
    expect(blindRow.matchedItemId).toBe(recA.itemId);
  });

  it("R4-S1 pin 1 (P2H10): a sibling staged after review folds the code — apply of the reviewed model-less successor is refused, and re-classification heals it to NEAR_MATCH", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `P2H10A-${tag()}`;
    const MH10 = "Part Number,Description,Model,Configuration,DP,Quote Date,Valid Until,Stock\n";
    // Model One: staged + applied — the sole ACTIVE record.
    const first = await stageCsv(admin, MH10 + "P2H10-1,P2H10 Folded Widget,Model One,Standard,100,2027-01-05,2027-01-31,\n", {
      supplierCode,
    });
    await reviewAndApply(admin, first.batchId!, decisionsFor(await rowsOf(first.batchId!)));
    const recA = await db.itemCostRecord.findFirstOrThrow({ where: { distributorPartCode: "P2H10-1" } });
    expect(recA.status).toBe("ACTIVE");
    // Successor: a model-less row only, price differs. No Model Two
    // exists anywhere, so the code is unfolded and the row matches.
    const successor = await stageCsv(admin, MH10 + "P2H10-1,P2H10 Folded Widget Renewal,,Standard,150,2027-01-08,2027-01-31,\n", {
      supplierCode,
      listDate: new Date("2027-01-08T00:00:00Z"),
    });
    const sRows = await rowsOf(successor.batchId!);
    const blindRow = sRows.find((r) => r.name === "P2H10 Folded Widget Renewal")!;
    expect(blindRow.classification).toBe("MATCHED_CHANGED");
    expect(blindRow.matchedItemId).toBe(recA.itemId);
    const decisions = decisionsFor(sRows);
    await pricelistApply.reviewBatch(successor.batchId!, decisions, admin);
    // THEN a Model Two batch for the same code is staged — the
    // folded set the successor was classified and reviewed under
    // no longer stands.
    await stageCsv(admin, MH10 + "P2H10-1,P2H10 Folded Widget,Model Two,Standard,200,2027-01-05,2027-01-31,\n", {
      supplierCode,
      listDate: new Date("2027-01-06T00:00:00Z"),
    });
    // Apply refuses whole with the re-classify message.
    await expect(pricelistApply.applyBatch(successor.batchId!, decisions, admin, { today: TODAY })).rejects.toThrow(
      /Re-classify the batch/,
    );
    // Model One record untouched: still ACTIVE at the original price/dates.
    const recNow = await db.itemCostRecord.findUniqueOrThrow({ where: { id: recA.id } });
    expect(recNow.status).toBe("ACTIVE");
    expect(recNow.dp.toFixed(2)).toBe("100.00");
    expect(recNow.validUntil?.toISOString()).toBe(recA.validUntil?.toISOString());
    // Healing path: re-classification re-snapshots against the
    // current universe — the model-less row now surfaces honestly.
    await pricelistLineage.reclassify(successor.batchId!, admin);
    const healed = (await rowsOf(successor.batchId!)).find((r) => r.name === "P2H10 Folded Widget Renewal")!;
    expect(healed.classification).toBe("NEAR_MATCH");
    expect(healed.matchedItemId).toBeNull();
  });

  it("R4-S1 pin 2 (P2H10): a sibling staged after staging but before review — the review itself is refused and the record stays untouched", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `P2H10B-${tag()}`;
    const MH10 = "Part Number,Description,Model,Configuration,DP,Quote Date,Valid Until,Stock\n";
    const first = await stageCsv(admin, MH10 + "P2H10-2,P2H10 Review Widget,Model One,Standard,100,2027-01-05,2027-01-31,\n", {
      supplierCode,
    });
    await reviewAndApply(admin, first.batchId!, decisionsFor(await rowsOf(first.batchId!)));
    const recA = await db.itemCostRecord.findFirstOrThrow({ where: { distributorPartCode: "P2H10-2" } });
    // Successor staged (model-less row, MATCHED_CHANGED)...
    const successor = await stageCsv(admin, MH10 + "P2H10-2,P2H10 Review Widget Renewal,,Standard,150,2027-01-08,2027-01-31,\n", {
      supplierCode,
      listDate: new Date("2027-01-08T00:00:00Z"),
    });
    const sRows = await rowsOf(successor.batchId!);
    const blindRow = sRows.find((r) => r.name === "P2H10 Review Widget Renewal")!;
    expect(blindRow.classification).toBe("MATCHED_CHANGED");
    // ...and the Model Two sibling is staged BEFORE the review.
    await stageCsv(admin, MH10 + "P2H10-2,P2H10 Review Widget,Model Two,Standard,200,2027-01-05,2027-01-31,\n", {
      supplierCode,
      listDate: new Date("2027-01-06T00:00:00Z"),
    });
    await expect(pricelistApply.reviewBatch(successor.batchId!, decisionsFor(sRows), admin)).rejects.toThrow(
      /Re-classify the batch/,
    );
    const batchNow = await db.pricelistImportBatch.findUniqueOrThrow({ where: { id: successor.batchId! } });
    expect(batchNow.status).toBe("STAGED");
    const recNow = await db.itemCostRecord.findUniqueOrThrow({ where: { id: recA.id } });
    expect(recNow.status).toBe("ACTIVE");
    expect(recNow.dp.toFixed(2)).toBe("100.00");
  });

  it("R5-S1 pin 1 (P2H11): the successor row carries the SAME description as the first list — its composed name hits the sibling Item name exactly, so re-classification must not re-base the SUGGESTED_MATCH onto the sibling record", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `P2H11A-${tag()}`;
    const MH11 = "Part Number,Description,Model,Configuration,DP,Quote Date,Valid Until,Stock\n";
    // Model One: staged + applied — the sole ACTIVE record. Its
    // Item name is composed as name + config suffix.
    const first = await stageCsv(admin, MH11 + "P2H11-1,P2H11 Folded Widget,Model One,Standard,100,2027-01-05,2027-01-31,\n", {
      supplierCode,
    });
    await reviewAndApply(admin, first.batchId!, decisionsFor(await rowsOf(first.batchId!)));
    const recA = await db.itemCostRecord.findFirstOrThrow({ where: { distributorPartCode: "P2H11-1" } });
    expect(recA.status).toBe("ACTIVE");
    const itemA = await db.item.findUniqueOrThrow({ where: { id: recA.itemId } });
    expect(itemA.name).toBe("P2H11 Folded Widget \u2014 Standard");
    // Successor: a model-less row with the description UNCHANGED
    // from the first list's row (same name text, same
    // configuration, new price). No Model Two exists anywhere yet,
    // so the code is unfolded and the row matches.
    const successor = await stageCsv(admin, MH11 + "P2H11-1,P2H11 Folded Widget,,Standard,150,2027-01-08,2027-01-31,\n", {
      supplierCode,
      listDate: new Date("2027-01-08T00:00:00Z"),
    });
    const sRows = await rowsOf(successor.batchId!);
    const blindRow = sRows.find((r) => r.name === "P2H11 Folded Widget")!;
    expect(blindRow.classification).toBe("MATCHED_CHANGED");
    expect(blindRow.matchedItemId).toBe(recA.itemId);
    const decisions = decisionsFor(sRows);
    await pricelistApply.reviewBatch(successor.batchId!, decisions, admin);
    // THEN a Model Two batch for the same code is staged — the
    // code folds, and apply refuses whole with the re-classify
    // message (the R4-S1 doors).
    await stageCsv(admin, MH11 + "P2H11-1,P2H11 Folded Widget,Model Two,Standard,200,2027-01-05,2027-01-31,\n", {
      supplierCode,
      listDate: new Date("2027-01-06T00:00:00Z"),
    });
    await expect(pricelistApply.applyBatch(successor.batchId!, decisions, admin, { today: TODAY })).rejects.toThrow(
      /Re-classify the batch/,
    );
    // Healing path: re-classification. Fresh classification yields
    // SUGGESTED_MATCH — the model-less row's composed name (name +
    // config suffix, no model scoped in) exactly hits the sibling
    // Item's name — with the suggestion pointing at Model One's
    // Item. Before the R5-S1 gate, the SUGGESTED_MATCH re-basing
    // limb converted this row to MATCHED_CHANGED on the sibling's
    // record, silently. It must now stay SUGGESTED_MATCH with no
    // matched ids: a person's attach decision at review is the
    // only way onto that record.
    await pricelistLineage.reclassify(successor.batchId!, admin);
    const healed = (await rowsOf(successor.batchId!)).find((r) => r.name === "P2H11 Folded Widget")!;
    expect(healed.classification).toBe("SUGGESTED_MATCH");
    expect(healed.matchedItemId).toBeNull();
    expect(healed.matchedCostRecordId).toBeNull();
    expect((healed.suggestions as unknown as { itemId: string }[])[0]?.itemId).toBe(recA.itemId);
    // Model One's record untouched throughout.
    const recAfter = await db.itemCostRecord.findUniqueOrThrow({ where: { id: recA.id } });
    expect(recAfter.status).toBe("ACTIVE");
    expect(recAfter.dp.toFixed(2)).toBe("100.00");
    expect(recAfter.validUntil?.toISOString()).toBe(recA.validUntil?.toISOString());
  });

  it("R6-S1 pin 1 (P2H12): SUGGESTED_MATCH heal — a person's explicit attach decision confers limb-(iii) cover and the apply completes on the sibling Item", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `P2H12A-${tag()}`;
    const MH12 = "Part Number,Description,Model,Configuration,DP,Quote Date,Valid Until,Stock\n";
    // Model One: staged + applied — the sole ACTIVE record.
    const first = await stageCsv(admin, MH12 + "P2H12-1,P2H12 Folded Widget,Model One,Standard,100,2027-01-05,2027-01-31,\n", {
      supplierCode,
    });
    await reviewAndApply(admin, first.batchId!, decisionsFor(await rowsOf(first.batchId!)));
    const recA = await db.itemCostRecord.findFirstOrThrow({ where: { distributorPartCode: "P2H12-1" } });
    expect(recA.status).toBe("ACTIVE");
    // Successor: model-less, SAME description, new price — matches
    // while the code is unfolded.
    const successor = await stageCsv(admin, MH12 + "P2H12-1,P2H12 Folded Widget,,Standard,150,2027-01-08,2027-01-31,\n", {
      supplierCode,
      listDate: new Date("2027-01-08T00:00:00Z"),
    });
    const sRows = await rowsOf(successor.batchId!);
    const blindRow = sRows.find((r) => r.name === "P2H12 Folded Widget")!;
    expect(blindRow.classification).toBe("MATCHED_CHANGED");
    const decisions0 = decisionsFor(sRows);
    await pricelistApply.reviewBatch(successor.batchId!, decisions0, admin);
    // The Model Two sibling folds the code; apply refuses (R4-S1).
    await stageCsv(admin, MH12 + "P2H12-1,P2H12 Folded Widget,Model Two,Standard,200,2027-01-05,2027-01-31,\n", {
      supplierCode,
      listDate: new Date("2027-01-06T00:00:00Z"),
    });
    await expect(pricelistApply.applyBatch(successor.batchId!, decisions0, admin, { today: TODAY })).rejects.toThrow(
      /Re-classify the batch/,
    );
    // Heal: SUGGESTED_MATCH, no matched ids, suggestion at Model One.
    await pricelistLineage.reclassify(successor.batchId!, admin);
    const healedRows = await rowsOf(successor.batchId!);
    const healed = healedRows.find((r) => r.name === "P2H12 Folded Widget")!;
    expect(healed.classification).toBe("SUGGESTED_MATCH");
    expect(healed.matchedCostRecordId).toBeNull();
    expect((healed.suggestions as unknown as { itemId: string }[])[0]?.itemId).toBe(recA.itemId);
    // The person makes the intended decision: attach to Model One's
    // Item. Before R6-S1 this apply could never complete — limb
    // (iii) refused the very record the attach was about to
    // supersede, and re-classification returned the identical gated
    // state (livelock).
    const decisions = decisionsFor(healedRows);
    decisions.rows.find((d) => d.rowId === healed.id)!.attachToItemId = recA.itemId;
    const applied = await reviewAndApply(admin, successor.batchId!, decisions);
    expect(applied.status).toBe("APPLIED");
    expect(applied.recordsSuperseded).toBe(1);
    expect(applied.recordsCreated).toBe(1);
    expect(applied.recordsRetired).toBe(0);
    expect(applied.itemsCreated).toBe(0);
    // Model One's old record SUPERSEDED; the successor's record is
    // ACTIVE on Model One's Item at the successor's DP.
    const recAfter = await db.itemCostRecord.findUniqueOrThrow({ where: { id: recA.id } });
    expect(recAfter.status).toBe("SUPERSEDED");
    const successorRec = await db.itemCostRecord.findFirstOrThrow({
      where: { batchId: successor.batchId!, itemId: recA.itemId },
    });
    expect(successorRec.status).toBe("ACTIVE");
    expect(successorRec.dp.toFixed(2)).toBe("150.00");
    expect(successorRec.distributorPartCode).toBe("P2H12-1");
  });

  it("R6-S1 pin 2 (P2H12): NEAR_MATCH heal — a person's explicit attach decision confers limb-(iii) cover and the apply completes on the sibling Item", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `P2H12B-${tag()}`;
    const MH12 = "Part Number,Description,Model,Configuration,DP,Quote Date,Valid Until,Stock\n";
    const first = await stageCsv(admin, MH12 + "P2H12-2,P2H12 Near Widget,Model One,Standard,100,2027-01-05,2027-01-31,\n", {
      supplierCode,
    });
    await reviewAndApply(admin, first.batchId!, decisionsFor(await rowsOf(first.batchId!)));
    const recA = await db.itemCostRecord.findFirstOrThrow({ where: { distributorPartCode: "P2H12-2" } });
    expect(recA.status).toBe("ACTIVE");
    // Successor: model-less, RENEWED description, new price.
    const successor = await stageCsv(admin, MH12 + "P2H12-2,P2H12 Near Widget Renewal,,Standard,150,2027-01-08,2027-01-31,\n", {
      supplierCode,
      listDate: new Date("2027-01-08T00:00:00Z"),
    });
    const sRows = await rowsOf(successor.batchId!);
    const blindRow = sRows.find((r) => r.name === "P2H12 Near Widget Renewal")!;
    expect(blindRow.classification).toBe("MATCHED_CHANGED");
    const decisions0 = decisionsFor(sRows);
    await pricelistApply.reviewBatch(successor.batchId!, decisions0, admin);
    await stageCsv(admin, MH12 + "P2H12-2,P2H12 Near Widget,Model Two,Standard,200,2027-01-05,2027-01-31,\n", {
      supplierCode,
      listDate: new Date("2027-01-06T00:00:00Z"),
    });
    await expect(pricelistApply.applyBatch(successor.batchId!, decisions0, admin, { today: TODAY })).rejects.toThrow(
      /Re-classify the batch/,
    );
    // Heal: NEAR_MATCH, no matched ids, near-match at Model One.
    await pricelistLineage.reclassify(successor.batchId!, admin);
    const healedRows = await rowsOf(successor.batchId!);
    const healed = healedRows.find((r) => r.name === "P2H12 Near Widget Renewal")!;
    expect(healed.classification).toBe("NEAR_MATCH");
    expect(healed.matchedCostRecordId).toBeNull();
    expect(((healed.nearMatches as unknown as { itemId: string }[]) ?? []).map((n) => n.itemId)).toContain(recA.itemId);
    // The person's explicit attach decision (replacing the default
    // create decision) confers the cover; the apply completes.
    const decisions = decisionsFor(healedRows);
    const d = decisions.rows.find((x) => x.rowId === healed.id)!;
    d.attachToItemId = recA.itemId;
    delete d.createItem;
    const applied = await reviewAndApply(admin, successor.batchId!, decisions);
    expect(applied.status).toBe("APPLIED");
    expect(applied.recordsSuperseded).toBe(1);
    expect(applied.recordsCreated).toBe(1);
    expect(applied.recordsRetired).toBe(0);
    expect(applied.itemsCreated).toBe(0);
    const recAfter = await db.itemCostRecord.findUniqueOrThrow({ where: { id: recA.id } });
    expect(recAfter.status).toBe("SUPERSEDED");
    const successorRec = await db.itemCostRecord.findFirstOrThrow({
      where: { batchId: successor.batchId!, itemId: recA.itemId },
    });
    expect(successorRec.status).toBe("ACTIVE");
    expect(successorRec.dp.toFixed(2)).toBe("150.00");
    expect(successorRec.distributorPartCode).toBe("P2H12-2");
  });

  it("R6-S1 pin 3 (P2H12): NEAR_MATCH heal WITHOUT an attach decision (create route) — no cover is conferred and the apply still refuses, sibling untouched", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `P2H12C-${tag()}`;
    const MH12 = "Part Number,Description,Model,Configuration,DP,Quote Date,Valid Until,Stock\n";
    const first = await stageCsv(admin, MH12 + "P2H12-3,P2H12 Guard Widget,Model One,Standard,100,2027-01-05,2027-01-31,\n", {
      supplierCode,
    });
    await reviewAndApply(admin, first.batchId!, decisionsFor(await rowsOf(first.batchId!)));
    const recA = await db.itemCostRecord.findFirstOrThrow({ where: { distributorPartCode: "P2H12-3" } });
    const successor = await stageCsv(admin, MH12 + "P2H12-3,P2H12 Guard Widget Renewal,,Standard,150,2027-01-08,2027-01-31,\n", {
      supplierCode,
      listDate: new Date("2027-01-08T00:00:00Z"),
    });
    const sRows = await rowsOf(successor.batchId!);
    const decisions0 = decisionsFor(sRows);
    await pricelistApply.reviewBatch(successor.batchId!, decisions0, admin);
    await stageCsv(admin, MH12 + "P2H12-3,P2H12 Guard Widget,Model Two,Standard,200,2027-01-05,2027-01-31,\n", {
      supplierCode,
      listDate: new Date("2027-01-06T00:00:00Z"),
    });
    await expect(pricelistApply.applyBatch(successor.batchId!, decisions0, admin, { today: TODAY })).rejects.toThrow(
      /Re-classify the batch/,
    );
    await pricelistLineage.reclassify(successor.batchId!, admin);
    const healedRows = await rowsOf(successor.batchId!);
    const healed = healedRows.find((r) => r.name === "P2H12 Guard Widget Renewal")!;
    expect(healed.classification).toBe("NEAR_MATCH");
    // Review with the CREATE decision (the default) — no attach, so
    // no limb-(iii) cover: the H-M6 fence refuses the apply, because
    // a model-less row on a folded code may not mint a guessed
    // product.
    const decisions = decisionsFor(healedRows);
    expect(decisions.rows.find((x) => x.rowId === healed.id)!.attachToItemId).toBeUndefined();
    await pricelistApply.reviewBatch(successor.batchId!, decisions, admin);
    await expect(pricelistApply.applyBatch(successor.batchId!, decisions, admin, { today: TODAY })).rejects.toThrow(
      /shared by several models/,
    );
    const recAfter = await db.itemCostRecord.findUniqueOrThrow({ where: { id: recA.id } });
    expect(recAfter.status).toBe("ACTIVE");
    expect(recAfter.dp.toFixed(2)).toBe("100.00");
    const written = await db.itemCostRecord.count({ where: { batchId: successor.batchId! } });
    expect(written).toBe(0);
  });

  it("R6-S1 pin 4 (P2H12): SUGGESTED_MATCH heal WITHOUT an attach decision — no cover route exists: an apply decision without attach is refused at review, and a skip lands nothing on the sibling", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `P2H12D-${tag()}`;
    const MH12 = "Part Number,Description,Model,Configuration,DP,Quote Date,Valid Until,Stock\n";
    const first = await stageCsv(admin, MH12 + "P2H12-4,P2H12 Skip Widget,Model One,Standard,100,2027-01-05,2027-01-31,\n", {
      supplierCode,
    });
    await reviewAndApply(admin, first.batchId!, decisionsFor(await rowsOf(first.batchId!)));
    const recA = await db.itemCostRecord.findFirstOrThrow({ where: { distributorPartCode: "P2H12-4" } });
    const successor = await stageCsv(admin, MH12 + "P2H12-4,P2H12 Skip Widget,,Standard,150,2027-01-08,2027-01-31,\n", {
      supplierCode,
      listDate: new Date("2027-01-08T00:00:00Z"),
    });
    const sRows = await rowsOf(successor.batchId!);
    const decisions0 = decisionsFor(sRows);
    await pricelistApply.reviewBatch(successor.batchId!, decisions0, admin);
    await stageCsv(admin, MH12 + "P2H12-4,P2H12 Skip Widget,Model Two,Standard,200,2027-01-05,2027-01-31,\n", {
      supplierCode,
      listDate: new Date("2027-01-06T00:00:00Z"),
    });
    await expect(pricelistApply.applyBatch(successor.batchId!, decisions0, admin, { today: TODAY })).rejects.toThrow(
      /Re-classify the batch/,
    );
    await pricelistLineage.reclassify(successor.batchId!, admin);
    const healedRows = await rowsOf(successor.batchId!);
    const healed = healedRows.find((r) => r.name === "P2H12 Skip Widget")!;
    expect(healed.classification).toBe("SUGGESTED_MATCH");
    // An apply decision that names no attach target is refused
    // outright — there is no attach-less route onto the record.
    const noAttach = decisionsFor(healedRows);
    await expect(pricelistApply.reviewBatch(successor.batchId!, noAttach, admin)).rejects.toThrow(/suggested match/);
    // The only attach-less decision left is skip: the batch applies
    // around the row and the sibling record is never touched.
    const skipDecisions = decisionsFor(healedRows, { [healed.id]: { action: "skip" } });
    const applied = await reviewAndApply(admin, successor.batchId!, skipDecisions);
    expect(applied.status).toBe("APPLIED");
    const recAfter = await db.itemCostRecord.findUniqueOrThrow({ where: { id: recA.id } });
    expect(recAfter.status).toBe("ACTIVE");
    expect(recAfter.dp.toFixed(2)).toBe("100.00");
    const written = await db.itemCostRecord.count({ where: { batchId: successor.batchId!, itemId: recA.itemId } });
    expect(written).toBe(0);
  });
});
