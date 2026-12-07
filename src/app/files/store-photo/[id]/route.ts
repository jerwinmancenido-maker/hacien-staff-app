// GET /files/store-photo/:id — PUBLIC serving for catalogue photos
// (catalogue plan §3.6): the app's first public /files/ route, exempted
// from the session gate in src/proxy.ts for exactly this prefix.
//
// SECURITY BOUNDARY: bytes are served ONLY while the photo's catalogue
// record is in the served set — published AND linked Item active AND
// availability not HIDDEN (isCatalogueRecordLive). Every other state
// (draft, unpublished, hidden, deactivated Item, deleted photo) is a
// 404, indistinguishable from a photo that never existed. The route is
// keyed by the photo row id, never by the storage key.
//
// Cache posture (plan §3.6): public, max-age=300, must-revalidate — an
// unpublish or removal takes public effect within minutes; photo bytes
// are never served as immutable.

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { isCatalogueRecordLive, loadCataloguePhoto } from "@/lib/store-catalogue/photo-upload";
import { serveStoredPhoto } from "@/lib/store-catalogue/photo-serve";

export const dynamic = "force-dynamic";

export const PUBLIC_STORE_PHOTO_CACHE_CONTROL = "public, max-age=300, must-revalidate";

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const photo = await loadCataloguePhoto(id);
  if (!photo) return new NextResponse("Not found", { status: 404 });
  const record = photo.catalogueItem;
  if (
    !isCatalogueRecordLive({
      publishedAt: record.publishedAt,
      availability: record.availability,
      itemId: record.itemId,
      item: record.item,
    })
  ) {
    return new NextResponse("Not found", { status: 404 });
  }
  return serveStoredPhoto(photo.storageKey, PUBLIC_STORE_PHOTO_CACHE_CONTROL);
}
