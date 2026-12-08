// Store Catalogue — the served-OFF approve gate (fix round on PR #532).
//
// The ruling (Jerwin's settled authority, detail plan §5.5: "approve
// publishes/unpublishes"): switching OFF a record whose OFF would
// UNPUBLISH it is an Approver action on EVERY switch surface — the Item
// Website panel, the Items-list quick toggle, and the catalogue-editor
// switch all call the ONE service method (svc.setIntentOff), so the gate
// lives there, decided on the record's state under the entry lock at the
// moment of the write (never a render-time or submit-time snapshot).
//
// The gate fires when the locked record is PUBLISHED (publishedAt set):
// that is exactly the set of OFFs that run the unpublish writes
// (publishedAt cleared + slug-history row, and a stamp when the record
// was being served). A published-but-not-served record (Item
// deactivated, or availability hidden) is inside the gate for the same
// reason the explicit Unpublish primitive already reserves it: its OFF
// cancels the listing's return-to-live. A record that was never
// published (in preparation / draft / intent only) is NOT gated —
// withdrawing intent changes nothing public and stays edit_data.
//
// Shelf-2 is untouched: it has no intent switch at all (setIntentOff
// refuses it in plain words before this gate is reached) and its
// unpublish primitive (svc.unpublish) was already approve-only.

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
import { setItemActiveWithReport } from "@/lib/services/items";
import {
  setItemWebsiteIntentFromListAction,
  setItemWebsiteIntentFromPanelAction,
} from "@/app/(app)/items/actions";
import { setCatalogueIntentAction } from "@/app/(app)/store-catalogue/actions";
import { makeUser, tag } from "./fixtures";

const run = env.hasDb ? describe : describe.skip;

type Actor = { id: string };

async function asUser(kind: "costs" | "staff" | "viewer") {
  actor.user = await makeUser(kind);
  return actor.user as Actor;
}

/** A legacy Item written straight to the DB (mirrors the E2 suite). */
async function legacyItem(overrides: Record<string, unknown> = {}) {
  const t = tag();
  return db.item.create({
    data: {
      name: `OffGate Widget ${t}`,
      brand: "Acme",
      model: `G-${t}`,
      category: "Tools",
      sku: `OFFGATE-${t}`,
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
async function publishableItem(actorUser: Actor) {
  const item = await legacyItem();
  const record = await svc.createRecord({ itemId: item.id, ...FULL } as never, actorUser as never);
  await svc.upsertPhoto(record.id, { storageKey: `c${tag()}${tag()}${tag()}${tag()}`, altText: "Front view" }, actorUser as never);
  return { item, record: (await svc.getRecord(record.id))! };
}

/** Publish a record as an Approver and return the fresh row. */
async function publishAs(recordId: string, admin: Actor) {
  const pub = await svc.explicitPublish(recordId, admin as never);
  expect(pub.published).toBe(true);
  return db.storeCatalogueItem.findUniqueOrThrow({ where: { id: recordId } });
}

async function changeRows(recordId: string) {
  return db.storeCatalogueChange.findMany({ where: { catalogueItemId: recordId }, orderBy: { syncSeq: "asc" } });
}

async function auditRows(recordId: string) {
  return db.auditLog.findMany({ where: { entityType: "StoreCatalogueItem", entityId: recordId } });
}

run("served-OFF approve gate — the service method (svc.setIntentOff)", () => {
  it("a Staff OFF on a served (live) record is refused — record, stamp, change feed and audit all unchanged", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const { record } = await publishableItem(admin);
    const published = await publishAs(record.id, admin);
    const changesBefore = await changeRows(record.id);
    const auditsBefore = await auditRows(record.id);

    await expect(svc.setIntentOff(record.id, staff as never)).rejects.toThrow(/Approver/);

    const fresh = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    expect(fresh.publishedAt).not.toBeNull();
    expect(fresh.showOnWebsite).toBe(true);
    expect(fresh.syncSeq).toBe(published.syncSeq); // no stamp
    expect(await changeRows(record.id)).toHaveLength(changesBefore.length); // no tombstone
    expect(await auditRows(record.id)).toHaveLength(auditsBefore.length); // nothing written
  });

  it("an Approver OFF on a served record unpublishes, stamps, and the change feed records the served-set exit", async () => {
    const admin = await makeUser("costs");
    const { record } = await publishableItem(admin);
    const published = await publishAs(record.id, admin);

    const res = await svc.setIntentOff(record.id, admin as never);
    expect(res.changed).toBe(true);
    const fresh = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    expect(fresh.publishedAt).toBeNull();
    expect(fresh.showOnWebsite).toBe(false);
    expect(fresh.syncSeq).toBeGreaterThan(published.syncSeq); // the served-set exit stamped
    const changes = await changeRows(record.id);
    const exit = changes[changes.length - 1]!;
    expect(exit.served).toBe(false); // the tombstone the website pull will serve
    expect(exit.syncSeq).toBe(fresh.syncSeq);
  });

  it("a Staff OFF on an in-preparation record (intent ON, never published) still works — withdrawing intent is edit_data", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const { record } = await publishableItem(admin);
    await svc.setIntentOn(record.id, staff as never, { surface: "list" });
    const res = await svc.setIntentOff(record.id, staff as never);
    expect(res.changed).toBe(true);
    const fresh = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    expect(fresh.showOnWebsite).toBe(false);
    expect(fresh.publishedAt).toBeNull();
  });

  it("a Staff OFF on a published-but-hidden record is refused — the OFF would unpublish it and cancel its return-to-live", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const { record } = await publishableItem(admin);
    await publishAs(record.id, admin);
    await svc.updateRecord(record.id, { availability: "HIDDEN" } as never, admin as never);

    await expect(svc.setIntentOff(record.id, staff as never)).rejects.toThrow(/Approver/);

    const fresh = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    expect(fresh.publishedAt).not.toBeNull();
    expect(fresh.showOnWebsite).toBe(true);
  });

  it("a Staff OFF on a published record of a deactivated product is refused — reactivation must still be able to bring it back", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const { item, record } = await publishableItem(admin);
    await publishAs(record.id, admin);
    await setItemActiveWithReport(item.id, false, admin.id);
    const deactivated = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    expect(deactivated.publishedAt).not.toBeNull(); // T9: published state preserved

    await expect(svc.setIntentOff(record.id, staff as never)).rejects.toThrow(/Approver/);

    const fresh = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    expect(fresh.publishedAt).not.toBeNull();
    expect(fresh.showOnWebsite).toBe(true);
  });

  it("an Approver OFF on a published-but-not-served record still takes the not-served path (no stamp, slug-history row written)", async () => {
    const admin = await makeUser("costs");
    const { item, record } = await publishableItem(admin);
    const published = await publishAs(record.id, admin);
    await setItemActiveWithReport(item.id, false, admin.id);
    const deactivated = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });

    const res = await svc.setIntentOff(record.id, admin as never);
    expect(res.changed).toBe(true);
    const fresh = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    expect(fresh.publishedAt).toBeNull();
    expect(fresh.showOnWebsite).toBe(false);
    expect(fresh.syncSeq).toBe(deactivated.syncSeq); // no stamp — the served state did not change
    const history = await db.storeCatalogueSlugHistory.findMany({ where: { catalogueItemId: record.id } });
    expect(history.map((h) => h.slug)).toContain(published.productSlug);
  });

  it("the gate is decided on the locked state: a Staff OFF racing an Approver publish never unpublishes a publish that landed", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const { record } = await publishableItem(admin);
    await svc.setIntentOn(record.id, admin as never, { surface: "list" });

    const [off, pub] = await Promise.allSettled([
      svc.setIntentOff(record.id, staff as never),
      svc.explicitPublish(record.id, admin as never),
    ]);
    expect(pub.status).toBe("fulfilled");
    if (off.status === "rejected") expect(String((off as PromiseRejectedResult).reason)).toMatch(/Approver/);
    const pubResult = (pub as PromiseFulfilledResult<{ published: boolean }>).value;
    const fresh = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    if (pubResult.published) {
      // The publish landed. From that moment the record was published,
      // so the Staff OFF — whenever its turn under the entry lock came
      // — could only have been refused: a landed publish is never
      // taken down by a non-Approver.
      expect(off.status).toBe("rejected");
      expect(fresh.publishedAt).not.toBeNull();
      expect(fresh.showOnWebsite).toBe(true);
    } else {
      // The OFF won the lock first and withdrew intent; the publish
      // then re-verified the STORED intent in its own transaction and
      // refused (the settled publish() rule) — so the OFF acted on a
      // record that was never published, which is edit_data territory.
      expect(fresh.publishedAt).toBeNull();
      expect(fresh.showOnWebsite).toBe(false);
    }
  });

  it("Shelf-2 is untouched: setIntentOff still refuses it with the subscription wording, for Staff and Approver alike", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const plan = await svc.createRecord(
      {
        shelf: "SUBSCRIPTIONS",
        itemId: null,
        planName: `Plan ${tag()}`,
        publisher: "Publisher Co",
        billingShape: "FIXED",
        termOptions: ["monthly"],
        priceState: "INDICATIVE",
        sellingPrice: "500.00",
      } as never,
      admin as never,
    );
    await expect(svc.setIntentOff(plan.id, staff as never)).rejects.toThrow(/subscription/i);
    await expect(svc.setIntentOff(plan.id, admin as never)).rejects.toThrow(/subscription/i);
  });
});

run("served-OFF approve gate — the Item-side switch actions (panel + list)", () => {
  it("list surface: a confirmed Staff OFF on a live record is refused by the service and names the Approver", async () => {
    const admin = await asUser("costs");
    const { item, record } = await publishableItem(admin);
    await publishAs(record.id, admin);
    await asUser("staff");
    // "live" is the kind the user confirmed — the submit-time
    // confirmation passes, and the SERVICE's authority gate is what
    // refuses: the decision no longer depends on the stale render.
    const res = await setItemWebsiteIntentFromListAction(item.id, false, "live");
    expect(res.ok).toBeFalsy();
    expect(res.message).toMatch(/Approver/);
    const fresh = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    expect(fresh.publishedAt).not.toBeNull();
    expect(fresh.showOnWebsite).toBe(true);
  });

  it("panel surface: a confirmed Staff OFF on a live record is refused by the service and names the Approver", async () => {
    const admin = await asUser("costs");
    const { item, record } = await publishableItem(admin);
    await publishAs(record.id, admin);
    await asUser("staff");
    const res = await setItemWebsiteIntentFromPanelAction(item.id, false, "live");
    expect(res.ok).toBeFalsy();
    expect(res.message).toMatch(/Approver/);
    const fresh = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    expect(fresh.publishedAt).not.toBeNull();
    expect(fresh.showOnWebsite).toBe(true);
  });

  it("list surface: a Staff OFF on an in-preparation record still works through the action", async () => {
    const admin = await asUser("costs");
    const { item, record } = await publishableItem(admin);
    await svc.setIntentOn(record.id, admin as never, { surface: "list" });
    await asUser("staff");
    const res = await setItemWebsiteIntentFromListAction(item.id, false);
    expect(res.ok).toBe(true);
    const fresh = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    expect(fresh.showOnWebsite).toBe(false);
    expect(fresh.publishedAt).toBeNull();
  });
});

run("served-OFF approve gate — the catalogue-editor switch action", () => {
  it("a Staff OFF on a live record is refused and names the Approver; an Approver OFF unpublishes", async () => {
    const admin = await asUser("costs");
    const { record } = await publishableItem(admin);
    await publishAs(record.id, admin);

    await asUser("staff");
    const refused = await setCatalogueIntentAction(record.id, false);
    expect(refused.ok).toBeFalsy();
    expect(refused.message).toMatch(/Approver/);
    const still = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    expect(still.publishedAt).not.toBeNull();
    expect(still.showOnWebsite).toBe(true);

    await asUser("costs");
    const done = await setCatalogueIntentAction(record.id, false);
    expect(done.ok).toBe(true);
    const fresh = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    expect(fresh.publishedAt).toBeNull();
    expect(fresh.showOnWebsite).toBe(false);
  });

  it("a Staff OFF on an in-preparation record still works through the editor switch", async () => {
    const admin = await asUser("costs");
    const { record } = await publishableItem(admin);
    // The list surface flips intent only — a panel-surface ON by an
    // Approver would completion-publish this gate-clean record, and
    // the leg below is about a record that was never published.
    await svc.setIntentOn(record.id, admin as never, { surface: "list" });
    await asUser("staff");
    const res = await setCatalogueIntentAction(record.id, false);
    expect(res.ok).toBe(true);
    const fresh = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    expect(fresh.showOnWebsite).toBe(false);
    expect(fresh.publishedAt).toBeNull();
  });
});
