// Store Catalogue PR 2 — the screen's data layer (MySQL).
// Covers, at the layer the actions call:
//  - the permission matrix (Staff edits but cannot publish, keep firm,
//    or edit the vocabulary; Approver can) — plan §6 PR 2;
//  - the Category vocabulary editor: an Approver's edit persists in the
//    settings store, writes exactly ONE audit row (the wrapper's
//    "Settings" row — no second catalogue-entity row, §3.7), the gate
//    reads the edited list, a stale save refuses with the settings
//    conflict message and writes nothing;
//  - the vocabulary HISTORY view (build-phase obligation, plan §8 m3):
//    after an Approver's edit, the history lists that version with the
//    added/retired slugs derived from its before/after;
//  - the collision chip: a force-unpublished record derives the chip,
//    re-publish clears it (§4.2);
//  - the worklist: the default view excludes ignored drafts, bulk
//    dismiss ignores many at once, and the times-quoted / last-quoted
//    prioritisation aggregate counts only SENT/WON/LOST quotes (§4);
//  - publish refusal pre-PR-3 presents the photo blocking issue.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

import { db } from "@/lib/db";
import { getSettingsSnapshot } from "@/lib/settings";
import { storeCatalogueService as svc } from "@/lib/store-catalogue";
import { getVocabularyEditorState, listVocabularyHistory, saveVocabulary } from "@/lib/store-catalogue/vocabulary";
import { getCatalogueEditData, listCatalogueRows } from "@/lib/store-catalogue/views";
import { setItemActiveWithReport } from "@/lib/services/items";
import { makeCustomer, makeUser, tag } from "./fixtures";
import type { DocActor } from "@/lib/services/quotes";

const hasDb = env.hasDb;

async function makeItem(overrides: Record<string, unknown> = {}) {
  const t = tag();
  return db.item.create({
    data: {
      name: `PR2 Widget ${t}`,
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
  publicLongDescription: "The long story of the widget.",
  seoTitle: "Acme Widget — HACIEN",
  seoDescription: "Buy the Acme widget from HACIEN.",
  availability: "ORDERABLE" as const,
  priceState: "INDICATIVE" as const,
  sellingPrice: "1500.00",
};

async function publishableRecord(actor: DocActor, category: string, itemOverrides: Record<string, unknown> = {}) {
  const item = await makeItem(itemOverrides);
  const record = await svc.createRecord(
    { itemId: item.id, ...FULL, storeCategorySlug: category, productSlug: `widget-${tag()}` } as never,
    actor,
  );
  await svc.upsertPhoto(
    record.id,
    { storageKey: `c${tag()}${tag()}${tag()}${tag()}`, altText: "The widget on a bench", mime: "image/jpeg" },
    actor,
  );
  return { item, record: (await svc.getRecord(record.id))! };
}


/** The vocabulary is global settings state shared by every suite on
 * this DB: start from the empty list (gate = presence + format only)
 * and always hand it back empty. */
async function restoreEmptyVocabulary(actor: DocActor) {
  const state = await getVocabularyEditorState();
  if (state.slugs.length > 0) await saveVocabulary(actor, [], state.baseVersionId);
}

beforeAll(async () => {
  if (!hasDb) return;
  const admin = await makeUser("costs");
  await restoreEmptyVocabulary(admin);
});

describe.skipIf(!hasDb)("Store catalogue PR 2 — permission matrix", () => {
  it("Staff can edit a record but cannot publish it; an Approver can publish", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const { record } = await publishableRecord(admin, `cat-${tag()}`);

    const edited = await svc.updateRecord(record.id, { publicShortDescription: "Edited by staff." }, staff);
    expect(edited.publicShortDescription).toBe("Edited by staff.");

    const staffPublish = await svc.explicitPublish(record.id, staff);
    expect(staffPublish.published).toBe(false);
    if (!staffPublish.published) expect(staffPublish.reason).toMatch(/Approver/);

    const approverPublish = await svc.explicitPublish(record.id, admin);
    expect(approverPublish.published).toBe(true);
  });

  it("Staff editing any field of an already-FIRM record is refused (keep-firm needs approve)", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const item = await makeItem();
    const firm = await svc.createRecord(
      { itemId: item.id, sellingPrice: "100.00", priceState: "FIRM", specSource: "supplier list A" },
      admin,
    );
    await expect(
      svc.updateRecord(firm.id, { publicShortDescription: "A staff touch that keeps the record firm." }, staff),
    ).rejects.toThrow(/Only an Approver can set or keep a firm price/);
    // The same edit by an Approver lands.
    const edited = await svc.updateRecord(firm.id, { publicShortDescription: "Approver edit." }, admin);
    expect(edited.publicShortDescription).toBe("Approver edit.");
  });

  it("a price above the outlier bound is refused without the confirmed flag and accepted with it", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    await expect(
      svc.createRecord({ itemId: item.id, sellingPrice: "1500000.00", priceState: "INDICATIVE" }, admin),
    ).rejects.toThrow(/1,000,000|second look|confirm/i);
    const ok = await svc.createRecord(
      { itemId: item.id, sellingPrice: "1500000.00", priceState: "INDICATIVE", priceConfirmed: true },
      admin,
    );
    expect(ok.sellingPrice?.toFixed(2)).toBe("1500000.00");
  });
});

describe.skipIf(!hasDb)("Store catalogue PR 2 — vocabulary editor + history view", () => {
  it("an Approver's edit persists, writes exactly one Settings audit row, and the history view derives added/retired slugs", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const kept = `kept-${tag()}`;
    const addedSlug = `added-${tag()}`;
    const retiredSlug = `retired-${tag()}`;

    // Staff cannot edit the vocabulary (action-layer helper check).
    const state0 = await getVocabularyEditorState();
    await expect(saveVocabulary(staff, [...state0.slugs, addedSlug], state0.baseVersionId)).rejects.toThrow(/Approver/);

    const settingsAuditsBefore = await db.auditLog.count({ where: { entityType: "Settings", action: "settings_change" } });

    // Edit 1: add two slugs.
    const state1 = await getVocabularyEditorState();
    const save1 = await saveVocabulary(admin, [...state1.slugs, kept, retiredSlug], state1.baseVersionId);
    expect(save1.changed).toBe(true);

    // Exactly one new audit row, and it is the wrapper's Settings row —
    // no second catalogue-entity audit row exists (§3.7).
    const settingsAuditsAfter1 = await db.auditLog.count({ where: { entityType: "Settings", action: "settings_change" } });
    expect(settingsAuditsAfter1).toBe(settingsAuditsBefore + 1);
    expect(await db.auditLog.count({ where: { entityType: "StoreCatalogueVocabulary" } })).toBe(0);

    // Edit 2: retire one, add one.
    const state2 = await getVocabularyEditorState();
    const save2 = await saveVocabulary(
      admin,
      state2.slugs.filter((s) => s !== retiredSlug).concat(addedSlug),
      state2.baseVersionId,
    );
    expect(save2.changed).toBe(true);

    // The history view lists both versions with derived added/retired.
    const history = await listVocabularyHistory(200);
    const v2 = history.find((h) => h.version === save2.version);
    expect(v2).toBeTruthy();
    expect(v2!.added).toContain(addedSlug);
    expect(v2!.retired).toContain(retiredSlug);
    expect(v2!.createdById).toBe(admin.id);
    const v1 = history.find((h) => h.version === save1.version);
    expect(v1).toBeTruthy();
    expect(v1!.added).toEqual(expect.arrayContaining([kept, retiredSlug]));

    // The publication gate reads the edited list: a record on the added
    // slug publishes; a record on the retired slug is refused.
    const onAdded = await publishableRecord(admin, addedSlug);
    expect((await svc.explicitPublish(onAdded.record.id, admin)).published).toBe(true);
    const onRetired = await publishableRecord(admin, retiredSlug);
    const refused = await svc.explicitPublish(onRetired.record.id, admin);
    expect(refused.published).toBe(false);
    if (!refused.published) expect(refused.reason).toMatch(/not in the governed category list/);

    await restoreEmptyVocabulary(admin);
  });

  it("a stale vocabulary save refuses with the settings conflict message and writes nothing", async () => {
    const admin = await makeUser("costs");
    const state = await getVocabularyEditorState();
    // An intervening settings save moves the version.
    const intervening = await getVocabularyEditorState();
    await saveVocabulary(admin, [...intervening.slugs, `mid-${tag()}`], intervening.baseVersionId);
    const snapshotBefore = await getSettingsSnapshot();
    await expect(saveVocabulary(admin, [...state.slugs, `stale-${tag()}`], state.baseVersionId)).rejects.toThrow(
      /Settings were changed by someone else\. Reload the page and try again\./,
    );
    const snapshotAfter = await getSettingsSnapshot();
    expect(snapshotAfter.versionId).toBe(snapshotBefore.versionId);
    expect(snapshotAfter.settings.storeCatalogue.categoryVocabulary).not.toContain(expect.stringMatching(/^stale-/));

    await restoreEmptyVocabulary(admin);
  });
});

describe.skipIf(!hasDb)("Store catalogue PR 2 — collision chip", () => {
  it("a force-unpublished record shows the chip; re-publish clears it", async () => {
    const admin = await makeUser("costs");
    const cat = `cat-${tag()}`;
    const victim = await publishableRecord(admin, cat);
    expect((await svc.explicitPublish(victim.record.id, admin)).published).toBe(true);

    // Deactivate the victim's Item, then a legacy duplicate-SKU Item
    // (written directly — the service refuses to mint one) takes the SKU
    // in the served set.
    await setItemActiveWithReport(victim.item.id, false, admin.id);
    const dupeItem = await makeItem({ sku: victim.item.sku });
    const dupeRecord = await svc.createRecord(
      { itemId: dupeItem.id, ...FULL, storeCategorySlug: cat, productSlug: `widget-${tag()}` } as never,
      admin,
    );
    await svc.upsertPhoto(
      dupeRecord.id,
      { storageKey: `c${tag()}${tag()}${tag()}${tag()}`, altText: "The dupe widget", mime: "image/jpeg" },
      admin,
    );
    expect((await svc.explicitPublish(dupeRecord.id, admin)).published).toBe(true);

    // Reactivating the victim force-unpublishes its record.
    const report = await setItemActiveWithReport(victim.item.id, true, admin.id);
    expect(report.forcedUnpublish?.catalogueItemId).toBe(victim.record.id);

    const withChip = await getCatalogueEditData(victim.record.id);
    expect(withChip?.collisionChip?.holderId).toBe(dupeRecord.id);

    // An ordinary edit does not clear the chip.
    await svc.updateRecord(victim.record.id, { publicShortDescription: "Still chipped." }, admin);
    const afterEdit = await getCatalogueEditData(victim.record.id);
    expect(afterEdit?.collisionChip?.holderId).toBe(dupeRecord.id);

    // Re-publish (after the holder leaves the served set) clears it.
    await svc.unpublish(dupeRecord.id, admin);
    expect((await svc.explicitPublish(victim.record.id, admin)).published).toBe(true);
    const cleared = await getCatalogueEditData(victim.record.id);
    expect(cleared?.collisionChip).toBeNull();
  });
});

describe.skipIf(!hasDb)("Store catalogue PR 2 — worklist", () => {
  it("the default worklist view excludes ignored drafts; bulk dismiss ignores many; the quote aggregate counts SENT/WON/LOST only", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const cat = `cat-${tag()}`;

    const draftA = await publishableRecord(admin, cat);
    const draftB = await publishableRecord(admin, cat);
    const draftC = await publishableRecord(admin, cat);

    // Quote signals: two SENT lines + one DRAFT line for draftA's Item.
    const customer = await makeCustomer();
    const snapshot = await getSettingsSnapshot();
    const mkQuote = async (status: "SENT" | "DRAFT", date: Date) => {
      const quote = await db.quote.create({
        data: {
          number: `Q-PR2-${tag()}`,
          customerId: customer.id,
          date,
          validUntil: date,
          status,
          settingsVersionId: snapshot.versionId,
          withholding: [],
          createdById: admin.id,
          updatedById: admin.id,
        },
      });
      await db.quoteItem.create({
        data: {
          quoteId: quote.id,
          sortOrder: 0,
          description: draftA.item.name,
          kind: "GOODS",
          qty: 1,
          unit: "pc",
          itemId: draftA.item.id,
          unitPrice: 100,
          total: 100,
        },
      });
      return quote;
    };
    await mkQuote("SENT", new Date("2026-11-01T00:00:00Z"));
    await mkQuote("SENT", new Date("2026-12-01T00:00:00Z"));
    await mkQuote("DRAFT", new Date("2026-12-05T00:00:00Z"));

    const worklist = await svc.listDraftWorklist();
    const aggA = worklist.find((w) => w.record.id === draftA.record.id);
    expect(aggA?.timesQuoted).toBe(2);
    expect(aggA?.lastQuotedAt?.toISOString()).toBe("2026-12-01T00:00:00.000Z");

    // Ignore draftB with a reason: it leaves the default worklist view.
    await svc.setDisposition(draftB.record.id, { ignored: true, reason: "One-off project material" }, staff);
    const defaultRows = await listCatalogueRows({ worklist: true });
    expect(defaultRows.map((r) => r.record.id)).toContain(draftA.record.id);
    expect(defaultRows.map((r) => r.record.id)).not.toContain(draftB.record.id);
    const withIgnored = await listCatalogueRows({ worklist: true, includeIgnored: true });
    expect(withIgnored.map((r) => r.record.id)).toContain(draftB.record.id);

    // Bulk dismiss ignores draftA + draftC with one reason.
    const dismissed = await svc.bulkDismiss([draftA.record.id, draftC.record.id], "Never sold separately", staff);
    expect(dismissed).toBe(2);
    const afterBulk = await listCatalogueRows({ worklist: true });
    expect(afterBulk.map((r) => r.record.id)).not.toContain(draftA.record.id);
    expect(afterBulk.map((r) => r.record.id)).not.toContain(draftC.record.id);

    // Un-ignore brings a draft back into the default view.
    await svc.setDisposition(draftA.record.id, { ignored: false }, staff);
    const restored = await listCatalogueRows({ worklist: true });
    expect(restored.map((r) => r.record.id)).toContain(draftA.record.id);
  });

  it("switching intent ON on an ignored draft resets its disposition to in-preparation", async () => {
    const admin = await makeUser("costs");
    const { record } = await publishableRecord(admin, `cat-${tag()}`);
    await svc.setDisposition(record.id, { ignored: true, reason: "Duplicate of another listing" }, admin);
    await svc.setIntentOn(record.id, admin, { surface: "list" });
    const after = await svc.getRecord(record.id);
    expect(after?.draftDisposition).toBe("in_preparation");
    expect(after?.ignoreReason).toBeNull();
  });
});

describe.skipIf(!hasDb)("Store catalogue PR 2 — publish refusal pre-PR-3", () => {
  it("a record with no photo is refused at publish with the photo blocking issue named", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const record = await svc.createRecord(
      { itemId: item.id, ...FULL, storeCategorySlug: `cat-${tag()}`, productSlug: `widget-${tag()}` } as never,
      admin,
    );
    const issues = await svc.publishIssues(record.id);
    expect(issues.blocking.map((i) => i.code)).toContain("photo_missing");
    const result = await svc.explicitPublish(record.id, admin);
    expect(result.published).toBe(false);
    if (!result.published) expect(result.reason).toMatch(/photo/i);
  });
});

afterAll(async () => {
  if (hasDb) {
    const admin = await makeUser("costs");
    await restoreEmptyVocabulary(admin);
  }
  await db.$disconnect();
});

// ---------------------------------------------------------------------------
// Review round 1 (PR #523) — DB pins for the fix round.
// ---------------------------------------------------------------------------

import { listNotYetCatalogued, listingState } from "@/lib/store-catalogue/views";

describe.skipIf(!hasDb)("Store catalogue PR 2 — review round 1: Shelf-2 intent switch", () => {
  it("intent writes on a Shelf-2 (itemId = null) record are refused in plain words, and a Staff user cannot unpublish it through any path", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const plan = await svc.createRecord(
      { shelf: "SUBSCRIPTIONS", itemId: null, planName: `Plan ${tag()}`, publisher: "Publisher Co", billingShape: "FIXED", termOptions: ["monthly"], priceState: "INDICATIVE", sellingPrice: "500.00" } as never,
      admin,
    );
    await expect(svc.setIntentOn(plan.id, admin, { surface: "panel" })).rejects.toThrow(/switch|Shelf-2|subscription/i);
    await expect(svc.setIntentOff(plan.id, admin)).rejects.toThrow(/switch|Shelf-2|subscription/i);

    expect((await svc.publish(plan.id, admin)).published).toBe(true);
    // Staff through the intent path: refused (no switch exists for Shelf-2).
    await expect(svc.setIntentOff(plan.id, staff)).rejects.toThrow(/switch|Shelf-2|subscription/i);
    // Staff through the deliberate unpublish path: approve-only.
    await expect(svc.unpublish(plan.id, staff)).rejects.toThrow(/Approver/);
    const fresh = await svc.getRecord(plan.id);
    expect(fresh?.publishedAt).not.toBeNull();
    // An Approver CAN unpublish a Shelf-2 record through publish/unpublish alone.
    expect((await svc.unpublish(plan.id, admin)).changed).toBe(true);
  });

  it("listingState for a Shelf-2 record uses published / draft wording", async () => {
    const admin = await makeUser("costs");
    const plan = await svc.createRecord(
      { shelf: "SUBSCRIPTIONS", itemId: null, planName: `Plan ${tag()}`, publisher: "Publisher Co", billingShape: "FIXED", termOptions: ["monthly"], priceState: "INDICATIVE", sellingPrice: "500.00" } as never,
      admin,
    );
    expect(listingState(plan, null).label).toBe("Draft");
    await svc.publish(plan.id, admin);
    const published = await svc.getRecord(plan.id);
    expect(listingState(published!, null).label).toBe("Published");
  });
});

describe.skipIf(!hasDb)("Store catalogue PR 2 — review round 1: Start race + SERVICES/inactive", () => {
  it("duplicate Start (concurrent + sequential) yields exactly one record and a graceful outcome for the loser", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const [a, b] = await Promise.all([
      svc.createRecord({ itemId: item.id }, admin),
      svc.createRecord({ itemId: item.id }, admin),
    ]);
    expect(a.id).toBe(b.id);
    const again = await svc.createRecord({ itemId: item.id }, admin);
    expect(again.id).toBe(a.id);
    expect(await db.storeCatalogueItem.count({ where: { itemId: item.id } })).toBe(1);
  });

  it("starting an entry for a missing Item is a plain-words refusal, not a raw FK error", async () => {
    const admin = await makeUser("costs");
    await expect(svc.createRecord({ itemId: "no-such-item-id" }, admin)).rejects.toThrow(/no longer exists|not found/i);
  });

  it("createRecord refuses a SERVICES Item, and the not-yet-catalogued list offers neither SERVICES nor inactive Items", async () => {
    const admin = await makeUser("costs");
    const serviceItem = await makeItem({ kind: "SERVICES" });
    await expect(svc.createRecord({ itemId: serviceItem.id }, admin)).rejects.toThrow(/Services/);
    const inactiveItem = await makeItem({ active: false });
    const goodsItem = await makeItem();
    const notYet = await listNotYetCatalogued();
    const ids = notYet.map((i) => i.id);
    expect(ids).not.toContain(serviceItem.id);
    expect(ids).not.toContain(inactiveItem.id);
    expect(ids).toContain(goodsItem.id);
  });
});

describe.skipIf(!hasDb)("Store catalogue PR 2 — review round 1: disposition, long cap, unhide evidence", () => {
  it("ignoring a PUBLISHED record is refused (disposition is a draft-worklist tool)", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const { record } = await publishableRecord(admin, `cat-${tag()}`);
    expect((await svc.explicitPublish(record.id, admin)).published).toBe(true);
    await expect(svc.setDisposition(record.id, { ignored: true, reason: "Not needed" }, staff)).rejects.toThrow(/published/i);
    await expect(svc.bulkDismiss([record.id], "Not needed", staff)).rejects.toThrow(/published/i);
    const fresh = await svc.getRecord(record.id);
    expect(fresh?.draftDisposition).toBe("in_preparation");
  });

  it("publicLongDescription is capped at 4,000 characters: at the cap saves, over the cap is refused", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const atCap = await svc.createRecord({ itemId: item.id, publicLongDescription: "x".repeat(4000) }, admin);
    expect(atCap.publicLongDescription).toHaveLength(4000);
    const item2 = await makeItem();
    await expect(svc.createRecord({ itemId: item2.id, publicLongDescription: "x".repeat(4001) }, admin)).rejects.toThrow(
      /long description.*(too long|4,?000)/i,
    );
  });

  it("chip edge evidence: an unhide while the Item is deactivated is refused by the full publishIssues re-check, so no served-set entry is recorded", async () => {
    const admin = await makeUser("costs");
    const { item, record } = await publishableRecord(admin, `cat-${tag()}`);
    expect((await svc.explicitPublish(record.id, admin)).published).toBe(true);
    const hidden = await svc.updateRecord(record.id, { availability: "HIDDEN" }, admin);
    expect(hidden.availability).toBe("HIDDEN");
    await db.item.update({ where: { id: item.id }, data: { active: false } });
    await expect(svc.updateRecord(record.id, { availability: "QUOTE_ONLY" }, admin)).rejects.toThrow(/deactivated/i);
    const fresh = await svc.getRecord(record.id);
    expect(fresh?.availability).toBe("HIDDEN");
    expect(fresh?.publishedAt).not.toBeNull();
  });
});

describe.skipIf(!hasDb)("Store catalogue PR 2 — review round 1: revalidation filter + stale form", () => {
  const DAY = 24 * 60 * 60 * 1000;

  it("a non-price edit does NOT reset the due clock; a price-bearing change does", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const record = await svc.createRecord(
      { itemId: item.id, sellingPrice: "1500.00", priceState: "INDICATIVE" },
      admin,
    );
    // Age every audit row (incl. the price-bearing create) by 40 days.
    await db.auditLog.updateMany({
      where: { entityType: "StoreCatalogueItem", entityId: record.id },
      data: { at: new Date(Date.now() - 40 * DAY) },
    });
    await svc.updateRecord(record.id, { publicShortDescription: "A non-price edit." }, admin);
    let rows = await listCatalogueRows({});
    let row = rows.find((r) => r.record.id === record.id);
    expect(row?.priceDueForRevalidation).toBe(true);
    expect(row?.lastPriceChangeAt).not.toBeNull();
    expect(Date.now() - row!.lastPriceChangeAt!.getTime()).toBeGreaterThan(39 * DAY);

    await svc.updateRecord(record.id, { sellingPrice: "2000.00" }, admin);
    rows = await listCatalogueRows({});
    row = rows.find((r) => r.record.id === record.id);
    expect(row?.priceDueForRevalidation).toBe(false);
  });

  it("createdAt fallback + the 30-day boundary: due at 31 days, not due at 29", async () => {
    const mk = async (ageDays: number) => {
      const item = await makeItem();
      const at = new Date(Date.now() - ageDays * DAY);
      return db.storeCatalogueItem.create({
        data: {
          itemId: item.id,
          shelf: "PRODUCTS",
          priceState: "INDICATIVE",
          sellingPrice: "100.00",
          availability: "QUOTE_ONLY",
          createdAt: at,
          updatedAt: at,
        },
      });
    };
    const old = await mk(31);
    const young = await mk(29);
    const rows = await listCatalogueRows({});
    expect(rows.find((r) => r.record.id === old.id)?.priceDueForRevalidation).toBe(true);
    expect(rows.find((r) => r.record.id === old.id)?.lastPriceChangeAt).toBeNull();
    expect(rows.find((r) => r.record.id === young.id)?.priceDueForRevalidation).toBe(false);
  });

  it("the edit form's expectedUpdatedAt round-trip: a stale form submit is refused with the stale message", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem();
    const record = await svc.createRecord({ itemId: item.id }, admin);
    const staleToken = record.updatedAt.toISOString();
    await svc.updateRecord(record.id, { publicShortDescription: "Someone else saved first." }, admin);
    await expect(
      svc.updateRecord(record.id, { publicShortDescription: "Stale form save.", expectedUpdatedAt: staleToken }, admin),
    ).rejects.toThrow(/changed by someone else/);
  });
});
