// Store catalogue sync endpoint — DB tests (sync plan §3.8).
// Covers the feed end to end at the service level (the route's own auth
// cases run through the real GET handler at the bottom): the
// poisoned-fixture allowlist proof on full AND incremental responses,
// changed-since correctness incl. coalescing and the never-served case,
// tombstone behaviour for every exit and re-entry, full-sync
// pagination, cursor expiry (below-floor, garbage, ahead-of-head,
// previous epoch), the §3.7 restore legs and witness cases, the
// write-funnel guarantee, price conversion exactness, and the prune.
// (§3.8 case 9 — SKU uniqueness — is covered by the catalogue PR 1
// suite; this suite does not re-test it.)
//
// The test DB is shared with the other catalogue suites, so every
// assertion here is scoped to this suite's own tagged fixtures and all
// positions are read from the feed/counter as the test goes — never
// assumed. Tests that move the shared counter (epoch, value, floorSeq)
// restore it in a finally via restoreCounter().

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  if (!process.env.API_KEY_PEPPER) {
    process.env.API_KEY_PEPPER = `sync-test-pepper-${Math.random().toString(36).slice(2)}`;
  }
  return { hasDb: !!url };
});

import { GET } from "@/app/api/v1/store-catalog/route";
import { generateApiKey } from "@/lib/api/keys";
import { db } from "@/lib/db";
import { storeCatalogueService as svc } from "@/lib/store-catalogue";
import { getStoreCatalogFeed, type FeedRecord } from "@/lib/store-catalogue/sync-feed";
import { decodeSyncCursor, encodeSyncCursor } from "@/lib/store-catalogue/sync-cursor";
import { pruneStoreCatalogueChangeHistory } from "@/lib/store-catalogue/sync-retention";
import { saveItem, setItemActive } from "@/lib/services/items";
import { makeUser, tag } from "./fixtures";

const hasDb = env.hasDb;

const tempDirs: string[] = [];
async function witnessDirPath(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sync-feed-"));
  tempDirs.push(dir);
  return dir;
}

afterAll(async () => {
  for (const dir of tempDirs) await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
});

async function makeItem(overrides: Record<string, unknown> = {}) {
  const t = tag();
  return db.item.create({
    data: {
      name: `Sync Widget ${t}`,
      brand: "Acme",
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

const FULL = {
  publicShortDescription: "A sturdy widget for everyday work.",
  publicLongDescription: "The long story of the widget, in HACIEN's own words.",
  storeCategorySlug: "tools",
  seoTitle: "Acme Widget — HACIEN",
  seoDescription: "Buy the Acme widget from HACIEN.",
  availability: "ORDERABLE" as const,
  priceState: "INDICATIVE" as const,
  sellingPrice: "1500.00",
};

type Actor = Parameters<typeof svc.createRecord>[1];

async function publishableRecord(actor: Actor, overrides: Record<string, unknown> = {}, itemOverrides: Record<string, unknown> = {}) {
  const item = await makeItem(itemOverrides);
  const record = await svc.createRecord(
    { itemId: item.id, ...FULL, productSlug: `widget-${tag()}`, ...overrides } as never,
    actor,
  );
  await svc.upsertPhoto(record.id, { storageKey: `c${tag()}${tag()}${tag()}${tag()}`, altText: "The widget on a bench", mime: "image/jpeg" }, actor);
  return { item, record: (await svc.getRecord(record.id))! };
}

async function publishLive(actor: Actor, overrides: Record<string, unknown> = {}, itemOverrides: Record<string, unknown> = {}) {
  const made = await publishableRecord(actor, overrides, itemOverrides);
  // explicitPublish is the switch-on publish: plain publish() refuses
  // while the record's show-on-website intent is off.
  const pub = await svc.explicitPublish(made.record.id, actor);
  expect(pub.published).toBe(true);
  const fresh = (await svc.getRecord(made.record.id))!;
  expect(fresh.publishedAt).not.toBeNull();
  return { item: made.item, record: fresh };
}

async function counter() {
  return db.storeCatalogueSyncCounter.findUniqueOrThrow({ where: { id: "singleton" } });
}

type CounterSnap = { epoch: string; value: bigint; floorSeq: bigint };
async function snapshotCounter(): Promise<CounterSnap> {
  const c = await counter();
  return { epoch: c.epoch, value: c.value, floorSeq: c.floorSeq };
}

/** Put the shared counter back after a test that moved it: the captured
 * epoch and floor, and a head at least as high as every position ever
 * stamped (entry stamps and change rows included), so the counter never
 * rewinds below real history. */
async function restoreCounter(snap: CounterSnap): Promise<void> {
  const maxEntry = await db.storeCatalogueItem.aggregate({ _max: { syncSeq: true } });
  const maxChange = await db.storeCatalogueChange.aggregate({ _max: { syncSeq: true } });
  const head = [snap.value, maxEntry._max.syncSeq ?? 0n, maxChange._max.syncSeq ?? 0n].reduce((a, b) => (a > b ? a : b));
  await db.storeCatalogueSyncCounter.update({
    where: { id: "singleton" },
    data: { epoch: snap.epoch, value: head, floorSeq: snap.floorSeq },
  });
}

async function fullSync(dir: string, limit = 500): Promise<{ changes: FeedRecord[]; cursor: string; checksum: string }> {
  const changes: FeedRecord[] = [];
  let since: string | null = null;
  for (let page = 0; page < 100; page++) {
    const res = await getStoreCatalogFeed({ since, limit, dir });
    if (res.type !== "ok") throw new Error(`full sync refused on page ${page}`);
    changes.push(...res.data.changes);
    if (!res.data.hasMore) return { changes, cursor: res.data.cursor, checksum: res.data.checksum };
    since = res.data.cursor;
  }
  throw new Error("full sync did not terminate");
}

async function incSync(cursor: string, dir: string) {
  return getStoreCatalogFeed({ since: cursor, limit: 500, dir });
}

function firstOf<T>(rows: readonly T[]): T {
  const [first] = rows;
  if (!first) throw new Error("expected at least one record");
  return first;
}

function forItem(changes: FeedRecord[], itemId: string): FeedRecord[] {
  return changes.filter((c) => c.itemId === itemId);
}

async function entryOf(recordId: string) {
  return db.storeCatalogueItem.findUniqueOrThrow({ where: { id: recordId } });
}

describe.skipIf(!hasDb)("store catalogue sync — full sync, allowlist proof, price conversion (§3.8 cases 1 + 7)", () => {
  it("serves exactly the allowlist for a poisoned fixture, on the full sync and again on the incremental", async () => {
    const admin = await makeUser("costs");
    const dir = await witnessDirPath();
    const supplierName = `SUPPLIERX-${tag()}`;
    await db.supplier.create({ data: { name: supplierName, taxType: "VAT" } });
    const secretDetails = `${supplierName} unit cost 987.65 margin 34 percent, for the attention of buyer PERSONQ-${tag()}`;
    const { item, record } = await publishLive(
      admin,
      { specSource: "SRC9-LEDGER-CODE", searchTerms: "widget acme tools" },
      { details: secretDetails, defaultUnitPrice: "777777.77", category: `CATSECRET-${tag()}` },
    );
    await svc.upsertSpec(record.id, { label: "Size", value: "L", isHighlight: true }, admin);
    await svc.upsertFaq(record.id, { question: "Is it stocked?", answer: "Yes, in Pasig." }, admin);

    const full = await fullSync(dir);
    const mine = forItem(full.changes, item.id);
    expect(mine.length).toBe(1);
    const served = firstOf(mine);
    expect(Object.keys(served).sort()).toEqual(
      [
        "itemId", "sku", "lifecycle", "changedAt", "slug", "previousSlugs",
        "name", "brand", "model", "categorySlug", "unit", "shelf",
        "priceState", "sellingPriceCents", "availability", "photos",
        "shortDescription", "longDescription", "publicSpecs", "seoTitle",
        "seoDescription", "searchTerms", "faqs",
      ].sort(),
    );
    if (served.lifecycle !== "live") throw new Error("expected a live record");
    expect(served.sellingPriceCents).toBe(150000);
    expect(served.slug).toBe(record.productSlug);
    expect(served.photos.length).toBe(1);
    expect(Object.keys(firstOf(served.photos)).sort()).toEqual(["altText", "caption", "isPrimary", "url"].sort());
    expect(firstOf(served.photos).url).toMatch(/^\/files\/store-photo\//);
    expect(served.publicSpecs).toEqual([{ label: "Size", value: "L", highlight: true }]);
    expect(served.faqs).toEqual([{ question: "Is it stocked?", answer: "Yes, in Pasig." }]);

    const fullText = JSON.stringify(full.changes);
    for (const poison of [supplierName, "987.65", "SRC9-LEDGER-CODE", "777777.77", "77777777", "PERSONQ", "CATSECRET"]) {
      expect(fullText).not.toContain(poison);
    }

    // The same proof on the incremental response after a served change.
    await svc.updateRecord(record.id, { sellingPrice: "1600.00" }, admin);
    const inc = await incSync(full.cursor, dir);
    if (inc.type !== "ok") throw new Error("incremental refused");
    const incMine = forItem(inc.data.changes, item.id);
    expect(incMine.length).toBe(1);
    const incServed = firstOf(incMine);
    if (incServed.lifecycle !== "live") throw new Error("expected a live record");
    expect(incServed.sellingPriceCents).toBe(160000);
    const incText = JSON.stringify(inc.data.changes);
    for (const poison of [supplierName, "987.65", "SRC9-LEDGER-CODE", "77777777", "PERSONQ", "CATSECRET"]) {
      expect(incText).not.toContain(poison);
    }
  });

  it("converts prices to integer centavos exactly: ₱0.01 → 1, ₱999,999.99 → 99999999, on-quotation → null", async () => {
    const admin = await makeUser("costs");
    const dir = await witnessDirPath();
    const penny = await publishLive(admin, { sellingPrice: "0.01" });
    const big = await publishLive(admin, { sellingPrice: "999999.99" });
    const quoted = await publishLive(admin, { priceState: "ON_QUOTATION", sellingPrice: undefined });
    const full = await fullSync(dir);
    const centsOf = (itemId: string) => {
      const [r] = forItem(full.changes, itemId);
      if (!r || r.lifecycle !== "live") throw new Error("expected a live record");
      return r.sellingPriceCents;
    };
    expect(centsOf(penny.item.id)).toBe(1);
    expect(centsOf(big.item.id)).toBe(99999999);
    expect(centsOf(quoted.item.id)).toBeNull();
  });

  it("the checksum is stable across identical full syncs and moves when served content moves", async () => {
    const admin = await makeUser("costs");
    const dir = await witnessDirPath();
    const { record } = await publishLive(admin);
    const first = await fullSync(dir);
    const second = await fullSync(dir);
    expect(first.checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(second.checksum).toBe(first.checksum);
    await svc.updateRecord(record.id, { sellingPrice: "1700.00" }, admin);
    const third = await fullSync(dir);
    expect(third.checksum).not.toBe(first.checksum);
  });
});

describe.skipIf(!hasDb)("store catalogue sync — changed-since correctness (§3.8 case 2)", () => {
  it("coalesces repeat changes, stays silent for untouched and never-served records, and re-serves a re-entered record live", async () => {
    const admin = await makeUser("costs");
    const dir = await witnessDirPath();
    const a = await publishLive(admin);
    const b = await publishLive(admin);
    const e = await publishLive(admin);
    const base = await fullSync(dir);
    expect(forItem(base.changes, a.item.id).length).toBe(1);

    // A changes twice after the cursor: exactly one record, latest state.
    await svc.updateRecord(a.record.id, { sellingPrice: "1600.00" }, admin);
    await svc.updateRecord(a.record.id, { sellingPrice: "1650.00" }, admin);
    // D is created, published and unpublished entirely after the cursor:
    // never in the website's snapshot at the cursor — nothing is owed.
    const d = await publishLive(admin);
    await svc.unpublish(d.record.id, admin);
    // E leaves and re-enters after the cursor: one live record.
    await svc.unpublish(e.record.id, admin);
    await svc.explicitPublish(e.record.id, admin);

    const inc = await incSync(base.cursor, dir);
    if (inc.type !== "ok") throw new Error("incremental refused");
    const aRecords = forItem(inc.data.changes, a.item.id);
    expect(aRecords.length).toBe(1);
    const aServed = firstOf(aRecords);
    if (aServed.lifecycle !== "live") throw new Error("expected a live record");
    expect(aServed.sellingPriceCents).toBe(165000);
    expect(forItem(inc.data.changes, b.item.id).length).toBe(0);
    expect(forItem(inc.data.changes, d.item.id).length).toBe(0);
    const eRecords = forItem(inc.data.changes, e.item.id);
    expect(eRecords.length).toBe(1);
    expect(firstOf(eRecords).lifecycle).toBe("live");

    // An incremental with nothing new: an empty change set, and the
    // cursor's position does not move.
    const quiet = await incSync(inc.data.cursor, dir);
    if (quiet.type !== "ok") throw new Error("incremental refused");
    expect(quiet.data.changes).toEqual([]);
    expect(decodeSyncCursor(quiet.data.cursor)!.pos).toBe(decodeSyncCursor(inc.data.cursor)!.pos);
  });
});

describe.skipIf(!hasDb)("store catalogue sync — tombstones (§3.8 case 3)", () => {
  it("deactivate, unpublish and hide each yield exactly one tombstone with the right reason; re-entry serves the full live record again", async () => {
    const admin = await makeUser("costs");
    const dir = await witnessDirPath();
    const g = await publishLive(admin);
    const h = await publishLive(admin);
    const i = await publishLive(admin);
    const base = await fullSync(dir);

    await setItemActive(g.item.id, false, admin.id);
    await svc.unpublish(h.record.id, admin);
    await svc.updateRecord(i.record.id, { availability: "HIDDEN" }, admin);

    const inc = await incSync(base.cursor, dir);
    if (inc.type !== "ok") throw new Error("incremental refused");
    const tombstoneOf = (itemId: string) => {
      const rows = forItem(inc.data.changes, itemId);
      expect(rows.length).toBe(1);
      const row = firstOf(rows);
      if (row.lifecycle !== "removed") throw new Error("expected a tombstone");
      return row;
    };
    const gTomb = tombstoneOf(g.item.id);
    expect(gTomb.removedReason).toBe("deactivated");
    expect(Object.keys(gTomb).sort()).toEqual(
      ["changedAt", "itemId", "lifecycle", "previousSlugs", "removedReason", "sku", "slug"].sort(),
    );
    expect(tombstoneOf(h.item.id).removedReason).toBe("unpublished");
    expect(tombstoneOf(i.item.id).removedReason).toBe("hidden");

    // The tombstone's changedAt is the moment of the change it
    // represents — the exit row in the entry's change history.
    const hEntry = await entryOf(h.record.id);
    const exitRow = await db.storeCatalogueChange.findFirstOrThrow({
      where: { catalogueItemId: h.record.id, syncSeq: hEntry.syncSeq },
    });
    expect(exitRow.served).toBe(false);
    expect(tombstoneOf(h.item.id).changedAt).toBe(exitRow.at.toISOString());

    // Re-entry: reactivate the Item and the record serves live again,
    // in full, at a higher sequence.
    await setItemActive(g.item.id, true, admin.id);
    const inc2 = await incSync(inc.data.cursor, dir);
    if (inc2.type !== "ok") throw new Error("incremental refused");
    const gRows = forItem(inc2.data.changes, g.item.id);
    expect(gRows.length).toBe(1);
    const gServed = firstOf(gRows);
    expect(gServed.lifecycle).toBe("live");
    if (gServed.lifecycle === "live") expect(gServed.sellingPriceCents).toBe(150000);
  });

  it("a priceState-only change serves a live update, never a tombstone", async () => {
    const admin = await makeUser("costs");
    const dir = await witnessDirPath();
    const j = await publishLive(admin);
    const base = await fullSync(dir);
    await svc.updateRecord(j.record.id, { priceState: "ON_QUOTATION" }, admin);
    const inc = await incSync(base.cursor, dir);
    if (inc.type !== "ok") throw new Error("incremental refused");
    const rows = forItem(inc.data.changes, j.item.id);
    expect(rows.length).toBe(1);
    const jServed = firstOf(rows);
    if (jServed.lifecycle !== "live") throw new Error("expected a live record");
    expect(jServed.priceState).toBe("on-quotation");
    expect(jServed.sellingPriceCents).toBeNull();
  });

  it("a removal tombstone carries the record's full slug set (S8)", async () => {
    const admin = await makeUser("costs");
    const dir = await witnessDirPath();
    const slugA = `slug-a-${tag()}`;
    const slugB = `slug-b-${tag()}`;
    const s = await publishLive(admin, { productSlug: slugA });
    const base = await fullSync(dir);
    // The slug is publish-frozen: unpublish, rename (the rename writes
    // the slug-history row), republish under the new slug, then leave.
    await svc.unpublish(s.record.id, admin);
    await svc.updateRecord(s.record.id, { productSlug: slugB }, admin);
    await svc.explicitPublish(s.record.id, admin);
    await svc.unpublish(s.record.id, admin);
    const inc = await incSync(base.cursor, dir);
    if (inc.type !== "ok") throw new Error("incremental refused");
    const rows = forItem(inc.data.changes, s.item.id);
    expect(rows.length).toBe(1);
    const row = firstOf(rows);
    if (row.lifecycle !== "removed") throw new Error("expected a tombstone");
    expect(row.slug).toBe(slugB);
    expect(row.previousSlugs).toEqual([slugA]);
  });

  it("multi-cycle in→out→in→out inside one window yields exactly one tombstone, stamped at the first exit", async () => {
    const admin = await makeUser("costs");
    const dir = await witnessDirPath();
    const k = await publishLive(admin);
    const base = await fullSync(dir);
    await svc.unpublish(k.record.id, admin);
    const firstExit = await entryOf(k.record.id);
    const firstExitRow = await db.storeCatalogueChange.findFirstOrThrow({
      where: { catalogueItemId: k.record.id, syncSeq: firstExit.syncSeq },
    });
    await svc.explicitPublish(k.record.id, admin);
    await svc.unpublish(k.record.id, admin);
    const inc = await incSync(base.cursor, dir);
    if (inc.type !== "ok") throw new Error("incremental refused");
    const rows = forItem(inc.data.changes, k.item.id);
    expect(rows.length).toBe(1);
    const row = firstOf(rows);
    if (row.lifecycle !== "removed") throw new Error("expected a tombstone");
    expect(row.changedAt).toBe(firstExitRow.at.toISOString());
  });

  it("a draft edit after the exit does not move or duplicate the tombstone", async () => {
    const admin = await makeUser("costs");
    const dir = await witnessDirPath();
    const l = await publishLive(admin);
    const base = await fullSync(dir);
    await svc.unpublish(l.record.id, admin);
    const exit = await entryOf(l.record.id);
    const exitRow = await db.storeCatalogueChange.findFirstOrThrow({
      where: { catalogueItemId: l.record.id, syncSeq: exit.syncSeq },
    });
    await svc.updateRecord(l.record.id, { publicShortDescription: "Edited while down." }, admin);
    const inc = await incSync(base.cursor, dir);
    if (inc.type !== "ok") throw new Error("incremental refused");
    const rows = forItem(inc.data.changes, l.item.id);
    expect(rows.length).toBe(1);
    const row = firstOf(rows);
    if (row.lifecycle !== "removed") throw new Error("expected a tombstone");
    expect(row.changedAt).toBe(exitRow.at.toISOString());
  });
});

describe.skipIf(!hasDb)("store catalogue sync — full-sync pagination (§3.8 case 4)", () => {
  it("walks cursor/hasMore to completion; the union of pages is the live set, each record exactly once", async () => {
    const admin = await makeUser("costs");
    const dir = await witnessDirPath();
    const made = [] as Awaited<ReturnType<typeof publishLive>>[];
    for (let n = 0; n < 5; n++) made.push(await publishLive(admin));
    const mine = new Set(made.map((m) => m.item.id));

    const seen = new Map<string, number>();
    let since: string | null = null;
    let lastCursor = "";
    for (let page = 0; page < 100; page++) {
      const res = await getStoreCatalogFeed({ since, limit: 2, dir });
      if (res.type !== "ok") throw new Error("full sync refused");
      for (const change of res.data.changes) {
        if (mine.has(change.itemId)) seen.set(change.itemId, (seen.get(change.itemId) ?? 0) + 1);
      }
      lastCursor = res.data.cursor;
      if (!res.data.hasMore) break;
      since = res.data.cursor;
    }
    expect(seen.size).toBe(5);
    for (const count of seen.values()) expect(count).toBe(1);

    // The final cursor continues into incremental mode.
    const inc = await incSync(lastCursor, dir);
    if (inc.type !== "ok") throw new Error("incremental refused");
    for (const itemId of mine) expect(forItem(inc.data.changes, itemId).length).toBe(0);
  });
});

describe.skipIf(!hasDb)("store catalogue sync — cursor expiry and the prune (§3.8 cases 5 + 8)", () => {
  it("refuses a garbage cursor, a previous-epoch cursor, and a cursor ahead of the head", async () => {
    const dir = await witnessDirPath();
    const base = await fullSync(dir);
    const current = await counter();
    expect((await getStoreCatalogFeed({ since: "definitely-not-a-cursor", limit: 10, dir })).type).toBe("cursor_expired");
    expect((await getStoreCatalogFeed({ since: "", limit: 10, dir })).type).toBe("cursor_expired");
    const oldEpoch = encodeSyncCursor({ epoch: "an-older-epoch", mode: "inc", start: 0n, head: 0n, pos: 0n, done: true });
    expect((await getStoreCatalogFeed({ since: oldEpoch, limit: 10, dir })).type).toBe("cursor_expired");
    const ahead = encodeSyncCursor({
      epoch: current.epoch, mode: "inc",
      start: current.value + 1000n, head: current.value + 1000n, pos: current.value + 1000n, done: true,
    });
    expect((await getStoreCatalogFeed({ since: ahead, limit: 10, dir })).type).toBe("cursor_expired");
    // The genuine cursor still works.
    expect((await incSync(base.cursor, dir)).type).toBe("ok");
  });

  it("the prune keeps the carried row, advances the floor, and refuses cursors below it while honouring one at it", async () => {
    const admin = await makeUser("costs");
    const dir = await witnessDirPath();
    const snap = await snapshotCounter();
    try {
      const m = await publishLive(admin);
      const mPublishedSeq = (await entryOf(m.record.id)).syncSeq;
      const n = await publishLive(admin);
      const nSeq = (await entryOf(n.record.id)).syncSeq;
      expect(nSeq).toBeGreaterThan(mPublishedSeq);
      // Baseline this directory's witness with a completed full sync, so
      // the refusals below are the floor's doing, not the witness's.
      await fullSync(dir);
      // Age both entries' history past the retention window and prune.
      const old = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000);
      await db.storeCatalogueChange.updateMany({ where: { catalogueItemId: { in: [m.record.id, n.record.id] } }, data: { at: old } });
      const report = await pruneStoreCatalogueChangeHistory(new Date(), 90);
      expect(report.boundarySeq).toBe(nSeq);
      expect(report.floorSeq).toBe(nSeq);
      // M's publish row is the newest at or below the boundary for M:
      // the carried row survives; N's row sits on the boundary itself.
      const mRows = await db.storeCatalogueChange.findMany({ where: { catalogueItemId: m.record.id } });
      expect(mRows.length).toBe(1);
      const carried = firstOf(mRows);
      expect(carried.syncSeq).toBe(mPublishedSeq);
      expect(carried.served).toBe(true);

      const current = await counter();
      const belowFloor = encodeSyncCursor({ epoch: current.epoch, mode: "inc", start: mPublishedSeq, head: mPublishedSeq, pos: mPublishedSeq, done: true });
      expect((await getStoreCatalogFeed({ since: belowFloor, limit: 10, dir })).type).toBe("cursor_expired");
      // A cursor AT the floor is honoured — and the carried row is what
      // lets the next pull answer M's membership at that position: when
      // M now leaves, exactly one tombstone is owed.
      const atFloor = encodeSyncCursor({ epoch: current.epoch, mode: "inc", start: nSeq, head: nSeq, pos: nSeq, done: true });
      await svc.unpublish(m.record.id, admin);
      const inc = await getStoreCatalogFeed({ since: atFloor, limit: 100, dir });
      if (inc.type !== "ok") throw new Error("cursor at the floor was refused");
      const rows = forItem(inc.data.changes, m.item.id);
      expect(rows.length).toBe(1);
      expect(firstOf(rows).lifecycle).toBe("removed");
    } finally {
      await restoreCounter(snap);
    }
  });
});

describe.skipIf(!hasDb)("store catalogue sync — restore legs and the witness (§3.8 cases 5 + 6)", () => {
  /** Rewind one entry to a previously captured row (the entry-level half
   * of a simulated restore; the counter half is set by the caller).
   * Change rows above the rewound position stay in the table but sit
   * above the rewound head, where no pull can see them — exactly as a
   * real restore's rolled-back rows are invisible to the endpoint. */
  async function rewindEntry(snap: Awaited<ReturnType<typeof entryOf>>) {
    await db.storeCatalogueItem.update({
      where: { id: snap.id },
      data: {
        syncSeq: snap.syncSeq,
        publishedAt: snap.publishedAt,
        availability: snap.availability,
        sellingPrice: snap.sellingPrice,
        priceState: snap.priceState,
        everPublished: snap.everPublished,
      },
    });
  }

  it("witness bootstrap: with no witness file every cursor is refused; the first completed full sync baselines it", async () => {
    const admin = await makeUser("costs");
    const dirA = await witnessDirPath();
    const dirB = await witnessDirPath();
    await publishLive(admin);
    const established = await fullSync(dirA);
    // The same genuine cursor, presented where no witness exists: refused.
    expect((await getStoreCatalogFeed({ since: established.cursor, limit: 10, dir: dirB })).type).toBe("cursor_expired");
    // A completed full sync in dirB baselines its witness; from then on
    // its cursors are honoured.
    const recovered = await fullSync(dirB);
    const witness = JSON.parse(await fs.readFile(path.join(dirB, "store-catalog-epoch-witness.json"), "utf8")) as { epoch: string };
    expect(witness.epoch).toBe((await counter()).epoch);
    expect((await incSync(recovered.cursor, dirB)).type).toBe("ok");
  });

  it("leg 1 — restore WITH re-mint: pre-restore cursors are refused even after post-restore changes re-pass their position", async () => {
    const admin = await makeUser("costs");
    const dir = await witnessDirPath();
    const snap = await snapshotCounter();
    try {
      const a = await publishLive(admin);
      const backupEntry = await entryOf(a.record.id);
      const backupHead = (await counter()).value;
      const first = await fullSync(dir);
      await svc.updateRecord(a.record.id, { sellingPrice: "1600.00" }, admin);
      const inc = await incSync(first.cursor, dir);
      if (inc.type !== "ok") throw new Error("incremental refused");
      const preRestoreCursor = inc.data.cursor;
      const preRestorePos = decodeSyncCursor(preRestoreCursor)!.pos;
      expect(preRestorePos).toBeGreaterThan(backupHead);
      // The restore: the backup's epoch was replaced by a re-mint and
      // the head rewound to the backup's head.
      const reminted = `remint-${tag()}`;
      await db.storeCatalogueSyncCounter.update({
        where: { id: "singleton" },
        data: { epoch: reminted, value: backupHead },
      });
      await rewindEntry(backupEntry);
      // A scratch draft on its own item, created after the restore:
      // post-restore changes stamp through it at freshly assigned
      // positions, re-passing the pre-restore cursor's position without
      // ever re-using a sequence the restored entry holds a row at.
      const scratch = await publishableRecord(admin);
      // Post-restore changes re-pass the pre-restore cursor's position.
      while ((await counter()).value <= preRestorePos) {
        await svc.updateRecord(scratch.record.id, { publicShortDescription: `Post-restore edit ${tag()}` }, admin);
      }
      expect((await getStoreCatalogFeed({ since: preRestoreCursor, limit: 10, dir })).type).toBe("cursor_expired");
    } finally {
      await restoreCounter(snap);
    }
  });

  it("leg 2a — cross-epoch restore (backup predates the current epoch): refused; a full sync recovers under the restored epoch", async () => {
    const admin = await makeUser("costs");
    const dir = await witnessDirPath();
    const snap = await snapshotCounter();
    try {
      const a = await publishLive(admin);
      const backupEntry = await entryOf(a.record.id);
      const backupHead = (await counter()).value;
      const oldEpoch = (await counter()).epoch;
      // The world moves on under a NEW epoch (an earlier re-mint), and
      // the witness baselines under it.
      const newEpoch = `epoch-now-${tag()}`;
      await db.storeCatalogueSyncCounter.update({ where: { id: "singleton" }, data: { epoch: newEpoch } });
      const first = await fullSync(dir);
      await svc.updateRecord(a.record.id, { sellingPrice: "1600.00" }, admin);
      const inc = await incSync(first.cursor, dir);
      if (inc.type !== "ok") throw new Error("incremental refused");
      const preRestoreCursor = inc.data.cursor;

      // Restore a backup taken under the OLD epoch.
      await db.storeCatalogueSyncCounter.update({
        where: { id: "singleton" },
        data: { epoch: oldEpoch, value: backupHead },
      });
      await rewindEntry(backupEntry);
      expect((await getStoreCatalogFeed({ since: preRestoreCursor, limit: 10, dir })).type).toBe("cursor_expired");
      // Recovery is a full sync; its cursor is then honoured.
      const recovered = await fullSync(dir);
      expect(forItem(recovered.changes, a.item.id).length).toBe(1);
      expect((await incSync(recovered.cursor, dir)).type).toBe("ok");
    } finally {
      await restoreCounter(snap);
    }
  });

  it("leg 2b — same-epoch restore below the baselined head: every cursor refused until a full sync re-baselines", async () => {
    const admin = await makeUser("costs");
    const dir = await witnessDirPath();
    const snap = await snapshotCounter();
    try {
      const a = await publishLive(admin);
      const backupEntry = await entryOf(a.record.id);
      const backupHead = (await counter()).value;
      const first = await fullSync(dir); // witness baselines at the backup head
      await svc.updateRecord(a.record.id, { sellingPrice: "1600.00" }, admin);
      const inc = await incSync(first.cursor, dir);
      if (inc.type !== "ok") throw new Error("incremental refused");
      const recentCursor = inc.data.cursor;
      await fullSync(dir); // witness re-baselines at the newer head

      // Restore the backup: same epoch, head rewound below the baseline.
      await db.storeCatalogueSyncCounter.update({ where: { id: "singleton" }, data: { value: backupHead } });
      await rewindEntry(backupEntry);
      expect((await getStoreCatalogFeed({ since: recentCursor, limit: 10, dir })).type).toBe("cursor_expired");
      expect((await getStoreCatalogFeed({ since: first.cursor, limit: 10, dir })).type).toBe("cursor_expired");
      // The recovery full sync serves the restored state and
      // re-baselines the witness DOWN to the restored head; its cursor
      // is honoured from then on.
      const recovered = await fullSync(dir);
      const [served] = forItem(recovered.changes, a.item.id);
      if (!served || served.lifecycle !== "live") throw new Error("expected the restored live record");
      expect(served.sellingPriceCents).toBe(150000);
      expect((await incSync(recovered.cursor, dir)).type).toBe("ok");
    } finally {
      await restoreCounter(snap);
    }
  });

  it("the baseline-above-cursor case is honoured: a change stamped mid-full-sync is delivered by the next incremental exactly once", async () => {
    const admin = await makeUser("costs");
    const dir = await witnessDirPath();
    const a = await publishLive(admin);
    const b = await publishLive(admin);
    // Page a full sync one record at a time; between the first page and
    // the rest, B changes — its new position lands above the head the
    // sync pinned, so this sync never serves it, while the witness will
    // baseline above the sync's final cursor when the sync completes.
    const firstPage = await getStoreCatalogFeed({ since: null, limit: 1, dir });
    if (firstPage.type !== "ok") throw new Error("full sync refused");
    await svc.updateRecord(b.record.id, { sellingPrice: "2222.00" }, admin);
    let since: string | null = firstPage.data.cursor;
    let finalCursor = firstPage.data.cursor;
    for (let page = 0; page < 100; page++) {
      const res = await getStoreCatalogFeed({ since, limit: 500, dir });
      if (res.type !== "ok") throw new Error("full sync refused");
      finalCursor = res.data.cursor;
      if (!res.data.hasMore) break;
      since = res.data.cursor;
    }
    const witness = JSON.parse(await fs.readFile(path.join(dir, "store-catalog-epoch-witness.json"), "utf8")) as { head: string };
    expect(BigInt(witness.head)).toBeGreaterThan(decodeSyncCursor(finalCursor)!.pos);
    const inc = await incSync(finalCursor, dir);
    if (inc.type !== "ok") throw new Error("the next incremental was refused — the honoured leg failed");
    const bRows = forItem(inc.data.changes, b.item.id);
    expect(bRows.length).toBe(1);
    const bServed = firstOf(bRows);
    if (bServed.lifecycle !== "live") throw new Error("expected a live record");
    expect(bServed.sellingPriceCents).toBe(222200);
    expect(forItem(inc.data.changes, a.item.id).length).toBe(0);
    const again = await incSync(inc.data.cursor, dir);
    if (again.type !== "ok") throw new Error("incremental refused");
    expect(forItem(again.data.changes, b.item.id).length).toBe(0);
  });
});

describe.skipIf(!hasDb)("store catalogue sync — the write funnel (§3.8 case 2, funnel proof)", () => {
  it("an Item rename through the item write path appears in the next incremental", async () => {
    const admin = await makeUser("costs");
    const dir = await witnessDirPath();
    const { item, record } = await publishLive(admin);
    const base = await fullSync(dir);
    const newName = `Renamed Widget ${tag()}`;
    await saveItem(
      item.id,
      { name: newName, brand: item.brand, model: item.model, category: item.category, sku: item.sku, unit: item.unit, kind: "GOODS", details: item.details, defaultUnitPrice: null } as never,
      admin.id,
    );
    const inc = await incSync(base.cursor, dir);
    if (inc.type !== "ok") throw new Error("incremental refused");
    const rows = forItem(inc.data.changes, item.id);
    expect(rows.length).toBe(1);
    const renamed = firstOf(rows);
    if (renamed.lifecycle !== "live") throw new Error("expected a live record");
    expect(renamed.name).toBe(newName);
    expect(record.id).toBeTruthy();
  });
});

describe.skipIf(!hasDb)("store catalogue sync — route auth (sync plan §3.1)", () => {
  async function issueKey(userId: string, scopes: string[]) {
    const generated = generateApiKey();
    const row = await db.apiKey.create({
      data: {
        name: `Sync test key ${tag()}`,
        keyPrefix: generated.keyPrefix,
        keyHash: generated.keyHash,
        scopes,
        actingUserId: userId,
      },
    });
    return { id: row.id, secret: generated.token };
  }

  function callRoute(secret?: string, query = "") {
    const headers: Record<string, string> = {};
    if (secret) headers.authorization = `Bearer ${secret}`;
    return GET(new NextRequest(`http://localhost/api/v1/store-catalog${query}`, { method: "GET", headers }));
  }

  it("401 without a key, 401 for a revoked key, 403 for a leads-only key, 403 for a key whose user lacks view, 200 for a store:read key", async () => {
    const uploadDir = await witnessDirPath();
    const previousUploadDir = process.env.UPLOAD_DIR;
    process.env.UPLOAD_DIR = uploadDir;
    try {
      const viewer = await makeUser("viewer");
      const noKey = await callRoute();
      expect(noKey.status).toBe(401);
      expect(((await noKey.json()) as { error: { code: string } }).error.code).toBe("unauthorized");

      const revoked = await issueKey(viewer.id, ["store:read"]);
      await db.apiKey.update({ where: { id: revoked.id }, data: { revokedAt: new Date() } });
      const revokedRes = await callRoute(revoked.secret);
      expect(revokedRes.status).toBe(401);
      expect(((await revokedRes.json()) as { error: { code: string } }).error.code).toBe("revoked");

      const leadsOnly = await issueKey(viewer.id, ["leads:read", "leads:write"]);
      const leadsRes = await callRoute(leadsOnly.secret);
      expect(leadsRes.status).toBe(403);
      expect(((await leadsRes.json()) as { error: { code: string } }).error.code).toBe("forbidden");

      const roleless = await db.user.create({
        data: { email: `roleless-${tag()}@test.example.com`, name: "No Roles", isAdmin: false, isApprover: false, isStaff: false, isViewer: false },
      });
      const rolelessKey = await issueKey(roleless.id, ["store:read"]);
      const rolelessRes = await callRoute(rolelessKey.secret);
      expect(rolelessRes.status).toBe(403);
      expect(((await rolelessRes.json()) as { error: { code: string } }).error.code).toBe("forbidden");

      const good = await issueKey(viewer.id, ["store:read"]);
      const okRes = await callRoute(good.secret);
      expect(okRes.status).toBe(200);
      const body = (await okRes.json()) as { ok: boolean; data: { cursor: string; hasMore: boolean; changes: unknown[]; checksum: string } };
      expect(body.ok).toBe(true);
      expect(typeof body.data.cursor).toBe("string");
      expect(typeof body.data.hasMore).toBe("boolean");
      expect(Array.isArray(body.data.changes)).toBe(true);
      expect(body.data.checksum).toMatch(/^[0-9a-f]{64}$/);

      // A garbage cursor through the real route is the endpoint's one
      // specific error, in the standard envelope.
      const expiredRes = await callRoute(good.secret, "?since=garbage");
      expect(expiredRes.status).toBe(409);
      expect(((await expiredRes.json()) as { error: { code: string } }).error.code).toBe("cursor_expired");
    } finally {
      if (previousUploadDir === undefined) delete process.env.UPLOAD_DIR;
      else process.env.UPLOAD_DIR = previousUploadDir;
    }
  });
});
