// Store Catalogue PR 4 — specs / preview / history / Shelf-2 (MySQL):
// spec ordering through the service (add order, atomic swap, reload),
// the highlight cap, the preview separation proof (planted internal
// markers never cross; the projected key set is exactly the §5
// allowlist), the Change history read model (price change who/when/
// old→new, spec + photo changes from the §3.7 child representation,
// the storage key never rendered), the §3.7 redaction proof (the
// planted specSource marker is absent for a view-only user and for
// no viewer at all — in the panel's shaped data AND through the
// shared stripSpecSource layer — and present for an edit_data
// holder), and a consumption Shelf-2 record publishing through the
// guard with its standing warning shown (warnings never block).

import { afterAll, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

import { renderToStaticMarkup } from "react-dom/server";
import { db } from "@/lib/db";
import { storeCatalogueService as svc } from "@/lib/store-catalogue";
import { CatalogueRuleError } from "@/lib/store-catalogue/errors";
import { cataloguePreview } from "@/lib/store-catalogue/preview";
import { getCatalogueHistory } from "@/lib/store-catalogue/history";
import { getVocabularyEditorState, saveVocabulary } from "@/lib/store-catalogue/vocabulary";
import { Activity } from "@/components/Activity";
import { stripSpecSource } from "@/lib/permissions";
import { makeSupplier, makeUser, tag } from "./fixtures";
import type { DocActor } from "@/lib/services/quotes";

const hasDb = env.hasDb;

async function makeProductRecord(actor: DocActor, over: Record<string, unknown> = {}) {
  const t = tag();
  const item = await db.item.create({
    data: {
      name: `PR4 Widget ${t}`,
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

describe.skipIf(!hasDb)("store catalogue PR 4 (db)", () => {
  afterAll(async () => {
    await db.$disconnect();
  });

  it("spec ordering survives save/reload, and the atomic swap moves one step with one audit row", async () => {
    const admin = await makeUser("costs");
    const { record } = await makeProductRecord(admin);
    await svc.upsertSpec(record.id, { label: "Gamma", value: "third" }, admin);
    const alpha = await svc.upsertSpec(record.id, { label: "Alpha", value: "first" }, admin);
    await svc.upsertSpec(record.id, { label: "Beta", value: "second" }, admin);

    let fresh = await svc.getRecord(record.id);
    expect(fresh!.specs.map((s) => s.label)).toEqual(["Gamma", "Alpha", "Beta"]);

    const auditsBefore = await db.auditLog.count({ where: { entityType: "StoreCatalogueItem", entityId: record.id } });
    const seqBefore = fresh!.syncSeq;
    expect(await svc.swapSpecOrder(record.id, alpha.id, "up", admin)).toBe(true);
    fresh = await svc.getRecord(record.id);
    expect(fresh!.specs.map((s) => s.label)).toEqual(["Alpha", "Gamma", "Beta"]);
    // One swap = one audit row, one stamp.
    expect(await db.auditLog.count({ where: { entityType: "StoreCatalogueItem", entityId: record.id } })).toBe(auditsBefore + 1);
    expect(fresh!.syncSeq).toBe(seqBefore + 1n);
    // The swap's audit row carries the §3.7 child representation:
    // exactly the two specs whose positions changed, old → new.
    const swapRow = await db.auditLog.findFirstOrThrow({
      where: { entityType: "StoreCatalogueItem", entityId: record.id, action: "update" },
      orderBy: { at: "desc" },
    });
    const swapAfter = (swapRow.after as { specs: Record<string, { sortOrder: number }> }).specs;
    const swapBefore = (swapRow.before as { specs: Record<string, { sortOrder: number }> }).specs;
    expect(Object.keys(swapAfter).sort()).toEqual([alpha.id, fresh!.specs.find((s) => s.label === "Gamma")!.id].sort());
    expect(swapBefore[alpha.id]!.sortOrder).toBe(1);
    expect(swapAfter[alpha.id]!.sortOrder).toBe(0);
    // Already at the end: no move, no write, no stamp.
    expect(await svc.swapSpecOrder(record.id, alpha.id, "up", admin)).toBe(false);
    fresh = await svc.getRecord(record.id);
    expect(fresh!.syncSeq).toBe(seqBefore + 1n);
    expect(await db.auditLog.count({ where: { entityType: "StoreCatalogueItem", entityId: record.id } })).toBe(auditsBefore + 1);
    // The down direction works too, and the bottom end is a no-op.
    expect(await svc.swapSpecOrder(record.id, alpha.id, "down", admin)).toBe(true);
    fresh = await svc.getRecord(record.id);
    expect(fresh!.specs.map((s) => s.label)).toEqual(["Gamma", "Alpha", "Beta"]);
    const beta = fresh!.specs.find((s) => s.label === "Beta")!;
    const seqAtBottom = fresh!.syncSeq;
    const auditsAtBottom = await db.auditLog.count({ where: { entityType: "StoreCatalogueItem", entityId: record.id } });
    expect(await svc.swapSpecOrder(record.id, beta.id, "down", admin)).toBe(false);
    fresh = await svc.getRecord(record.id);
    expect(fresh!.syncSeq).toBe(seqAtBottom);
    expect(await db.auditLog.count({ where: { entityType: "StoreCatalogueItem", entityId: record.id } })).toBe(auditsAtBottom);
  });

  it("delete-middle-then-add keeps FAQ sortOrders unique too (the same-class fix on upsertFaq)", async () => {
    const admin = await makeUser("costs");
    const { record } = await makeProductRecord(admin);
    await svc.upsertFaq(record.id, { question: "Q1?", answer: "A1." }, admin);
    const q2 = await svc.upsertFaq(record.id, { question: "Q2?", answer: "A2." }, admin);
    await svc.upsertFaq(record.id, { question: "Q3?", answer: "A3." }, admin);
    await svc.deleteFaq(record.id, q2.id, admin);
    await svc.upsertFaq(record.id, { question: "Q4?", answer: "A4." }, admin);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.faqs.map((f) => f.question)).toEqual(["Q1?", "Q3?", "Q4?"]);
    const orders = fresh!.faqs.map((f) => f.sortOrder);
    expect(new Set(orders).size).toBe(orders.length);
  });

  it("delete-middle-then-add keeps spec sortOrders unique and lands the new spec last", async () => {
    const admin = await makeUser("costs");
    const { record } = await makeProductRecord(admin);
    await svc.upsertSpec(record.id, { label: "One", value: "1" }, admin);
    const two = await svc.upsertSpec(record.id, { label: "Two", value: "2" }, admin);
    await svc.upsertSpec(record.id, { label: "Three", value: "3" }, admin);
    await svc.deleteSpec(record.id, two.id, admin);
    await svc.upsertSpec(record.id, { label: "Four", value: "4" }, admin);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.specs.map((s) => s.label)).toEqual(["One", "Three", "Four"]);
    const orders = fresh!.specs.map((s) => s.sortOrder);
    expect(new Set(orders).size).toBe(orders.length);
  });

  it("the highlight cap refuses a fifth highlight on any write path", async () => {
    const admin = await makeUser("costs");
    const { record } = await makeProductRecord(admin);
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const s = await svc.upsertSpec(record.id, { label: `H${i}`, value: `v${i}`, isHighlight: true }, admin);
      ids.push(s.id);
    }
    await expect(svc.upsertSpec(record.id, { label: "H5", value: "v5", isHighlight: true }, admin)).rejects.toThrowError(
      CatalogueRuleError,
    );
    const plain = await svc.upsertSpec(record.id, { label: "Plain", value: "vp" }, admin);
    await expect(
      svc.upsertSpec(record.id, { id: plain.id, label: "Plain", value: "vp", isHighlight: true }, admin),
    ).rejects.toThrowError(/At most 4 specs can be highlights/);
    // Un-highlighting one frees the slot.
    await svc.upsertSpec(record.id, { id: ids[0]!, label: "H0", value: "v0", isHighlight: false }, admin);
    const flipped = await svc.upsertSpec(record.id, { id: plain.id, label: "Plain", value: "vp", isHighlight: true }, admin);
    expect(flipped.isHighlight).toBe(true);
  });

  it("separation proof: the preview contains neither internal marker, and its field set is exactly the allowlist", async () => {
    const admin = await makeUser("costs");
    const { record, t } = await makeProductRecord(admin, {
      publicShortDescription: "A sturdy widget.",
      publicLongDescription: "The long public story.",
      storeCategorySlug: "tools",
      priceState: "INDICATIVE",
      sellingPrice: "1500.00",
    });
    await svc.upsertSpec(record.id, { label: "Weight", value: "2 kg", isHighlight: true }, admin);
    const fresh = await svc.getRecord(record.id);
    const preview = cataloguePreview(fresh!);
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
    if (preview.shelf !== "products") throw new Error("expected a products preview");
    expect(preview.sellingPriceCents).toBe(150000);
    expect(preview.priceState).toBe("indicative");
    expect(preview.specs).toEqual([{ label: "Weight", value: "2 kg", highlight: true }]);
    expect(Object.keys(preview.specs[0]!).sort()).toEqual(["highlight", "label", "value"]);
  });

  it("history shows a price change with who/when/old→new in pesos", async () => {
    const admin = await makeUser("costs");
    const { record } = await makeProductRecord(admin, { priceState: "INDICATIVE", sellingPrice: "1000.00" });
    await svc.updateRecord(record.id, { sellingPrice: "1250.00" }, admin);
    const { rows: history } = await getCatalogueHistory(record.id, admin);
    const priceRow = history.find((row) => row.entries.some((e) => e.label === "Selling price" && e.after != null && e.before != null));
    expect(priceRow).toBeTruthy();
    const entry = priceRow!.entries.find((e) => e.label === "Selling price")!;
    expect(entry.before).toContain("1,000.00");
    expect(entry.after).toContain("1,250.00");
    const adminRow = await db.user.findUniqueOrThrow({ where: { id: admin.id } });
    expect(priceRow!.actorName).toBe(adminRow.name);
    expect(priceRow!.at).toBeInstanceOf(Date);
  });

  it("history renders spec and photo changes from the child representation, never the storage key", async () => {
    const admin = await makeUser("costs");
    const { record } = await makeProductRecord(admin);
    const spec = await svc.upsertSpec(record.id, { label: "Voltage", value: "220V" }, admin);
    await svc.upsertSpec(record.id, { id: spec.id, label: "Voltage", value: "230V" }, admin);
    const storageKey = `c${"0123456789abcdef".repeat(2)}`;
    await svc.upsertPhoto(record.id, { storageKey, altText: "Widget on a bench" }, admin);

    const { rows: history } = await getCatalogueHistory(record.id, admin);
    const json = JSON.stringify(history);
    expect(json).not.toContain(storageKey);
    const specRow = history.find((row) => row.entries.some((e) => e.label.includes("Voltage") && e.before != null));
    expect(specRow).toBeTruthy();
    const specEntry = specRow!.entries.find((e) => e.label.includes("Voltage"))!;
    expect(specEntry.before).toContain("220V");
    expect(specEntry.after).toContain("230V");
    const photoRow = history.find((row) => row.entries.some((e) => e.label.startsWith("Photo")));
    expect(photoRow).toBeTruthy();
    expect(photoRow!.entries.find((e) => e.label.startsWith("Photo"))!.after).toContain("Widget on a bench");
  });

  it("redaction proof: the specSource marker is hidden below edit_data — panel data, shared strip, and no-viewer alike", async () => {
    const admin = await makeUser("costs");
    const viewer = await makeUser("viewer");
    const { record, t } = await makeProductRecord(admin);
    const newCode = `REPLACED-SOURCE-${t}`;
    await svc.updateRecord(record.id, { specSource: newCode }, admin);

    const { rows: forViewer } = await getCatalogueHistory(record.id, viewer);
    const viewerJson = JSON.stringify(forViewer);
    expect(viewerJson).not.toContain(`SOURCE-MARKER-${t}`);
    expect(viewerJson).not.toContain(newCode);
    // The change is still NAMED for the view-only user — as a
    // restricted entry carrying no values.
    const restricted = forViewer.flatMap((r) => r.entries).find((e) => e.label === "Committed source" && e.restricted);
    expect(restricted).toBeTruthy();
    expect(restricted!.before).toBeNull();
    expect(restricted!.after).toBeNull();

    // No viewer at all: the strip still applies (the Activity path
    // renders some pages without a viewer prop).
    const { rows: forNobody } = await getCatalogueHistory(record.id, null);
    expect(JSON.stringify(forNobody)).not.toContain(newCode);

    // The data handed to a renderer is stripped, not just the
    // rendered output: the shared strip on the raw stored row.
    const rawRow = await db.auditLog.findFirstOrThrow({
      where: { entityType: "StoreCatalogueItem", entityId: record.id, action: "update" },
      orderBy: { at: "desc" },
    });
    expect(JSON.stringify(stripSpecSource(rawRow.after, viewer))).not.toContain(newCode);
    expect(JSON.stringify(stripSpecSource(rawRow.after, null))).not.toContain(newCode);
    expect(JSON.stringify(stripSpecSource(rawRow.after, undefined))).not.toContain(newCode);

    // An edit_data holder sees the value.
    const { rows: forAdmin } = await getCatalogueHistory(record.id, admin);
    expect(JSON.stringify(forAdmin)).toContain(newCode);
  });

  it("a consumption Shelf-2 record publishes through the guard with the standing warning shown", async () => {
    const admin = await makeUser("costs");
    const t = tag();
    const record = await svc.createRecord(
      {
        shelf: "SUBSCRIPTIONS",
        planName: `PR4 Metered Plan ${t}`,
        publisher: "Acme Cloud",
        billingShape: "CONSUMPTION",
        priceState: "INDICATIVE",
        sellingPrice: "499.00",
        termOptions: ["monthly"],
        seatsMin: 1,
        seatsMax: 50,
        seatsStep: 1,
        renewalBehaviour: "Renews monthly until cancelled.",
      } as never,
      admin,
    );
    expect(record.itemId).toBeNull();
    expect(record.shelf).toBe("SUBSCRIPTIONS");
    const issues = await svc.publishIssues(record.id);
    expect(issues.blocking).toEqual([]);
    expect(issues.warnings.map((w) => w.code)).toContain("consumption");
    const result = await svc.explicitPublish(record.id, admin);
    expect(result.published).toBe(true);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.publishedAt).not.toBeNull();
    // The subscriptions preview shape is pinned exactly, like the
    // products one.
    const preview = cataloguePreview(fresh!);
    expect(Object.keys(preview).sort()).toEqual(
      [
        "availability",
        "billingShape",
        "photos",
        "planName",
        "priceState",
        "publisher",
        "renewalBehaviour",
        "seats",
        "sellingPriceCents",
        "shelf",
        "specs",
        "termOptions",
      ].sort(),
    );
  });

  it("a spec naming a supplier is refused on a published record (the child scrub covers specs)", async () => {
    const admin = await makeUser("costs");
    const supplier = await makeSupplier();
    const slug = `cat-${tag()}`;
    const vocab = await getVocabularyEditorState();
    // The vocabulary is global settings state shared by every suite on
    // this DB (the hazard pr2's restore discipline names): hand back the
    // exact prior list even if this test fails mid-way, or later suites
    // publish against a vocabulary that no longer holds their slugs.
    const priorSlugs = [...vocab.slugs];
    try {
      if (!vocab.slugs.includes(slug)) await saveVocabulary(admin as never, [...vocab.slugs, slug], vocab.baseVersionId);
      const t = tag();
      const item = await db.item.create({
        data: { name: `PR4 Scrub Widget ${t}`, brand: "Acme", model: `W-${t}`, category: "Tools", sku: `SKU-${t}`, unit: "pc", kind: "GOODS", active: true },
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
      await expect(svc.upsertSpec(record.id, { label: "Source", value: `Supplied by ${supplier.name}` }, admin)).rejects.toThrowError(
        /supplier name/,
      );
      const ok = await svc.upsertSpec(record.id, { label: "Weight", value: "1 kg" }, admin);
      expect(ok.label).toBe("Weight");
    } finally {
      const now = await getVocabularyEditorState();
      if (now.slugs.join("\n") !== priorSlugs.join("\n")) await saveVocabulary(admin as never, priorSlugs, now.baseVersionId);
    }
  });

  it("the shared Activity component renders no specSource marker for a view-only user, nor with no viewer at all", async () => {
    const admin = await makeUser("costs");
    const viewerActor = await makeUser("viewer");
    const viewerRow = await db.user.findUniqueOrThrow({ where: { id: viewerActor.id } });
    const { record, t } = await makeProductRecord(admin);
    // An UPDATE row carrying both the restricted field and a public
    // control value in the same diff: the control proves the row's
    // values really rendered; the marker proves the strip held.
    const newMarker = `REPLACED-SOURCE-${t}`;
    const control = `CONTROL-TEXT-${t}`;
    await svc.updateRecord(record.id, { specSource: newMarker, publicShortDescription: control }, admin);
    const targets = [{ entityType: "StoreCatalogueItem", ids: [record.id] }];
    const forViewer = renderToStaticMarkup(await Activity({ targets, viewer: viewerRow }));
    expect(forViewer).toContain(control);
    expect(forViewer).not.toContain(newMarker);
    expect(forViewer).not.toContain(`SOURCE-MARKER-${t}`);
    const forNobody = renderToStaticMarkup(await Activity({ targets }));
    expect(forNobody).toContain(control);
    expect(forNobody).not.toContain(newMarker);
    // Positive control the other way: an edit_data holder's render
    // DOES carry the value — the strip is permission-shaped, not a
    // blanket removal.
    const forAdmin = renderToStaticMarkup(await Activity({ targets, viewer: admin }));
    expect(forAdmin).toContain(newMarker);
  });

  it("a products record cannot be created without a linked Item", async () => {
    const admin = await makeUser("costs");
    await expect(svc.createRecord({ shelf: "PRODUCTS" } as never, admin)).rejects.toThrowError(CatalogueRuleError);
  });
});
