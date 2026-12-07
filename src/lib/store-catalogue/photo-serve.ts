// Shared byte-serving for catalogue photos (PR 3): stream the stored
// file with its SNIFFED content type (never the stored name/extension).
// Callers decide who may see the photo; this helper only serves bytes.

import { createReadStream } from "node:fs";
import { open, stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { NextResponse } from "next/server";
import { isStorageKey, storagePath } from "@/lib/business-docs/storage";
import { sniffLogoMime } from "@/lib/print/logo-sniff";

export async function serveStoredPhoto(storageKey: string | null, cacheControl: string): Promise<NextResponse> {
  if (!storageKey || !isStorageKey(storageKey)) return new NextResponse("Not found", { status: 404 });
  const path = storagePath(storageKey);
  try {
    const info = await stat(path);
    if (!info.isFile()) return new NextResponse("Not found", { status: 404 });
  } catch {
    return new NextResponse("Not found", { status: 404 });
  }
  const fh = await open(path, "r");
  let mime: ReturnType<typeof sniffLogoMime>;
  try {
    const head = Buffer.alloc(16);
    const { bytesRead } = await fh.read(head, 0, 16, 0);
    mime = sniffLogoMime(head.subarray(0, bytesRead));
  } finally {
    await fh.close().catch(() => undefined);
  }
  if (!mime) return new NextResponse("Not found", { status: 404 });
  const stream = Readable.toWeb(createReadStream(path)) as ReadableStream;
  return new NextResponse(stream, {
    headers: {
      "Content-Type": mime,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": cacheControl,
    },
  });
}
