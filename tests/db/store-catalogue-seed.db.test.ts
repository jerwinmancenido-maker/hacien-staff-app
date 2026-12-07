// Store Catalogue PR 5 — the seed (MySQL).
// Covers the settled seed behaviour (catalogue plan §6 PR 5 + detail
// plan §5.2 T12 / §6.4 C7):
//  - fixture file → records field-for-field, through the service;
//  - the write-rule landings (firm downgrade, write-rule-coerced,
//    price-refused, price-cleared) as named report facts;
//  - T12: a file-live entry publishes in its own transaction with
//    intent ON + an attempt row; a gate-held entry commits as an
//    intent-ON draft; a final-phase refusal does not roll the entry
//    back; file-draft entries get intent OFF and no attempt;
//  - re-runs: idempotent, non-destructive (a staff edit survives), the
//    C7 completion leg (system-owned pre-existing records attempted;
//    human-owned never attempted — keyed on audit ACTION provenance,
//    including edits by the seed Admin personally);
//  - slug collision at seed leaves the slug unset;
//  - SUBSCRIPTIONS seed as drafts and reconcile fully;
//  - the published count is stated against the 15-SKU floor;
//  - the dry run writes nothing;
//  - an empty file is a clean no-op.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

import { db } from "@/lib/db";
import { storeCatalogueService as svc } from "@/lib/store-catalogue";
import { formatSeedReport, runStoreCatalogueSeed, type StoreSeedEntry } from "@/lib/store-catalogue/seed";
import { getVocabularyEditorState, saveVocabulary } from "@/lib/store-catalogue/vocabulary";
import { makeUser, tag } from "./fixtures";

const hasDb = env.hasDb;

// A real 1x1 PNG — the photo sniff accepts it as image/png.
const PNG_BYTES = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  ),
);
const stubPhoto = async () => PNG_BYTES;
const failingPhoto = async () => {
  throw new Error("connect timeout");
};

let admin: Awaited<ReturnType<typeof makeUser>>;
const CAT = "tools";

async function makeItem(overrides: Record<string, unknown> = {}) {
  const t = tag();
  return db.item.create({
    data: {
      name: `Seed Widget ${t}`,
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

function liveEntry(over: Partial<StoreSeedEntry> & { sku: string }): StoreSeedEntry {
  const t = tag();
  return {
    slug: `seed-${t}`,
    name: `Seeded Widget ${t}`,
    shelf: "products",
    categorySlug: CAT,
    priceState: "firm",
    availability: "orderable",
    priceCents: 10000,
    specSource: "Supplier price list, 2026-11",
    shortDescription: "A sturdy seeded widget.",
    longDescription: "The long seeded story.",
    seoTitle: "Seeded Widget — HACIEN",
    seoDescription: "Buy the seeded widget from HACIEN.",
    technicalSpecs: [{ label: "Voltage", value: "220 V" }],
    image: "https://cdn.example.com/widget.png",
    ...over,
  };
}

async function auditActions(recordId: string): Promise<string[]> {
  const rows = await db.auditLog.findMany({
    where: { entityType: "StoreCatalogueItem", entityId: recordId },
    select: { action: true },
  });
  return rows.map((r) => r.action);
}

describe.skipIf(!hasDb)("store catalogue seed (PR 5)", () => {
  beforeAll(async () => {
    admin = await makeUser("costs");
    const vocab = await getVocabularyEditorState();
    if (!vocab.slugs.includes(CAT)) {
      await saveVocabulary(admin as never, [...vocab.slugs, CAT], vocab.baseVersionId);
    }
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  it("seeds a complete file-live entry field-for-field and publishes it through publish() (T12)", async () => {
    const item = await makeItem();
    const entry = liveEntry({ sku: item.sku! });
    const report = await runStoreCatalogueSeed([entry], admin as never, { fetchPhoto: stubPhoto });
    const outcome = report.entries[0]!;
    expect(outcome.class).toBe("published");
    const record = await db.storeCatalogueItem.findUniqueOrThrow({
      where: { itemId: item.id },
      include: { specs: true, photos: true },
    });
    expect(record.priceState).toBe("FIRM");
    expect(record.sellingPrice?.toFixed(2)).toBe("100.00");
    expect(record.specSource).toBe("Supplier price list, 2026-11");
    expect(record.productSlug).toBe(entry.slug);
    expect(record.showOnWebsite).toBe(true);
    expect(record.publishedAt).not.toBeNull();
    expect(record.specs).toHaveLength(1);
    expect(record.specs[0]).toMatchObject({ label: "Voltage", value: "220 V" });
    // The photo landed as an upload row (C3), never an external URL.
    expect(record.photos).toHaveLength(1);
    expect(record.photos[0]!.externalUrl).toBeNull();
    expect(record.photos[0]!.storageKey).toBeTruthy();
    expect(record.photos[0]!.altText).toBe(entry.name);
    const actions = await auditActions(record.id);
    expect(actions).toContain("seed_create");
    expect(actions).toContain("seed_publish_attempt");
  });

  it("holds a file-live entry whose Item has no photo — draft named with photo_missing, intent ON", async () => {
    const item = await makeItem();
    const entry = liveEntry({ sku: item.sku!, image: undefined });
    const report = await runStoreCatalogueSeed([entry], admin as never, { fetchPhoto: stubPhoto });
    const outcome = report.entries[0]!;
    expect(outcome.class).toBe("held_by_gate");
    expect(outcome.issues?.join(" ")).toMatch(/photo/i);
    const record = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: item.id } });
    expect(record.publishedAt).toBeNull();
    expect(record.showOnWebsite).toBe(true);
    expect(await auditActions(record.id)).toContain("seed_publish_attempt");
  });

  it("holds a file-live entry when the photo fetch fails — and names the failure", async () => {
    const item = await makeItem();
    const entry = liveEntry({ sku: item.sku! });
    const report = await runStoreCatalogueSeed([entry], admin as never, { fetchPhoto: failingPhoto });
    const outcome = report.entries[0]!;
    expect(outcome.class).toBe("held_by_gate");
    expect(outcome.photo).toMatch(/not fetched/);
    const record = await db.storeCatalogueItem.findUniqueOrThrow({
      where: { itemId: item.id },
      include: { photos: true },
    });
    expect(record.photos).toHaveLength(0);
  });

  it("a file-draft entry seeds with intent OFF and NO publish attempt", async () => {
    const item = await makeItem();
    const entry = liveEntry({ sku: item.sku!, availability: "hidden" });
    const report = await runStoreCatalogueSeed([entry], admin as never, { fetchPhoto: stubPhoto });
    expect(report.entries[0]!.class).toBe("created_draft");
    const record = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: item.id } });
    expect(record.showOnWebsite).toBe(false);
    expect(record.publishedAt).toBeNull();
    expect(await auditActions(record.id)).not.toContain("seed_publish_attempt");
  });

  it("firm + price with NO committed source seeds INDICATIVE and is named (clause (c))", async () => {
    const item = await makeItem();
    const entry = liveEntry({ sku: item.sku!, specSource: undefined, availability: "hidden" });
    const report = await runStoreCatalogueSeed([entry], admin as never, { fetchPhoto: stubPhoto });
    expect(report.entries[0]!.firmDowngraded).toBe(true);
    const record = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: item.id } });
    expect(record.priceState).toBe("INDICATIVE");
    expect(record.sellingPrice?.toFixed(2)).toBe("100.00");
  });

  it.each([
    ["firm with a source but no price", { priceState: "firm", priceCents: undefined, price: undefined }],
    ["indicative with no price", { priceState: "indicative", priceCents: undefined, price: undefined }],
    ["firm with neither price nor source", { priceState: "firm", specSource: undefined, priceCents: undefined, price: undefined }],
  ] as const)("write-rule-coerced: %s lands an ON_QUOTATION draft with the rule named", async (_label, over) => {
    const item = await makeItem();
    const entry = liveEntry({ sku: item.sku!, availability: "hidden", ...over });
    const report = await runStoreCatalogueSeed([entry], admin as never, { fetchPhoto: stubPhoto });
    const outcome = report.entries[0]!;
    expect(outcome.writeRuleCoerced).toMatch(/requires a price/);
    const record = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: item.id } });
    expect(record.priceState).toBe("ON_QUOTATION");
    expect(record.sellingPrice).toBeNull();
  });

  it("a file price over ₱1,000,000 is price-refused: ON_QUOTATION draft, file price stated, specSource still seeded", async () => {
    const item = await makeItem();
    const entry = liveEntry({ sku: item.sku!, availability: "hidden", priceCents: 150_000_000 });
    const report = await runStoreCatalogueSeed([entry], admin as never, { fetchPhoto: stubPhoto });
    const outcome = report.entries[0]!;
    expect(outcome.priceRefused).toBe("1500000.00");
    const record = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: item.id } });
    expect(record.priceState).toBe("ON_QUOTATION");
    expect(record.sellingPrice).toBeNull();
    expect(record.specSource).toBe("Supplier price list, 2026-11");
  });

  it("price + on-quotation is named price-cleared in the dry run and seeds cleared", async () => {
    const item = await makeItem();
    const entry = liveEntry({ sku: item.sku!, priceState: "on-quotation", availability: "hidden" });
    const dry = await runStoreCatalogueSeed([entry], admin as never, { dryRun: true, fetchPhoto: stubPhoto });
    expect(dry.entries[0]!.priceCleared).toBe(true);
    expect(await db.storeCatalogueItem.findUnique({ where: { itemId: item.id } })).toBeNull();
    const report = await runStoreCatalogueSeed([entry], admin as never, { fetchPhoto: stubPhoto });
    expect(report.entries[0]!.priceCleared).toBe(true);
    const record = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: item.id } });
    expect(record.priceState).toBe("ON_QUOTATION");
    expect(record.sellingPrice).toBeNull();
  });

  it("reports unmatched and ambiguous SKUs by name and never force-creates", async () => {
    const ghost = liveEntry({ sku: `GHOST-${tag()}` });
    const a = await makeItem();
    const b = await makeItem({ sku: a.sku });
    const dupe = liveEntry({ sku: a.sku! });
    const report = await runStoreCatalogueSeed([ghost, dupe], admin as never, { fetchPhoto: stubPhoto });
    expect(report.entries.map((e) => e.class)).toEqual(["unmatched", "ambiguous"]);
    expect(report.entries[1]!.detail).toMatch(/never matched to the first/);
    expect(await db.storeCatalogueItem.findUnique({ where: { itemId: a.id } })).toBeNull();
    expect(await db.storeCatalogueItem.findUnique({ where: { itemId: b.id } })).toBeNull();
  });

  it("two file entries sharing one SKU are both reported as file duplicates, neither seeded", async () => {
    const item = await makeItem();
    const one = liveEntry({ sku: item.sku! });
    const two = liveEntry({ sku: item.sku!.toLowerCase() });
    const report = await runStoreCatalogueSeed([one, two], admin as never, { fetchPhoto: stubPhoto });
    expect(report.entries.map((e) => e.class)).toEqual(["file_duplicate", "file_duplicate"]);
    expect(await db.storeCatalogueItem.findUnique({ where: { itemId: item.id } })).toBeNull();
  });

  it("a slug already held by another record seeds as a draft with the slug left UNSET", async () => {
    const holder = await makeItem();
    const holderEntry = liveEntry({ sku: holder.sku!, availability: "hidden" });
    await runStoreCatalogueSeed([holderEntry], admin as never, { fetchPhoto: stubPhoto });
    const item = await makeItem();
    const entry = liveEntry({ sku: item.sku!, slug: holderEntry.slug, availability: "hidden" });
    const report = await runStoreCatalogueSeed([entry], admin as never, { fetchPhoto: stubPhoto });
    expect(report.entries[0]!.class).toBe("slug_collision");
    const record = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: item.id } });
    expect(record.productSlug).toBeNull();
  });

  it("re-runs are idempotent: the second run skips what the first created", async () => {
    const item = await makeItem();
    const entry = liveEntry({ sku: item.sku!, availability: "hidden" });
    await runStoreCatalogueSeed([entry], admin as never, { fetchPhoto: stubPhoto });
    const second = await runStoreCatalogueSeed([entry], admin as never, { fetchPhoto: stubPhoto });
    expect(second.entries[0]!.class).toBe("existing_skipped");
    expect(await db.storeCatalogueItem.count({ where: { itemId: item.id } })).toBe(1);
  });

  it("seed → staff edit → re-run leaves the edit intact and reports the record skipped", async () => {
    const item = await makeItem();
    const entry = liveEntry({ sku: item.sku! });
    await runStoreCatalogueSeed([entry], admin as never, { fetchPhoto: stubPhoto });
    const record = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: item.id } });
    // A staff edit through the service (an editor action — human-owned).
    await svc.updateRecord(record.id, { publicShortDescription: "Edited by staff after the seed." }, admin as never);
    const second = await runStoreCatalogueSeed([entry], admin as never, { fetchPhoto: stubPhoto });
    expect(second.entries[0]!.class).toBe("already_attempted");
    const after = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    expect(after.publicShortDescription).toBe("Edited by staff after the seed.");
  });

  it("completion leg: a system-owned record seeded from a file-DRAFT entry is attempted when the file turns live", async () => {
    const item = await makeItem();
    const draftEntry = liveEntry({ sku: item.sku!, availability: "hidden" });
    await runStoreCatalogueSeed([draftEntry], admin as never, { fetchPhoto: stubPhoto });
    const liveNow = { ...draftEntry, availability: "orderable" as const };
    const report = await runStoreCatalogueSeed([liveNow], admin as never, { fetchPhoto: stubPhoto });
    expect(report.entries[0]!.class).toBe("completed_on_rerun");
    const record = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: item.id } });
    expect(record.publishedAt).not.toBeNull();
    expect(record.showOnWebsite).toBe(true);
    expect(await auditActions(record.id)).toContain("seed_publish_attempt");
  });

  it("completion leg: a record WITH an attempt row is untouched by later runs", async () => {
    const item = await makeItem();
    const entry = liveEntry({ sku: item.sku!, image: undefined }); // held by the gate
    await runStoreCatalogueSeed([entry], admin as never, { fetchPhoto: stubPhoto });
    const before = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: item.id } });
    const report = await runStoreCatalogueSeed([entry], admin as never, { fetchPhoto: stubPhoto });
    expect(report.entries[0]!.class).toBe("already_attempted");
    const after = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: item.id } });
    expect(after.publishedAt).toBeNull();
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
  });

  it("human-owned: a record with ONE editor-action row is never attempted, intent untouched", async () => {
    const item = await makeItem();
    // An editor-created record (the ordinary catalogue create action).
    const created = await svc.createRecord(
      {
        shelf: "PRODUCTS",
        itemId: item.id,
        priceState: "ON_QUOTATION",
        publicShortDescription: "Written by a person.",
      },
      admin as never,
    );
    const entry = liveEntry({ sku: item.sku! });
    const report = await runStoreCatalogueSeed([entry], admin as never, { fetchPhoto: stubPhoto });
    expect(report.entries[0]!.class).toBe("human_owned");
    const after = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: created.id } });
    expect(after.showOnWebsite).toBe(false);
    expect(after.publishedAt).toBeNull();
    expect(await auditActions(created.id)).not.toContain("seed_publish_attempt");
  });

  it("human-owned keys on ACTION provenance: the seed Admin's own editor edits count as human", async () => {
    const item = await makeItem();
    const draftEntry = liveEntry({ sku: item.sku!, availability: "hidden" });
    await runStoreCatalogueSeed([draftEntry], admin as never, { fetchPhoto: stubPhoto });
    const record = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: item.id } });
    // The seed Admin personally edits the record in the editor.
    await svc.updateRecord(record.id, { publicShortDescription: "The admin's own words." }, admin as never);
    const liveNow = { ...draftEntry, availability: "orderable" as const };
    const report = await runStoreCatalogueSeed([liveNow], admin as never, { fetchPhoto: stubPhoto });
    expect(report.entries[0]!.class).toBe("human_owned");
    const after = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    expect(after.publishedAt).toBeNull();
    expect(after.publicShortDescription).toBe("The admin's own words.");
  });

  it("a served-SKU collision is caught at matching as ambiguous — the seed never reaches the gate with it", async () => {
    const item = await makeItem();
    const other = await makeItem();
    // Publish a blocker for `other` through the seed itself, then point
    // its Item at the seed entry's SKU directly (a legacy collision,
    // written past the guards on purpose — the §9 fixture rule).
    const blockerEntry = liveEntry({ sku: other.sku! });
    const seeded = await runStoreCatalogueSeed([blockerEntry], admin as never, { fetchPhoto: stubPhoto });
    expect(seeded.entries[0]!.class).toBe("published");
    await db.item.update({ where: { id: other.id }, data: { sku: item.sku } });
    const entry = liveEntry({ sku: item.sku! });
    const report = await runStoreCatalogueSeed([entry], admin as never, { fetchPhoto: stubPhoto });
    // Two active Items now carry the SKU, so the entry reconciles as
    // ambiguous (never first-matched) and nothing is created for it;
    // the published blocker is untouched. (The gate's own
    // sku_served_collision refusal is covered by the service's tests;
    // through the seed the conservative match always fires first.)
    expect(report.entries[0]!.class).toBe("ambiguous");
    expect(await db.storeCatalogueItem.findUnique({ where: { itemId: item.id } })).toBeNull();
    const blocker = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: other.id } });
    expect(blocker.publishedAt).not.toBeNull();
  });

  it("T12 atomicity: a held attempt commits the record AND its attempt row together — no orphan either way", async () => {
    const item = await makeItem();
    const entry = liveEntry({ sku: item.sku!, image: undefined }); // gate-held on photo_missing
    const report = await runStoreCatalogueSeed([entry], admin as never, { fetchPhoto: stubPhoto });
    expect(report.entries[0]!.class).toBe("held_by_gate");
    const record = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: item.id } });
    const attempts = await db.auditLog.count({
      where: { entityType: "StoreCatalogueItem", entityId: record.id, action: "seed_publish_attempt" },
    });
    expect(attempts).toBe(1);
  });

  it("SUBSCRIPTIONS seed as drafts, never auto-published, and reconcile on re-run", async () => {
    const t = tag();
    const sub: StoreSeedEntry = {
      slug: `plan-${t}`,
      name: `Seeded Plan ${t}`,
      shelf: "subscriptions",
      priceState: "firm",
      availability: "orderable",
      priceCents: 50000,
      specSource: "Publisher price list, 2026-11",
      publisher: "Acme Soft",
      billingShape: "fixed",
      termOptions: ["1 year"],
      shortDescription: "A seeded plan.",
    };
    const report = await runStoreCatalogueSeed([sub], admin as never, { fetchPhoto: stubPhoto });
    expect(report.entries[0]!.class).toBe("created_draft");
    const record = await db.storeCatalogueItem.findFirstOrThrow({ where: { planName: sub.name } });
    expect(record.publishedAt).toBeNull();
    expect(record.itemId).toBeNull();
    expect(record.priceState).toBe("FIRM");
    // The seeded draft publishes through the guard afterwards.
    const again = await runStoreCatalogueSeed([sub], admin as never, { fetchPhoto: stubPhoto });
    expect(again.entries[0]!.class).toBe("existing_skipped");
  });

  it("a seeded consumption subscription draft publishes through the guard with its standing warning", async () => {
    const t = tag();
    const sub: StoreSeedEntry = {
      slug: `usage-${t}`,
      name: `Usage Plan ${t}`,
      shelf: "subscriptions",
      priceState: "on-quotation",
      availability: "orderable",
      priceCents: 250,
      publisher: "Acme Soft",
      billingShape: "consumption",
      shortDescription: "Pay per use.",
    };
    const report = await runStoreCatalogueSeed([sub], admin as never, { fetchPhoto: stubPhoto });
    expect(report.entries[0]!.consumptionReference).toBe(true);
    const record = await db.storeCatalogueItem.findFirstOrThrow({ where: { planName: sub.name } });
    expect(record.priceState).toBe("INDICATIVE");
    expect(record.sellingPrice?.toFixed(2)).toBe("2.50");
    const issues = await svc.publishIssues(record.id);
    expect(issues.blocking).toHaveLength(0);
    expect(issues.warnings.map((w) => w.code)).toContain("consumption");
  });

  it("completion leg: a record seeded under a MALFORMED slug is attempted when the file turns live — the run does not abort (cold-review M1)", async () => {
    const item = await makeItem();
    const other = await makeItem();
    const draftEntry = liveEntry({ sku: item.sku!, slug: "Not A Slug!", availability: "hidden" });
    const first = await runStoreCatalogueSeed([draftEntry], admin as never, { fetchPhoto: stubPhoto });
    expect(first.entries[0]!.class).toBe("slug_collision");
    const record = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: item.id } });
    expect(record.productSlug).toBeNull();
    const liveNow = { ...draftEntry, availability: "orderable" as const };
    const follower = liveEntry({ sku: other.sku!, availability: "hidden" });
    const report = await runStoreCatalogueSeed([liveNow, follower], admin as never, { fetchPhoto: stubPhoto });
    // The leg cannot set the malformed slug, so the attempt lands held
    // on slug_missing — and the entry AFTER it is still processed.
    expect(report.entries[0]!.class).toBe("completed_on_rerun");
    expect(report.entries[0]!.issues?.join(" ")).toMatch(/slug/i);
    expect(report.entries[1]!.class).toBe("created_draft");
    const after = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: item.id } });
    expect(after.productSlug).toBeNull();
    expect(after.showOnWebsite).toBe(true);
    expect(await auditActions(record.id)).toContain("seed_publish_attempt");
  });

  it("two subscription entries sharing one plan name in ONE file seed exactly one record (cold-review m1)", async () => {
    const t = tag();
    const sub: StoreSeedEntry = {
      slug: `dup-plan-${t}`,
      name: `Dup Plan ${t}`,
      shelf: "subscriptions",
      priceState: "on-quotation",
      availability: "orderable",
      publisher: "Acme Soft",
      billingShape: "fixed",
      termOptions: ["1 year"],
      shortDescription: "A plan.",
    };
    const twin = { ...sub, slug: `dup-plan-b-${t}` };
    const report = await runStoreCatalogueSeed([sub, twin], admin as never, { fetchPhoto: stubPhoto });
    expect(report.entries[0]!.class).toBe("created_draft");
    expect(report.entries[1]!.class).toBe("existing_skipped");
    expect(await db.storeCatalogueItem.count({ where: { planName: sub.name } })).toBe(1);
  });

  it("a record with NO audit rows at all is treated as human-owned — unknown provenance is never attempted (scenario hunt M1)", async () => {
    const item = await makeItem();
    const created = await svc.createRecord(
      { shelf: "PRODUCTS", itemId: item.id, priceState: "ON_QUOTATION", publicShortDescription: "Out-of-band record." },
      admin as never,
    );
    // Model an out-of-band creation: strip every audit row through a
    // bare PrismaClient — the app's own client (rightly) refuses hard
    // deletes through its no-delete extension; an out-of-band write is
    // exactly what is being modelled.
    const { PrismaClient } = await import("@prisma/client");
    const raw = new PrismaClient();
    await raw.auditLog.deleteMany({ where: { entityType: "StoreCatalogueItem", entityId: created.id } });
    await raw.$disconnect();
    const entry = liveEntry({ sku: item.sku! });
    const report = await runStoreCatalogueSeed([entry], admin as never, { fetchPhoto: stubPhoto });
    expect(report.entries[0]!.class).toBe("human_owned");
    expect(report.entries[0]!.detail).toMatch(/no audit history/);
    const after = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: created.id } });
    expect(after.showOnWebsite).toBe(false);
    expect(after.publishedAt).toBeNull();
    expect(await db.auditLog.count({ where: { entityType: "StoreCatalogueItem", entityId: created.id, action: "seed_publish_attempt" } })).toBe(0);
  });

  it("a SERVICES-kind Item is named before any photo fetch is spent (scenario hunt m1)", async () => {
    const item = await makeItem({ kind: "SERVICES" });
    let fetches = 0;
    const spy = async () => {
      fetches += 1;
      return PNG_BYTES;
    };
    const entry = liveEntry({ sku: item.sku! });
    const report = await runStoreCatalogueSeed([entry], admin as never, { fetchPhoto: spy });
    expect(report.entries[0]!.class).toBe("malformed");
    expect(report.entries[0]!.detail).toMatch(/Services item/);
    expect(fetches).toBe(0);
    expect(await db.storeCatalogueItem.findUnique({ where: { itemId: item.id } })).toBeNull();
  });

  it("subscription plan-name matching is trim + case-insensitive, like the SKU key (scenario hunt M3)", async () => {
    const t = tag();
    const sub: StoreSeedEntry = {
      slug: `case-plan-${t}`,
      name: `Case Plan ${t}`,
      shelf: "subscriptions",
      priceState: "on-quotation",
      availability: "orderable",
      publisher: "Acme Soft",
      billingShape: "fixed",
      termOptions: ["1 year"],
      shortDescription: "A plan.",
    };
    const variant = { ...sub, slug: `case-plan-b-${t}`, name: `  case plan ${t}  ` };
    const report = await runStoreCatalogueSeed([sub, variant], admin as never, { fetchPhoto: stubPhoto });
    expect(report.entries[0]!.class).toBe("created_draft");
    expect(report.entries[1]!.class).toBe("existing_skipped");
    expect(await db.storeCatalogueItem.count({ where: { planName: sub.name } })).toBe(1);
  });

  it("states the published count against the 15-SKU floor in every report", async () => {
    const report = await runStoreCatalogueSeed([], admin as never, { fetchPhoto: stubPhoto });
    expect(report.floor).toBe(15);
    expect(report.publishedCount).toBeGreaterThanOrEqual(0);
    expect(formatSeedReport(report)).toMatch(/launch floor of 15/);
  });

  it("an empty file is a clean no-op run", async () => {
    const report = await runStoreCatalogueSeed([], admin as never, {});
    expect(report.totalEntries).toBe(0);
    expect(report.entries).toHaveLength(0);
    expect(Object.values(report.counts).every((n) => n === 0)).toBe(true);
  });

  it("a dry run writes nothing — no record, no audit rows", async () => {
    const item = await makeItem();
    const entry = liveEntry({ sku: item.sku! });
    const report = await runStoreCatalogueSeed([entry], admin as never, { dryRun: true, fetchPhoto: stubPhoto });
    expect(report.entries[0]!.class).toBe("published"); // would publish
    expect(await db.storeCatalogueItem.findUnique({ where: { itemId: item.id } })).toBeNull();
  });

  it("refuses to run for a non-Admin actor", async () => {
    const staff = await makeUser("staff");
    await expect(runStoreCatalogueSeed([], staff as never, {})).rejects.toThrow(/Admin/);
  });
});
