// Store Catalogue E2 (detail plan §9) — the Item-side surfaces' actions
// (MySQL): the Website panel + Items-list switch actions in
// items/actions.ts, and the create form's Show-on-website switch.
// Follows the item-action.db.test.ts pattern (the ACTION layer is what
// E2 wires; the service state machine itself is covered by the PR 1–4
// suites). Detail plan §5.2: T1/T2/T5 (panel), T6 (list never
// publishes), T7/T8 (the one not-served OFF path), §5.2's list rules
// (record-less ON creates the draft as a human act; SERVICES renders no
// toggle; a deactivated product's ON is refused).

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

import { db } from "@/lib/db";
import { storeCatalogueService as svc } from "@/lib/store-catalogue";
import { saveItem, setItemActiveWithReport } from "@/lib/services/items";
import {
  saveItemAction,
  setItemWebsiteIntentFromListAction,
  setItemWebsiteIntentFromPanelAction,
} from "@/app/(app)/items/actions";
import { makeUser, tag } from "./fixtures";

const run = env.hasDb ? describe : describe.skip;

async function asUser(kind: "costs" | "staff" | "viewer") {
  actor.user = await makeUser(kind);
  return actor.user as { id: string };
}

/** A legacy Item written straight to the DB — no service, so no
 * auto-draft: the record-less state the list/panel ON must handle. */
async function legacyItem(overrides: Record<string, unknown> = {}) {
  const t = tag();
  return db.item.create({
    data: {
      name: `Legacy Widget ${t}`,
      brand: "Acme",
      model: `L-${t}`,
      category: "Tools",
      sku: `LEGACY-${t}`,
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
  storeCategorySlug: "tools",
  seoTitle: "Acme Widget — HACIEN",
  seoDescription: "Buy the Acme widget from HACIEN.",
  availability: "ORDERABLE" as const,
  priceState: "INDICATIVE" as const,
  sellingPrice: "1500.00",
};

/** A gate-clean (publishable) record on a fresh legacy Item. */
async function publishableItem(actorUser: { id: string }) {
  const item = await legacyItem();
  const record = await svc.createRecord({ itemId: item.id, ...FULL } as never, actorUser as never);
  await svc.upsertPhoto(record.id, { storageKey: `c${tag()}${tag()}${tag()}${tag()}`, altText: "Front view" }, actorUser as never);
  return { item, record: (await svc.getRecord(record.id))! };
}

function itemForm(fields: Record<string, string>): FormData {
  const fd = new FormData();
  fd.set("name", fields.name ?? `E2 Item ${tag()}`);
  fd.set("brand", fields.brand ?? "");
  fd.set("model", fields.model ?? "");
  fd.set("category", fields.category ?? "");
  fd.set("sku", fields.sku ?? "");
  fd.set("unit", fields.unit ?? "pc");
  fd.set("kind", fields.kind ?? "GOODS");
  fd.set("details", fields.details ?? "");
  fd.set("defaultUnitPrice", fields.defaultUnitPrice ?? "");
  if (fields.showOnWebsite !== undefined) fd.set("showOnWebsite", fields.showOnWebsite);
  return fd;
}

run("E2 — the Item-side switch actions", () => {
  it("list ON for a record-less GOODS item creates the draft as a human act, intent ON, never published (T6 + §5.2 list rule)", async () => {
    const staff = await asUser("staff");
    const item = await legacyItem();
    const res = await setItemWebsiteIntentFromListAction(item.id, true);
    expect(res.ok).toBe(true);
    const record = await db.storeCatalogueItem.findUnique({ where: { itemId: item.id } });
    expect(record).not.toBeNull();
    expect(record!.showOnWebsite).toBe(true);
    expect(record!.publishedAt).toBeNull();
    // The creation is the ordinary catalogue-create action — a
    // deliberate staff act, human-owned from birth (C7's test).
    const rows = await db.auditLog.findMany({ where: { entityType: "StoreCatalogueItem", entityId: record!.id } });
    expect(rows.map((r) => r.action)).toContain("create");
    expect(rows.map((r) => r.action)).not.toContain("catalogue_auto_draft");
    void staff;
  });

  it("list ON never publishes, even for a gate-clean record and an Approver (T6)", async () => {
    const admin = await asUser("costs");
    const { item, record } = await publishableItem(admin);
    const res = await setItemWebsiteIntentFromListAction(item.id, true);
    expect(res.ok).toBe(true);
    const fresh = await db.storeCatalogueItem.findUnique({ where: { id: record.id } });
    expect(fresh!.showOnWebsite).toBe(true);
    expect(fresh!.publishedAt).toBeNull();
  });

  it("panel ON publishes a gate-clean record in the same action for an Approver (T2)", async () => {
    const admin = await asUser("costs");
    const { item, record } = await publishableItem(admin);
    const res = await setItemWebsiteIntentFromPanelAction(item.id, true);
    expect(res.ok).toBe(true);
    expect(res.message).toMatch(/live/i);
    const fresh = await db.storeCatalogueItem.findUnique({ where: { id: record.id } });
    expect(fresh!.publishedAt).not.toBeNull();
    expect(fresh!.showOnWebsite).toBe(true);
  });

  it("panel ON by Staff leaves a gate-clean record in preparation and says an Approver's save publishes it (T5)", async () => {
    const admin = await makeUser("costs");
    const { item, record } = await publishableItem(admin);
    await asUser("staff");
    const res = await setItemWebsiteIntentFromPanelAction(item.id, true);
    expect(res.ok).toBe(true);
    expect(res.message).toMatch(/Approver/);
    const fresh = await db.storeCatalogueItem.findUnique({ where: { id: record.id } });
    expect(fresh!.showOnWebsite).toBe(true);
    expect(fresh!.publishedAt).toBeNull();
  });

  it("panel ON on an auto-draft with gate items missing lands in preparation with intent ON (T1)", async () => {
    const staff = await asUser("staff");
    const item = await saveItem(null, {
      name: `E2 Draft ${tag()}`,
      brand: "Acme",
      model: "D-1",
      category: "Tools",
      sku: `E2D-${tag()}`,
      unit: "pc",
      kind: "GOODS",
      details: null,
      defaultUnitPrice: null,
    } as never, staff.id);
    const res = await setItemWebsiteIntentFromPanelAction(item.id, true);
    expect(res.ok).toBe(true);
    const record = await db.storeCatalogueItem.findUnique({ where: { itemId: item.id } });
    expect(record!.showOnWebsite).toBe(true);
    expect(record!.publishedAt).toBeNull();
  });

  it("list OFF on a live record unpublishes, clears intent, and stamps the served-set exit (T7)", async () => {
    const admin = await asUser("costs");
    const { item, record } = await publishableItem(admin);
    const pub = await svc.explicitPublish(record.id, admin as never);
    expect(pub.published).toBe(true);
    const before = await db.storeCatalogueItem.findUnique({ where: { id: record.id } });
    const res = await setItemWebsiteIntentFromListAction(item.id, false, "live");
    expect(res.ok).toBe(true);
    const fresh = await db.storeCatalogueItem.findUnique({ where: { id: record.id } });
    expect(fresh!.publishedAt).toBeNull();
    expect(fresh!.showOnWebsite).toBe(false);
    expect(fresh!.syncSeq).toBeGreaterThan(before!.syncSeq);
  });

  it("list OFF on a deactivated product's published record takes the not-served path: publishedAt cleared, slug-history row written, NO stamp (T7/T8 + §5.1 trigger)", async () => {
    const admin = await asUser("costs");
    const { item, record } = await publishableItem(admin);
    const pub = await svc.explicitPublish(record.id, admin as never);
    expect(pub.published).toBe(true);
    const published = await db.storeCatalogueItem.findUnique({ where: { id: record.id } });
    expect(published!.productSlug).toBeTruthy();
    await setItemActiveWithReport(item.id, false, admin.id);
    const deactivated = await db.storeCatalogueItem.findUnique({ where: { id: record.id } });
    expect(deactivated!.publishedAt).not.toBeNull(); // T9: published state preserved
    const res = await setItemWebsiteIntentFromListAction(item.id, false, "not_served_deactivated");
    expect(res.ok).toBe(true);
    const fresh = await db.storeCatalogueItem.findUnique({ where: { id: record.id } });
    expect(fresh!.publishedAt).toBeNull();
    expect(fresh!.showOnWebsite).toBe(false);
    expect(fresh!.syncSeq).toBe(deactivated!.syncSeq); // no stamp — the served state did not change
    const history = await db.storeCatalogueSlugHistory.findMany({ where: { catalogueItemId: record.id } });
    expect(history.map((h) => h.slug)).toContain(published!.productSlug);
  });

  it("a SERVICES item's switch actions refuse in plain words and create nothing", async () => {
    await asUser("staff");
    const item = await legacyItem({ kind: "SERVICES" });
    const res = await setItemWebsiteIntentFromListAction(item.id, true);
    expect(res.ok).toBeFalsy();
    expect(res.message).toMatch(/Services are not store products/);
    expect(await db.storeCatalogueItem.findUnique({ where: { itemId: item.id } })).toBeNull();
  });

  it("ON for a deactivated product is refused and creates nothing — reactivation is the only path back", async () => {
    await asUser("staff");
    const item = await legacyItem({ active: false });
    const res = await setItemWebsiteIntentFromPanelAction(item.id, true);
    expect(res.ok).toBeFalsy();
    expect(res.message).toMatch(/deactivated/);
    expect(await db.storeCatalogueItem.findUnique({ where: { itemId: item.id } })).toBeNull();
  });
});

run("E2 — the create form's Show-on-website switch (§5.2)", () => {
  it("a GOODS create with the switch ON lands intent ON on the auto-draft, unpublished", async () => {
    await asUser("costs");
    const name = `E2 Switched ${tag()}`;
    const res = await saveItemAction(null, {}, itemForm({ name, showOnWebsite: "1" }));
    expect(res.ok).toBe(true);
    const item = await db.item.findFirst({ where: { name } });
    expect(item).not.toBeNull();
    const record = await db.storeCatalogueItem.findUnique({ where: { itemId: item!.id } });
    expect(record).not.toBeNull();
    expect(record!.showOnWebsite).toBe(true);
    expect(record!.publishedAt).toBeNull();
  });

  it("a GOODS create without the switch leaves intent OFF", async () => {
    await asUser("costs");
    const name = `E2 Plain ${tag()}`;
    const res = await saveItemAction(null, {}, itemForm({ name }));
    expect(res.ok).toBe(true);
    const item = await db.item.findFirst({ where: { name } });
    const record = await db.storeCatalogueItem.findUnique({ where: { itemId: item!.id } });
    expect(record!.showOnWebsite).toBe(false);
  });

  it("a SERVICES create with the switch ON creates no record at all", async () => {
    await asUser("costs");
    const name = `E2 Service ${tag()}`;
    const res = await saveItemAction(null, {}, itemForm({ name, kind: "SERVICES", showOnWebsite: "1" }));
    expect(res.ok).toBe(true);
    const item = await db.item.findFirst({ where: { name } });
    expect(item).not.toBeNull();
    expect(await db.storeCatalogueItem.findUnique({ where: { itemId: item!.id } })).toBeNull();
  });
});

run("setIntentOn re-verifies kind and active under the entry lock", () => {
  it("refuses when the Item has become SERVICES since the record was created — intent and disposition untouched", async () => {
    const admin = await asUser("costs");
    const { item, record } = await publishableItem(admin);
    // The kind edit won the race: the Item is SERVICES by the time the
    // switch-ON lands (its retirement already forced intent OFF).
    await db.item.update({ where: { id: item.id }, data: { kind: "SERVICES" } });
    await expect(svc.setIntentOn(record.id, admin as never, { surface: "list" })).rejects.toThrow(
      /Services are not store products/,
    );
    const after = await db.storeCatalogueItem.findUnique({ where: { id: record.id } });
    expect(after?.showOnWebsite).toBe(false);
  });

  it("refuses when the Item has been deactivated — intent untouched", async () => {
    const admin = await asUser("costs");
    const { item, record } = await publishableItem(admin);
    await db.item.update({ where: { id: item.id }, data: { active: false } });
    await expect(svc.setIntentOn(record.id, admin as never, { surface: "list" })).rejects.toThrow(/deactivated/);
    const after = await db.storeCatalogueItem.findUnique({ where: { id: record.id } });
    expect(after?.showOnWebsite).toBe(false);
  });
});

run("switch OFF on a live record is confirmed at submit time (T7)", () => {
  it("an unconfirmed OFF against a NOW-live record changes nothing and arms the confirmation; a confirmed OFF unpublishes", async () => {
    const admin = await asUser("costs");
    const { item, record } = await publishableItem(admin);
    await svc.setIntentOn(record.id, admin as never, { surface: "list" });
    const pub = await svc.explicitPublish(record.id, admin as never);
    expect(pub.published).toBe(true);

    // The stale-render click: OFF with no confirmation — nothing changes.
    const first = await setItemWebsiteIntentFromListAction(item.id, false);
    expect(first.ok).toBeFalsy();
    expect(first.confirmKind).toBe("live");
    const still = await db.storeCatalogueItem.findUnique({ where: { id: record.id } });
    expect(still?.publishedAt).not.toBeNull();
    expect(still?.showOnWebsite).toBe(true);

    // The confirmed second press takes it down.
    const second = await setItemWebsiteIntentFromListAction(item.id, false, "live");
    expect(second.ok).toBe(true);
    const after = await db.storeCatalogueItem.findUnique({ where: { id: record.id } });
    expect(after?.publishedAt).toBeNull();
    expect(after?.showOnWebsite).toBe(false);
  });
});

run("switch OFF confirmation is bound to the kind confirmed (T7)", () => {
  it("a press confirmed as not-served-hidden does NOT take down a record that has since gone live — it re-arms as live", async () => {
    const admin = await asUser("costs");
    const { item, record } = await publishableItem(admin);
    await svc.setIntentOn(record.id, admin as never, { surface: "list" });
    const pub = await svc.explicitPublish(record.id, admin as never);
    expect(pub.published).toBe(true);
    // The record is hidden (the state the user's page showed)…
    await svc.updateRecord(record.id, { availability: "HIDDEN" } as never, admin as never);
    // …then someone un-hides it: it is live and served again.
    await svc.updateRecord(record.id, { availability: "ORDERABLE" } as never, admin as never);

    // The stale press arrives, confirmed against the hidden wording.
    const stale = await setItemWebsiteIntentFromListAction(item.id, false, "not_served_hidden");
    expect(stale.ok).toBeFalsy();
    expect(stale.confirmKind).toBe("live");
    const still = await db.storeCatalogueItem.findUnique({ where: { id: record.id } });
    expect(still?.publishedAt).not.toBeNull();
    expect(still?.showOnWebsite).toBe(true);

    // Confirming against the live wording takes it down.
    const confirmed = await setItemWebsiteIntentFromListAction(item.id, false, "live");
    expect(confirmed.ok).toBe(true);
    const after = await db.storeCatalogueItem.findUnique({ where: { id: record.id } });
    expect(after?.publishedAt).toBeNull();
    expect(after?.showOnWebsite).toBe(false);
  });
});
