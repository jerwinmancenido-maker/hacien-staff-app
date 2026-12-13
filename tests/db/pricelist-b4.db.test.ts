// Pricelist plan S4 (build item B4) — floor enforcement (§4.7).
//
// The store floor is ONE rule: every public website catalogue price
// (FIRM or INDICATIVE, Mode A or Mode B listing) must be at or above
// floor DP ÷ divisor, where floor DP is the highest DP among the
// Item's governing cost records (§5.1 set) and the divisor is a single
// ERP setting — interim 0.95 until the accountant/RDO answer lands.
// There is NO override path, for anyone. Custom ERP customer quotes
// sit outside the floor entirely (N2) and never write the catalogue
// price. This suite pins the acceptance tests AT-F1…AT-F8:
//   AT-F1 save below floor refused for FIRM
//   AT-F2 save below floor refused for INDICATIVE
//   AT-F3 publish refused while below floor
//   AT-F4 no Approver/admin override path
//   AT-F5 floor = highest governing DP (Stale records excluded)
//   AT-F6 ÷0.95 interim setting applied (and the setting is live)
//   AT-F7 floor re-checked on apply (the G-2 attach may not land
//         a below-floor price; the ingestion note carries it instead)
//   AT-F8 custom ERP quotes are not blocked and never write to
//         sellingPrice (N2 isolation)

import { afterAll, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));

import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { getSettingsSnapshot, saveSettings } from "@/lib/settings";
import { storeCatalogueService as svc, CatalogueRuleError } from "@/lib/store-catalogue";
import { pricelistImportStaging } from "@/lib/pricelist/import/stage";
import { pricelistApply, type ApplyDecisions, type RowDecision } from "@/lib/pricelist/apply";
import { createQuote, updateQuote, type DocActor } from "@/lib/services/quotes";
import { makeCustomer, makeUser, quoteInput, tag } from "./fixtures";

const hasDb = env.hasDb;
const pesos = (v: unknown): string | null => (v == null ? null : new Prisma.Decimal(String(v)).toFixed(2));
const APPLY_TODAY = new Date("2027-01-10T00:00:00Z");
const HEADER = "Part Number,Description,DP,Quote Date,Valid Until,Stock\n";

function dayOffset(days: number): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days));
}

async function makeItem(overrides: Record<string, unknown> = {}) {
  const t = tag();
  return db.item.create({
    data: {
      name: `B4 Widget ${t}`,
      brand: "Canon",
      model: `W-${t}`,
      category: "Tools",
      sku: `B4-${t}`,
      unit: "pc",
      kind: "GOODS",
      active: true,
      ...overrides,
    },
  });
}

async function makeBatch(actorId: string, supplierCode: string, vendorBrand = "Canon") {
  return db.pricelistImportBatch.create({
    data: {
      supplierCode,
      vendorBrand,
      sourceFileName: `list-${tag()}.csv`,
      sourceFileHash: `hash-${tag()}-${tag()}`,
      listDate: dayOffset(-5),
      status: "APPLIED",
      createdById: actorId,
    },
  });
}

async function makeCostRecord(
  itemId: string,
  batchId: string,
  supplierCode: string,
  dp: string,
  overrides: Record<string, unknown> = {},
) {
  return db.itemCostRecord.create({
    data: {
      itemId,
      batchId,
      supplierCode,
      normalizedMpn: `MPN-${tag()}`,
      dp,
      quoteDate: dayOffset(-5),
      validUntil: dayOffset(20),
      status: "ACTIVE",
      createdById: "b4-fixture",
      ...overrides,
    },
  });
}

async function setFloorDivisor(actor: DocActor, value: string) {
  const snap = await getSettingsSnapshot();
  const result = await saveSettings({
    key: "storeCatalogue",
    value: {
      categoryVocabulary: [...snap.settings.storeCatalogue.categoryVocabulary],
      floorDivisor: value,
    },
    userId: actor.id,
    baseVersionId: snap.versionId,
  });
  expect(result.ok).toBe(true);
}

afterAll(async () => {
  // The divisor is a global setting: never leave a test value behind
  // for the suites that run after this file.
  if (!hasDb) return;
  const admin = await db.user.findFirst({ where: { isAdmin: true } });
  if (admin) {
    const snap = await getSettingsSnapshot();
    if (snap.settings.storeCatalogue.floorDivisor !== "0.95") {
      await saveSettings({
        key: "storeCatalogue",
        value: {
          categoryVocabulary: [...snap.settings.storeCatalogue.categoryVocabulary],
          floorDivisor: "0.95",
        },
        userId: admin.id,
        baseVersionId: snap.versionId,
      });
    }
  }
});

describe.skipIf(!hasDb)("pricelist B4 — AT-F1/F2/F5: a save below the floor is refused (FIRM and INDICATIVE)", () => {
  it("the floor follows the HIGHEST governing DP across vendors; stale and absent sets behave per §4.7", async () => {
    const admin = await makeUser("costs");

    // Item A: two vendors govern — Canon DP 1,600 and WSI DP 2,000.
    // Floor DP is 2,000 → interim floor ₱2,105.27.
    const itemA = await makeItem();
    const batchCanon = await makeBatch(admin.id, `CANON-${tag()}`);
    const batchWsi = await makeBatch(admin.id, `WSI-${tag()}`, "WSI");
    await makeCostRecord(itemA.id, batchCanon.id, batchCanon.supplierCode, "1600.00");
    await makeCostRecord(itemA.id, batchWsi.id, batchWsi.supplierCode, "2000.00");
    const recA = await svc.createRecord({ itemId: itemA.id }, admin);

    // ₱2,060 clears the Canon-only floor (1,684.22) but not the real
    // one — refused for FIRM (AT-F1) and for INDICATIVE (AT-F2).
    await expect(
      svc.updateRecord(recA.id, { sellingPrice: "2060.00", priceState: "FIRM", specSource: "CANON-JAN" }, admin),
    ).rejects.toBeInstanceOf(CatalogueRuleError);
    await expect(
      svc.updateRecord(recA.id, { sellingPrice: "2060.00", priceState: "INDICATIVE" }, admin),
    ).rejects.toThrow(/below the store floor/i);
    // The exact boundary: 2,105.26 × 0.95 < 2,000 refuses; 2,105.27 clears.
    await expect(
      svc.updateRecord(recA.id, { sellingPrice: "2105.26", priceState: "INDICATIVE" }, admin),
    ).rejects.toThrow(/below the store floor/i);
    const saved = await svc.updateRecord(recA.id, { sellingPrice: "2105.27", priceState: "INDICATIVE" }, admin);
    expect(pesos(saved.sellingPrice)).toBe("2105.27");
    const firm = await svc.updateRecord(
      recA.id,
      { sellingPrice: "2105.27", priceState: "FIRM", specSource: "CANON-JAN" },
      admin,
    );
    expect(firm.priceState).toBe("FIRM");

    // Item B: Canon only — the floor is ₱1,684.22.
    const itemB = await makeItem();
    const batchB = await makeBatch(admin.id, `CANON-${tag()}`);
    await makeCostRecord(itemB.id, batchB.id, batchB.supplierCode, "1600.00");
    const recB = await svc.createRecord({ itemId: itemB.id }, admin);
    await expect(
      svc.updateRecord(recB.id, { sellingPrice: "1600.00", priceState: "INDICATIVE" }, admin),
    ).rejects.toThrow(/below the store floor/i);
    const savedB = await svc.updateRecord(recB.id, { sellingPrice: "1700.00", priceState: "INDICATIVE" }, admin);
    expect(pesos(savedB.sellingPrice)).toBe("1700.00");

    // Item C: a STALE ₱9,000 record (valid_until yesterday) must not
    // raise the floor over the fresh ₱1,600 record (AT-F5).
    const itemC = await makeItem();
    const batchC = await makeBatch(admin.id, `CANON-${tag()}`);
    await makeCostRecord(itemC.id, batchC.id, batchC.supplierCode, "9000.00", { validUntil: dayOffset(-1) });
    await makeCostRecord(itemC.id, batchC.id, batchC.supplierCode, "1600.00");
    const recC = await svc.createRecord({ itemId: itemC.id }, admin);
    const savedC = await svc.updateRecord(recC.id, { sellingPrice: "1700.00", priceState: "INDICATIVE" }, admin);
    expect(pesos(savedC.sellingPrice)).toBe("1700.00");

    // Item D: no cost records at all → no governing set → no floor.
    const itemD = await makeItem();
    const recD = await svc.createRecord({ itemId: itemD.id }, admin);
    const savedD = await svc.updateRecord(recD.id, { sellingPrice: "50.00", priceState: "INDICATIVE" }, admin);
    expect(pesos(savedD.sellingPrice)).toBe("50.00");

    // Item E: only a stale record → governing set empty → no floor.
    const itemE = await makeItem();
    const batchE = await makeBatch(admin.id, `CANON-${tag()}`);
    await makeCostRecord(itemE.id, batchE.id, batchE.supplierCode, "9000.00", { validUntil: dayOffset(-1) });
    const recE = await svc.createRecord({ itemId: itemE.id }, admin);
    const savedE = await svc.updateRecord(recE.id, { sellingPrice: "50.00", priceState: "INDICATIVE" }, admin);
    expect(pesos(savedE.sellingPrice)).toBe("50.00");
  });
});

describe.skipIf(!hasDb)("pricelist B4 — AT-F3/AT-F4: publish refuses below the floor, and nobody can override", () => {
  it("a record priced above the floor publishes; once the floor rises over its price, publish is refused — for the Approver too", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const item = await makeItem();
    const batch = await makeBatch(admin.id, `CANON-${tag()}`);
    await makeCostRecord(item.id, batch.id, batch.supplierCode, "2000.00");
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
        sellingPrice: "2200.00",
        productSlug: `b4-widget-${tag()}`,
      } as never,
      admin,
    );
    await svc.upsertPhoto(
      record.id,
      { storageKey: `c${tag()}${tag()}${tag()}${tag()}`, altText: "The widget on a bench", mime: "image/jpeg" },
      admin,
    );
    // explicitPublish is the publish path: it lands intent ON first,
    // then publishes when the gate passes (a bare publish() refuses
    // intent-OFF records by design).
    const published = await svc.explicitPublish(record.id, admin);
    expect(published.published).toBe(true);
    const live = await svc.getRecord(record.id);
    expect(live!.publishedAt).not.toBeNull();

    // A pricier list lands (direct record write — B3's apply would
    // demote; here the point is the publish gate itself): floor DP is
    // now ₱5,000 → floor ₱5,263.16, over the stored ₱2,200.
    const batch2 = await makeBatch(admin.id, `WSI-${tag()}`, "WSI");
    await makeCostRecord(item.id, batch2.id, batch2.supplierCode, "5000.00");
    const issues = await svc.publishIssues(record.id);
    expect(issues.blocking.map((i) => i.code)).toContain("price_below_floor");

    // Intent is still ON, so this refusal is the gate itself — the
    // deciding phase re-verifies the full blocking list.
    const refused = await svc.publish(record.id, admin);
    expect(refused.published).toBe(false);

    // AT-F4: the Approver/admin gets the same refusal on save — there
    // is no override — and so does staff. The record is unchanged.
    await expect(
      svc.updateRecord(record.id, { sellingPrice: "3000.00", priceState: "FIRM", specSource: "CANON-JAN" }, admin),
    ).rejects.toThrow(/below the store floor/i);
    await expect(
      svc.updateRecord(record.id, { sellingPrice: "3000.00", priceState: "INDICATIVE" }, staff),
    ).rejects.toThrow(/below the store floor/i);
    const after = await svc.getRecord(record.id);
    expect(pesos(after!.sellingPrice)).toBe("2200.00");
  });
});

describe.skipIf(!hasDb)("pricelist B4 — AT-F6: the divisor is one live ERP setting, interim ÷0.95", () => {
  it("the snapshot carries 0.95 by default; setting 0.98 lowers the floor at once; restoring 0.95 raises it back", async () => {
    const admin = await makeUser("costs");
    const snap = await getSettingsSnapshot();
    expect(snap.settings.storeCatalogue.floorDivisor).toBe("0.95");

    const item = await makeItem();
    const batch = await makeBatch(admin.id, `CANON-${tag()}`);
    await makeCostRecord(item.id, batch.id, batch.supplierCode, "2000.00");
    const rec = await svc.createRecord({ itemId: item.id }, admin);
    // ₱2,045 is below the interim floor (2,105.27)…
    await expect(
      svc.updateRecord(rec.id, { sellingPrice: "2045.00", priceState: "INDICATIVE" }, admin),
    ).rejects.toThrow(/below the store floor/i);
    try {
      await setFloorDivisor(admin, "0.98");
      // …but clears the ÷0.98 floor (2,040.82).
      const saved = await svc.updateRecord(rec.id, { sellingPrice: "2045.00", priceState: "INDICATIVE" }, admin);
      expect(pesos(saved.sellingPrice)).toBe("2045.00");
    } finally {
      await setFloorDivisor(admin, "0.95");
    }
    await expect(
      svc.updateRecord(rec.id, { sellingPrice: "2045.00", priceState: "INDICATIVE" }, admin),
    ).rejects.toThrow(/below the store floor/i);
  });
});

// --- AT-F7 harness (the B3 stage/review/apply path) -------------------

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
      bytes: new TextEncoder().encode(`${text}RUN-${tag()},,,,\n`),
      today: APPLY_TODAY,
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

function defaultDecisions(rows: StagedRow[]): ApplyDecisions {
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
    out.push(base);
  }
  return { rows: out };
}

async function notesFor(itemId: string) {
  const rows = await db.auditLog.findMany({ where: { entityType: "Item", entityId: itemId } });
  return rows
    .map((r) => (r.after as { ingestionPriceNote?: Record<string, unknown> } | null)?.ingestionPriceNote)
    .filter((n): n is Record<string, unknown> => !!n);
}

describe.skipIf(!hasDb)("pricelist B4 — AT-F7: apply re-checks the floor before the G-2 attach", () => {
  it("with a divisor under the formula's, the attach does not land — the note carries the price; at ÷0.95 the same flow attaches", async () => {
    const admin = await makeUser("costs");

    // Control first, at the interim setting: DP ₱1,600 → formula
    // ₱2,060, floor ₱1,684.22 — the attach lands INDICATIVE.
    const itemOk = await makeItem();
    await svc.createRecord({ itemId: itemOk.id }, admin);
    const stagedOk = await stageCsv(admin, HEADER + `${itemOk.sku},Floor Control,1600,2027-01-05,2027-01-31,\n`);
    const rowsOk = await rowsOf(stagedOk.batchId!);
    const decisionsOk = defaultDecisions(rowsOk);
    await pricelistApply.reviewBatch(stagedOk.batchId!, decisionsOk, admin);
    await pricelistApply.applyBatch(stagedOk.batchId!, decisionsOk, admin, { today: APPLY_TODAY });
    const recOk = await db.storeCatalogueItem.findUnique({ where: { itemId: itemOk.id } });
    expect(pesos(recOk!.sellingPrice)).toBe("2060.00");
    expect(recOk!.priceState).toBe("INDICATIVE");

    // Now the divisor drops to 0.70: floor ₱2,285.72 > formula ₱2,060.
    // The apply itself still lands its cost record, but the attach may
    // not write a below-floor public price — the note carries it.
    const itemBlocked = await makeItem();
    await svc.createRecord({ itemId: itemBlocked.id }, admin);
    try {
      await setFloorDivisor(admin, "0.70");
      const staged = await stageCsv(admin, HEADER + `${itemBlocked.sku},Floor Blocked,1600,2027-01-05,2027-01-31,\n`);
      const rows = await rowsOf(staged.batchId!);
      const decisions = defaultDecisions(rows);
      await pricelistApply.reviewBatch(staged.batchId!, decisions, admin);
      const report = await pricelistApply.applyBatch(staged.batchId!, decisions, admin, { today: APPLY_TODAY });
      expect(report.status).toBe("APPLIED");
      const cost = await db.itemCostRecord.findFirst({
        where: { itemId: itemBlocked.id, status: "ACTIVE" },
      });
      expect(cost).not.toBeNull();
      expect(pesos(cost!.dp)).toBe("1600.00");
      const rec = await db.storeCatalogueItem.findUnique({ where: { itemId: itemBlocked.id } });
      expect(rec!.sellingPrice).toBeNull();
      expect(rec!.priceState).toBe("ON_QUOTATION");
      const notes = await notesFor(itemBlocked.id);
      expect(notes.length).toBe(1);
      expect(notes[0]!.figure).toBe("2060.00");
    } finally {
      await setFloorDivisor(admin, "0.95");
    }
  });
});

describe.skipIf(!hasDb)("pricelist B4 — AT-F8: custom ERP quotes sit outside the floor (N2 isolation)", () => {
  it("a quote line priced below the floor saves and updates freely, and the catalogue price never moves", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const batch = await makeBatch(admin.id, `CANON-${tag()}`);
    await makeCostRecord(item.id, batch.id, batch.supplierCode, "2000.00");
    const rec = await svc.createRecord({ itemId: item.id }, admin);
    await svc.updateRecord(
      rec.id,
      { sellingPrice: "2200.00", priceState: "FIRM", specSource: "CANON-JAN" },
      admin,
    );

    const customer = await makeCustomer();
    const input = quoteInput(customer.id, 2027, {
      items: [
        {
          id: null,
          itemId: item.id,
          description: item.name,
          kind: "GOODS",
          qty: "2",
          unit: "pc",
          supplierId: null,
          supplierUnitCost: "2000",
          unitPrice: "1500.00", // below the ₱2,105.27 floor — allowed on a custom quote
        },
      ],
    });
    const quote = await createQuote(input, admin);
    const line = quote.items.find((i) => i.itemId === item.id);
    expect(line).toBeTruthy();
    expect(Number(line!.unitPrice).toFixed(2)).toBe("1500.00");

    const updated = await updateQuote(
      quote.id,
      {
        ...input,
        date: quote.date,
        items: [{ ...input.items[0]!, id: line!.id, unitPrice: "1200.00" }],
      },
      admin,
    );
    expect(Number(updated.items.find((i) => i.itemId === item.id)!.unitPrice).toFixed(2)).toBe("1200.00");

    // The public price is exactly where the catalogue save left it.
    const after = await svc.getRecord(rec.id);
    expect(pesos(after!.sellingPrice)).toBe("2200.00");
    expect(after!.priceState).toBe("FIRM");
  });
});
