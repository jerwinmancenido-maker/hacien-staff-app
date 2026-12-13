// Pricelist plan S6 (build item B6) — the §5.3 daily freshness
// sweep, against the test database.
//
// Pins:
//   AT-W1 — idempotent: a second run the same day changes nothing
//     extra (no demotion, no audit row, no sync stamp for an Item
//     the first run already set aside).
//   AT-W3 (service half) — a FAILED run does not satisfy the
//     failure safeguard: the status read still raises ALERT after
//     06:30 PHT and ESCALATE after 08:00 PHT; a successful run —
//     including a manual one — clears it for the day.
//   AT-W4 (data half) — the banner state carries the live flagged
//     count and the last run's demoted count.
//   AT-W5 — an Item the sweep cannot evaluate is set to
//     ON_QUOTATION (fail-safe), the error is recorded on the run,
//     and the run still completes for the other Items; when EVERY
//     Item fails evaluation the run itself is FAILED.
//   §5.3 step 1 — a review-flagged published Item demotes whatever
//     its dates say; a flagged UNPUBLISHED record keeps its stored
//     price (the flag alone carries the duty, as in event demotion).
//   §5.3 step 2 — anything not Fresh-and-within-validity demotes to
//     ON_QUOTATION with its alert (Aging/Stale → fresh list; past
//     price_valid_until → re-confirm price); the §5.1 ceiling also
//     drops a FIRM price to INDICATIVE when its governing records
//     stop being all-committed. The sweep never promotes a price
//     and never unpublishes.
//   §5.3 list-level check — an in-force list that has gone Aging
//     raises the fresh-list alert even when none of its Items is
//     published.
//   The run log (§5.3 audit): one row per run with counts, the
//     demotion detail and the alerts. A fresh RUNNING row blocks a
//     second run; a stale one is superseded as FAILED.

import { describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

const mockState = vi.hoisted(() => ({ failFor: new Set<string>(), failAll: false }));

vi.mock("@/lib/pricelist/freshness", async (importOriginal) => {
  const orig = await importOriginal<typeof import("@/lib/pricelist/freshness")>();
  return {
    ...orig,
    loadItemFreshness: async (
      tx: Parameters<typeof orig.loadItemFreshness>[0],
      itemId: string,
      opts?: Parameters<typeof orig.loadItemFreshness>[2],
    ) => {
      if (mockState.failAll || mockState.failFor.has(itemId)) {
        throw new Error("evaluation boom (test-forced)");
      }
      return orig.loadItemFreshness(tx, itemId, opts);
    },
  };
});

import { db } from "@/lib/db";
import { ensureApiBotUser } from "@/lib/api/bot-user";
import { pricelistSweep, type SweepRunReport } from "@/lib/pricelist/sweep";
import { PricelistRuleError } from "@/lib/pricelist/errors";
import { makeUser, tag } from "./fixtures";

const hasDb = env.hasDb;
// 2027-01-10 02:00 UTC = 10:00 PHT — the run's PHT day and its UTC
// classification day agree on 2027-01-10.
const NOW = new Date("2027-01-10T02:00:00.000Z");
const d = (s: string) => new Date(`${s}T00:00:00.000Z`);

async function makeItem() {
  const t = tag();
  return db.item.create({
    data: {
      name: `B6 Widget ${t}`,
      brand: "Canon",
      model: `W-${t}`,
      category: "Tools",
      sku: `B6-${t}`,
      unit: "pc",
      kind: "GOODS",
      active: true,
    },
  });
}

async function makeBatch(actorId: string, overrides: Record<string, unknown> = {}) {
  const t = tag();
  return db.pricelistImportBatch.create({
    data: {
      supplierCode: `WSI-${t}`,
      vendorBrand: "Canon",
      sourceFileName: "wsi-jan.csv",
      sourceFileHash: `${t}`.padEnd(64, "0").slice(0, 64),
      listDate: d("2027-01-05"),
      validUntil: d("2027-01-31"),
      status: "APPLIED",
      createdById: actorId,
      appliedById: actorId,
      appliedAt: d("2027-01-05"),
      ...overrides,
    },
  });
}

async function makeRecord(
  itemId: string,
  batch: Awaited<ReturnType<typeof makeBatch>>,
  actorId: string,
  overrides: Record<string, unknown> = {},
) {
  return db.itemCostRecord.create({
    data: {
      itemId,
      batchId: batch.id,
      supplierCode: batch.supplierCode,
      normalizedMpn: `MPN-${tag()}`,
      dp: "2000.00",
      quoteDate: d("2027-01-05"),
      validUntil: d("2027-01-31"),
      status: "ACTIVE",
      createdById: actorId,
      ...overrides,
    },
  });
}

async function makeCatalogue(itemId: string, overrides: Record<string, unknown> = {}) {
  return db.storeCatalogueItem.create({
    data: {
      itemId,
      sellingPrice: "2570.00",
      priceState: "FIRM",
      availability: "ORDERABLE",
      publishedAt: d("2027-01-06"),
      priceValidUntil: d("2027-01-20"),
      ...overrides,
    },
  });
}

async function designate(batchId: string, actorId: string) {
  return db.committedSourceDesignation.create({
    data: { batchId, designatedById: actorId, evidenceRef: "test fixture", scope: "all rows" },
  });
}

const demotionFor = (report: SweepRunReport, itemId: string) =>
  report.demotions.find((x) => x.itemId === itemId);

describe.skipIf(!hasDb)("pricelist B6 sweep (§5.3)", () => {
  it("demotes a stale published price in the run, with audit + run log (step 2)", async () => {
    const actor = await makeUser("costs");
    const item = await makeItem();
    const batch = await makeBatch(actor.id);
    // Quote 51 days old at the run → Stale (rule 3).
    await makeRecord(item.id, batch, actor.id, { quoteDate: d("2026-11-20") });
    const cat = await makeCatalogue(item.id);
    const auditsBefore = await db.auditLog.count({
      where: { entityType: "StoreCatalogueItem", entityId: cat.id },
    });

    const report = await pricelistSweep.runSweep(actor, { now: NOW });

    expect(report.status).toBe("SUCCESS");
    const mine = demotionFor(report, item.id);
    expect(mine).toMatchObject({ fromPriceState: "FIRM", toPriceState: "ON_QUOTATION", reason: "STALE" });
    expect(mine?.priceSetAside).toBe("2570.00");
    expect(report.alerts.some((a) => a.itemId === item.id && a.kind === "FRESH_LIST")).toBe(true);

    const after = await db.storeCatalogueItem.findUnique({ where: { id: cat.id } });
    expect(after?.priceState).toBe("ON_QUOTATION");
    expect(after?.sellingPrice).toBeNull();
    expect(after?.publishedAt).not.toBeNull(); // demotion is not unpublish
    expect(after?.syncSeq).toBeGreaterThan(cat.syncSeq);
    const auditsAfter = await db.auditLog.count({
      where: { entityType: "StoreCatalogueItem", entityId: cat.id },
    });
    expect(auditsAfter).toBe(auditsBefore + 1);

    const runRow = await db.pricelistSweepRun.findUnique({ where: { id: report.runId } });
    expect(runRow?.status).toBe("SUCCESS");
    expect(runRow?.trigger).toBe("SCHEDULED");
    expect(runRow?.runDate).toBe("2027-01-10");
    expect(runRow?.itemsDemoted).toBe(report.itemsDemoted);
    expect(runRow?.finishedAt).not.toBeNull();
  });

  it("AT-W1: a second run the same day changes nothing extra", async () => {
    const actor = await makeUser("costs");
    const item = await makeItem();
    const batch = await makeBatch(actor.id);
    await makeRecord(item.id, batch, actor.id, { quoteDate: d("2026-11-20") });
    const cat = await makeCatalogue(item.id);

    const first = await pricelistSweep.runSweep(actor, { now: NOW });
    expect(demotionFor(first, item.id)).toBeTruthy();
    const settled = await db.storeCatalogueItem.findUnique({ where: { id: cat.id } });
    const auditsSettled = await db.auditLog.count({
      where: { entityType: "StoreCatalogueItem", entityId: cat.id },
    });

    const second = await pricelistSweep.runSweep(actor, { now: NOW });
    expect(second.status).toBe("SUCCESS");
    expect(demotionFor(second, item.id)).toBeUndefined();
    const after = await db.storeCatalogueItem.findUnique({ where: { id: cat.id } });
    expect(after?.priceState).toBe("ON_QUOTATION");
    expect(after?.syncSeq).toBe(settled?.syncSeq);
    expect(after?.updatedAt.getTime()).toBe(settled?.updatedAt.getTime());
    const auditsAfter = await db.auditLog.count({
      where: { entityType: "StoreCatalogueItem", entityId: cat.id },
    });
    expect(auditsAfter).toBe(auditsSettled);
  });

  it("leaves a Fresh, in-validity price exactly as it stands", async () => {
    const actor = await makeUser("costs");
    const item = await makeItem();
    const batch = await makeBatch(actor.id);
    await designate(batch.id, actor.id);
    await makeRecord(item.id, batch, actor.id);
    const cat = await makeCatalogue(item.id);

    const report = await pricelistSweep.runSweep(actor, { now: NOW });
    expect(demotionFor(report, item.id)).toBeUndefined();
    const after = await db.storeCatalogueItem.findUnique({ where: { id: cat.id } });
    expect(after?.priceState).toBe("FIRM");
    expect(after?.sellingPrice?.toFixed(2)).toBe("2570.00");
  });

  it("step 1: a review-flagged published Item demotes even with Fresh dates", async () => {
    const actor = await makeUser("costs");
    const item = await makeItem();
    const batch = await makeBatch(actor.id);
    await designate(batch.id, actor.id);
    await makeRecord(item.id, batch, actor.id);
    const cat = await makeCatalogue(item.id, { reviewFlag: true, reviewFlagBatchId: batch.id });

    const report = await pricelistSweep.runSweep(actor, { now: NOW });
    expect(demotionFor(report, item.id)).toMatchObject({ reason: "REVIEW_FLAGGED", toPriceState: "ON_QUOTATION" });
    const after = await db.storeCatalogueItem.findUnique({ where: { id: cat.id } });
    expect(after?.priceState).toBe("ON_QUOTATION");
    expect(after?.reviewFlag).toBe(true); // the sweep never clears the flag
  });

  it("step 1: a flagged UNPUBLISHED record keeps its stored price (event-demotion mirror)", async () => {
    const actor = await makeUser("costs");
    const item = await makeItem();
    const batch = await makeBatch(actor.id);
    await makeRecord(item.id, batch, actor.id, { quoteDate: d("2026-11-20") });
    const cat = await makeCatalogue(item.id, {
      publishedAt: null,
      reviewFlag: true,
      reviewFlagBatchId: batch.id,
    });

    const report = await pricelistSweep.runSweep(actor, { now: NOW });
    expect(demotionFor(report, item.id)).toBeUndefined();
    const after = await db.storeCatalogueItem.findUnique({ where: { id: cat.id } });
    expect(after?.priceState).toBe("FIRM");
    expect(after?.sellingPrice?.toFixed(2)).toBe("2570.00");
  });

  it("does not touch an unpublished, unflagged record (out of scope)", async () => {
    const actor = await makeUser("costs");
    const item = await makeItem();
    const batch = await makeBatch(actor.id);
    await makeRecord(item.id, batch, actor.id, { quoteDate: d("2026-11-20") });
    const cat = await makeCatalogue(item.id, { publishedAt: null });

    const report = await pricelistSweep.runSweep(actor, { now: NOW });
    expect(demotionFor(report, item.id)).toBeUndefined();
    const after = await db.storeCatalogueItem.findUnique({ where: { id: cat.id } });
    expect(after?.priceState).toBe("FIRM");
  });

  it("past price_valid_until demotes with the re-confirm alert (K5 layer)", async () => {
    const actor = await makeUser("costs");
    const item = await makeItem();
    const batch = await makeBatch(actor.id);
    await designate(batch.id, actor.id);
    await makeRecord(item.id, batch, actor.id); // Fresh records
    const cat = await makeCatalogue(item.id, { priceValidUntil: d("2027-01-09") });

    const report = await pricelistSweep.runSweep(actor, { now: NOW });
    expect(demotionFor(report, item.id)).toMatchObject({ reason: "PAST_PRICE_VALID_UNTIL" });
    expect(report.alerts.some((a) => a.itemId === item.id && a.kind === "RECONFIRM_PRICE")).toBe(true);
    const after = await db.storeCatalogueItem.findUnique({ where: { id: cat.id } });
    expect(after?.priceState).toBe("ON_QUOTATION");
  });

  it("drops a FIRM price to INDICATIVE when the governing list is not committed (ceiling)", async () => {
    const actor = await makeUser("costs");
    const item = await makeItem();
    const batch = await makeBatch(actor.id); // NOT designated
    await makeRecord(item.id, batch, actor.id);
    const cat = await makeCatalogue(item.id);

    const report = await pricelistSweep.runSweep(actor, { now: NOW });
    expect(demotionFor(report, item.id)).toMatchObject({
      fromPriceState: "FIRM",
      toPriceState: "INDICATIVE",
      reason: "FIRM_CEILING",
      priceSetAside: null,
    });
    const after = await db.storeCatalogueItem.findUnique({ where: { id: cat.id } });
    expect(after?.priceState).toBe("INDICATIVE");
    expect(after?.sellingPrice?.toFixed(2)).toBe("2570.00"); // the figure stays
  });

  it("never promotes: an INDICATIVE price on a committed Fresh list stays INDICATIVE", async () => {
    const actor = await makeUser("costs");
    const item = await makeItem();
    const batch = await makeBatch(actor.id);
    await designate(batch.id, actor.id);
    await makeRecord(item.id, batch, actor.id);
    const cat = await makeCatalogue(item.id, { priceState: "INDICATIVE" });

    const report = await pricelistSweep.runSweep(actor, { now: NOW });
    expect(demotionFor(report, item.id)).toBeUndefined();
    const after = await db.storeCatalogueItem.findUnique({ where: { id: cat.id } });
    expect(after?.priceState).toBe("INDICATIVE");
  });

  it("demotes a price standing on order-basis records", async () => {
    const actor = await makeUser("costs");
    const item = await makeItem();
    const batch = await makeBatch(actor.id);
    await makeRecord(item.id, batch, actor.id, { orderBasis: true });
    const cat = await makeCatalogue(item.id, { priceState: "INDICATIVE" });

    const report = await pricelistSweep.runSweep(actor, { now: NOW });
    expect(demotionFor(report, item.id)).toMatchObject({ reason: "ORDER_BASIS", toPriceState: "ON_QUOTATION" });
    const after = await db.storeCatalogueItem.findUnique({ where: { id: cat.id } });
    expect(after?.priceState).toBe("ON_QUOTATION");
  });

  it("list-level check: an Aging in-force list raises the fresh-list alert", async () => {
    const actor = await makeUser("costs");
    const item = await makeItem(); // no catalogue record — nothing published
    const batch = await makeBatch(actor.id);
    // Quote 40 days old at the run → Aging (rule 5).
    await makeRecord(item.id, batch, actor.id, { quoteDate: d("2026-12-01"), validUntil: d("2027-03-31") });

    const report = await pricelistSweep.runSweep(actor, { now: NOW });
    expect(report.listsChecked).toBeGreaterThanOrEqual(1);
    expect(report.alerts.some((a) => a.batchId === batch.id && a.kind === "LIST_FRESH_LIST")).toBe(true);
    expect(demotionFor(report, item.id)).toBeUndefined();
  });

  it("AT-W5: an un-evaluable Item is set to ON_QUOTATION and the run completes", async () => {
    const actor = await makeUser("costs");
    const bad = await makeItem();
    const badBatch = await makeBatch(actor.id);
    await makeRecord(bad.id, badBatch, actor.id);
    const badCat = await makeCatalogue(bad.id);
    const good = await makeItem();
    const goodBatch = await makeBatch(actor.id);
    await makeRecord(good.id, goodBatch, actor.id, { quoteDate: d("2026-11-20") });
    await makeCatalogue(good.id);

    mockState.failFor.add(bad.id);
    try {
      const report = await pricelistSweep.runSweep(actor, { now: NOW });
      expect(report.status).toBe("SUCCESS"); // one bad Item does not fail the run
      expect(report.errors.some((e) => e.itemId === bad.id)).toBe(true);
      expect(demotionFor(report, bad.id)).toMatchObject({ reason: "EVALUATION_ERROR", toPriceState: "ON_QUOTATION" });
      expect(demotionFor(report, good.id)).toMatchObject({ reason: "STALE" }); // the run went on
      const after = await db.storeCatalogueItem.findUnique({ where: { id: badCat.id } });
      expect(after?.priceState).toBe("ON_QUOTATION");
      expect(after?.sellingPrice).toBeNull();
    } finally {
      mockState.failFor.delete(bad.id);
    }
  });

  it("AT-W5/W3: when every Item fails evaluation the run is FAILED and satisfies nothing", async () => {
    const actor = await makeUser("costs");
    const item = await makeItem();
    const batch = await makeBatch(actor.id);
    await makeRecord(item.id, batch, actor.id);
    await makeCatalogue(item.id);

    mockState.failAll = true;
    try {
      const report = await pricelistSweep.runSweep(actor, { now: new Date("2027-01-12T02:00:00.000Z") });
      expect(report.status).toBe("FAILED");
      const runRow = await db.pricelistSweepRun.findUnique({ where: { id: report.runId } });
      expect(runRow?.status).toBe("FAILED");
    } finally {
      mockState.failAll = false;
    }
    // 09:00 PHT on 2027-01-12: no SUCCESS run carries that PHT day.
    const status = await pricelistSweep.status({ now: new Date("2027-01-12T01:00:00.000Z") });
    expect(status.watchdog.state).toBe("ESCALATE");
  });

  it("AT-W3: the status read raises ALERT after 06:30 and clears on a successful manual run", async () => {
    // 2027-01-11 has no runs at all in this suite.
    const alerted = await pricelistSweep.status({ now: new Date("2027-01-10T22:45:00.000Z") }); // Jan 11 06:45 PHT
    expect(alerted.watchdog.state).toBe("ALERT");
    const escalated = await pricelistSweep.status({ now: new Date("2027-01-11T00:30:00.000Z") }); // Jan 11 08:30 PHT
    expect(escalated.watchdog.state).toBe("ESCALATE");

    const actor = await makeUser("costs");
    const manual = await pricelistSweep.runSweep(actor, {
      trigger: "MANUAL",
      now: new Date("2027-01-11T01:00:00.000Z"), // Jan 11 09:00 PHT
    });
    expect(manual.status).toBe("SUCCESS");
    const manualRow = await db.pricelistSweepRun.findUnique({ where: { id: manual.runId } });
    expect(manualRow?.trigger).toBe("MANUAL");
    const cleared = await pricelistSweep.status({ now: new Date("2027-01-11T02:00:00.000Z") });
    expect(cleared.watchdog.state).toBe("OK");
    expect(cleared.lastSuccessfulRunAt?.getTime()).toBe(manualRow?.startedAt.getTime());
  });

  it("AT-W4: the banner state carries the live flagged count and the last run's demotions", async () => {
    const actor = await makeUser("costs");
    // A day later than every other test in this file simulates, so
    // this test's run is unambiguously the latest run in the log.
    const LATER = new Date("2027-01-13T02:00:00.000Z");
    const before = await pricelistSweep.status({ now: LATER });
    const item = await makeItem();
    const batch = await makeBatch(actor.id);
    await makeRecord(item.id, batch, actor.id, { quoteDate: d("2026-11-20") });
    await makeCatalogue(item.id, { reviewFlag: true, reviewFlagBatchId: batch.id });
    const second = await makeItem();
    await makeCatalogue(second.id, { reviewFlag: true, reviewFlagBatchId: batch.id, publishedAt: null });

    const report = await pricelistSweep.runSweep(actor, { now: LATER });
    expect(report.itemsDemoted).toBeGreaterThanOrEqual(1);
    const state = await pricelistSweep.status({ now: LATER });
    expect(state.flaggedCount).toBe(before.flaggedCount + 2);
    expect(state.lastRun?.id).toBe(report.runId);
    expect(state.lastRun?.itemsDemoted).toBe(report.itemsDemoted);
  });

  it("a fresh RUNNING row blocks a second run; a stale one is superseded as FAILED", async () => {
    const actor = await makeUser("costs");
    const item = await makeItem();
    const batch = await makeBatch(actor.id);
    await makeRecord(item.id, batch, actor.id, { quoteDate: d("2026-11-20") });
    const cat = await makeCatalogue(item.id);

    const blocker = await db.pricelistSweepRun.create({
      data: { runDate: "2027-01-10", trigger: "SCHEDULED", status: "RUNNING", startedAt: NOW, triggeredById: actor.id },
    });
    const rowsBefore = await db.pricelistSweepRun.count();
    const blocked = await pricelistSweep.runSweep(actor, { now: new Date(NOW.getTime() + 5 * 60_000) });
    expect(blocked.alreadyRunning).toBe(true);
    expect(blocked.runId).toBe(blocker.id);
    expect(await db.pricelistSweepRun.count()).toBe(rowsBefore);
    const untouched = await db.storeCatalogueItem.findUnique({ where: { id: cat.id } });
    expect(untouched?.priceState).toBe("FIRM"); // the blocked run did no work

    const later = await pricelistSweep.runSweep(actor, { now: new Date(NOW.getTime() + 45 * 60_000) });
    expect(later.alreadyRunning).toBe(false);
    expect(later.status).toBe("SUCCESS");
    const staleRow = await db.pricelistSweepRun.findUnique({ where: { id: blocker.id } });
    expect(staleRow?.status).toBe("FAILED");
    expect(demotionFor(later, item.id)).toMatchObject({ reason: "STALE" });
  });

  it("refuses a non-admin actor", async () => {
    const staff = await makeUser("staff");
    await expect(pricelistSweep.runSweep(staff, { now: NOW })).rejects.toBeInstanceOf(PricelistRuleError);
  });

  it("the API door: only the API bot user may run through it, and the bot may not use the session door", async () => {
    const { id: botId } = await ensureApiBotUser();
    const bot = await db.user.findUniqueOrThrow({ where: { id: botId } });
    // The cron's door: the bot runs the sweep (the dedicated scope
    // is checked by the route guard before this is reached).
    const report = await pricelistSweep.runSweepFromApi(bot, { now: NOW });
    expect(report.status).toBe("SUCCESS");
    expect(report.alreadyRunning).toBe(false);
    // An admin through the API door is refused — the door is the
    // bot's alone; admins use the session door.
    const adminActor = await makeUser("costs");
    await expect(pricelistSweep.runSweepFromApi(adminActor, { now: NOW })).rejects.toBeInstanceOf(PricelistRuleError);
    // And the bot through the session door is refused — it is not
    // an admin, and the doors do not mix.
    await expect(pricelistSweep.runSweep(bot, { now: NOW })).rejects.toBeInstanceOf(PricelistRuleError);
  });
});
