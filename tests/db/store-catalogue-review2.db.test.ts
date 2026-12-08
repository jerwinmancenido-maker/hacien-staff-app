// Store Catalogue PR 1 — review round 2 (MySQL).
// The round-2 Major: concurrent slug minting died with a raw Prisma P2002.
// Two DIFFERENT records whose Items share name/brand/model, saved at the
// same time, both minted the identical base slug from unlocked reads; the
// loser's write hit the productSlug @unique index and the whole save died
// with the raw error — no -2 retry, no plain-words refusal. The same hole
// existed for hand-set slugs (updateRecord's slug-held check is an
// unlocked read).
// Plus pins for the cheap minors folded into the same round:
//  a. runPublish's refusal revert must not write when the publish write
//     never landed (a value-identical UPDATE bumps updatedAt and can
//     spuriously invalidate another editor's expectedUpdatedAt token).
//  c(i). publish ↔ unpublish staged in REVERSE order (unpublish first).
//  c(ii). a child delete removing the ONLY scrub-hitting row is allowed.
//  c(iii). a child upsert refused because the hit sits in a sibling row.
//  c(iv). divergence subset confirmation is NOT confirmed (exact-set rule).
//  c(v). a no-op save does not consume the expectedUpdatedAt token.

import { afterAll, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

import { db } from "@/lib/db";
import { getSettingsSnapshot } from "@/lib/settings";
import { CatalogueRuleError, isDivergenceConfirmed, slugify, storeCatalogueService as svc } from "@/lib/store-catalogue";
import { lockSyncCounter } from "@/lib/store-catalogue/stamp";
import { createQuote, type DocActor } from "@/lib/services/quotes";
import { freshYear, makeCustomer, makeUser, quoteInput, tag } from "./fixtures";

const hasDb = env.hasDb;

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

/** A twin pair: two Items with IDENTICAL name/brand/model (so they mint
 * the same base slug) but distinct SKUs. The shared name carries a
 * per-pair token so the pair's base slug is unique to this test — the
 * suites never clean up, and a fixed name would collide across tests
 * and across runs. */
function makeTwinPair() {
  // Letters-only per-pair token: tag() is random HEX, so the token (and
  // therefore the base slug, which ends with it) can end in an all-digit
  // group. When the race loser's snapshot misses the winner, the mint
  // retry steps via nextSlugCandidate, which BUMPS a trailing digit
  // group (e.g. ...123 -> ...124) instead of appending -2 — a safe,
  // taken-checked slug, but not the exact [base, base-2] pair asserted
  // below, so these twin tests flaked in scoped runs. Mapping each hex
  // digit to a letter in g-p — disjoint from the hex letters a-f, so all
  // 16 hex characters map to 16 distinct letters a-p (a truly bijective
  // map, so uniqueness is preserved) — makes the base slug end in
  // letters: both race resolutions then
  // deterministically produce [base, base-2] — generateProductSlug
  // appends -2 on a snapshot hit, and nextSlugCandidate appends -2
  // from a letter-ending base on a snapshot miss.
  const t = tag().replace(/[0-9]/g, (d) => "ghijklmnop".charAt(Number(d)));
  const name = `Twin Widget ${t}`;
  const baseSlug = slugify(`Acme TW-1 ${name}`);
  async function makeTwinItem() {
    return db.item.create({
      data: {
        name,
        brand: "Acme",
        model: "TW-1",
        category: "Tools",
        sku: `TWIN-${tag()}`,
        unit: "pc",
        kind: "GOODS",
        active: true,
      },
    });
  }
  return { makeTwinItem, baseSlug };
}

async function twinRecord(actor: DocActor, pair: ReturnType<typeof makeTwinPair>, publishable = false) {
  const item = await pair.makeTwinItem();
  const record = await svc.createRecord({ itemId: item.id, ...FULL } as never, actor);
  if (publishable) {
    await svc.upsertPhoto(record.id, { storageKey: `c${tag()}${tag()}${tag()}${tag()}`, altText: "The widget on a bench", mime: "image/jpeg" }, actor);
    await db.storeCatalogueItem.update({ where: { id: record.id }, data: { showOnWebsite: true } });
  }
  return { item, record: (await svc.getRecord(record.id))! };
}

async function publishableRecord(actor: DocActor, overrides: Record<string, unknown> = {}) {
  const t = tag();
  const item = await db.item.create({
    data: { name: `Review Widget ${t}`, brand: "Acme", model: `R-${t}`, category: "Tools", sku: `SKU-${t}`, unit: "pc", kind: "GOODS", active: true },
  });
  const record = await svc.createRecord({ itemId: item.id, ...FULL, productSlug: `widget-${t}`, ...overrides } as never, actor);
  await svc.upsertPhoto(record.id, { storageKey: `c${tag()}${tag()}${tag()}${tag()}`, altText: "The widget on a bench", mime: "image/jpeg" }, actor);
  return { item, record: (await svc.getRecord(record.id))! };
}

async function publishedRecord(actor: DocActor) {
  const made = await publishableRecord(actor);
  const pub = await svc.explicitPublish(made.record.id, actor);
  expect(pub.published).toBe(true);
  return { ...made, record: (await svc.getRecord(made.record.id))! };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function holdCounter() {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const tx = db.$transaction(
    async (txc) => {
      await lockSyncCounter(txc);
      await gate;
    },
    { timeout: 60_000, maxWait: 60_000 },
  );
  await sleep(400);
  return { release, done: tx };
}

describe.skipIf(!hasDb)("Review round 2 — Major: concurrent slug minting never surfaces a raw P2002", () => {
  it("two concurrent intent-ONs on slug-less twin records both land — slugs are base and base-2", async () => {
    const admin = await makeUser("costs");
    const pair = makeTwinPair();
    const a = await twinRecord(admin, pair);
    const b = await twinRecord(admin, pair);
    expect(a.record.productSlug).toBeNull();
    expect(b.record.productSlug).toBeNull();
    const [ra, rb] = await Promise.all([
      svc.setIntentOn(a.record.id, admin, { surface: "list" }),
      svc.setIntentOn(b.record.id, admin, { surface: "list" }),
    ]);
    const slugs = [ra.record.productSlug, rb.record.productSlug].sort();
    expect(slugs).toEqual([pair.baseSlug, `${pair.baseSlug}-2`]);
  });

  it("two concurrent completion saves on slug-less twin records both land — slugs distinct, both publish", async () => {
    const admin = await makeUser("costs");
    const pair = makeTwinPair();
    const a = await twinRecord(admin, pair, true);
    const b = await twinRecord(admin, pair, true);
    // Warm the settings snapshot first: on a completely empty test DB the
    // two concurrent saves would otherwise race getSettingsSnapshot's
    // create-version-1-if-empty, and one save would die with a raw P2002
    // on SettingsVersion_version_key — a settings bootstrap race unrelated
    // to slug minting (any DB that already holds version 1 never hits it,
    // which is why this only ever fired on the first scoped run after a
    // full DB reset). One sequential call here leaves the concurrent saves
    // racing on slug minting only — the thing this test pins.
    await getSettingsSnapshot();
    const [ra, rb] = await Promise.all([
      svc.saveWebsiteRecord(a.record.id, { publicShortDescription: "First twin polish." }, admin),
      svc.saveWebsiteRecord(b.record.id, { publicShortDescription: "Second twin polish." }, admin),
    ]);
    expect(ra.published).toBe(true);
    expect(rb.published).toBe(true);
    const fa = await svc.getRecord(a.record.id);
    const fb = await svc.getRecord(b.record.id);
    expect([fa!.productSlug, fb!.productSlug].sort()).toEqual([pair.baseSlug, `${pair.baseSlug}-2`]);
    expect(fa!.publishedAt).not.toBeNull();
    expect(fb!.publishedAt).not.toBeNull();
  });

  it("two concurrent hand-set saves with the SAME slug — one lands, the loser gets the plain-words slug-taken refusal, never a raw P2002", async () => {
    const admin = await makeUser("costs");
    const pair = makeTwinPair();
    const a = await twinRecord(admin, pair);
    const b = await twinRecord(admin, pair);
    const slug = `hand-picked-${tag()}`;
    const results = await Promise.allSettled([
      svc.updateRecord(a.record.id, { productSlug: slug }, admin),
      svc.updateRecord(b.record.id, { productSlug: slug }, admin),
    ]);
    const landed = results.filter((r) => r.status === "fulfilled");
    const refused = results.filter((r) => r.status === "rejected");
    expect(landed).toHaveLength(1);
    expect(refused).toHaveLength(1);
    const err = (refused[0] as PromiseRejectedResult).reason as Error & { code?: string };
    expect(err).toBeInstanceOf(CatalogueRuleError);
    expect(err.message).toMatch(/already used or retired/);
    expect(err.code).not.toBe("P2002");
    expect(String(err.message)).not.toMatch(/P2002/);
  });
});

describe.skipIf(!hasDb)("Review round 2 — minor a: a publish refused BEFORE its entry write does not bump updatedAt", () => {
  it("explicit Publish refused on the blocking gate leaves the editor's token valid", async () => {
    const admin = await makeUser("costs");
    const t = tag();
    const item = await db.item.create({
      data: { name: `Refused Widget ${t}`, brand: "Acme", model: `R-${t}`, category: "Tools", sku: `SKU-${t}`, unit: "pc", kind: "GOODS", active: true },
    });
    // Slug already set and intent already ON, so applyIntentOn writes
    // nothing; no photo, so publishWithinTx refuses on the blocking gate
    // BEFORE its publishedAt entry write.
    const record = await svc.createRecord({ itemId: item.id, ...FULL, productSlug: `refused-${t}` } as never, admin);
    await svc.setIntentOn(record.id, admin, { surface: "list" });
    const before = await svc.getRecord(record.id);
    const token = before!.updatedAt.toISOString();
    const res = await svc.explicitPublish(record.id, admin);
    expect(res.published).toBe(false);
    const after = await svc.getRecord(record.id);
    expect(after!.publishedAt).toBeNull();
    expect(after!.updatedAt.toISOString()).toBe(token);
    // The other editor's save with the pre-publish token still lands.
    const saved = await svc.updateRecord(record.id, { publicShortDescription: "Editor save after the refused publish.", expectedUpdatedAt: token }, admin);
    expect(saved.publicShortDescription).toBe("Editor save after the refused publish.");
  });
});

describe.skipIf(!hasDb)("Review round 2 — minor c(i): publish ↔ unpublish staged in REVERSE order", () => {
  it("unpublish commits first; the later publish refuses on the final-phase intent re-read — no published + intent-OFF end state", async () => {
    const admin = await makeUser("costs");
    const { record } = await publishedRecord(admin);
    const hold = await holdCounter();
    const unPromise = svc.unpublish(record.id, admin);
    await sleep(500);
    const pubPromise = svc.publish(record.id, admin);
    await sleep(500);
    hold.release();
    await hold.done;
    const [un, pub] = await Promise.all([unPromise, pubPromise]);
    expect(un.changed).toBe(true);
    expect(pub.published).toBe(false);
    if (!pub.published) expect(pub.reason).toMatch(/switched off/);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.publishedAt).toBeNull();
    expect(fresh!.showOnWebsite).toBe(false);
  });
});

describe.skipIf(!hasDb)("Review round 2 — minors c(ii)/(iii): child scrub post-save set", () => {
  it("c(ii): deleting the ONLY scrub-hitting row is allowed — delete and stamp proceed", async () => {
    const admin = await makeUser("costs");
    const { record } = await publishedRecord(admin);
    const token = `Zqx${tag()} Works`;
    const hit = await svc.upsertSpec(record.id, { label: "Assembly", value: `Assembled by ${token}` }, admin);
    await db.supplier.create({ data: { name: token, taxType: "VAT" } });
    const before = await svc.getRecord(record.id);
    await svc.deleteSpec(record.id, hit.id, admin);
    const after = await svc.getRecord(record.id);
    expect(after!.specs.map((s) => s.id)).not.toContain(hit.id);
    expect(after!.syncSeq).not.toBe(before!.syncSeq);
  });

  it("c(iii): an innocent child upsert is refused because the hit sits in an existing sibling row", async () => {
    const admin = await makeUser("costs");
    const { record } = await publishedRecord(admin);
    const token = `Zqx${tag()} Trading`;
    await svc.upsertSpec(record.id, { label: "Assembly", value: `Assembled by ${token}` }, admin);
    await db.supplier.create({ data: { name: token, taxType: "VAT" } });
    const before = await svc.getRecord(record.id);
    await expect(svc.upsertSpec(record.id, { label: "Weight", value: "2 kg" }, admin)).rejects.toThrow(/refused/);
    const after = await svc.getRecord(record.id);
    expect(after!.specs.map((s) => s.label)).not.toContain("Weight");
    expect(after!.syncSeq).toBe(before!.syncSeq);
  });
});

describe.skipIf(!hasDb)("Review round 2 — minor c(iv): divergence subset confirmation is NOT confirmed (exact-set rule)", () => {
  it("unit pin: displayed {brand, category} does not confirm a recomputed {brand}", () => {
    const d = { sku: "SUBSET-1", skuKey: "subset-1", fields: ["brand"] as never };
    expect(isDivergenceConfirmed(d, [{ sku: "SUBSET-1", fields: ["brand", "category"] }])).toBe(false);
    expect(isDivergenceConfirmed(d, [{ sku: "SUBSET-1", fields: ["brand"] }])).toBe(true);
  });

  it("DB pin: a quote whose lines diverge on brand only is withheld when the confirmation carries the larger displayed set {brand, category}", async () => {
    const admin = await makeUser("costs");
    const customer = await makeCustomer();
    const year = await freshYear();
    const sku = `SUBSET-${tag()}`;
    const line = (brand: string) => ({
      id: null,
      description: `Subset Widget ${sku}`,
      kind: "GOODS",
      qty: "1",
      unit: "pc",
      supplierId: null,
      supplierUnitCost: "100",
      unitPrice: "200",
      itemId: null,
      newCatalog: { brand, model: "Q1", category: "Tools", sku, details: "" },
    });
    const lines = [line("Acme"), line("OtherBrand")];
    await expect(
      createQuote(quoteInput(customer.id, year, { items: lines as never }), admin, {
        confirmedSkuDivergences: new Map([[sku.toLowerCase(), ["brand", "category"]]]),
      }),
    ).rejects.toThrow(/differ/);
    expect(await db.item.findMany({ where: { sku } })).toHaveLength(0);
    const saved = await createQuote(quoteInput(customer.id, year, { items: lines as never }), admin, {
      confirmedSkuDivergences: new Map([[sku.toLowerCase(), ["brand"]]]),
    });
    expect(saved.id).toBeTruthy();
  });
});

describe.skipIf(!hasDb)("Review round 2 — minor c(v): a no-op save does not consume the expectedUpdatedAt token", () => {
  it("no-op save with a token, then a real change with the SAME token, both succeed", async () => {
    const admin = await makeUser("costs");
    const { record } = await publishableRecord(admin);
    const token = record.updatedAt.toISOString();
    // The editor submits the full form: the price is re-sent in canonical
    // form, so nothing in the merged record differs — a true no-op.
    const noop = await svc.updateRecord(record.id, { publicShortDescription: record.publicShortDescription, sellingPrice: "1500.00", expectedUpdatedAt: token }, admin);
    expect(noop.updatedAt.toISOString()).toBe(token);
    const saved = await svc.updateRecord(record.id, { publicShortDescription: "A real change after the no-op.", expectedUpdatedAt: token }, admin);
    expect(saved.publicShortDescription).toBe("A real change after the no-op.");
  });
});

afterAll(async () => {
  await db.$disconnect();
});
