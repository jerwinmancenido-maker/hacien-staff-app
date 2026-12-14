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
import { pricelistImportStaging } from "@/lib/pricelist/import/stage";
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
});
