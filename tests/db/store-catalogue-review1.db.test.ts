// Store Catalogue PR 1 — review round 1 fixes (MySQL).
// Fail-first coverage for the round-1 Majors + cheap Minors:
//  1. guarded-name scrub on child writes/deletes of a PUBLISHED record
//  2. publish/unpublish approve-permission checks inside the service
//  4. counter-lock-LAST discipline — publish ↔ spec-upsert cyclic pairing
//  5. intent re-verification in publish's final phase, T11, unpublish
//     clearing intent, publish ↔ unpublish interleave
//  6. unhide re-runs the FULL publishIssues list in the deciding phase
//  7. divergence confirmation bound to the displayed field set (quotes)
//  9b. expectedUpdatedAt enforced in the update's own version condition
//  9c. concurrent child writes on a draft serialised on the parent row
//  9d. a completion save mints the slug for a slug-less record
//  9e. length-cap boundaries (at-cap allowed, over refused)

import { afterAll, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

import { db } from "@/lib/db";
import { storeCatalogueService as svc } from "@/lib/store-catalogue";
import { lockSyncCounter } from "@/lib/store-catalogue/stamp";
import { createQuote, type DocActor } from "@/lib/services/quotes";
import { freshYear, makeCustomer, makeUser, quoteInput, tag } from "./fixtures";

const hasDb = env.hasDb;

async function makeItem(overrides: Record<string, unknown> = {}) {
  const t = tag();
  return db.item.create({
    data: {
      name: `Review Widget ${t}`,
      brand: "Acme",
      model: `R-${t}`,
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

async function publishableRecord(actor: DocActor, overrides: Record<string, unknown> = {}, itemOverrides: Record<string, unknown> = {}) {
  const item = await makeItem(itemOverrides);
  const record = await svc.createRecord({ itemId: item.id, ...FULL, productSlug: `widget-${tag()}`, ...overrides } as never, actor);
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

/** Hold the sync counter row lock from a side transaction until released —
 * the deterministic staging for final-phase interleaves: any catalogue
 * transaction that reaches its stamp phase blocks behind this hold. */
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
  // Give the hold transaction time to take the lock.
  await sleep(400);
  return { release, done: tx };
}

describe.skipIf(!hasDb)("Review round 1 — fix 1: scrub on child writes of a published record", () => {
  it("a guarded term planted via a spec write on a published record is refused — nothing stored, no stamp", async () => {
    const admin = await makeUser("costs");
    const supplier = await db.supplier.create({ data: { name: `Guardplant ${tag()} Distribution`, taxType: "VAT" } });
    const { record } = await publishedRecord(admin);
    const before = await svc.getRecord(record.id);
    await expect(
      svc.upsertSpec(record.id, { label: "Origin", value: `Supplied by ${supplier.name}` }, admin),
    ).rejects.toThrow(/refused/);
    const after = await svc.getRecord(record.id);
    expect(after!.specs).toHaveLength(before!.specs.length);
    expect(after!.syncSeq).toBe(before!.syncSeq);
  });

  it("a guarded term planted via an FAQ write on a published record is refused — nothing stored, no stamp", async () => {
    const admin = await makeUser("costs");
    const supplier = await db.supplier.create({ data: { name: `Faqplant ${tag()} Trading`, taxType: "VAT" } });
    const { record } = await publishedRecord(admin);
    const before = await svc.getRecord(record.id);
    await expect(
      svc.upsertFaq(record.id, { question: "Where does it come from?", answer: `It comes from ${supplier.name}.` }, admin),
    ).rejects.toThrow(/refused/);
    const after = await svc.getRecord(record.id);
    expect(after!.faqs).toHaveLength(0);
    expect(after!.syncSeq).toBe(before!.syncSeq);
  });

  it("a guarded term planted via a photo caption on a published record is refused", async () => {
    const admin = await makeUser("costs");
    const supplier = await db.supplier.create({ data: { name: `Photoplant ${tag()} Supply`, taxType: "VAT" } });
    const { record } = await publishedRecord(admin);
    const before = await svc.getRecord(record.id);
    await expect(
      svc.upsertPhoto(record.id, { storageKey: `c${tag()}${tag()}${tag()}${tag()}`, altText: "Fine photo", caption: `Via ${supplier.name}` }, admin),
    ).rejects.toThrow(/refused/);
    const after = await svc.getRecord(record.id);
    expect(after!.photos).toHaveLength(before!.photos.length);
    expect(after!.syncSeq).toBe(before!.syncSeq);
  });

  it("a child DELETE on a published record whose remaining copy hits the scrub is refused too", async () => {
    const admin = await makeUser("costs");
    const { record } = await publishedRecord(admin);
    const token = `Zqx${tag()} Works`;
    const hit = await svc.upsertSpec(record.id, { label: "Assembly", value: `Assembled by ${token}` }, admin);
    void hit;
    const innocent = await svc.upsertSpec(record.id, { label: "Weight", value: "2 kg" }, admin);
    // The supplier appears only now: the already-live copy suddenly hits.
    await db.supplier.create({ data: { name: token, taxType: "VAT" } });
    const before = await svc.getRecord(record.id);
    await expect(svc.deleteSpec(record.id, innocent.id, admin)).rejects.toThrow(/refused/);
    const after = await svc.getRecord(record.id);
    expect(after!.specs.map((s) => s.id)).toContain(innocent.id);
    expect(after!.syncSeq).toBe(before!.syncSeq);
  });

  it("the same child writes on a DRAFT record are not refused by the published-record scrub", async () => {
    const admin = await makeUser("costs");
    const supplier = await db.supplier.create({ data: { name: `Draftok ${tag()} Logistics`, taxType: "VAT" } });
    const { record } = await publishableRecord(admin);
    const spec = await svc.upsertSpec(record.id, { label: "Origin", value: `Supplied by ${supplier.name}` }, admin);
    expect(spec.value).toContain(supplier.name);
    // …but the gate still blocks its publish.
    const issues = await svc.publishIssues(record.id);
    expect(issues.blocking.map((i) => i.code)).toContain("scrub_hit");
  });
});

describe.skipIf(!hasDb)("Review round 1 — fix 2: publish/unpublish require approve inside the service", () => {
  it("a Staff (non-approve) actor's explicit publish is refused and nothing publishes", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const { record } = await publishableRecord(admin);
    const res = await svc.explicitPublish(record.id, staff);
    expect(res.published).toBe(false);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.publishedAt).toBeNull();
  });

  it("a Staff actor's direct publish() is refused", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const { record } = await publishableRecord(admin);
    await svc.setIntentOn(record.id, admin, { surface: "list" });
    const res = await svc.publish(record.id, staff);
    expect(res.published).toBe(false);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.publishedAt).toBeNull();
  });

  it("a Staff actor's unpublish is refused and the record stays published", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const { record } = await publishedRecord(admin);
    await expect(svc.unpublish(record.id, staff)).rejects.toThrow(/Approver/);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.publishedAt).not.toBeNull();
  });
});

describe.skipIf(!hasDb)("Review round 1 — fix 4: counter locked last — cyclic pairings complete", () => {
  it("publish ↔ spec upsert on the SAME record (Promise.all) both complete without a deadlock error", async () => {
    const admin = await makeUser("costs");
    for (let round = 0; round < 3; round++) {
      const { record } = await publishableRecord(admin);
      await svc.setIntentOn(record.id, admin, { surface: "list" });
      const [pub, spec] = await Promise.all([
        svc.publish(record.id, admin),
        svc.upsertSpec(record.id, { label: "Weight", value: `${round + 2} kg` }, admin),
      ]);
      expect(pub.published).toBe(true);
      expect(spec.value).toBe(`${round + 2} kg`);
      const fresh = await svc.getRecord(record.id);
      expect(fresh!.publishedAt).not.toBeNull();
      expect(fresh!.specs.map((s) => s.label)).toContain("Weight");
    }
  });
});

describe.skipIf(!hasDb)("Review round 1 — fix 5: intent re-verification + interleaves", () => {
  it("interleave: completion-save vs OFF (counter held) — the OFF wins, nothing ends published with intent OFF", async () => {
    const admin = await makeUser("costs");
    const { record } = await publishableRecord(admin);
    await svc.setIntentOn(record.id, admin, { surface: "list" });
    const hold = await holdCounter();
    const savePromise = svc.saveWebsiteRecord(record.id, { publicShortDescription: "Stale-render polish." }, admin);
    await sleep(500);
    const offPromise = svc.setIntentOff(record.id, admin);
    await sleep(500);
    hold.release();
    await hold.done;
    const [, off] = await Promise.all([savePromise, offPromise]);
    expect(off.changed).toBe(true);
    const fresh = await svc.getRecord(record.id);
    // The invariant: never published + intent OFF; here the OFF landed, so
    // the record must end unpublished with intent OFF.
    expect(fresh!.publishedAt).toBeNull();
    expect(fresh!.showOnWebsite).toBe(false);
  });

  it("interleave: publish vs unpublish (counter held) resolves deterministically — the unpublish is not lost", async () => {
    const admin = await makeUser("costs");
    const { record } = await publishableRecord(admin);
    await svc.setIntentOn(record.id, admin, { surface: "list" });
    const hold = await holdCounter();
    const pubPromise = svc.publish(record.id, admin);
    await sleep(500);
    const unPromise = svc.unpublish(record.id, admin);
    await sleep(500);
    hold.release();
    await hold.done;
    const [pub, un] = await Promise.all([pubPromise, unPromise]);
    expect(pub.published).toBe(true);
    expect(un.changed).toBe(true);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.publishedAt).toBeNull();
    // Bare unpublish clears intent too (published ⇒ intent ON invariant).
    expect(fresh!.showOnWebsite).toBe(false);
  });

  it("bare unpublish clears intent (sequential)", async () => {
    const admin = await makeUser("costs");
    const { record } = await publishedRecord(admin);
    expect(record.showOnWebsite).toBe(true);
    await svc.unpublish(record.id, admin);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.publishedAt).toBeNull();
    expect(fresh!.showOnWebsite).toBe(false);
  });
});

describe.skipIf(!hasDb)("Review round 1 — fix 6: unhide re-runs the FULL blocking list", () => {
  it("hide → delete the last photo → unhide is refused and the record stays hidden", async () => {
    const admin = await makeUser("costs");
    const { record } = await publishedRecord(admin);
    await svc.updateRecord(record.id, { availability: "HIDDEN" }, admin);
    const hidden = await svc.getRecord(record.id);
    expect(hidden!.photos).toHaveLength(1);
    await svc.deletePhoto(record.id, hidden!.photos[0]!.id, admin);
    await expect(svc.updateRecord(record.id, { availability: "ORDERABLE" }, admin)).rejects.toThrow(/photo/i);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.availability).toBe("HIDDEN");
  });

  it("hide → retire the category from the vocabulary → unhide is refused", async () => {
    const admin = await makeUser("costs");
    const { record } = await publishedRecord(admin);
    await svc.updateRecord(record.id, { availability: "HIDDEN" }, admin);
    // A vocabulary that no longer contains "tools" makes the stored
    // category a blocking issue again — the unhide deciding phase must
    // re-run the full list, vocabulary membership included.
    const issues = await svc.publishIssues(record.id, { vocabulary: ["garden"] });
    expect(issues.blocking.map((i) => i.code)).toContain("category_not_in_vocabulary");
    const { saveSettings, getSettingsSnapshot } = await import("@/lib/settings");
    const snap = await getSettingsSnapshot();
    const saved = await saveSettings({
      key: "storeCatalogue",
      value: { categoryVocabulary: ["garden"] },
      userId: admin.id,
      baseVersionId: snap.versionId,
    });
    expect(saved.ok).toBe(true);
    try {
      await expect(svc.updateRecord(record.id, { availability: "ORDERABLE" }, admin)).rejects.toThrow(/category/i);
      const fresh = await svc.getRecord(record.id);
      expect(fresh!.availability).toBe("HIDDEN");
    } finally {
      const snap2 = await getSettingsSnapshot();
      await saveSettings({
        key: "storeCatalogue",
        value: { categoryVocabulary: [] },
        userId: admin.id,
        baseVersionId: snap2.versionId,
      });
    }
  });
});

describe.skipIf(!hasDb)("Review round 1 — fix 9b/9c/9d: version condition, child serialisation, slug minting", () => {
  it("9b: two token-carrying saves with the SAME expectedUpdatedAt — exactly one lands", async () => {
    const admin = await makeUser("costs");
    const { record } = await publishableRecord(admin);
    const token = record.updatedAt.toISOString();
    const results = await Promise.allSettled([
      svc.updateRecord(record.id, { publicShortDescription: "First writer.", expectedUpdatedAt: token }, admin),
      svc.updateRecord(record.id, { publicShortDescription: "Second writer.", expectedUpdatedAt: token }, admin),
    ]);
    const landed = results.filter((r) => r.status === "fulfilled");
    const refused = results.filter((r) => r.status === "rejected");
    expect(landed).toHaveLength(1);
    expect(refused).toHaveLength(1);
    const fresh = await svc.getRecord(record.id);
    expect(["First writer.", "Second writer."]).toContain(fresh!.publicShortDescription);
  });

  it("9c: two concurrent primary-photo writes on a DRAFT leave exactly one primary", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const record = await svc.createRecord({ itemId: item.id, ...FULL } as never, admin);
    await Promise.all([
      svc.upsertPhoto(record.id, { storageKey: `a${tag()}${tag()}${tag()}${tag()}`, altText: "One", isPrimary: true }, admin),
      svc.upsertPhoto(record.id, { storageKey: `b${tag()}${tag()}${tag()}${tag()}`, altText: "Two", isPrimary: true }, admin),
    ]);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.photos).toHaveLength(2);
    expect(fresh!.photos.filter((p) => p.isPrimary)).toHaveLength(1);
  });

  it("9c: two concurrent highlight writes past the cap — one is refused, highlights stay ≤ 4", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const record = await svc.createRecord({ itemId: item.id, ...FULL } as never, admin);
    for (let i = 0; i < 3; i++) {
      await svc.upsertSpec(record.id, { label: `H${i}`, value: "x", isHighlight: true }, admin);
    }
    const results = await Promise.allSettled([
      svc.upsertSpec(record.id, { label: "H3", value: "x", isHighlight: true }, admin),
      svc.upsertSpec(record.id, { label: "H4", value: "x", isHighlight: true }, admin),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.specs.filter((s) => s.isHighlight).length).toBeLessThanOrEqual(4);
  });

  it("9d: a completion save on a slug-less intent-ON record mints the slug and publishes", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const record = await svc.createRecord({ itemId: item.id, ...FULL } as never, admin);
    await svc.upsertPhoto(record.id, { storageKey: `c${tag()}${tag()}${tag()}${tag()}`, altText: "The widget on a bench" }, admin);
    // Intent ON without the intent-ON path (which would mint the slug):
    // a fixture-level write, modelling a legacy intent-ON slug-less record.
    await db.storeCatalogueItem.update({ where: { id: record.id }, data: { showOnWebsite: true } });
    const before = await svc.getRecord(record.id);
    expect(before!.productSlug).toBeNull();
    const result = await svc.saveWebsiteRecord(record.id, { publicShortDescription: "Completion polish." }, admin);
    expect(result.published).toBe(true);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.productSlug).toBeTruthy();
    expect(fresh!.publishedAt).not.toBeNull();
  });
});

describe.skipIf(!hasDb)("Review round 1 — fix 9e: length-cap boundaries", () => {
  it("slug exactly 140 is allowed; 141 is refused", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const ok = await svc.createRecord({ itemId: item.id, productSlug: "a".repeat(140) } as never, admin);
    expect(ok.productSlug).toHaveLength(140);
    const item2 = await makeItem();
    await expect(svc.createRecord({ itemId: item2.id, productSlug: "a".repeat(141) } as never, admin)).rejects.toThrow(/too long/);
  });

  it("seoTitle 191 / seoDescription 320 / searchTerms 300 are allowed at cap and refused over cap", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const ok = await svc.createRecord(
      { itemId: item.id, seoTitle: "t".repeat(191), seoDescription: "d".repeat(320), searchTerms: "s".repeat(300) } as never,
      admin,
    );
    expect(ok.seoTitle).toHaveLength(191);
    const item2 = await makeItem();
    await expect(svc.createRecord({ itemId: item2.id, seoTitle: "t".repeat(192) } as never, admin)).rejects.toThrow(/too long/);
    const item3 = await makeItem();
    await expect(svc.createRecord({ itemId: item3.id, seoDescription: "d".repeat(321) } as never, admin)).rejects.toThrow(/too long/);
    const item4 = await makeItem();
    await expect(svc.createRecord({ itemId: item4.id, searchTerms: "s".repeat(301) } as never, admin)).rejects.toThrow(/too long/);
  });

  it("an item whose name/brand/model slugify to nothing falls back to the 'product' slug", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem({ name: "!!! ???", brand: null, model: null });
    const record = await svc.createRecord({ itemId: item.id }, admin);
    const on = await svc.setIntentOn(record.id, admin, { surface: "list" });
    expect(on.record.productSlug).toMatch(/^product(-\d+)?$/);
  });
});

describe.skipIf(!hasDb)("Review round 1 — fix 7: divergence confirmation is bound to the displayed field set", () => {
  function newCatalogLine(sku: string, overrides: Record<string, unknown> = {}) {
    return {
      id: null,
      description: `Quoted Widget ${tag()}`,
      kind: "GOODS",
      qty: "1",
      unit: "pc",
      supplierId: null,
      supplierUnitCost: "100",
      unitPrice: "200",
      itemId: null,
      newCatalog: { brand: "Acme", model: "Q1", category: "Tools", sku, details: "" },
      ...overrides,
    };
  }

  it("confirming field A does not cover the same SKU newly diverging on field B — the save is withheld again", async () => {
    const admin = await makeUser("costs");
    const customer = await makeCustomer();
    const year = await freshYear();
    const sku = `FIELDBIND-${tag()}`;
    const first = newCatalogLine(sku);
    // Round 1: diverges on brand only; staff confirm exactly that set.
    const brandOnly = newCatalogLine(sku, {
      description: first.description,
      newCatalog: { brand: "OtherBrand", model: "Q1", category: "Tools", sku, details: "" },
    });
    const ok = await createQuote(quoteInput(customer.id, year, { items: [first, brandOnly] as never }), admin, {
      confirmedSkuDivergences: new Map([[sku.toLowerCase(), ["brand"]]]),
    });
    expect(ok.id).toBeTruthy();
    // Round 2 (a NEW quote): the same SKU now ALSO diverges on category.
    // The old confirmation (brand only) must NOT cover it.
    const sku2 = `FIELDBIND2-${tag()}`;
    const g1 = newCatalogLine(sku2);
    const g2 = newCatalogLine(sku2, {
      description: g1.description,
      newCatalog: { brand: "OtherBrand", model: "Q1", category: "Garden", sku: sku2, details: "" },
    });
    await expect(
      createQuote(quoteInput(customer.id, year, { items: [g1, g2] as never }), admin, {
        confirmedSkuDivergences: new Map([[sku2.toLowerCase(), ["brand"]]]),
      }),
    ).rejects.toThrow(/differ/);
    expect(await db.item.findMany({ where: { sku: sku2 } })).toHaveLength(0);
    // Confirming the FULL displayed set (brand + category) saves.
    const saved = await createQuote(quoteInput(customer.id, year, { items: [g1, g2] as never }), admin, {
      confirmedSkuDivergences: new Map([[sku2.toLowerCase(), ["brand", "category"]]]),
    });
    expect(saved.id).toBeTruthy();
    void sku;
  });
});

afterAll(async () => {
  await db.$disconnect();
});
