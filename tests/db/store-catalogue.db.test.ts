// Store Catalogue PR 1 — schema + domain core (MySQL).
// Covers catalogue plan §6 PR 1 and detail plan §9 E1 at the service level:
// the write-rule matrix, publishIssues per shelf, audit completeness,
// stamping + lock discipline, the epoch, the switch state machine
// T1–T12 semantics, the guarded-name scrub, slugs, the highlight cap,
// disposition, and the seeded migration proof.

import { afterAll, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

import { db } from "@/lib/db";
import { getSettingsSnapshot, saveSettings } from "@/lib/settings";
import { storeCatalogueService as svc, CatalogueRuleError } from "@/lib/store-catalogue";
import { stampCatalogueChange } from "@/lib/store-catalogue/stamp";
import { saveItem, setItemActive, setItemActiveWithReport } from "@/lib/services/items";
import type { DocActor } from "@/lib/services/quotes";
import { makeUser, tag } from "./fixtures";

const hasDb = env.hasDb;

async function makeItem(overrides: Record<string, unknown> = {}) {
  const t = tag();
  return db.item.create({
    data: {
      name: `Catalogue Widget ${t}`,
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

async function publishableRecord(actor: DocActor, overrides: Record<string, unknown> = {}, itemOverrides: Record<string, unknown> = {}) {
  const item = await makeItem(itemOverrides);
  const record = await svc.createRecord({ itemId: item.id, ...FULL, productSlug: `widget-${tag()}`, ...overrides } as never, actor);
  await svc.upsertPhoto(record.id, { storageKey: `c${tag()}${tag()}${tag()}${tag()}`, altText: "The widget on a bench", mime: "image/jpeg" }, actor);
  return { item, record: (await svc.getRecord(record.id))! };
}

async function auditsFor(entityId: string) {
  return db.auditLog.findMany({ where: { entityType: "StoreCatalogueItem", entityId }, orderBy: { at: "asc" } });
}

async function counterValue(): Promise<bigint> {
  const row = await db.storeCatalogueSyncCounter.findUnique({ where: { id: "singleton" } });
  return row!.value;
}

describe.skipIf(!hasDb)("Store catalogue PR 1 — migration seeded proof", () => {
  it("the six new tables exist and the counter row was seeded by the migration (value starts at 0, epoch minted)", async () => {
    const tables = await db.$queryRaw<{ TABLE_NAME: string }[]>`
      SELECT TABLE_NAME FROM information_schema.tables WHERE table_schema = DATABASE()
        AND TABLE_NAME IN ('StoreCatalogueItem','StoreCatalogueSpec','StoreCataloguePhoto','StoreCatalogueFaq','StoreCatalogueSlugHistory','StoreCatalogueSyncCounter')`;
    expect(tables.length).toBe(6);
    const counter = await db.storeCatalogueSyncCounter.findUnique({ where: { id: "singleton" } });
    expect(counter).not.toBeNull();
    // The epoch minted by the PR 1 migration itself.
    expect(counter!.epoch).toBe("f6bfbe34ded14c0da7c3900511e506a3");
    expect(counter!.value).toBeGreaterThanOrEqual(0n);
  });

  it("stamping never changes the epoch; a simulated re-mint does", async () => {
    const admin = await makeUser("costs");
    const { record } = await publishableRecord(admin);
    const before = await db.storeCatalogueSyncCounter.findUnique({ where: { id: "singleton" } });
    await svc.updateRecord(record.id, { publicShortDescription: "A revised short description." }, admin);
    const after = await db.storeCatalogueSyncCounter.findUnique({ where: { id: "singleton" } });
    expect(after!.epoch).toBe(before!.epoch);
    expect(after!.value).toBeGreaterThan(before!.value);
    // Simulated restore re-mint: the epoch rotates, stamping continues.
    const reminted = `remint-${tag()}`;
    await db.storeCatalogueSyncCounter.update({ where: { id: "singleton" }, data: { epoch: reminted } });
    const reread = await db.storeCatalogueSyncCounter.findUnique({ where: { id: "singleton" } });
    expect(reread!.epoch).toBe(reminted);
    expect(reread!.epoch).not.toBe(before!.epoch);
    await db.storeCatalogueSyncCounter.update({ where: { id: "singleton" }, data: { epoch: before!.epoch } });
  });
});

describe.skipIf(!hasDb)("Store catalogue PR 1 — write-rule matrix", () => {
  it("every price × state × source row lands as the matrix states", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const item = await makeItem();
    // present + FIRM + source -> accept as FIRM (approve actor)
    const firm = await svc.createRecord({ itemId: item.id, sellingPrice: "100.00", priceState: "FIRM", specSource: "supplier list A" }, admin);
    expect(firm.priceState).toBe("FIRM");
    expect(firm.sellingPrice?.toFixed(2)).toBe("100.00");
    // present + FIRM + no source -> refuse
    const item2 = await makeItem();
    await expect(svc.createRecord({ itemId: item2.id, sellingPrice: "100.00", priceState: "FIRM" }, admin)).rejects.toThrow(/committed source/);
    // absent + FIRM -> refuse
    const item3 = await makeItem();
    await expect(svc.createRecord({ itemId: item3.id, priceState: "FIRM", specSource: "supplier list A" }, admin)).rejects.toThrow(/needs a selling price/);
    // present + INDICATIVE -> accept
    const item4 = await makeItem();
    const ind = await svc.createRecord({ itemId: item4.id, sellingPrice: "100.00", priceState: "INDICATIVE" }, staff);
    expect(ind.priceState).toBe("INDICATIVE");
    // absent + INDICATIVE -> refuse
    const item5 = await makeItem();
    await expect(svc.createRecord({ itemId: item5.id, priceState: "INDICATIVE" }, staff)).rejects.toThrow(/indicative price needs a selling price/i);
    // price with NO explicit state -> INDICATIVE, never FIRM
    const item6 = await makeItem();
    const def = await svc.createRecord({ itemId: item6.id, sellingPrice: "100.00" }, staff);
    expect(def.priceState).toBe("INDICATIVE");
    // absent + ON_QUOTATION -> accept, price null
    const item7 = await makeItem();
    const oq = await svc.createRecord({ itemId: item7.id, priceState: "ON_QUOTATION" }, staff);
    expect(oq.sellingPrice).toBeNull();
  });

  it("on-quotation clears the price in the same audited write", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const record = await svc.createRecord({ itemId: item.id, sellingPrice: "250.00", priceState: "INDICATIVE" }, admin);
    const cleared = await svc.updateRecord(record.id, { priceState: "ON_QUOTATION" }, admin);
    expect(cleared.sellingPrice).toBeNull();
    expect(cleared.priceState).toBe("ON_QUOTATION");
    const rows = await auditsFor(record.id);
    const last = rows[rows.length - 1]!;
    const before = last.before as Record<string, unknown>;
    const after = last.after as Record<string, unknown>;
    expect(before.sellingPrice).toBe("250.00");
    expect(after.priceState).toBe("ON_QUOTATION");
    // The clearing is visible in the audit row: price present before, gone after.
    expect("sellingPrice" in after ? after.sellingPrice : null).toBeNull();
  });

  it("keep-firm: a non-approve actor is refused whether setting or keeping firm", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const item = await makeItem();
    await expect(
      svc.createRecord({ itemId: item.id, sellingPrice: "100.00", priceState: "FIRM", specSource: "supplier list A" }, staff),
    ).rejects.toThrow(/Only an Approver/);
    const firm = await svc.createRecord({ itemId: item.id, sellingPrice: "100.00", priceState: "FIRM", specSource: "supplier list A" }, admin);
    // A description-only edit that leaves the record FIRM is also refused.
    await expect(svc.updateRecord(firm.id, { publicShortDescription: "New words." }, staff)).rejects.toThrow(/Only an Approver/);
    const ok = await svc.updateRecord(firm.id, { publicShortDescription: "New words." }, admin);
    expect(ok.publicShortDescription).toBe("New words.");
  });

  it("outlier price is refused without priceConfirmed and accepted with it; negatives and 3dp are refused", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    await expect(svc.createRecord({ itemId: item.id, sellingPrice: "1000000.01", priceState: "INDICATIVE" }, admin)).rejects.toThrow(/over ₱1,000,000/);
    const big = await svc.createRecord({ itemId: item.id, sellingPrice: "1000000.01", priceState: "INDICATIVE", priceConfirmed: true }, admin);
    expect(big.sellingPrice?.toFixed(2)).toBe("1000000.01");
    const item2 = await makeItem();
    await expect(svc.createRecord({ itemId: item2.id, sellingPrice: "-5.00", priceState: "INDICATIVE" }, admin)).rejects.toThrow(/negative/);
    await expect(svc.createRecord({ itemId: item2.id, sellingPrice: "10.999", priceState: "INDICATIVE" }, admin)).rejects.toThrow(/2 decimal places/);
  });

  it("shelf is immutable once ever published; a never-published draft may change shelf", async () => {
    const admin = await makeUser("costs");
    const { record } = await publishableRecord(admin);
    const published = await svc.explicitPublish(record.id, admin);
    expect(published.published).toBe(true);
    await expect(svc.updateRecord(record.id, { shelf: "SUBSCRIPTIONS", itemId: null } as never, admin)).rejects.toThrow(/shelf can't change/);
    const draftItem = await makeItem();
    const draft = await svc.createRecord({ itemId: draftItem.id }, admin);
    const moved = await svc.updateRecord(draft.id, { shelf: "SUBSCRIPTIONS", itemId: null, planName: "Plan X" } as never, admin);
    expect(moved.shelf).toBe("SUBSCRIPTIONS");
  });

  it("stale-edit token refusal", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const record = await svc.createRecord({ itemId: item.id }, admin);
    await expect(
      svc.updateRecord(record.id, { publicShortDescription: "x", expectedUpdatedAt: new Date(0).toISOString() }, admin),
    ).rejects.toThrow(/changed by someone else/);
  });
});

describe.skipIf(!hasDb)("Store catalogue PR 1 — publishIssues per shelf", () => {
  it("a complete Shelf-1 record has no blocking issues; warnings never block", async () => {
    const admin = await makeUser("costs");
    const { record } = await publishableRecord(admin);
    const issues = await svc.publishIssues(record.id);
    expect(issues.blocking).toEqual([]);
    // No specs / faqs yet -> warnings only, and the record still publishes.
    expect(issues.warnings.map((w) => w.code)).toContain("no_faq");
    const pub = await svc.explicitPublish(record.id, admin);
    expect(pub.published).toBe(true);
  });

  it("Shelf-1 additions block: SEO pair, slug, primary photo alt text, photo presence", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const bare = await svc.createRecord({ itemId: item.id }, admin);
    const issues = await svc.publishIssues(bare.id);
    const codes = issues.blocking.map((i) => i.code);
    expect(codes).toContain("photo_missing");
    expect(codes).toContain("seo_title_missing");
    expect(codes).toContain("seo_description_missing");
    expect(codes).toContain("slug_missing");
    expect(codes).toContain("short_description_missing");
    expect(codes).toContain("category_missing");
    // Photo without alt text on the primary blocks with the alt-text code.
    const { record } = await publishableRecord(admin);
    const photo = (await svc.getRecord(record.id))!.photos[0]!;
    await svc.upsertPhoto(record.id, { id: photo.id, altText: null }, admin);
    const issues2 = await svc.publishIssues(record.id);
    expect(issues2.blocking.map((i) => i.code)).toContain("primary_photo_alt_missing");
  });

  it("a SERVICES-linked record is refused by the kind issue even with everything else satisfied", async () => {
    const admin = await makeUser("costs");
    // A SERVICES-linked record arises by a kind flip after creation —
    // createRecord itself refuses a SERVICES Item (PR 2 review round 1).
    const { item, record } = await publishableRecord(admin);
    await db.item.update({ where: { id: item.id }, data: { kind: "SERVICES" } });
    const issues = await svc.publishIssues(record.id);
    expect(issues.blocking.map((i) => i.code)).toContain("item_kind");
    const pub = await svc.explicitPublish(record.id, admin);
    expect(pub.published).toBe(false);
  });

  it("Shelf-2 keeps its settled gate and is exempt from Shelf-1 additions; consumption is a warning", async () => {
    const admin = await makeUser("costs");
    const plan = await svc.createRecord(
      { shelf: "SUBSCRIPTIONS", itemId: null, planName: "Office Plan", publisher: "Publisher Co", billingShape: "CONSUMPTION", priceState: "INDICATIVE", sellingPrice: "999.00" } as never,
      admin,
    );
    const issues = await svc.publishIssues(plan.id);
    expect(issues.blocking).toEqual([]);
    expect(issues.warnings.map((w) => w.code)).toContain("consumption");
    const pub = await svc.publish(plan.id, admin);
    expect(pub.published).toBe(true);
    const bare = await svc.createRecord({ shelf: "SUBSCRIPTIONS", itemId: null } as never, admin);
    const bareIssues = await svc.publishIssues(bare.id);
    expect(bareIssues.blocking.map((i) => i.code)).toEqual(
      expect.arrayContaining(["plan_name_missing", "publisher_missing", "billing_shape_missing"]),
    );
    expect(bareIssues.blocking.map((i) => i.code)).not.toContain("seo_title_missing");
  });

  it("slug vocabulary: fixture list blocks non-members; no vocabulary checks presence + format only; the persisted settings value drives verdicts", async () => {
    const admin = await makeUser("costs");
    const { record } = await publishableRecord(admin, { storeCategorySlug: "tools" });
    const withVocab = await svc.publishIssues(record.id, { vocabulary: ["garden"] });
    expect(withVocab.blocking.map((i) => i.code)).toContain("category_not_in_vocabulary");
    const noVocab = await svc.publishIssues(record.id, { vocabulary: null });
    expect(noVocab.blocking.map((i) => i.code)).not.toContain("category_not_in_vocabulary");
    // Production read path: the stored settings value changes verdicts.
    const snap = await getSettingsSnapshot();
    const saved = await saveSettings({
      key: "storeCatalogue",
      value: { categoryVocabulary: ["garden"] },
      userId: admin.id,
      baseVersionId: snap.versionId,
    });
    expect(saved.ok).toBe(true);
    try {
      const fromSettings = await svc.publishIssues(record.id);
      expect(fromSettings.blocking.map((i) => i.code)).toContain("category_not_in_vocabulary");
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

describe.skipIf(!hasDb)("Store catalogue PR 1 — audit completeness + child rows", () => {
  it("every mutation writes exactly one audit row with changed fields only", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const record = await svc.createRecord({ itemId: item.id, publicShortDescription: "First." }, admin);
    let rows = await auditsFor(record.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.action).toBe("create");
    await svc.updateRecord(record.id, { publicShortDescription: "Second." }, admin);
    rows = await auditsFor(record.id);
    expect(rows).toHaveLength(2);
    const after = rows[1]!.after as Record<string, unknown>;
    const before = rows[1]!.before as Record<string, unknown>;
    expect(after.publicShortDescription).toBe("Second.");
    expect(before.publicShortDescription).toBe("First.");
    expect(Object.keys(after)).toEqual(["publicShortDescription", "syncSeq", "updatedAt"].filter((k) => k in after));
    expect(after.seoTitle).toBeUndefined();
  });

  it("spec and photo changes write one audit row in the child representation; photo entries carry no storage key", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const record = await svc.createRecord({ itemId: item.id }, admin);
    const spec = await svc.upsertSpec(record.id, { label: "Weight", value: "2 kg" }, admin);
    let rows = await auditsFor(record.id);
    let last = rows[rows.length - 1]!;
    let after = last.after as { specs: Record<string, { label: string }> };
    expect(after.specs[spec.id]!.label).toBe("Weight");
    const key = `c${tag()}${tag()}${tag()}${tag()}`;
    const photo = await svc.upsertPhoto(record.id, { storageKey: key, altText: "Front view" }, admin);
    rows = await auditsFor(record.id);
    last = rows[rows.length - 1]!;
    after = last.after as never;
    const photoAfter = (last.after as { photos: Record<string, Record<string, unknown>> }).photos[photo.id]!;
    expect(photoAfter.sourceType).toBe("upload");
    expect(JSON.stringify(last.after)).not.toContain(key);
    // Parent touch: updatedAt and syncSeq moved with the child write.
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.syncSeq).toBeGreaterThan(record.syncSeq);
    expect(fresh!.updatedAt.getTime()).toBeGreaterThanOrEqual(record.updatedAt.getTime());
  });

  it("exactly-one-primary: setting a primary clears others; first photo becomes primary; deleting the primary promotes the next", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const record = await svc.createRecord({ itemId: item.id }, admin);
    const p1 = await svc.upsertPhoto(record.id, { storageKey: `c${tag()}${tag()}${tag()}${tag()}`, sortOrder: 0 }, admin);
    expect(p1.isPrimary).toBe(true);
    const p2 = await svc.upsertPhoto(record.id, { storageKey: `c${tag()}${tag()}${tag()}${tag()}`, sortOrder: 1 }, admin);
    expect(p2.isPrimary).toBe(false);
    await svc.upsertPhoto(record.id, { id: p2.id, isPrimary: true }, admin);
    let fresh = await svc.getRecord(record.id);
    expect(fresh!.photos.filter((p) => p.isPrimary).map((p) => p.id)).toEqual([p2.id]);
    await svc.deletePhoto(record.id, p2.id, admin);
    fresh = await svc.getRecord(record.id);
    expect(fresh!.photos).toHaveLength(1);
    expect(fresh!.photos[0]!.id).toBe(p1.id);
    expect(fresh!.photos[0]!.isPrimary).toBe(true);
  });

  it("photo writes are uploads only in v1: an externalUrl write is refused in plain words", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const record = await svc.createRecord({ itemId: item.id }, admin);
    await expect(
      svc.upsertPhoto(record.id, { externalUrl: "https://example.com/p.jpg" }, admin),
    ).rejects.toThrow(/uploads only/);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.photos).toHaveLength(0);
  });

  it("highlight cap: a fifth highlighted spec is refused on any write path", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const record = await svc.createRecord({ itemId: item.id }, admin);
    for (let i = 0; i < 4; i++) {
      await svc.upsertSpec(record.id, { label: `H${i}`, value: "v", isHighlight: true }, admin);
    }
    await expect(svc.upsertSpec(record.id, { label: "H5", value: "v", isHighlight: true }, admin)).rejects.toThrow(/At most 4/);
    const plain = await svc.upsertSpec(record.id, { label: "H5", value: "v", isHighlight: false }, admin);
    expect(plain.isHighlight).toBe(false);
  });

  it("the service exposes no record delete, and StoreCatalogueItem is in no delete allowance", async () => {
    const svcAny = svc as unknown as Record<string, unknown>;
    expect(svcAny.deleteRecord).toBeUndefined();
    expect(svcAny.delete).toBeUndefined();
    expect(svcAny.removeRecord).toBeUndefined();
    await expect(
      db.storeCatalogueItem.delete({ where: { id: "nope" } }),
    ).rejects.toThrow(/Hard deletes are not allowed/);
  });
});

describe.skipIf(!hasDb)("Store catalogue PR 1 — stamping funnel", () => {
  it("catalogue write, child write, publish and unpublish each stamp in their own transaction", async () => {
    const admin = await makeUser("costs");
    const { item, record } = await publishableRecord(admin);
    void item;
    const v0 = await counterValue();
    const r1 = await svc.updateRecord(record.id, { publicShortDescription: "Stamped edit." }, admin);
    expect(r1.syncSeq).toBeGreaterThan(0n);
    await svc.upsertSpec(record.id, { label: "Size", value: "L" }, admin);
    const r2 = await svc.getRecord(record.id);
    expect(r2!.syncSeq).toBeGreaterThan(r1.syncSeq);
    const pub = await svc.explicitPublish(record.id, admin);
    expect(pub.published).toBe(true);
    const r3 = await svc.getRecord(record.id);
    expect(r3!.syncSeq).toBeGreaterThan(r2!.syncSeq);
    const un = await svc.unpublish(record.id, admin);
    expect(un.changed).toBe(true);
    const r4 = await svc.getRecord(record.id);
    expect(r4!.syncSeq).toBeGreaterThan(r3!.syncSeq);
    expect(await counterValue()).toBeGreaterThan(v0);
    // Review round 1 (fix 8): the unplanned StoreCatalogueChangeLog table
    // is gone — the counter + the entry's own syncSeq carry the stamping
    // proof (the unpublish above already advanced both).
    expect(r4!.publishedAt).toBeNull();
  });

  it("a rolled-back change consumes no visible position", async () => {
    const admin = await makeUser("costs");
    const { record } = await publishableRecord(admin);
    const before = await counterValue();
    await expect(
      db.$transaction(async (tx) => {
        await stampCatalogueChange(tx, record.id);
        throw new Error("roll back");
      }),
    ).rejects.toThrow(/roll back/);
    expect(await counterValue()).toBe(before);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.syncSeq).not.toBe(before + 1n);
  });

  it("an Item edit touching no served field does not stamp; a rename does", async () => {
    const admin = await makeUser("costs");
    const { item, record } = await publishableRecord(admin);
    const fresh0 = await svc.getRecord(record.id);
    await saveItem(
      item.id,
      { name: item.name, brand: item.brand, model: item.model, category: item.category, sku: item.sku, unit: item.unit, kind: "GOODS", details: "internal only change", defaultUnitPrice: "10.00" } as never,
      admin.id,
    );
    const fresh1 = await svc.getRecord(record.id);
    expect(fresh1!.syncSeq).toBe(fresh0!.syncSeq);
    await saveItem(
      item.id,
      { name: `${item.name} Renamed`, brand: item.brand, model: item.model, category: item.category, sku: item.sku, unit: item.unit, kind: "GOODS", details: "internal only change", defaultUnitPrice: "10.00" } as never,
      admin.id,
    );
    const fresh2 = await svc.getRecord(record.id);
    expect(fresh2!.syncSeq).toBeGreaterThan(fresh1!.syncSeq);
  });

  it("parallel catalogue edit and Item edit on the same record commit without deadlock, with distinct ordered seqs", async () => {
    const admin = await makeUser("costs");
    const { item, record } = await publishableRecord(admin);
    const counterBefore = await counterValue();
    const [edited] = await Promise.all([
      svc.updateRecord(record.id, { publicShortDescription: "Parallel catalogue edit." }, admin),
      saveItem(
        item.id,
        { name: `${item.name} Parallel`, brand: item.brand, model: item.model, category: item.category, sku: item.sku, unit: item.unit, kind: "GOODS", details: null, defaultUnitPrice: null } as never,
        admin.id,
      ),
    ]);
    expect(edited.publicShortDescription).toBe("Parallel catalogue edit.");
    // Fix 8: with the ChangeLog table removed, distinct ordered positions
    // are proven on the counter itself — the two parallel stamps consumed
    // exactly two distinct positions, and the entry carries the later one.
    expect(await counterValue()).toBe(counterBefore + 2n);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.syncSeq).toBe(counterBefore + 2n);
  });

  it("two parallel publishes on one SKU admit exactly one into the served set", async () => {
    const admin = await makeUser("costs");
    const sku = `RACE-${tag()}`;
    // Fixtures write duplicate-SKU Items DIRECTLY, bypassing the service —
    // they model legacy rows, since assertSkuFree refuses to create them.
    const a = await publishableRecord(admin, {}, { sku });
    const b = await publishableRecord(admin, {}, { sku });
    const results = await Promise.all([svc.explicitPublish(a.record.id, admin), svc.explicitPublish(b.record.id, admin)]);
    expect(results.filter((r) => r.published)).toHaveLength(1);
    const served = await db.storeCatalogueItem.findMany({
      where: { publishedAt: { not: null }, availability: { not: "HIDDEN" }, item: { sku, active: true } },
    });
    expect(served).toHaveLength(1);
  });

  it("a publish racing a reactivation on one SKU admits exactly one", async () => {
    const admin = await makeUser("costs");
    const sku = `RACE2-${tag()}`;
    const a = await publishableRecord(admin, {}, { sku });
    const pubA = await svc.explicitPublish(a.record.id, admin);
    expect(pubA.published).toBe(true);
    // Deactivate A (its record leaves the served set, stays published).
    await setItemActive(a.item.id, false, admin.id);
    const b = await publishableRecord(admin, {}, { sku });
    const [pubB, reactivated] = await Promise.all([
      svc.explicitPublish(b.record.id, admin),
      setItemActiveWithReport(a.item.id, true, admin.id),
    ]);
    const served = await db.storeCatalogueItem.findMany({
      where: { publishedAt: { not: null }, availability: { not: "HIDDEN" }, item: { sku, active: true } },
    });
    expect(served).toHaveLength(1);
    // Exactly one of the two entries won: either B published and A's record
    // was force-unpublished, or A re-entered and B was refused.
    const bWon = pubB.published && !!reactivated.forcedUnpublish;
    const aWon = !pubB.published && !reactivated.forcedUnpublish;
    expect(bWon || aWon).toBe(true);
  });
});

describe.skipIf(!hasDb)("Store catalogue PR 1 — switch state machine (service level)", () => {
  it("T1/T3: switch ON with issues stays IN PREPARATION; a Staff ON on a gate-clean record does not publish", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const bareItem = await makeItem();
    const bare = await svc.createRecord({ itemId: bareItem.id }, staff);
    const t1 = await svc.setIntentOn(bare.id, staff, { surface: "panel" });
    expect(t1.outcome).toBe("in_preparation");
    expect(t1.published).toBe(false);
    expect(t1.record.showOnWebsite).toBe(true);
    const { record } = await publishableRecord(admin);
    const t3 = await svc.setIntentOn(record.id, staff, { surface: "panel" });
    expect(t3.published).toBe(false);
    expect(t3.ready).toBe(true);
    expect(t3.message).toMatch(/Approver's next qualifying save/);
  });

  it("T2: an Approver's switch ON on a gate-clean record publishes in the same action", async () => {
    const admin = await makeUser("costs");
    const { record } = await publishableRecord(admin);
    const t2 = await svc.setIntentOn(record.id, admin, { surface: "panel" });
    expect(t2.published).toBe(true);
    expect(t2.outcome).toBe("live");
  });

  it("T6: the list toggle flips intent only and never publishes, even for an Approver", async () => {
    const admin = await makeUser("costs");
    const { record } = await publishableRecord(admin);
    const t6 = await svc.setIntentOn(record.id, admin, { surface: "list" });
    expect(t6.published).toBe(false);
    expect(t6.record.showOnWebsite).toBe(true);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.publishedAt).toBeNull();
  });

  it("T4/T5: a completion save publishes for an Approver; for Staff it states the listing is ready", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const { record } = await publishableRecord(admin);
    await svc.setIntentOn(record.id, staff, { surface: "list" });
    const t5 = await svc.saveWebsiteRecord(record.id, { publicShortDescription: "Staff polish." }, staff);
    expect(t5.published).toBe(false);
    expect(t5.ready).toBe(true);
    expect(t5.message).toMatch(/Approver's next qualifying save/);
    const t4 = await svc.saveWebsiteRecord(record.id, { publicShortDescription: "Approver polish." }, admin);
    expect(t4.published).toBe(true);
    expect(t4.outcome).toBe("live");
  });

  it("trading saves never publish: an Item rename on an intent-ON gate-clean record leaves it unpublished", async () => {
    const admin = await makeUser("costs");
    const { item, record } = await publishableRecord(admin);
    await svc.setIntentOn(record.id, admin, { surface: "list" });
    await saveItem(
      item.id,
      { name: `${item.name} v2`, brand: item.brand, model: item.model, category: item.category, sku: item.sku, unit: item.unit, kind: "GOODS", details: null, defaultUnitPrice: null } as never,
      admin.id,
    );
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.publishedAt).toBeNull();
  });

  it("T9/T10: deactivation preserves intent + published state; reactivation re-serves without publishing anything new", async () => {
    const admin = await makeUser("costs");
    const { item, record } = await publishableRecord(admin);
    const pub = await svc.explicitPublish(record.id, admin);
    expect(pub.published).toBe(true);
    await setItemActive(item.id, false, admin.id);
    let fresh = await svc.getRecord(record.id);
    expect(fresh!.publishedAt).not.toBeNull();
    expect(fresh!.showOnWebsite).toBe(true);
    await setItemActive(item.id, true, admin.id);
    fresh = await svc.getRecord(record.id);
    expect(fresh!.publishedAt).not.toBeNull();
    // An unpublished intent-ON record is NOT published by reactivation.
    const second = await publishableRecord(admin);
    await svc.setIntentOn(second.record.id, admin, { surface: "list" });
    await setItemActive(second.item.id, false, admin.id);
    await setItemActive(second.item.id, true, admin.id);
    const fresh2 = await svc.getRecord(second.record.id);
    expect(fresh2!.publishedAt).toBeNull();
  });

  it("publish is refused while the Item is inactive — completion and explicit alike", async () => {
    const admin = await makeUser("costs");
    const { item, record } = await publishableRecord(admin);
    await setItemActive(item.id, false, admin.id);
    const explicit = await svc.explicitPublish(record.id, admin);
    expect(explicit.published).toBe(false);
    if (!explicit.published) expect(explicit.reason).toMatch(/deactivated/);
    const completion = await svc.saveWebsiteRecord(record.id, { publicShortDescription: "While deactivated." }, admin);
    expect(completion.published).toBe(false);
  });

  it("T11: a refused explicit Publish commits intent ON and lands IN PREPARATION; after reactivation an Approver panel save publishes via T4", async () => {
    const admin = await makeUser("costs");
    const { item, record } = await publishableRecord(admin);
    await setItemActive(item.id, false, admin.id);
    const refused = await svc.explicitPublish(record.id, admin);
    expect(refused.published).toBe(false);
    expect(refused.intentCommitted).toBe(true);
    let fresh = await svc.getRecord(record.id);
    expect(fresh!.showOnWebsite).toBe(true);
    expect(fresh!.publishedAt).toBeNull();
    await setItemActive(item.id, true, admin.id);
    const t4 = await svc.saveWebsiteRecord(record.id, { publicShortDescription: "Back again." }, admin);
    expect(t4.published).toBe(true);
    fresh = await svc.getRecord(record.id);
    expect(fresh!.publishedAt).not.toBeNull();
  });

  it("T11 gate-refusal and final-phase-refusal: everything but the publish commits, and the result reports the reason (noted item m1)", async () => {
    const admin = await makeUser("costs");
    // Gate refusal: the record is missing its photo.
    const item = await makeItem();
    const bare = await svc.createRecord({ itemId: item.id, ...FULL } as never, admin);
    const gateRefused = await svc.explicitPublish(bare.id, admin);
    expect(gateRefused.published).toBe(false);
    if (!gateRefused.published) expect(gateRefused.reason).toMatch(/photo/i);
    let fresh = await svc.getRecord(bare.id);
    expect(fresh!.showOnWebsite).toBe(true);
    expect(fresh!.publishedAt).toBeNull();
    // Final-phase refusal: a racing publish takes the SKU after the
    // advisory gate passed — covered by the parallel-publish test; here a
    // direct publish on an intent-OFF record refuses and changes nothing.
    const { record } = await publishableRecord(admin);
    const direct = await svc.publish(record.id, admin);
    expect(direct.published).toBe(false);
    fresh = await svc.getRecord(record.id);
    expect(fresh!.publishedAt).toBeNull();
  });

  it("race: completion-save vs OFF — the OFF wins and nothing publishes", async () => {
    const admin = await makeUser("costs");
    const { record } = await publishableRecord(admin);
    await svc.setIntentOn(record.id, admin, { surface: "list" });
    await svc.setIntentOff(record.id, admin);
    // The completion save began from a stale render (intent was ON when the
    // form opened); it never writes the intent column, so publish()'s
    // stored-intent re-read sees the OFF.
    const result = await svc.saveWebsiteRecord(record.id, { publicShortDescription: "Stale save." }, admin);
    expect(result.published).toBe(false);
    expect(result.outcome).toBe("not_listed");
    expect(result.message).toMatch(/off/i);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.publishedAt).toBeNull();
    expect(fresh!.publicShortDescription).toBe("Stale save.");
  });

  it("race: list-OFF vs just-published — the OFF takes the live path and unpublishes with a stamp", async () => {
    const admin = await makeUser("costs");
    const { record } = await publishableRecord(admin);
    const pub = await svc.explicitPublish(record.id, admin);
    expect(pub.published).toBe(true);
    const before = await svc.getRecord(record.id);
    const off = await svc.setIntentOff(record.id, admin);
    expect(off.changed).toBe(true);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.publishedAt).toBeNull();
    expect(fresh!.showOnWebsite).toBe(false);
    expect(fresh!.syncSeq).toBeGreaterThan(before!.syncSeq);
  });

  it("not-served OFF (T9 case): intent OFF + publishedAt cleared + slug-history row, with NO stamp", async () => {
    const admin = await makeUser("costs");
    const { item, record } = await publishableRecord(admin);
    const pub = await svc.explicitPublish(record.id, admin);
    expect(pub.published).toBe(true);
    await setItemActive(item.id, false, admin.id);
    const beforeOff = await svc.getRecord(record.id);
    expect(beforeOff!.publishedAt).not.toBeNull();
    const off = await svc.setIntentOff(record.id, admin);
    expect(off.changed).toBe(true);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.publishedAt).toBeNull();
    expect(fresh!.showOnWebsite).toBe(false);
    // No stamp: the served state did not change.
    expect(fresh!.syncSeq).toBe(beforeOff!.syncSeq);
    const history = await db.storeCatalogueSlugHistory.findMany({ where: { catalogueItemId: record.id, consumedAt: null } });
    expect(history.map((h) => h.slug)).toContain(fresh!.productSlug);
    // Reactivation now restores nothing for it.
    await setItemActive(item.id, true, admin.id);
    const after = await svc.getRecord(record.id);
    expect(after!.publishedAt).toBeNull();
  });

  it("explicit Publish on an intent-OFF legacy record succeeds and leaves intent ON", async () => {
    const admin = await makeUser("costs");
    const { record } = await publishableRecord(admin);
    expect(record.showOnWebsite).toBe(false);
    const pub = await svc.explicitPublish(record.id, admin);
    expect(pub.published).toBe(true);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.showOnWebsite).toBe(true);
  });

  it("a Shelf-2 draft publishes with showOnWebsite=false (intent re-verification is Shelf-1 only)", async () => {
    const admin = await makeUser("costs");
    const plan = await svc.createRecord(
      { shelf: "SUBSCRIPTIONS", itemId: null, planName: "Solo Plan", publisher: "Publisher Co", billingShape: "FIXED", termOptions: ["monthly"], priceState: "INDICATIVE", sellingPrice: "500.00" } as never,
      admin,
    );
    expect(plan.showOnWebsite).toBe(false);
    const pub = await svc.publish(plan.id, admin);
    expect(pub.published).toBe(true);
  });

  it("unpublish on an already-unpublished record is a no-op with no audit row", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const record = await svc.createRecord({ itemId: item.id }, admin);
    const before = await auditsFor(record.id);
    const res = await svc.unpublish(record.id, admin);
    expect(res.changed).toBe(false);
    const after = await auditsFor(record.id);
    expect(after).toHaveLength(before.length);
  });

  it("intent flips never stamp", async () => {
    const admin = await makeUser("costs");
    const { record } = await publishableRecord(admin);
    const fresh0 = await svc.getRecord(record.id);
    await svc.setIntentOn(record.id, admin, { surface: "list" });
    await svc.setIntentOff(record.id, admin);
    const fresh1 = await svc.getRecord(record.id);
    expect(fresh1!.syncSeq).toBe(fresh0!.syncSeq);
  });
});

describe.skipIf(!hasDb)("Store catalogue PR 1 — slugs", () => {
  it("generation at first intent-ON, dedupe against live and retired slugs, own-slug reclaim", async () => {
    const admin = await makeUser("costs");
    const a = await publishableRecord(admin, { productSlug: undefined });
    // publishableRecord passes FULL without a slug; generation happens at intent-ON.
    const onA = await svc.setIntentOn(a.record.id, admin, { surface: "list" });
    expect(onA.record.productSlug).toBeTruthy();
    const slugA = onA.record.productSlug!;
    expect(slugA).toContain("acme");
    // A second record with the same brand/model/name gets a numeric suffix.
    const itemB = await makeItem({ brand: a.item.brand, model: a.item.model, name: a.item.name });
    const b = await svc.createRecord({ itemId: itemB.id }, admin);
    const onB = await svc.setIntentOn(b.id, admin, { surface: "list" });
    expect(onB.record.productSlug).toBe(`${slugA}-2`);
    // Retire slugA by publishing then unpublishing A; a third record still
    // cannot take slugA (retired slugs are never reused by another product).
    const pubA = await svc.explicitPublish(a.record.id, admin);
    expect(pubA.published).toBe(true);
    await svc.unpublish(a.record.id, admin);
    const itemC = await makeItem({ brand: a.item.brand, model: a.item.model, name: a.item.name });
    const c = await svc.createRecord({ itemId: itemC.id }, admin);
    const onC = await svc.setIntentOn(c.id, admin, { surface: "list" });
    expect(onC.record.productSlug).not.toBe(slugA);
    // A reclaims its OWN retired slug on re-publish: history is consumed.
    const rePub = await svc.explicitPublish(a.record.id, admin);
    expect(rePub.published).toBe(true);
    expect(await svc.previousSlugs(a.record.id)).not.toContain(slugA);
  });

  it("slug is frozen while published; a rename writes the history row at unpublish before re-publish", async () => {
    const admin = await makeUser("costs");
    const { record } = await publishableRecord(admin);
    const pub = await svc.explicitPublish(record.id, admin);
    expect(pub.published).toBe(true);
    const live = await svc.getRecord(record.id);
    const oldSlug = live!.productSlug!;
    await expect(svc.updateRecord(record.id, { productSlug: "a-new-slug" }, admin)).rejects.toThrow(/locked while/);
    await svc.unpublish(record.id, admin);
    const history = await db.storeCatalogueSlugHistory.findMany({ where: { catalogueItemId: record.id, consumedAt: null } });
    expect(history.map((h) => h.slug)).toContain(oldSlug);
    await svc.updateRecord(record.id, { productSlug: "a-new-slug" }, admin);
    const rePub = await svc.explicitPublish(record.id, admin);
    expect(rePub.published).toBe(true);
    expect(await svc.previousSlugs(record.id)).toContain(oldSlug);
  });
});

describe.skipIf(!hasDb)("Store catalogue PR 1 — guarded-name scrub", () => {
  it("a planted supplier name in EACH public-copy field blocks publish", async () => {
    const admin = await makeUser("costs");
    const supplier = await db.supplier.create({ data: { name: `Scrubcheck Distribution ${tag()}`, taxType: "VAT" } });
    const term = supplier.name;
    const cases: { name: string; apply: (id: string) => Promise<unknown> }[] = [
      { name: "short description", apply: async (id) => svc.updateRecord(id, { publicShortDescription: `Sold by ${term}` }, admin) },
      { name: "long description", apply: async (id) => svc.updateRecord(id, { publicLongDescription: `From ${term} with care` }, admin) },
      { name: "seo title", apply: async (id) => svc.updateRecord(id, { seoTitle: `${term} special` }, admin) },
      { name: "seo description", apply: async (id) => svc.updateRecord(id, { seoDescription: `Via ${term}` }, admin) },
      { name: "search terms", apply: async (id) => svc.updateRecord(id, { searchTerms: term }, admin) },
      { name: "spec label", apply: async (id) => svc.upsertSpec(id, { label: term, value: "x" }, admin) },
      { name: "spec value", apply: async (id) => svc.upsertSpec(id, { label: "Source", value: term }, admin) },
      { name: "photo alt text", apply: async (id) => svc.upsertPhoto(id, { storageKey: `c${tag()}${tag()}${tag()}${tag()}`, altText: term }, admin) },
      { name: "photo caption", apply: async (id) => svc.upsertPhoto(id, { storageKey: `c${tag()}${tag()}${tag()}${tag()}`, altText: "ok", caption: term }, admin) },
      { name: "faq question", apply: async (id) => svc.upsertFaq(id, { question: `Is this from ${term}?`, answer: "No." }, admin) },
      { name: "faq answer", apply: async (id) => svc.upsertFaq(id, { question: "Where from?", answer: `From ${term}.` }, admin) },
    ];
    for (const c of cases) {
      const { record } = await publishableRecord(admin);
      await c.apply(record.id);
      const issues = await svc.publishIssues(record.id);
      expect(issues.blocking.map((i) => i.code), c.name).toContain("scrub_hit");
    }
  });

  it("a scrub hit on a published record's edit refuses the save — no write, no stamp, prior copy stays live", async () => {
    const admin = await makeUser("costs");
    const supplier = await db.supplier.create({ data: { name: `Liveleak Supplies ${tag()}`, taxType: "VAT" } });
    const { record } = await publishableRecord(admin);
    const pub = await svc.explicitPublish(record.id, admin);
    expect(pub.published).toBe(true);
    const before = await svc.getRecord(record.id);
    await expect(
      svc.updateRecord(record.id, { publicShortDescription: `Now via ${supplier.name}` }, admin),
    ).rejects.toThrow(new RegExp(`refused.*${supplier.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    const after = await svc.getRecord(record.id);
    expect(after!.publicShortDescription).toBe(before!.publicShortDescription);
    expect(after!.syncSeq).toBe(before!.syncSeq);
  });
});

describe.skipIf(!hasDb)("Store catalogue PR 1 — disposition + worklist", () => {
  it("ignore with reason, bulk dismiss, and intent-ON resetting an ignored draft to in_preparation", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const record = await svc.createRecord({ itemId: item.id }, admin);
    await expect(svc.setDisposition(record.id, { ignored: true }, admin)).rejects.toThrow(/Give a reason/);
    const ignored = await svc.setDisposition(record.id, { ignored: true, reason: "One-off project material" }, admin);
    expect(ignored.draftDisposition).toBe("ignored");
    expect(ignored.ignoreReason).toBe("One-off project material");
    const on = await svc.setIntentOn(record.id, admin, { surface: "list" });
    expect(on.record.draftDisposition).toBe("in_preparation");
    expect(on.record.ignoreReason).toBeNull();
    const item2 = await makeItem();
    const item3 = await makeItem();
    const r2 = await svc.createRecord({ itemId: item2.id }, admin);
    const r3 = await svc.createRecord({ itemId: item3.id }, admin);
    const count = await svc.bulkDismiss([r2.id, r3.id], "Never sold separately", admin);
    expect(count).toBe(2);
    const list = await svc.listDraftWorklist();
    const mine = list.filter((d) => [r2.id, r3.id].includes(d.record.id));
    expect(mine.map((d) => d.record.draftDisposition)).toEqual(["ignored", "ignored"]);
    expect(mine[0]!.timesQuoted).toBe(0);
  });
});

describe.skipIf(!hasDb)("Store catalogue PR 1 — served-set exits stamp", () => {
  it("hide while published stamps (served-set exit); unhide re-enters and stamps again", async () => {
    const admin = await makeUser("costs");
    const { record } = await publishableRecord(admin);
    const pub = await svc.explicitPublish(record.id, admin);
    expect(pub.published).toBe(true);
    const liveSeq = (await svc.getRecord(record.id))!.syncSeq;
    await svc.updateRecord(record.id, { availability: "HIDDEN" }, admin);
    // Fix 8: no ChangeLog rows exist anymore — the stamp is proven by the
    // entry's advancing syncSeq at each served-set transition.
    const hiddenSeq = (await svc.getRecord(record.id))!.syncSeq;
    expect(hiddenSeq).toBeGreaterThan(liveSeq);
    await svc.updateRecord(record.id, { availability: "ORDERABLE" }, admin);
    const unhiddenSeq = (await svc.getRecord(record.id))!.syncSeq;
    expect(unhiddenSeq).toBeGreaterThan(hiddenSeq);
  });
});

afterAll(async () => {
  await db.$disconnect();
});

void CatalogueRuleError;
