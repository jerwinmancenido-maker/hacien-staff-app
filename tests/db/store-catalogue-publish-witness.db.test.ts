// Store Catalogue - the explicit-Publish OFF-landing witness (PR-C,
// run 136 Minors F6-R6-1 + F6-R6-2).
//
// runPublish's explicit-Publish path (intentOnFirst) decides whether
// an OFF "landed first" (catalogue S5.5 first-lander-wins) by
// comparing OFF-landing marks: the FULL set of OFF-landing audit
// rows committed at the call's first database act vs the set under
// the locked re-read inside the publish transaction. The publish
// proceeds only when the two sets are exactly equal: an addition
// is a landing during the call, and any other divergence is doubt -
// both refuse. A landing is an audit row whose changed fields carry
// showOnWebsite to false; every OFF writer writes that row inside
// the same entry-locked transaction as the intent write, so a
// landing is visible to a committed read exactly when it has
// committed.
//
// The two Minors this replaces:
//  F6-R6-1 - the old NOWAIT lock probe refused the publish whenever
//    ANY writer held the entry lock at the call's start, even an
//    unrelated edit that wrote no OFF row. The set comparison
//    cannot fire on an unrelated writer: it writes no OFF row, so
//    the set is unchanged (test 1).
//  F6-R6-2 - the old timestamp witness (offLanding.at >=
//    callStartMs) defaulted the same-millisecond tie to refusal.
//    The set comparison is by row identity alone - timestamps play
//    no part - so a settled OFF is classified exactly whatever its
//    timestamp says (test 2), and a landing during the call is
//    caught even when its timestamp predates the call's own clock
//    reads (test 4), shares the settled landing's millisecond
//    (test 5), or is stamped OLDER than the settled landing - the
//    backdated shape a host clock stepping backward produces
//    (test 7).
//
// The invariant is unchanged and absolute: an OFF that lands
// during the call wins - the publish refuses and writes nothing
// (tests 3-5, 7). A settled OFF is the deliberate T11 case and
// publishes (tests 1, 2, 6; also pinned by "explicit Publish on an
// intent-OFF legacy record succeeds" in store-catalogue.db.test.ts).
//
// Delta fix (cold-review M1): the kind-change retire in items.ts
// used to compute its audit `before` - and to run its
// published-refusal check - from a catalogue snapshot read BEFORE
// its entry lock, so a publish landing in between flipped
// showOnWebsite true->false with no landing row recorded (the diff
// showed no change) and left the record published-shaped. The
// retire now re-reads the record under the entry lock and decides
// and diffs from the locked row (test 8).

// Follow-up (same delta round): the SKU-immutability check in
// saveItem read the same pre-lock snapshot's publishedAt, so a
// publish landing while a SKU edit waited at its Item update
// slipped the change past the lock. The check now runs on the
// locked re-read too (test 9).

import { describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

const actor = vi.hoisted(() => ({ user: null as unknown }));

vi.mock("@/lib/auth/current-user", () => ({
  requireActionPermission: async () => actor.user,
  requireUser: async () => actor.user,
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));

import { writeAudit } from "@/lib/audit";
import { db, type Tx } from "@/lib/db";
import { saveItem } from "@/lib/services/items";
import { storeCatalogueService as svc } from "@/lib/store-catalogue";
import { toAuditPlain } from "@/lib/store-catalogue/record-plain";
import { lockCatalogueEntry } from "@/lib/store-catalogue/stamp";
import { makeUser, tag } from "./fixtures";

const run = env.hasDb ? describe : describe.skip;

type Actor = { id: string };

const FULL = {
  publicShortDescription: "A sturdy widget for everyday work.",
  publicLongDescription: "The long story of the widget.",
  storeCategorySlug: "tools",
  seoTitle: "Acme Widget - HACIEN",
  seoDescription: "Buy the Acme widget from HACIEN.",
  availability: "ORDERABLE" as const,
  priceState: "INDICATIVE" as const,
  sellingPrice: "1500.00",
};

/** A gate-clean (publishable) record on a fresh legacy Item. */
async function publishableItem(actorUser: Actor) {
  const t = tag();
  const item = await db.item.create({
    data: {
      name: `Witness Widget ${t}`,
      brand: "Acme",
      model: `W-${t}`,
      category: "Tools",
      sku: `WITNESS-${t}`,
      unit: "pc",
      kind: "GOODS",
      active: true,
    },
  });
  const record = await svc.createRecord({ itemId: item.id, ...FULL } as never, actorUser as never);
  await svc.upsertPhoto(record.id, { storageKey: `c${tag()}${tag()}${tag()}${tag()}`, altText: "Front view" }, actorUser as never);
  return { item, record: (await svc.getRecord(record.id))! };
}

/** Intent ON, then a committed (settled) OFF. Returns the NEWEST
 * OFF-landing row (a record carries older OFF-classified rows too -
 * the create row among them - so the max timestamp decides). */
async function settledOff(recordId: string, admin: Actor) {
  await svc.setIntentOn(recordId, admin as never, { surface: "list" });
  await svc.setIntentOff(recordId, admin as never);
  const rows = await db.auditLog.findMany({ where: { entityType: "StoreCatalogueItem", entityId: recordId } });
  const offs = rows.filter((r) => ((r.after ?? null) as Record<string, unknown> | null)?.showOnWebsite === false);
  expect(offs.length).toBeGreaterThan(0);
  return offs.reduce((a, b) => (b.at.getTime() > a.at.getTime() ? b : a));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Hold the record's entry lock inside a transaction while `act`
 * runs, until released - the staged-writer pattern the review-round
 * suites use (cf. holdCounter in store-catalogue-review2). */
async function holdEntry(id: string, act: (tx: Tx) => Promise<void>) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const done = db.$transaction(
    async (tx) => {
      await lockCatalogueEntry(tx, id);
      await act(tx);
      await gate;
    },
    { timeout: 60_000, maxWait: 60_000 },
  );
  await sleep(500);
  return { release, done };
}

/** Hold an Item row's write lock inside a transaction until
 * released - the staging for the retire race (test 8): saveItem
 * reads its item + catalogue snapshots without blocking, then
 * waits at its Item update, so a publish can land in between. */
async function holdItemRow(itemId: string) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const done = db.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT \`id\` FROM \`Item\` WHERE \`id\` = ${itemId} FOR UPDATE`;
      await gate;
    },
    { timeout: 60_000, maxWait: 60_000 },
  );
  await sleep(500);
  return { release, done };
}

function itemInput(overrides: Record<string, unknown> = {}) {
  const t = tag();
  return {
    name: `Witness Form Widget ${t}`,
    brand: "Acme",
    model: `W-${t}`,
    category: "Tools",
    sku: `WITNESS-FORM-${t}`,
    unit: "pc",
    kind: "GOODS",
    details: null,
    defaultUnitPrice: null,
    ...overrides,
  } as never;
}

/** The OFF writes, mirroring setIntentOff's unpublished path:
 * intent OFF + its audit row, inside the caller's transaction. */
async function offWrites(tx: Tx, id: string, admin: Actor) {
  const before = await tx.storeCatalogueItem.findUniqueOrThrow({ where: { id } });
  const updated = await tx.storeCatalogueItem.update({ where: { id }, data: { showOnWebsite: false } });
  await writeAudit(tx, {
    userId: admin.id,
    entityType: "StoreCatalogueItem",
    entityId: id,
    action: "update",
    before: toAuditPlain({ ...before }),
    after: toAuditPlain({ ...updated }),
  });
}

run("explicit-Publish OFF-landing witness (PR-C)", () => {
  it("F6-R6-1: a settled OFF publishes even while an unrelated writer holds the entry lock at the call's start", async () => {
    const admin = (await makeUser("costs")) as Actor;
    const { record } = await publishableItem(admin);
    await settledOff(record.id, admin);

    // An unrelated edit in flight: it takes the entry lock and
    // writes a description change (and its audit row) - no OFF row.
    const hold = await holdEntry(record.id, async (tx) => {
      const before = await tx.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
      const updated = await tx.storeCatalogueItem.update({
        where: { id: record.id },
        data: { publicShortDescription: "Unrelated edit in flight." },
      });
      await writeAudit(tx, {
        userId: admin.id,
        entityType: "StoreCatalogueItem",
        entityId: record.id,
        action: "update",
        before: toAuditPlain({ ...before }),
        after: toAuditPlain({ ...updated }),
      });
    });
    const pubPromise = svc.explicitPublish(record.id, admin as never);
    await sleep(500); // the Publish has taken its start mark and waits on the entry lock
    hold.release();
    await hold.done;
    const pub = await pubPromise;
    expect(pub.published).toBe(true);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.showOnWebsite).toBe(true);
    expect(fresh!.publishedAt).not.toBeNull();
  });

  it("F6-R6-2: a settled OFF whose audit timestamp is forged an hour into the future still publishes - identity decides, not the wall clock", async () => {
    const admin = (await makeUser("costs")) as Actor;
    const { record } = await publishableItem(admin);
    const off = await settledOff(record.id, admin);
    // Under the old timestamp witness this row (at >= any
    // callStartMs) refused every Publish for an hour. The mark
    // comparison never consults the timestamp against the clock:
    // the row is in the start mark, so the OFF is settled.
    await db.auditLog.update({ where: { id: off.id }, data: { at: new Date(Date.now() + 3_600_000) } });
    const pub = await svc.explicitPublish(record.id, admin as never);
    expect(pub.published).toBe(true);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.showOnWebsite).toBe(true);
    expect(fresh!.publishedAt).not.toBeNull();
  });

  it("invariant: an OFF in flight at the call's start wins - the publish refuses and writes nothing", async () => {
    const admin = (await makeUser("costs")) as Actor;
    const { record } = await publishableItem(admin);
    await svc.setIntentOn(record.id, admin as never, { surface: "list" });

    const hold = await holdEntry(record.id, async (tx) => {
      await offWrites(tx, record.id, admin);
    });
    const pubPromise = svc.explicitPublish(record.id, admin as never);
    await sleep(500); // the Publish's start mark is taken while the OFF is still uncommitted
    hold.release();
    await hold.done;
    const pub = await pubPromise;
    expect(pub.published).toBe(false);
    if (!pub.published) expect(pub.reason).toMatch(/switched off/);
    expect(pub.intentCommitted).toBe(false);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.showOnWebsite).toBe(false);
    expect(fresh!.publishedAt).toBeNull();
  });

  it("invariant: an OFF landing during the call refuses even when its audit timestamp predates the call's own clock reads", async () => {
    const admin = (await makeUser("costs")) as Actor;
    const { record } = await publishableItem(admin);
    await svc.setIntentOn(record.id, admin as never, { surface: "list" });

    // Captured after every setup write. The forged landing below
    // carries this timestamp - EARLIER than any clock read the
    // Publish call itself makes, so a witness comparing the
    // landing's timestamp against a call-start capture would call
    // this OFF settled. Its row identity is not in the start mark,
    // so it still wins.
    const forgedAt = new Date();
    const hold = await holdEntry(record.id, async (tx) => {
      await tx.storeCatalogueItem.update({ where: { id: record.id }, data: { showOnWebsite: false } });
      await tx.auditLog.create({
        data: {
          userId: admin.id,
          entityType: "StoreCatalogueItem",
          entityId: record.id,
          action: "update",
          at: forgedAt,
          after: { showOnWebsite: false },
        },
      });
    });
    const pubPromise = svc.explicitPublish(record.id, admin as never);
    await sleep(500);
    hold.release();
    await hold.done;
    const pub = await pubPromise;
    expect(pub.published).toBe(false);
    if (!pub.published) expect(pub.reason).toMatch(/switched off/);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.showOnWebsite).toBe(false);
    expect(fresh!.publishedAt).toBeNull();
  });

  it("invariant: a second OFF landing during the call at the SAME millisecond as the settled OFF still refuses - the boundary id set tells them apart", async () => {
    const admin = (await makeUser("costs")) as Actor;
    const { record } = await publishableItem(admin);
    const settled = await settledOff(record.id, admin);

    const hold = await holdEntry(record.id, async (tx) => {
      await tx.storeCatalogueItem.update({ where: { id: record.id }, data: { showOnWebsite: false } });
      await tx.auditLog.create({
        data: {
          userId: admin.id,
          entityType: "StoreCatalogueItem",
          entityId: record.id,
          action: "update",
          at: settled.at, // the settled landing's exact millisecond
          after: { showOnWebsite: false },
        },
      });
    });
    const pubPromise = svc.explicitPublish(record.id, admin as never);
    await sleep(500);
    hold.release();
    await hold.done;
    const pub = await pubPromise;
    expect(pub.published).toBe(false);
    if (!pub.published) expect(pub.reason).toMatch(/switched off/);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.publishedAt).toBeNull();
  });

  it("two OFF landings committed before the call at the same millisecond still publish - the start mark carries both rows", async () => {
    const admin = (await makeUser("costs")) as Actor;
    const { record } = await publishableItem(admin);
    const settled = await settledOff(record.id, admin);
    // A second OFF-landing row at the settled landing's exact
    // millisecond, committed BEFORE the call: history, not a
    // landing during the call.
    await db.auditLog.create({
      data: {
        userId: admin.id,
        entityType: "StoreCatalogueItem",
        entityId: record.id,
        action: "update",
        at: settled.at,
        after: { showOnWebsite: false },
      },
    });
    const pub = await svc.explicitPublish(record.id, admin as never);
    expect(pub.published).toBe(true);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.showOnWebsite).toBe(true);
    expect(fresh!.publishedAt).not.toBeNull();
  });

  it("invariant: an OFF landing committed during the call but stamped OLDER than the settled landing still refuses - the full landing set decides, not the newest timestamp", async () => {
    const admin = (await makeUser("costs")) as Actor;
    const { record } = await publishableItem(admin);
    const settled = await settledOff(record.id, admin);
    await svc.setIntentOn(record.id, admin as never, { surface: "list" });

    // A genuine OFF landing (intent ON -> OFF) committed while the
    // Publish is in flight, but stamped a minute BEFORE the settled
    // landing - the shape a host clock stepping backward produces.
    // A witness keyed to the newest timestamp sees the same mark
    // before and after (the settled landing still owns the maximum),
    // so it would publish over this OFF; the full landing set gains
    // a row, and the set decides.
    const hold = await holdEntry(record.id, async (tx) => {
      await tx.storeCatalogueItem.update({ where: { id: record.id }, data: { showOnWebsite: false } });
      await tx.auditLog.create({
        data: {
          userId: admin.id,
          entityType: "StoreCatalogueItem",
          entityId: record.id,
          action: "update",
          at: new Date(settled.at.getTime() - 60_000),
          after: { showOnWebsite: false },
        },
      });
    });
    const pubPromise = svc.explicitPublish(record.id, admin as never);
    await sleep(500); // the Publish's start set is taken while the OFF is still uncommitted
    hold.release();
    await hold.done;
    const pub = await pubPromise;
    expect(pub.published).toBe(false);
    if (!pub.published) expect(pub.reason).toMatch(/switched off/);
    expect(pub.intentCommitted).toBe(false);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.showOnWebsite).toBe(false);
    expect(fresh!.publishedAt).toBeNull();
  });

  it("M1: a kind-edit whose catalogue snapshot predates a landed publish refuses the whole save on the retire's locked re-read - no OFF flips under the published record", async () => {
    const admin = (await makeUser("costs")) as Actor;
    const item = await saveItem(null, itemInput(), admin.id);
    const auto = await db.storeCatalogueItem.findUnique({ where: { itemId: item.id } });
    await svc.updateRecord(auto!.id, { ...FULL } as never, admin as never);
    await svc.upsertPhoto(auto!.id, { storageKey: `c${tag()}${tag()}${tag()}${tag()}`, altText: "Front view" }, admin as never);

    // The kind-edit (GOODS -> SERVICES) opens while the record is
    // unpublished and reads its catalogue snapshot, then waits at
    // its Item update - the Item row lock is held here. A deliberate
    // publish lands in between. On the pre-fix code the save then
    // took the entry lock and retired the draft off its STALE
    // snapshot: showOnWebsite flipped true->false while the audit
    // diff (stale before=false, after=false) recorded no OFF
    // landing, and publishedAt stayed set - a committed OFF no
    // witness could see, under a still-published record. The retire
    // now re-reads the record under the entry lock, so the
    // published-refusal runs on the locked row and the WHOLE save
    // rolls back.
    const hold = await holdItemRow(item.id);
    const saveOutcome = saveItem(item.id, itemInput({ name: "Renamed in flight", sku: item.sku, kind: "SERVICES" }), admin.id).then(
      () => ({ ok: true as const }),
      (err: unknown) => ({ ok: false as const, err }),
    );
    await sleep(500); // the save has read its snapshot and waits at the Item update
    const pub = await svc.explicitPublish(auto!.id, admin as never);
    expect(pub.published).toBe(true);
    hold.release();
    await hold.done;
    const outcome = await saveOutcome;
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect((outcome.err as Error).message).toMatch(/Unpublish the listing first/);
    const freshItem = await db.item.findUnique({ where: { id: item.id } });
    expect(freshItem!.kind).toBe("GOODS");
    expect(freshItem!.name).toBe(item.name);
    const freshRecord = await svc.getRecord(auto!.id);
    expect(freshRecord!.publishedAt).not.toBeNull();
    expect(freshRecord!.showOnWebsite).toBe(true);
  });

  it("M1 follow-up: a SKU edit whose catalogue snapshot predates a landed publish refuses on the locked re-read - the SKU of a published record does not change", async () => {
    const admin = (await makeUser("costs")) as Actor;
    const item = await saveItem(null, itemInput({ sku: `SKU-LOCK-A-${tag()}` }), admin.id);
    const auto = await db.storeCatalogueItem.findUnique({ where: { itemId: item.id } });
    await svc.updateRecord(auto!.id, { ...FULL } as never, admin as never);
    await svc.upsertPhoto(auto!.id, { storageKey: `c${tag()}${tag()}${tag()}${tag()}`, altText: "Front view" }, admin as never);

    // The same staging as test 8: the SKU edit opens while the
    // record is unpublished and reads its catalogue snapshot
    // (publishedAt null), then waits at its Item update - the Item
    // row lock is held here. A deliberate publish lands in between.
    // On the pre-fix code the SKU-immutability check had already
    // run on that stale snapshot, before the Item update, so the
    // save went on to change the SKU of a by-then-published record.
    // The check now runs on the locked re-read inside the catalogue
    // block, so the save refuses whole and the SKU is unchanged.
    const hold = await holdItemRow(item.id);
    const saveOutcome = saveItem(
      item.id,
      itemInput({ name: item.name, brand: item.brand, model: item.model, category: item.category, unit: item.unit, sku: `SKU-LOCK-B-${tag()}`, kind: "GOODS" }),
      admin.id,
    ).then(
      () => ({ ok: true as const }),
      (err: unknown) => ({ ok: false as const, err }),
    );
    await sleep(500); // the save has read its snapshot and waits at the Item update
    const pub = await svc.explicitPublish(auto!.id, admin as never);
    expect(pub.published).toBe(true);
    hold.release();
    await hold.done;
    const outcome = await saveOutcome;
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect((outcome.err as Error).message).toMatch(/SKU is locked while its store listing is published/);
    const freshItem = await db.item.findUnique({ where: { id: item.id } });
    expect(freshItem!.sku).toBe(item.sku);
    const freshRecord = await svc.getRecord(auto!.id);
    expect(freshRecord!.publishedAt).not.toBeNull();
    expect(freshRecord!.showOnWebsite).toBe(true);
  });
});
