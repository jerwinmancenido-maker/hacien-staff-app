// Store Catalogue PR 3 — photos: upload validation (bytes, never the
// file name), the served-set live predicate, storage key format +
// never-overwrite, and the proxy exemption pin (exactly
// /files/store-photo/, nothing wider).

import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { isPublicStorePhotoPath, proxy } from "@/proxy";
import { checkCataloguePhotoUpload, isCatalogueRecordLive } from "@/lib/store-catalogue/photo-upload";
import { isStorageKey, newStorageKey, saveFile } from "@/lib/business-docs/storage";
import { serveStoredPhoto } from "@/lib/store-catalogue/photo-serve";

// S-M3 seam: lets one test make fs open() fail AFTER stat() succeeded
// (the file-unlinked-mid-serve race) while every other fs call in this
// file keeps the real implementation.
const fsGate = vi.hoisted(() => ({ failOpen: false, failCode: "ENOENT" }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const orig = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...orig,
    open: async (...args: Parameters<typeof orig.open>) => {
      if (fsGate.failOpen) throw Object.assign(new Error(`${fsGate.failCode}: simulated open failure`), { code: fsGate.failCode });
      return (orig.open as (...a: unknown[]) => unknown)(...args);
    },
  };
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
const TEXT = new TextEncoder().encode("this is not a photo at all, just text renamed to .png");

describe("PR 3 upload validation — the bytes decide, never the name", () => {
  it("accepts PNG, JPEG and WebP by magic bytes", () => {
    expect(checkCataloguePhotoUpload({ size: PNG.length }, PNG)).toEqual({ ok: true, mime: "image/png" });
    expect(checkCataloguePhotoUpload({ size: JPEG.length }, JPEG)).toEqual({ ok: true, mime: "image/jpeg" });
    expect(checkCataloguePhotoUpload({ size: WEBP.length }, WEBP)).toEqual({ ok: true, mime: "image/webp" });
  });

  it("refuses non-image bytes (a text file renamed to .png)", () => {
    const r = checkCataloguePhotoUpload({ size: TEXT.length }, TEXT);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/isn't a real PNG, JPG or WebP/);
  });

  it("refuses an empty file", () => {
    expect(checkCataloguePhotoUpload({ size: 0 }, new Uint8Array(0)).ok).toBe(false);
  });

  it("refuses oversize (over the 10 MB default cap) even with a real PNG header", () => {
    const r = checkCataloguePhotoUpload({ size: 10 * 1024 * 1024 + 1 }, PNG);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/too big/);
  });
});

describe("PR 3 storage keys — format, mode, never-overwrite", () => {
  it("newStorageKey is 'c' + 32 hex and validates", () => {
    const key = newStorageKey();
    expect(key).toMatch(/^c[0-9a-f]{32}$/);
    expect(isStorageKey(key)).toBe(true);
    expect(isStorageKey("photo.png")).toBe(false);
    expect(isStorageKey("../c" + "0".repeat(32))).toBe(false);
  });

  it("saveFile writes mode 0600 and never overwrites an existing file", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "catalogue-photo-"));
    const key = newStorageKey();
    await saveFile(key, PNG, dir);
    const info = await stat(path.join(dir, key));
    expect(info.mode & 0o777).toBe(0o600);
    await expect(saveFile(key, JPEG, dir)).rejects.toThrow();
    expect(new Uint8Array(await readFile(path.join(dir, key)))).toEqual(PNG);
  });
});

describe("PR 3 served-set live predicate (the public-route gate)", () => {
  const base = { publishedAt: new Date(), availability: "ORDERABLE", itemId: "item1", item: { active: true } };
  it("live only when published + Item active + not hidden", () => {
    expect(isCatalogueRecordLive(base)).toBe(true);
    expect(isCatalogueRecordLive({ ...base, publishedAt: null })).toBe(false);
    expect(isCatalogueRecordLive({ ...base, availability: "HIDDEN" })).toBe(false);
    expect(isCatalogueRecordLive({ ...base, item: { active: false } })).toBe(false);
    expect(isCatalogueRecordLive({ ...base, item: null })).toBe(false);
    expect(isCatalogueRecordLive({ ...base, availability: "QUOTE_ONLY" })).toBe(true);
  });
});

describe("PR 3 proxy exemption — scoped to exactly /files/store-photo/", () => {
  it("matches the prefix and nothing wider", () => {
    expect(isPublicStorePhotoPath("/files/store-photo/abc123")).toBe(true);
    expect(isPublicStorePhotoPath("/files/store-photo/")).toBe(true);
    expect(isPublicStorePhotoPath("/files/store-photo")).toBe(false);
    expect(isPublicStorePhotoPath("/files/store-photos/abc")).toBe(false);
    expect(isPublicStorePhotoPath("/files/store-photo-evil/abc")).toBe(false);
    expect(isPublicStorePhotoPath("/files/catalogue-photo/abc")).toBe(false);
    expect(isPublicStorePhotoPath("/files/attachments/abc")).toBe(false);
    expect(isPublicStorePhotoPath("/files/business-documents/abc")).toBe(false);
    expect(isPublicStorePhotoPath("/files/")).toBe(false);
    expect(isPublicStorePhotoPath("/store-photo/abc")).toBe(false);
  });

  it("encoded dot-segment / encoded-slash forms do NOT get the public exemption (S-M2)", () => {
    // %2e%2e resolves as a dot segment, landing on the staff route's
    // path; %2f never becomes a path separator, so the literal prefix
    // never matches. Both fall to the session gate and fail closed.
    for (const p of ["/files/store-photo/%2e%2e/catalogue-photo/abc123", "/files/store-photo%2fabc123", "/files%2fstore-photo%2fabc123"]) {
      const req = new NextRequest(`http://localhost${p}`);
      expect(isPublicStorePhotoPath(req.nextUrl.pathname), p).toBe(false);
      const res = proxy(req);
      // Fail closed at the session gate: the /files/ form answers 401;
      // forms whose encoded slash keeps them outside /files/ get the
      // login redirect. Either way they are NOT passed through.
      if (res.status !== 401) {
        expect(res.headers.get("location"), p).toContain("/login");
      }
    }
  });

  it("a signed-out request passes the proxy only on the store-photo prefix", () => {
    const open = proxy(new NextRequest("http://localhost/files/store-photo/abc123"));
    expect(open.status).toBe(200);
    expect(open.headers.get("location")).toBeNull();
    for (const gated of ["/files/store-photo", "/files/store-photos/abc", "/files/catalogue-photo/abc", "/files/attachments/abc"]) {
      const res = proxy(new NextRequest(`http://localhost${gated}`));
      expect(res.status, gated).toBe(401);
    }
  });
});

describe("PR 3 photo serving — file vanishing between stat and open (S-M3)", () => {
  it("answers 404, never throws, when open fails after stat succeeded", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "catalogue-photo-serve-"));
    process.env.UPLOAD_DIR = dir;
    const key = newStorageKey();
    await saveFile(key, PNG, dir);
    const ok = await serveStoredPhoto(key, "private, no-store");
    expect(ok.status).toBe(200);
    expect(new Uint8Array(await ok.arrayBuffer())).toEqual(PNG);
    fsGate.failOpen = true;
    try {
      const res = await serveStoredPhoto(key, "private, no-store");
      expect(res.status).toBe(404);
    } finally {
      fsGate.failOpen = false;
    }
  });

  it("a non-ENOENT open failure is still a 404 but is logged, not silently swallowed (m-A2)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "catalogue-photo-serve-"));
    process.env.UPLOAD_DIR = dir;
    const key = newStorageKey();
    await saveFile(key, PNG, dir);
    const logged: unknown[][] = [];
    const origError = console.error;
    console.error = (...args: unknown[]) => {
      logged.push(args);
    };
    fsGate.failOpen = true;
    fsGate.failCode = "EACCES";
    try {
      const res = await serveStoredPhoto(key, "private, no-store");
      expect(res.status).toBe(404);
      expect(logged.length).toBeGreaterThan(0);
    } finally {
      fsGate.failOpen = false;
      fsGate.failCode = "ENOENT";
      console.error = origError;
    }
  });
});
