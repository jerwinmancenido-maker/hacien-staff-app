// Shared byte-serving for catalogue photos (PR 3): stream the stored
// file with its SNIFFED content type (never the stored name/extension).
// Callers decide who may see the photo; this helper only serves bytes.

import { open, stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { NextResponse } from "next/server";
import { isStorageKey, storagePath } from "@/lib/business-docs/storage";
import { sniffLogoMime } from "@/lib/print/logo-sniff";

/** Public cache posture for served catalogue photos (plan §3.6):
 * public, max-age=300, must-revalidate. Lives here, not in the route
 * module — route files export handlers, not shared constants. */
export const PUBLIC_STORE_PHOTO_CACHE_CONTROL = "public, max-age=300, must-revalidate";

export async function serveStoredPhoto(storageKey: string | null, cacheControl: string): Promise<NextResponse> {
  if (!storageKey || !isStorageKey(storageKey)) return new NextResponse("Not found", { status: 404 });
  const path = storagePath(storageKey);
  try {
    const info = await stat(path);
    if (!info.isFile()) return new NextResponse("Not found", { status: 404 });
  } catch {
    return new NextResponse("Not found", { status: 404 });
  }
  // The file can be unlinked between the stat above and this open
  // (a photo deleted concurrently): a missing file at open time is
  // the same 404 as at stat time, never a 500 (fix S-M3).
  // Fix m-A2: this ONE guarded open is also the stream source — the
  // body used to be served by a second, unguarded createReadStream
  // on the path, so a file unlinked after the sniff still errored the
  // response; and every open failure (EACCES/EMFILE/EIO included) was
  // silently mapped to 404. Now ENOENT stays a plain 404 and any
  // other failure is logged before the 404.
  let fh: Awaited<ReturnType<typeof open>>;
  try {
    fh = await open(path, "r");
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code !== "ENOENT") {
      console.error("[store-photo] failed to open a catalogue photo file.", err);
    }
    return new NextResponse("Not found", { status: 404 });
  }
  let mime: ReturnType<typeof sniffLogoMime>;
  try {
    const head = Buffer.alloc(16);
    const { bytesRead } = await fh.read(head, 0, 16, 0);
    mime = sniffLogoMime(head.subarray(0, bytesRead));
  } catch (err) {
    await fh.close().catch(() => undefined);
    if ((err as { code?: unknown } | null)?.code !== "ENOENT") {
      console.error("[store-photo] failed to read a catalogue photo file.", err);
    }
    return new NextResponse("Not found", { status: 404 });
  }
  if (!mime) {
    await fh.close().catch(() => undefined);
    return new NextResponse("Not found", { status: 404 });
  }
  const stream = Readable.toWeb(fh.createReadStream({ start: 0 })) as ReadableStream;
  return new NextResponse(stream, {
    headers: {
      "Content-Type": mime,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": cacheControl,
    },
  });
}
