// Store Catalogue PR 3 — photos (MySQL): the upload path end to end
// (validation, storage, service writes), primary semantics through the
// upload/delete plumbing, the published-record scrub on upload, the
// staff route's anonymous refusal, the public route's gating matrix,
// and the publish gate passing once a photo with alt text has landed.

import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";

// Uploads for this suite land in a throwaway dir (the storage layer
// reads UPLOAD_DIR at call time, so setting it here is early enough).
const uploadDirForTest = mkdtempSync(path.join(tmpdir(), "catalogue-pr3-uploads-"));
process.env.UPLOAD_DIR = uploadDirForTest;

// No session cookie jar in this harness.
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set: () => undefined, delete: () => undefined }),
  headers: async () => new Headers(),
}));

// The staff route's session is faked at the current-user seam (the
// pattern other route/action suites in this repo use): null = the
// anonymous request every pre-existing leg here runs as; a user row =
// a signed-in request (the m3a leg below).
const sessionActor = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth/current-user", () => ({
  getCurrentUser: async () => sessionActor.user,
}));

import { db } from "@/lib/db";
import { storeCatalogueService as svc } from "@/lib/store-catalogue";
import { CatalogueRuleError } from "@/lib/store-catalogue/errors";
import { deleteCataloguePhoto, uploadCataloguePhoto } from "@/lib/store-catalogue/photo-upload";
import { GET as publicGET } from "@/app/files/store-photo/[id]/route";
import { GET as staffGET } from "@/app/files/catalogue-photo/[id]/route";
import { makeUser, tag } from "./fixtures";
import type { DocActor } from "@/lib/services/quotes";

const hasDb = env.hasDb;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 0, 73, 69, 78, 68]);
const TEXT = new TextEncoder().encode("definitely not a photo");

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

async function makeRecord(actor: DocActor) {
  const t = tag();
  const item = await db.item.create({
    data: { name: `PR3 Widget ${t}`, brand: "Acme", model: `W-${t}`, category: "Tools", sku: `SKU-${t}`, unit: "pc", kind: "GOODS", active: true },
  });
  const record = await svc.createRecord({ itemId: item.id, ...FULL, productSlug: `pr3-widget-${t}` } as never, actor);
  return { item, record };
}

const upload = (recordId: string, actor: DocActor, over: Partial<{ name: string; bytes: Uint8Array; altText: string | null; caption: string | null }> = {}) =>
  uploadCataloguePhoto(recordId, { name: over.name ?? "photo.png", size: (over.bytes ?? PNG).length, bytes: over.bytes ?? PNG }, { altText: over.altText ?? "The widget on a bench", caption: over.caption ?? null }, actor);

async function publicFetch(photoId: string) {
  return publicGET(new NextRequest(`http://localhost/files/store-photo/${photoId}`), { params: Promise.resolve({ id: photoId }) });
}

describe.skipIf(!hasDb)("Store catalogue PR 3 — upload path", () => {
  it("a real PNG upload lands: key format, sniffed mime, file on disk mode 0600, first photo is primary", async () => {
    const admin = await makeUser("costs");
    const { record } = await makeRecord(admin);
    const photo = await upload(record.id, admin);
    expect(photo.storageKey).toMatch(/^c[0-9a-f]{32}$/);
    expect(photo.mime).toBe("image/png");
    expect(photo.sizeBytes).toBe(PNG.length);
    expect(photo.isPrimary).toBe(true);
    const info = await stat(path.join(uploadDirForTest, photo.storageKey!));
    expect(info.mode & 0o777).toBe(0o600);
  });

  it("non-image bytes are refused — no row, no file left behind", async () => {
    const admin = await makeUser("costs");
    const { record } = await makeRecord(admin);
    const filesBefore = (await readdir(uploadDirForTest)).length;
    await expect(upload(record.id, admin, { bytes: TEXT, name: "photo.png" })).rejects.toThrow(/isn't a real PNG/);
    const fresh = await svc.getRecord(record.id);
    expect(fresh!.photos).toHaveLength(0);
    expect((await readdir(uploadDirForTest)).length).toBe(filesBefore);
  });

  it("a spoofed extension is refused and an honest photo under a wrong name still lands (extension never trusted)", async () => {
    const admin = await makeUser("costs");
    const { record } = await makeRecord(admin);
    await expect(upload(record.id, admin, { bytes: TEXT, name: "photo.jpg" })).rejects.toThrow(/isn't a real PNG/);
    const ok = await upload(record.id, admin, { name: "photo.txt" });
    expect(ok.mime).toBe("image/png");
  });

  it("oversize is refused — no row", async () => {
    const admin = await makeUser("costs");
    const { record } = await makeRecord(admin);
    const big = new Uint8Array(10 * 1024 * 1024 + 1);
    big.set(PNG.subarray(0, 8), 0);
    await expect(uploadCataloguePhoto(record.id, { name: "big.png", size: big.length, bytes: big }, { altText: "big" }, admin)).rejects.toThrow(/too big/);
    expect((await svc.getRecord(record.id))!.photos).toHaveLength(0);
  });
});

describe.skipIf(!hasDb)("Store catalogue PR 3 — primary semantics through the plumbing", () => {
  it("exactly one primary; deleting the primary promotes the next by sortOrder and discards its file", async () => {
    const admin = await makeUser("costs");
    const { record } = await makeRecord(admin);
    const p1 = await upload(record.id, admin, { altText: "one" });
    const p2 = await upload(record.id, admin, { altText: "two" });
    const p3 = await upload(record.id, admin, { altText: "three" });
    await svc.upsertPhoto(record.id, { id: p3.id, isPrimary: true }, admin);
    let fresh = await svc.getRecord(record.id);
    expect(fresh!.photos.filter((p) => p.isPrimary).map((p) => p.id)).toEqual([p3.id]);
    await deleteCataloguePhoto(record.id, p3.id, admin);
    fresh = await svc.getRecord(record.id);
    expect(fresh!.photos).toHaveLength(2);
    expect(fresh!.photos.filter((p) => p.isPrimary).map((p) => p.id)).toEqual([p1.id]);
    // The deleted photo's stored file was discarded after commit.
    await expect(stat(path.join(uploadDirForTest, p3.storageKey!))).rejects.toThrow();
    expect(p2.id).not.toBe(p1.id);
  });
});

describe.skipIf(!hasDb)("Store catalogue PR 3 — scrub on upload to a published record", () => {
  it("a guarded term in the caption is refused — no row, no file, no stamp change", async () => {
    const admin = await makeUser("costs");
    const supplier = await db.supplier.create({ data: { name: `Pr3plant ${tag()} Supply`, taxType: "VAT" } });
    const { record } = await makeRecord(admin);
    await upload(record.id, admin);
    const published = await svc.explicitPublish(record.id, admin);
    expect(published.published).toBe(true);
    const before = await svc.getRecord(record.id);
    const filesBefore = (await readdir(uploadDirForTest)).length;
    await expect(upload(record.id, admin, { caption: `Via ${supplier.name}` })).rejects.toThrow(/refused/);
    const after = await svc.getRecord(record.id);
    expect(after!.photos).toHaveLength(before!.photos.length);
    expect(after!.syncSeq).toBe(before!.syncSeq);
    expect((await readdir(uploadDirForTest)).length).toBe(filesBefore);
  });
});

describe.skipIf(!hasDb)("Store catalogue PR 3 — atomic photo reorder (M1) + altText cap (m1)", () => {
  const auditCount = (recordId: string) => db.auditLog.count({ where: { entityType: "StoreCatalogueItem", entityId: recordId } });

  it("swapPhotoOrder swaps sortOrder in ONE mutation: exactly one audit row carrying both photos, syncSeq +1", async () => {
    const admin = await makeUser("costs");
    const { record } = await makeRecord(admin);
    const p1 = await upload(record.id, admin, { altText: "one" });
    const p2 = await upload(record.id, admin, { altText: "two" });
    const p3 = await upload(record.id, admin, { altText: "three" });
    const before = (await svc.getRecord(record.id))!;
    const auditsBefore = await auditCount(record.id);

    const moved = await svc.swapPhotoOrder(record.id, p2.id, "up", admin);
    expect(moved).toBe(true);

    const after = (await svc.getRecord(record.id))!;
    const byId = new Map(after.photos.map((p) => [p.id, p]));
    expect(byId.get(p2.id)!.sortOrder).toBe(0);
    expect(byId.get(p1.id)!.sortOrder).toBe(1);
    expect(byId.get(p3.id)!.sortOrder).toBe(2);
    // The primary flag never moves with a reorder.
    expect(byId.get(p1.id)!.isPrimary).toBe(true);
    // One stamp for the whole swap.
    expect(after.syncSeq).toBe(before.syncSeq + 1n);
    // Exactly one new audit row, and it carries BOTH affected photos.
    expect(await auditCount(record.id)).toBe(auditsBefore + 1);
    const rows = await db.auditLog.findMany({ where: { entityType: "StoreCatalogueItem", entityId: record.id }, orderBy: { at: "desc" }, take: 1 });
    const diff = rows[0]!.after as { photos: Record<string, unknown> };
    expect(Object.keys(diff.photos).sort()).toEqual([p1.id, p2.id].sort());

    // And back down again restores the original order.
    expect(await svc.swapPhotoOrder(record.id, p2.id, "down", admin)).toBe(true);
    const restored = (await svc.getRecord(record.id))!;
    expect(restored.photos.find((p) => p.id === p2.id)!.sortOrder).toBe(1);
  });

  it("a move with no neighbour (first photo up / last photo down) is a sane no-op: false, no audit row, no stamp", async () => {
    const admin = await makeUser("costs");
    const { record } = await makeRecord(admin);
    const p1 = await upload(record.id, admin, { altText: "one" });
    const p2 = await upload(record.id, admin, { altText: "two" });
    const before = (await svc.getRecord(record.id))!;
    const auditsBefore = await auditCount(record.id);
    expect(await svc.swapPhotoOrder(record.id, p1.id, "up", admin)).toBe(false);
    expect(await svc.swapPhotoOrder(record.id, p2.id, "down", admin)).toBe(false);
    const after = (await svc.getRecord(record.id))!;
    expect(after.syncSeq).toBe(before.syncSeq);
    expect(await auditCount(record.id)).toBe(auditsBefore);
    expect(after.photos.find((p) => p.id === p1.id)!.sortOrder).toBe(0);
    expect(after.photos.find((p) => p.id === p2.id)!.sortOrder).toBe(1);
    await expect(svc.swapPhotoOrder(record.id, "no-such-photo", "up", admin)).rejects.toThrow(/no longer exists/);
  });

  it("altText over 300 chars is refused in plain words by upsertPhoto (m1) — no raw MySQL error, no write", async () => {
    const admin = await makeUser("costs");
    const { record } = await makeRecord(admin);
    const photo = await upload(record.id, admin);
    await expect(svc.upsertPhoto(record.id, { id: photo.id, altText: "a".repeat(301) }, admin)).rejects.toThrow(/alt text is too long/);
    const fresh = (await svc.getRecord(record.id))!;
    expect(fresh.photos[0]!.altText).toBe("The widget on a bench");
    // Exactly 300 chars is at the cap and saves.
    const ok = await svc.upsertPhoto(record.id, { id: photo.id, altText: "b".repeat(300) }, admin);
    expect(ok.altText).toHaveLength(300);
  });
});

describe.skipIf(!hasDb)("Store catalogue PR 3 — duplicate sortOrder wedge (M-A) + missing record (m-B)", () => {
  const auditCount = (recordId: string) => db.auditLog.count({ where: { entityType: "StoreCatalogueItem", entityId: recordId } });

  it("delete-middle-then-upload mints max+1: sortOrders stay strictly increasing and unique (M-A root cause)", async () => {
    const admin = await makeUser("costs");
    const { record } = await makeRecord(admin);
    const p1 = await upload(record.id, admin, { altText: "one" });
    const p2 = await upload(record.id, admin, { altText: "two" });
    const p3 = await upload(record.id, admin, { altText: "three" });
    await svc.deletePhoto(record.id, p2.id, admin);
    // Survivors hold 0 and 2 with length 2 — the old length-based
    // default would mint another 2, duplicating p3's sortOrder.
    const p4 = await upload(record.id, admin, { altText: "four" });
    expect(p4.sortOrder).toBe(3);
    const fresh = (await svc.getRecord(record.id))!;
    const orders = fresh.photos.map((p) => p.sortOrder);
    expect(orders).toEqual([0, 2, 3]);
    expect(new Set(orders).size).toBe(orders.length);
    expect(fresh.photos.map((p) => p.id)).toEqual([p1.id, p3.id, p4.id]);
  });

  it("a swap on a deliberately duplicated pair actually inverts the displayed order: true, one audit row, syncSeq +1 (M-A)", async () => {
    const admin = await makeUser("costs");
    const { record } = await makeRecord(admin);
    const p1 = await upload(record.id, admin, { altText: "one" });
    const p2 = await upload(record.id, admin, { altText: "two" });
    const p3 = await upload(record.id, admin, { altText: "three" });
    // Force the wedged state directly: p2 and p3 share sortOrder 1.
    await db.storeCataloguePhoto.update({ where: { id: p2.id }, data: { sortOrder: 1 } });
    await db.storeCataloguePhoto.update({ where: { id: p3.id }, data: { sortOrder: 1 } });
    // Displayed order for the duplicate pair is the (sortOrder, id) order.
    const dupPair = [p2, p3].sort((a, b) => a.id.localeCompare(b.id));
    const firstDup = dupPair[0]!;
    const secondDup = dupPair[1]!;
    const before = (await svc.getRecord(record.id))!;
    expect(before.photos.map((p) => p.id)).toEqual([p1.id, firstDup.id, secondDup.id]);
    const auditsBefore = await auditCount(record.id);

    const moved = await svc.swapPhotoOrder(record.id, secondDup.id, "up", admin);
    expect(moved).toBe(true);

    const after = (await svc.getRecord(record.id))!;
    // The pair really inverted and every sortOrder is sequential/unique.
    expect(after.photos.map((p) => p.id)).toEqual([p1.id, secondDup.id, firstDup.id]);
    expect(after.photos.map((p) => p.sortOrder)).toEqual([0, 1, 2]);
    expect(after.syncSeq).toBe(before.syncSeq + 1n);
    expect(await auditCount(record.id)).toBe(auditsBefore + 1);
  });

  it("swap on a nonexistent record id throws the plain-words rule error, not a raw Prisma P2025 (m-B)", async () => {
    const admin = await makeUser("costs");
    const err = await svc.swapPhotoOrder("no-such-record-id", "any-photo", "up", admin).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CatalogueRuleError);
    expect((err as Error).message).toBe("That catalogue record no longer exists.");
    expect((err as { code?: unknown }).code).not.toBe("P2025");
  });
});

describe.skipIf(!hasDb)("Store catalogue PR 3 — serving routes", () => {
  it("staff route refuses an anonymous request", async () => {
    const admin = await makeUser("costs");
    const { record } = await makeRecord(admin);
    const photo = await upload(record.id, admin);
    const res = await staffGET(new NextRequest(`http://localhost/files/catalogue-photo/${photo.id}`), { params: Promise.resolve({ id: photo.id }) });
    expect(res.status).toBe(401);
  });

  it("staff route serves a signed-in view holder a DRAFT record's photo bytes, with private, no-store (m3a + m4)", async () => {
    const admin = await makeUser("costs");
    const viewer = await makeUser("viewer");
    const { record } = await makeRecord(admin);
    const photo = await upload(record.id, admin);
    // The record is never published — staff still get the bytes.
    sessionActor.user = viewer;
    try {
      const res = await staffGET(new NextRequest(`http://localhost/files/catalogue-photo/${photo.id}`), { params: Promise.resolve({ id: photo.id }) });
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(res.headers.get("content-type")).toBe("image/png");
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
    } finally {
      sessionActor.user = null;
    }
  });

  it("public route gating matrix: live serves with the exact cache header + content type; every other state 404s", async () => {
    const admin = await makeUser("costs");
    const { item, record } = await makeRecord(admin);
    const photo = await upload(record.id, admin);

    // Draft (never published) -> 404
    expect((await publicFetch(photo.id)).status).toBe(404);

    // Publish -> live: 200, exact cache header, sniffed content type, bytes round-trip
    const published = await svc.explicitPublish(record.id, admin);
    expect(published.published).toBe(true);
    const live = await publicFetch(photo.id);
    expect(live.status).toBe(200);
    expect(live.headers.get("cache-control")).toBe("public, max-age=300, must-revalidate");
    expect(live.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await live.arrayBuffer())).toEqual(PNG);

    // Hidden -> 404
    const rec = (await svc.getRecord(record.id))!;
    await svc.updateRecord(record.id, { availability: "HIDDEN", expectedUpdatedAt: rec.updatedAt.toISOString() }, admin);
    expect((await publicFetch(photo.id)).status).toBe(404);
    const rec2 = (await svc.getRecord(record.id))!;
    await svc.updateRecord(record.id, { availability: "ORDERABLE", expectedUpdatedAt: rec2.updatedAt.toISOString() }, admin);
    expect((await publicFetch(photo.id)).status).toBe(200);

    // Deactivated Item -> 404
    await db.item.update({ where: { id: item.id }, data: { active: false } });
    expect((await publicFetch(photo.id)).status).toBe(404);
    await db.item.update({ where: { id: item.id }, data: { active: true } });
    expect((await publicFetch(photo.id)).status).toBe(200);

    // After unpublish -> 404
    await svc.unpublish(record.id, admin);
    expect((await publicFetch(photo.id)).status).toBe(404);

    // Unknown photo id -> 404
    expect((await publicFetch("no-such-photo")).status).toBe(404);
  });

  it("public route: removing one photo 404s it while the record's other photos keep serving (m3b)", async () => {
    const admin = await makeUser("costs");
    const { record } = await makeRecord(admin);
    const p1 = await upload(record.id, admin, { altText: "one" });
    const p2 = await upload(record.id, admin, { altText: "two" });
    const published = await svc.explicitPublish(record.id, admin);
    expect(published.published).toBe(true);
    expect((await publicFetch(p1.id)).status).toBe(200);
    expect((await publicFetch(p2.id)).status).toBe(200);
    await deleteCataloguePhoto(record.id, p1.id, admin);
    expect((await publicFetch(p1.id)).status).toBe(404);
    const still = await publicFetch(p2.id);
    expect(still.status).toBe(200);
    expect(new Uint8Array(await still.arrayBuffer())).toEqual(PNG);
  });

  it("publish gate passes end to end once the uploaded photo + alt text land (draft -> upload -> publish)", async () => {
    const admin = await makeUser("costs");
    const { record } = await makeRecord(admin);
    const blocked = await svc.publishIssues(record.id);
    expect(blocked.blocking.map((i) => i.code)).toContain("photo_missing");
    await upload(record.id, admin, { altText: "The widget, front view" });
    const issues = await svc.publishIssues(record.id);
    expect(issues.blocking.map((i) => i.code)).not.toContain("photo_missing");
    expect(issues.blocking.map((i) => i.code)).not.toContain("primary_photo_alt_missing");
    const result = await svc.explicitPublish(record.id, admin);
    expect(result.published).toBe(true);
  });
});

afterAll(async () => {
  await db.$disconnect().catch(() => undefined);
});
