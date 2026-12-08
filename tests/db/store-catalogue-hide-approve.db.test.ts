// Store Catalogue — the Hide/Unhide approve gate (Release 26 cold-review Major).
//
// PR #533's settled rule: switching off a PUBLISHED listing requires an
// Approver, because it unpublishes the listing. Hide/Unhide bypassed it:
// hideCatalogueAction / unhideCatalogueAction required only edit_data and
// svc.updateRecord had no Approver check on availability transitions, so
// an edit_data-only user could take a published listing off the website
// (Hide stamps a tombstone — the identical website effect to switch-off)
// and could return a published-hidden record INTO the served set
// (Unhide) without the authority publish()/setIntentOff demand.
//
// The gate lives in the SERVICE write path (writeRecord), decided on the
// record's state inside the transaction (publishedAt on the stored
// record), mirroring the #533 shape:
//   (a) setting availability HIDDEN on a PUBLISHED record requires approve;
//   (b) HIDDEN -> a served availability on a PUBLISHED record requires approve;
//   transitions on never-published records stay edit_data, and a no-op
//   transition (already HIDDEN -> HIDDEN) is not gated.
// A refusal writes NOTHING: no state change, no audit row, no stamp, no
// change-feed row.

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
import { hideCatalogueAction, unhideCatalogueAction } from "@/app/(app)/store-catalogue/actions";
import { makeUser, tag } from "./fixtures";

const run = env.hasDb ? describe : describe.skip;

type Actor = { id: string };

async function asUser(kind: "costs" | "staff" | "viewer") {
  actor.user = await makeUser(kind);
  return actor.user as Actor;
}

async function legacyItem(overrides: Record<string, unknown> = {}) {
  const t = tag();
  return db.item.create({
    data: {
      name: `HideGate Widget ${t}`,
      brand: "Acme",
      model: `H-${t}`,
      category: "Tools",
      sku: `HIDEGATE-${t}`,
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

async function publishableItem(actorUser: Actor) {
  const item = await legacyItem();
  const record = await svc.createRecord({ itemId: item.id, ...FULL } as never, actorUser as never);
  await svc.upsertPhoto(record.id, { storageKey: `c${tag()}${tag()}${tag()}${tag()}`, altText: "Front view" }, actorUser as never);
  return { item, record: (await svc.getRecord(record.id))! };
}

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

run("hide/unhide approve gate — the service write path (svc.updateRecord)", () => {
  it("a Staff Hide on a published (served) record is refused — record, stamp, change feed and audit all unchanged", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const { record } = await publishableItem(admin);
    const published = await publishAs(record.id, admin);
    const changesBefore = await changeRows(record.id);
    const auditsBefore = await auditRows(record.id);

    await expect(
      svc.updateRecord(record.id, { availability: "HIDDEN", expectedUpdatedAt: published.updatedAt.toISOString() } as never, staff as never),
    ).rejects.toThrow(/Approver/);

    const fresh = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    expect(fresh.availability).not.toBe("HIDDEN");
    expect(fresh.publishedAt).not.toBeNull();
    expect(fresh.syncSeq).toBe(published.syncSeq); // no stamp
    expect(await changeRows(record.id)).toHaveLength(changesBefore.length); // no tombstone
    expect(await auditRows(record.id)).toHaveLength(auditsBefore.length); // nothing written
  });

  it("an Approver Hide on a published record works end-to-end — hidden, stamped, and the change feed records the served-set exit (tombstone)", async () => {
    const admin = await makeUser("costs");
    const { record } = await publishableItem(admin);
    const published = await publishAs(record.id, admin);

    const updated = await svc.updateRecord(record.id, { availability: "HIDDEN" } as never, admin as never);
    expect(updated.availability).toBe("HIDDEN");
    const fresh = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    expect(fresh.publishedAt).not.toBeNull(); // hide is not unpublish — the listing stays published
    expect(fresh.syncSeq).toBeGreaterThan(published.syncSeq); // the served-set exit stamped
    const changes = await changeRows(record.id);
    const exit = changes[changes.length - 1]!;
    expect(exit.served).toBe(false); // the tombstone the website pull will serve
    expect(exit.syncSeq).toBe(fresh.syncSeq);
  });

  it("a Staff Hide on a never-published record still works — hiding a draft changes nothing public and stays edit_data", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const { record } = await publishableItem(admin);
    expect(record.publishedAt).toBeNull();

    const updated = await svc.updateRecord(record.id, { availability: "HIDDEN" } as never, staff as never);
    expect(updated.availability).toBe("HIDDEN");
  });

  it("a Staff Unhide on a published-hidden record is refused — record, stamp, change feed and audit all unchanged", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const { record } = await publishableItem(admin);
    await publishAs(record.id, admin);
    const hidden = await svc.updateRecord(record.id, { availability: "HIDDEN" } as never, admin as never);
    const changesBefore = await changeRows(record.id);
    const auditsBefore = await auditRows(record.id);

    await expect(
      svc.updateRecord(record.id, { availability: "QUOTE_ONLY", expectedUpdatedAt: hidden.updatedAt.toISOString() } as never, staff as never),
    ).rejects.toThrow(/Approver/);

    const fresh = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    expect(fresh.availability).toBe("HIDDEN");
    expect(fresh.publishedAt).not.toBeNull();
    expect(fresh.syncSeq).toBe(hidden.syncSeq); // no stamp
    expect(await changeRows(record.id)).toHaveLength(changesBefore.length); // no served-set entry
    expect(await auditRows(record.id)).toHaveLength(auditsBefore.length); // nothing written
  });

  it("an Approver Unhide on a published-hidden record returns it to the served set, stamped as served", async () => {
    const admin = await makeUser("costs");
    const { record } = await publishableItem(admin);
    await publishAs(record.id, admin);
    const hidden = await svc.updateRecord(record.id, { availability: "HIDDEN" } as never, admin as never);

    const updated = await svc.updateRecord(record.id, { availability: "QUOTE_ONLY" } as never, admin as never);
    expect(updated.availability).toBe("QUOTE_ONLY");
    const fresh = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    expect(fresh.syncSeq).toBeGreaterThan(hidden.syncSeq);
    const changes = await changeRows(record.id);
    const entry = changes[changes.length - 1]!;
    expect(entry.served).toBe(true); // back in the served set
    expect(entry.syncSeq).toBe(fresh.syncSeq);
  });

  it("a Staff Unhide on a never-published hidden record still works — it was never in the served set", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const { record } = await publishableItem(admin);
    await svc.updateRecord(record.id, { availability: "HIDDEN" } as never, admin as never);

    const updated = await svc.updateRecord(record.id, { availability: "QUOTE_ONLY" } as never, staff as never);
    expect(updated.availability).toBe("QUOTE_ONLY");
    expect(updated.publishedAt).toBeNull();
  });

  it("a no-op Hide (already HIDDEN -> HIDDEN) on a published record is not gated for Staff", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const { record } = await publishableItem(admin);
    await publishAs(record.id, admin);
    await svc.updateRecord(record.id, { availability: "HIDDEN" } as never, admin as never);

    // No transition: HIDDEN -> HIDDEN changes no served state, so the
    // gate must not fire — the Staff call is not refused.
    const result = await svc.updateRecord(record.id, { availability: "HIDDEN" } as never, staff as never);
    expect(result.availability).toBe("HIDDEN");
    expect(result.publishedAt).not.toBeNull();
  });

  it("an editor save (saveWebsiteRecord) that hides a published record is refused for Staff — the gate is in the shared write path, not only the Hide button", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const { record } = await publishableItem(admin);
    await publishAs(record.id, admin);

    await expect(
      svc.saveWebsiteRecord(record.id, { availability: "HIDDEN" } as never, staff as never),
    ).rejects.toThrow(/Approver/);

    const fresh = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    expect(fresh.availability).not.toBe("HIDDEN");
    expect(fresh.publishedAt).not.toBeNull();
  });
});

run("hide/unhide approve gate — the Hide/Unhide actions", () => {
  it("a Staff Hide action on a published record is refused by the service and names the Approver; an Approver Hide works", async () => {
    const admin = await asUser("costs");
    const { record } = await publishableItem(admin);
    await publishAs(record.id, admin);

    await asUser("staff");
    const refused = await hideCatalogueAction(record.id);
    expect(refused.ok).toBeFalsy();
    expect(refused.message).toMatch(/Approver/);
    const still = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    expect(still.availability).not.toBe("HIDDEN");

    await asUser("costs");
    const done = await hideCatalogueAction(record.id);
    expect(done.ok).toBe(true);
    const fresh = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    expect(fresh.availability).toBe("HIDDEN");
  });

  it("a Staff Unhide action on a published-hidden record is refused and names the Approver; an Approver Unhide works", async () => {
    const admin = await asUser("costs");
    const { record } = await publishableItem(admin);
    await publishAs(record.id, admin);
    await svc.updateRecord(record.id, { availability: "HIDDEN" } as never, admin as never);

    await asUser("staff");
    const refused = await unhideCatalogueAction(record.id);
    expect(refused.ok).toBeFalsy();
    expect(refused.message).toMatch(/Approver/);
    const still = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    expect(still.availability).toBe("HIDDEN");

    await asUser("costs");
    const done = await unhideCatalogueAction(record.id);
    expect(done.ok).toBe(true);
    const fresh = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    expect(fresh.availability).toBe("QUOTE_ONLY");
  });

  it("a Staff Hide action on a never-published record still works through the action", async () => {
    const admin = await asUser("costs");
    const { record } = await publishableItem(admin);
    await asUser("staff");
    const res = await hideCatalogueAction(record.id);
    expect(res.ok).toBe(true);
    const fresh = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: record.id } });
    expect(fresh.availability).toBe("HIDDEN");
  });
});
