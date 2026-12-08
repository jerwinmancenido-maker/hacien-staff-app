// Store Catalogue E3 (detail plan §5.4) — the FAQ editor card's
// service leg and the preview-panel field set (MySQL): FAQ ordering
// through the service (add order, the atomic swapFaqOrder with one
// audit row + one stamp in the §3.7 child representation, end
// no-ops, duplicate-sortOrder healing by position renumber), the
// published-record guarded-name scrub over FAQ rows, and the E3
// separation proof re-run — the preview's field set is exactly the
// detail plan §6.1 allowlist (slug, SEO pair, search terms, FAQ
// rows, photo OBJECTS with captions), the planted internal markers
// never cross, and the rendered Store preview panel carries the
// FAQ + SEO content and no marker.

import { afterAll, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

import { renderToStaticMarkup } from "react-dom/server";
import { db } from "@/lib/db";
import { storeCatalogueService as svc } from "@/lib/store-catalogue";
import { cataloguePreview } from "@/lib/store-catalogue/preview";
import { CataloguePreview } from "@/components/store-catalogue/CataloguePreview";
import { getVocabularyEditorState, saveVocabulary } from "@/lib/store-catalogue/vocabulary";
import { makeSupplier, makeUser, tag } from "./fixtures";
import type { DocActor } from "@/lib/services/quotes";

const hasDb = env.hasDb;

async function makeProductRecord(actor: DocActor, over: Record<string, unknown> = {}) {
  const t = tag();
  const item = await db.item.create({
    data: {
      name: `E3 Widget ${t}`,
      brand: "Acme",
      model: `W-${t}`,
      category: "Tools",
      sku: `SKU-${t}`,
      unit: "pc",
      kind: "GOODS",
      active: true,
      details: `DETAILS-MARKER-${t}`,
    },
  });
  const record = await svc.createRecord(
    { itemId: item.id, specSource: `SOURCE-MARKER-${t}`, ...over } as never,
    actor,
  );
  return { item, record, t };
}

describe.skipIf(!hasDb)("store catalogue E3 (db)", () => {
  afterAll(async () => {
    await db.$disconnect();
  });

  it("FAQ ordering survives save/reload, and the atomic swap moves one step with one audit row and one stamp", async () => {
    const admin = await makeUser("costs");
    const { record } = await makeProductRecord(admin);
    await svc.upsertFaq(record.id, { question: "Gamma?", answer: "Third." }, admin);
    const alpha = await svc.upsertFaq(record.id, { question: "Alpha?", answer: "First." }, admin);
    await svc.upsertFaq(record.id, { question: "Beta?", answer: "Second." }, admin);

    let fresh = await svc.getRecord(record.id);
    expect(fresh!.faqs.map((f) => f.question)).toEqual(["Gamma?", "Alpha?", "Beta?"]);

    const auditsBefore = await db.auditLog.count({ where: { entityType: "StoreCatalogueItem", entityId: record.id } });
    const seqBefore = fresh!.syncSeq;
    expect(await svc.swapFaqOrder(record.id, alpha.id, "up", admin)).toBe(true);
    fresh = await svc.getRecord(record.id);
    expect(fresh!.faqs.map((f) => f.question)).toEqual(["Alpha?", "Gamma?", "Beta?"]);
    // One swap = one audit row, one stamp.
    expect(await db.auditLog.count({ where: { entityType: "StoreCatalogueItem", entityId: record.id } })).toBe(auditsBefore + 1);
    expect(fresh!.syncSeq).toBe(seqBefore + 1n);
    // The swap's audit row carries the §3.7 child representation:
    // exactly the two FAQs whose positions changed, old → new.
    const swapRow = await db.auditLog.findFirstOrThrow({
      where: { entityType: "StoreCatalogueItem", entityId: record.id, action: "update" },
      orderBy: { at: "desc" },
    });
    const swapAfter = (swapRow.after as { faqs: Record<string, { sortOrder: number }> }).faqs;
    const swapBefore = (swapRow.before as { faqs: Record<string, { sortOrder: number }> }).faqs;
    expect(Object.keys(swapAfter).sort()).toEqual([alpha.id, fresh!.faqs.find((f) => f.question === "Gamma?")!.id].sort());
    expect(swapBefore[alpha.id]!.sortOrder).toBe(1);
    expect(swapAfter[alpha.id]!.sortOrder).toBe(0);
    // Already at the end: no move, no write, no stamp.
    expect(await svc.swapFaqOrder(record.id, alpha.id, "up", admin)).toBe(false);
    fresh = await svc.getRecord(record.id);
    expect(fresh!.syncSeq).toBe(seqBefore + 1n);
    expect(await db.auditLog.count({ where: { entityType: "StoreCatalogueItem", entityId: record.id } })).toBe(auditsBefore + 1);
    // The down direction works too, and the bottom end is a no-op.
    expect(await svc.swapFaqOrder(record.id, alpha.id, "down", admin)).toBe(true);
    fresh = await svc.getRecord(record.id);
    expect(fresh!.faqs.map((f) => f.question)).toEqual(["Gamma?", "Alpha?", "Beta?"]);
    const beta = fresh!.faqs.find((f) => f.question === "Beta?")!;
    const seqAtBottom = fresh!.syncSeq;
    const auditsAtBottom = await db.auditLog.count({ where: { entityType: "StoreCatalogueItem", entityId: record.id } });
    expect(await svc.swapFaqOrder(record.id, beta.id, "down", admin)).toBe(false);
    fresh = await svc.getRecord(record.id);
    expect(fresh!.syncSeq).toBe(seqAtBottom);
    expect(await db.auditLog.count({ where: { entityType: "StoreCatalogueItem", entityId: record.id } })).toBe(auditsAtBottom);
    // A swap of a row that does not exist is a plain-words refusal.
    await expect(svc.swapFaqOrder(record.id, "no-such-faq", "up", admin)).rejects.toThrowError(/no longer exists/);
    // A duplicated sortOrder pair (the PR #526 wedge shape) heals in
    // one swap with exactly one stamp: all rows forced to 0, one swap
    // renumbers to [0, 1, 2].
    await db.storeCatalogueFaq.updateMany({ where: { catalogueItemId: record.id }, data: { sortOrder: 0 } });
    const seqBeforeDup = (await svc.getRecord(record.id))!.syncSeq;
    expect(await svc.swapFaqOrder(record.id, alpha.id, "down", admin)).toBe(true);
    fresh = await svc.getRecord(record.id);
    expect(fresh!.faqs.map((f) => f.sortOrder)).toEqual([0, 1, 2]);
    expect(fresh!.syncSeq).toBe(seqBeforeDup + 1n);
  });

  it("the swap renumbers every row to its sequential position (healing gaps and crossed orders)", async () => {
    const admin = await makeUser("costs");
    const { record } = await makeProductRecord(admin);
    await svc.upsertFaq(record.id, { question: "One?", answer: "1." }, admin);
    const two = await svc.upsertFaq(record.id, { question: "Two?", answer: "2." }, admin);
    const three = await svc.upsertFaq(record.id, { question: "Three?", answer: "3." }, admin);
    // Force the disorder directly: gapped, non-sequential sortOrders
    // (the state a duplicate mint or a partial write leaves behind).
    await db.storeCatalogueFaq.update({ where: { id: two.id }, data: { sortOrder: 5 } });
    await db.storeCatalogueFaq.update({ where: { id: three.id }, data: { sortOrder: 9 } });
    expect(await svc.swapFaqOrder(record.id, two.id, "down", admin)).toBe(true);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.faqs.map((f) => f.question)).toEqual(["One?", "Three?", "Two?"]);
    expect(fresh!.faqs.map((f) => f.sortOrder)).toEqual([0, 1, 2]);
  });

  it("separation proof re-run: the preview field set is exactly the §6.1 allowlist, markers never cross, panel renders FAQs + SEO", async () => {
    const admin = await makeUser("costs");
    const seoTag = tag();
    const { record, t } = await makeProductRecord(admin, {
      publicShortDescription: "A sturdy widget.",
      publicLongDescription: "The long public story.",
      storeCategorySlug: "tools",
      priceState: "INDICATIVE",
      sellingPrice: "1500.00",
      seoTitle: `Widget ${seoTag} — HACIEN`,
      seoDescription: "Buy the widget from HACIEN.",
      productSlug: `widget-${seoTag}`,
      searchTerms: "widget, sturdy",
    });
    await svc.upsertPhoto(record.id, { storageKey: `c${tag()}${tag()}${tag()}${tag()}`, altText: "Widget on a bench", caption: "The widget, front view." } as never, admin);
    await svc.upsertFaq(record.id, { question: "Is installation included?", answer: "Installation is quoted separately." }, admin);
    await svc.upsertFaq(record.id, { question: "What colours?", answer: "Black only." }, admin);

    await db.storeCatalogueSlugHistory.create({
      data: { catalogueItemId: record.id, slug: "legacy-printpro", wasPublished: true, retiredAt: new Date(Date.now() - 86_400_000) },
    });
    const slugHistory = await db.storeCatalogueSlugHistory.findMany({ where: { catalogueItemId: record.id } });
    const fresh = await svc.getRecord(record.id);
    const preview = cataloguePreview({ ...fresh!, slugHistory });
    if (preview.shelf !== "products") throw new Error("expected a products preview");
    const json = JSON.stringify(preview);
    expect(json).not.toContain(`DETAILS-MARKER-${t}`);
    expect(json).not.toContain(`SOURCE-MARKER-${t}`);
    expect(json).not.toContain("defaultUnitPrice");
    expect(Object.keys(preview).sort()).toEqual(
      [
        "availability",
        "brand",
        "faqs",
        "model",
        "name",
        "photos",
        "previousSlugs",
        "priceState",
        "publicLongDescription",
        "publicShortDescription",
        "searchTerms",
        "sellingPriceCents",
        "seoDescription",
        "seoTitle",
        "shelf",
        "sku",
        "slug",
        "specs",
        "storeCategorySlug",
        "unit",
      ].sort(),
    );
    expect(preview.slug).toBe(`widget-${seoTag}`);
    expect(preview.seoTitle).toBe(`Widget ${seoTag} — HACIEN`);
    expect(preview.seoDescription).toBe("Buy the widget from HACIEN.");
    expect(preview.searchTerms).toBe("widget, sturdy");
    // FAQs cross as ordered { question, answer } objects only.
    expect(preview.faqs).toEqual([
      { question: "Is installation included?", answer: "Installation is quoted separately." },
      { question: "What colours?", answer: "Black only." },
    ]);
    expect(Object.keys(preview.faqs[0]!).sort()).toEqual(["answer", "question"]);
    // Photos cross as the §6.1 objects — caption and the primary
    // flag travel with the URL; the storage key never does.
    expect(preview.photos).toHaveLength(1);
    expect(Object.keys(preview.photos[0]!).sort()).toEqual(["altText", "caption", "isPrimary", "url"]);
    expect(preview.photos[0]!.caption).toBe("The widget, front view.");
    expect(preview.photos[0]!.isPrimary).toBe(true);
    expect(json).not.toContain("storageKey");
    // previousSlugs crosses under the feed's rule (published,
    // unconsumed, deduped, never the current slug).
    expect(preview.previousSlugs).toEqual(["legacy-printpro"]);

    // The rendered panel carries the new public content — and no
    // marker — for a staff viewer.
    const html = renderToStaticMarkup(
      CataloguePreview({
        preview,
        photos: fresh!.photos.map((ph) => ({ id: ph.id, altText: ph.altText })),
        published: false,
      }),
    );
    expect(html).toContain("Is installation included?");
    expect(html).toContain("Installation is quoted separately.");
    expect(html).toContain(`Widget ${seoTag} — HACIEN`);
    expect(html).toContain("The widget, front view.");
    expect(html).toContain("Main photo");
    expect(html).toContain("legacy-printpro");
    // The slug-less variant of the redirect line must not claim the
    // redirects are live now.
    const slugless = cataloguePreview({ ...fresh!, productSlug: null, slugHistory });
    const sluglessHtml = renderToStaticMarkup(
      CataloguePreview({ preview: slugless, photos: [], published: false }),
    );
    expect(sluglessHtml).toContain("redirect here again once this listing is live");
    expect(sluglessHtml).not.toContain("now redirect here");
    expect(html).not.toContain(`DETAILS-MARKER-${t}`);
    expect(html).not.toContain(`SOURCE-MARKER-${t}`);
  });

  it("caps the FAQ answer and refuses FAQ writes on a Shelf-2 plan", async () => {
    const admin = await makeUser("costs");
    const { record } = await makeProductRecord(admin);
    await expect(svc.upsertFaq(record.id, { question: "Long answer?", answer: "x".repeat(2001) }, admin)).rejects.toThrow(/FAQ answer is too long/);
    const ok = await svc.upsertFaq(record.id, { question: "Long answer?", answer: "x".repeat(2000) }, admin);
    expect(ok.answer.length).toBe(2000);

    const plan = await svc.createRecord({ shelf: "SUBSCRIPTIONS", planName: `E3 Plan ${tag()}` } as never, admin);
    await expect(svc.upsertFaq(plan.id, { question: "Q?", answer: "A." }, admin)).rejects.toThrow(/product listings/);
    await expect(svc.swapFaqOrder(plan.id, "any", "up", admin)).rejects.toThrow(/product listings/);
    // Delete is exempt from the guard: a plan that somehow carries an
    // FAQ row (older data) must always be able to shed it.
    const orphan = await db.storeCatalogueFaq.create({
      data: { catalogueItemId: plan.id, question: "Orphan?", answer: "Left behind.", sortOrder: 0 },
    });
    await svc.deleteFaq(plan.id, orphan.id, admin);
    expect(await db.storeCatalogueFaq.findUnique({ where: { id: orphan.id } })).toBeNull();

    // And the trap cannot form through the shelf switch either: a
    // product record carrying FAQs refuses to become a plan until
    // they are deleted; after deletion the switch goes through.
    const { record: switchable } = await makeProductRecord(admin);
    const faq = await svc.upsertFaq(switchable.id, { question: "Q?", answer: "A." }, admin);
    await expect(
      svc.updateRecord(switchable.id, { shelf: "SUBSCRIPTIONS", itemId: null, planName: `E3 Switched ${tag()}` } as never, admin),
    ).rejects.toThrow(/Delete the FAQs/);
    await svc.deleteFaq(switchable.id, faq.id, admin);
    const switched = await svc.updateRecord(switchable.id, { shelf: "SUBSCRIPTIONS", itemId: null, planName: `E3 Switched ${tag()}` } as never, admin);
    expect(switched.shelf).toBe("SUBSCRIPTIONS");
  });

  it("a published plan with a supplier-naming orphan FAQ: saves refuse until the FAQ is deleted, then they pass", async () => {
    const admin = await makeUser("costs");
    const supplier = await makeSupplier();
    const plan = await svc.createRecord({ shelf: "SUBSCRIPTIONS", planName: `E3 Trapped Plan ${tag()}` } as never, admin);
    // The legacy state, built directly (no service path can create
    // it any more): the plan is published and carries an FAQ naming
    // a supplier.
    await db.storeCatalogueItem.update({ where: { id: plan.id }, data: { publishedAt: new Date() } });
    const orphan = await db.storeCatalogueFaq.create({
      data: { catalogueItemId: plan.id, question: `Is it supplied by ${supplier.name}?`, answer: "Yes.", sortOrder: 0 },
    });
    const orphan2 = await db.storeCatalogueFaq.create({
      data: { catalogueItemId: plan.id, question: `Does ${supplier.name} deliver it?`, answer: "Yes.", sortOrder: 1 },
    });
    // The record save refuses on the scrub, naming the FAQ field...
    await expect(svc.updateRecord(plan.id, { planName: `E3 Trapped Plan Renamed ${tag()}` } as never, admin)).rejects.toThrow(/supplier/i);
    // ...and the delete escape works even with TWO dirty rows: a
    // delete removes public copy, so it is never scrub-refused —
    // deleting either row first leaves the other deletable too.
    await svc.deleteFaq(plan.id, orphan.id, admin);
    expect(await db.storeCatalogueFaq.findUnique({ where: { id: orphan.id } })).toBeNull();
    await svc.deleteFaq(plan.id, orphan2.id, admin);
    expect(await db.storeCatalogueFaq.findUnique({ where: { id: orphan2.id } })).toBeNull();
    // ...and the same save now goes through.
    const saved = await svc.updateRecord(plan.id, { planName: `E3 Trapped Plan Renamed ${tag()}` } as never, admin);
    expect(saved.shelf).toBe("SUBSCRIPTIONS");
  });

  it("an FAQ naming a supplier is refused on a published record (the child scrub covers FAQs)", async () => {
    const admin = await makeUser("costs");
    const supplier = await makeSupplier();
    const slug = `cat-${tag()}`;
    const vocab = await getVocabularyEditorState();
    // The vocabulary is global settings state shared by every suite
    // on this DB: hand back the exact prior list even on failure.
    const priorSlugs = [...vocab.slugs];
    try {
      if (!vocab.slugs.includes(slug)) await saveVocabulary(admin as never, [...vocab.slugs, slug], vocab.baseVersionId);
      const t = tag();
      const item = await db.item.create({
        data: { name: `E3 Scrub Widget ${t}`, brand: "Acme", model: `W-${t}`, category: "Tools", sku: `SKU-${t}`, unit: "pc", kind: "GOODS", active: true },
      });
      const record = await svc.createRecord(
        {
          itemId: item.id,
          publicShortDescription: "A sturdy widget.",
          publicLongDescription: "The long story of the widget.",
          seoTitle: "Widget — HACIEN",
          seoDescription: "Buy the widget from HACIEN.",
          availability: "ORDERABLE",
          priceState: "INDICATIVE",
          sellingPrice: "100.00",
          storeCategorySlug: slug,
          productSlug: `widget-${t}`,
        } as never,
        admin,
      );
      await svc.upsertPhoto(record.id, { storageKey: `c${tag()}${tag()}${tag()}${tag()}`, altText: "The widget on a bench" } as never, admin);
      expect((await svc.explicitPublish(record.id, admin)).published).toBe(true);
      await expect(
        svc.upsertFaq(record.id, { question: `Is it supplied by ${supplier.name}?`, answer: "Yes." }, admin),
      ).rejects.toThrowError(/supplier name/);
      const ok = await svc.upsertFaq(record.id, { question: "Is installation included?", answer: "Quoted separately." }, admin);
      expect(ok.question).toBe("Is installation included?");
      // Reordering the published record's FAQs still works — order
      // is not public copy, and the swap writes its one audit row.
      const second = await svc.upsertFaq(record.id, { question: "What colours?", answer: "Black only." }, admin);
      expect(await svc.swapFaqOrder(record.id, second.id, "up", admin)).toBe(true);
    } finally {
      const now = await getVocabularyEditorState();
      if (now.slugs.join("\n") !== priorSlugs.join("\n")) await saveVocabulary(admin as never, priorSlugs, now.baseVersionId);
    }
  });
});
