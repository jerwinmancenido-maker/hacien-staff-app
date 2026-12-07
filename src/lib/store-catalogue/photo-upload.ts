// Store Catalogue PR 3 — photo upload plumbing (catalogue plan §3.6/§3.8,
// detail plan amendment C3: uploads ONLY in v1 — no external-URL photos).
//
// The file bytes ride the existing business-docs storage machinery:
// UPLOAD_DIR outside the deploy-replaced app dir, "c" + 32-hex storage
// keys, never-overwrite, mode 0600. The mime is SNIFFED from the file's
// magic bytes server-side (PNG / JPEG / WebP, the logo precedent in
// src/lib/print/logo-sniff.ts) — the file name and its extension are
// never trusted. The size cap is the app's uploadMaxBytes() (default
// 10 MB). Every row write goes through the PR 1 service (upsertPhoto /
// deletePhoto), so the published-record guarded-name scrub, the
// exactly-one-primary rule and the primary-promotion on delete all apply.

import { uploadMaxBytes } from "../business-docs/sniff";
import { discardUnreferencedFile, newStorageKey, saveFile } from "../business-docs/storage";
import { sniffLogoMime, type LogoMime } from "../print/logo-sniff";
import { db } from "../db";
import { CatalogueRuleError } from "./errors";
import { storeCatalogueService } from "./service";
import type { CatalogueActor } from "./service";
import type { StoreCataloguePhoto } from "@prisma/client";

/** A refused upload, in plain words. Extends the catalogue rule error
 * so the shared runAction turns it into a form message like every other
 * catalogue refusal. */
export class PhotoUploadError extends CatalogueRuleError {}

export type PhotoUploadCheck = { ok: true; mime: LogoMime } | { ok: false; error: string };

/**
 * Validate an uploaded photo from its BYTES alone. The file name /
 * extension plays no part: a PNG renamed to .jpg still lands as a PNG,
 * and a text file renamed to .png is refused. Pure — unit-testable
 * without a database or a disk.
 */
export function checkCataloguePhotoUpload(file: { size: number }, bytes: Uint8Array): PhotoUploadCheck {
  if (file.size <= 0 || bytes.byteLength === 0) return { ok: false, error: "Pick a photo file to upload." };
  const max = uploadMaxBytes();
  if (file.size > max || bytes.byteLength > max) {
    return { ok: false, error: `The photo is too big. The limit is ${Math.round(max / 1024 / 1024)} MB.` };
  }
  const mime = sniffLogoMime(bytes.subarray(0, 16));
  if (!mime) return { ok: false, error: "That file isn't a real PNG, JPG or WebP photo. Upload the photo file itself." };
  return { ok: true, mime };
}

/**
 * The served-set live test for public photo serving (catalogue plan
 * §3.6/§5.2): the record is published AND its linked Item is active AND
 * its availability is not HIDDEN. A Shelf-2 record has no Item; its
 * publication + availability alone decide. Pure — the gating matrix is
 * unit-testable without a database.
 */
export function isCatalogueRecordLive(record: {
  publishedAt: Date | null;
  availability: string;
  itemId: string | null;
  item: { active: boolean } | null;
}): boolean {
  if (!record.publishedAt) return false;
  if (record.availability === "HIDDEN") return false;
  if (record.itemId != null && record.item?.active !== true) return false;
  return true;
}

/** Load one photo with its record + Item for a serving route. */
export async function loadCataloguePhoto(photoId: string) {
  return db.storeCataloguePhoto.findUnique({
    where: { id: photoId },
    include: { catalogueItem: { include: { item: { select: { active: true } } } } },
  });
}

/**
 * Upload one photo onto a catalogue record: validate the bytes, save the
 * file under a fresh storage key, then write the row through the
 * service. If the service refuses (the published-record scrub, the
 * caption cap, a vanished record), the just-saved file is discarded so
 * no unreferenced file is left behind.
 */
export async function uploadCataloguePhoto(
  recordId: string,
  file: { name: string; size: number; bytes: Uint8Array },
  fields: { altText?: string | null; caption?: string | null },
  actor: CatalogueActor,
): Promise<StoreCataloguePhoto> {
  const check = checkCataloguePhotoUpload(file, file.bytes);
  if (!check.ok) throw new PhotoUploadError(check.error, "photo");
  const key = newStorageKey();
  await saveFile(key, file.bytes);
  try {
    return await storeCatalogueService.upsertPhoto(
      recordId,
      { storageKey: key, mime: check.mime, sizeBytes: file.bytes.byteLength, altText: fields.altText ?? null, caption: fields.caption ?? null },
      actor,
    );
  } catch (e) {
    await discardUnreferencedFile(key);
    throw e;
  }
}

/**
 * Delete one photo through the service (which promotes the next photo
 * by sortOrder when the primary is deleted), then discard its stored
 * file AFTER the row write has committed. A failed discard leaves a
 * harmless unreferenced file — it never blocks the removal.
 */
export async function deleteCataloguePhoto(recordId: string, photoId: string, actor: CatalogueActor): Promise<void> {
  const existing = await db.storeCataloguePhoto.findUnique({ where: { id: photoId }, select: { storageKey: true, catalogueItemId: true } });
  if (!existing || existing.catalogueItemId !== recordId) {
    throw new CatalogueRuleError("That photo no longer exists. Reload and try again.");
  }
  await storeCatalogueService.deletePhoto(recordId, photoId, actor);
  if (existing.storageKey) await discardUnreferencedFile(existing.storageKey).catch(() => undefined);
}
