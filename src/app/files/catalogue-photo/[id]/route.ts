// GET /files/catalogue-photo/:id — staff serving for catalogue photos
// (catalogue plan §3.6): authenticated + permission-checked like the
// other /files/ routes (the business-documents route's posture — a
// signed-in user holding "view"). Serves the photo whatever the
// record's publication state — staff work on drafts. Uploads only in
// v1: a row without a stored file 404s.

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/current-user";
import { can } from "@/lib/permissions";
import { loadCataloguePhoto } from "@/lib/store-catalogue/photo-upload";
import { serveStoredPhoto } from "@/lib/store-catalogue/photo-serve";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user || !can(user, "view")) {
    return new NextResponse("Sign in to view this photo.", {
      status: 401,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store" },
    });
  }
  const { id } = await ctx.params;
  const photo = await loadCataloguePhoto(id);
  if (!photo) return new NextResponse("Not found", { status: 404 });
  return serveStoredPhoto(photo.storageKey, "private, max-age=300");
}
