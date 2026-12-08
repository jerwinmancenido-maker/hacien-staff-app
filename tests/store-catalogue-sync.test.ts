// Store catalogue sync — unit tests for the pure pieces: the cursor
// codec, the page-limit clamp, the projection's exact shape, previousSlugs
// rules, the checksum's canonicalisation, and the epoch witness against
// a real temp directory (no database).

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  canonicalFeedJson,
  feedChecksum,
  parseSyncLimit,
  projectLiveRecord,
  type FeedSourceRecord,
  type LiveFeedRecord,
} from "@/lib/store-catalogue/sync-feed";
import { decodeSyncCursor, encodeSyncCursor } from "@/lib/store-catalogue/sync-cursor";
import { readWitness, recordWitnessBaseline, witnessAgrees, WITNESS_LOCK_NAME } from "@/lib/store-catalogue/sync-witness";

describe("sync cursor codec", () => {
  it("round-trips a page cursor and a stored cursor", () => {
    const page = { epoch: "epoch-1", mode: "full" as const, start: 0n, head: 42n, pos: 17n, done: false };
    expect(decodeSyncCursor(encodeSyncCursor(page))).toEqual(page);
    const stored = { epoch: "epoch-1", mode: "inc" as const, start: 42n, head: 42n, pos: 42n, done: true };
    expect(decodeSyncCursor(encodeSyncCursor(stored))).toEqual(stored);
  });

  it("refuses garbage, wrong versions, and inconsistent positions as unparseable", () => {
    expect(decodeSyncCursor("")).toBeNull();
    expect(decodeSyncCursor("not-a-cursor")).toBeNull();
    expect(decodeSyncCursor("%%^^")).toBeNull();
    const wrongVersion = Buffer.from(JSON.stringify({ v: 2, e: "x", m: "inc", s: "0", h: "1", p: "0", d: 1 }), "utf8").toString("base64url");
    expect(decodeSyncCursor(wrongVersion)).toBeNull();
    const posPastHead = Buffer.from(JSON.stringify({ v: 1, e: "x", m: "inc", s: "0", h: "1", p: "2", d: 0 }), "utf8").toString("base64url");
    expect(decodeSyncCursor(posPastHead)).toBeNull();
    const negative = Buffer.from(JSON.stringify({ v: 1, e: "x", m: "inc", s: "-1", h: "1", p: "0", d: 0 }), "utf8").toString("base64url");
    expect(decodeSyncCursor(negative)).toBeNull();
    const fullWithStart = Buffer.from(JSON.stringify({ v: 1, e: "x", m: "full", s: "5", h: "9", p: "5", d: 0 }), "utf8").toString("base64url");
    expect(decodeSyncCursor(fullWithStart)).toBeNull();
  });
});

describe("parseSyncLimit", () => {
  it("defaults to 100, clamps to [1, 500], and falls back on non-numeric input", () => {
    expect(parseSyncLimit(null)).toBe(100);
    expect(parseSyncLimit("")).toBe(100);
    expect(parseSyncLimit("abc")).toBe(100);
    expect(parseSyncLimit("0")).toBe(1);
    expect(parseSyncLimit("-5")).toBe(1);
    expect(parseSyncLimit("250")).toBe(250);
    expect(parseSyncLimit("500")).toBe(500);
    expect(parseSyncLimit("501")).toBe(500);
    expect(parseSyncLimit("99999")).toBe(500);
  });
});

// A minimal source record for the projection: only the fields the
// serializer reads, cast to the record type.
function sourceRecord(overrides: Record<string, unknown> = {}): FeedSourceRecord {
  const base = {
    id: "rec-1",
    itemId: "item-1",
    shelf: "PRODUCTS",
    sellingPrice: { toFixed: (d: number) => (1234.5).toFixed(d) },
    priceState: "INDICATIVE",
    availability: "ORDERABLE",
    specSource: "NEVER-SERVED-CODE",
    publicShortDescription: "Short public copy.",
    publicLongDescription: "Long public copy.",
    storeCategorySlug: "tools",
    seoTitle: "SEO title",
    seoDescription: "SEO description",
    productSlug: "acme-widget",
    searchTerms: "widget acme",
    showOnWebsite: true,
    publishedAt: new Date("2026-12-07T00:00:00.000Z"),
    syncSeq: 7n,
    updatedAt: new Date("2026-12-07T01:00:00.000Z"),
    item: {
      id: "item-1",
      name: "Acme Widget",
      brand: "Acme",
      model: "W-1",
      category: "Internal Category",
      sku: "SKU-1",
      unit: "pc",
      kind: "GOODS",
      active: true,
      details: "INTERNAL ONLY",
      defaultUnitPrice: { toFixed: (d: number) => (1).toFixed(d) },
    },
    specs: [
      { id: "s2", catalogueItemId: "rec-1", label: "Weight", value: "2 kg", sortOrder: 1, isHighlight: false },
      { id: "s1", catalogueItemId: "rec-1", label: "Size", value: "L", sortOrder: 0, isHighlight: true },
    ],
    photos: [
      {
        id: "p1", catalogueItemId: "rec-1", sortOrder: 0, isPrimary: true,
        storageKey: "c0123456789abcdef0123456789abcdef", externalUrl: null, mime: "image/jpeg",
        sizeBytes: 100, altText: "Front", caption: "On the bench", createdAt: new Date(), createdById: null,
      },
    ],
    faqs: [{ id: "f1", catalogueItemId: "rec-1", question: "Why?", answer: "Because.", sortOrder: 0 }],
    slugHistory: [],
  };
  return { ...base, ...overrides } as unknown as FeedSourceRecord;
}

describe("projectLiveRecord", () => {
  it("serves exactly the amended allowlist keys, in canonical order", () => {
    const record = projectLiveRecord(sourceRecord(), new Date("2026-12-07T02:00:00.000Z"));
    expect(Object.keys(record)).toEqual([
      "itemId", "sku", "lifecycle", "changedAt", "slug", "previousSlugs",
      "name", "brand", "model", "categorySlug", "unit", "shelf",
      "priceState", "sellingPriceCents", "availability", "photos",
      "shortDescription", "longDescription", "publicSpecs", "seoTitle",
      "seoDescription", "searchTerms", "faqs",
    ]);
    expect(record.sellingPriceCents).toBe(123450);
    expect(record.availability).toBe("orderable");
    expect(record.photos).toEqual([{ url: "/files/store-photo/p1", altText: "Front", caption: "On the bench", isPrimary: true }]);
    expect(Object.keys(record.photos[0]!)).toEqual(["url", "altText", "caption", "isPrimary"]);
    expect(record.publicSpecs).toEqual([
      { label: "Size", value: "L", highlight: true },
      { label: "Weight", value: "2 kg", highlight: false },
    ]);
    expect(record.faqs).toEqual([{ question: "Why?", answer: "Because." }]);
    const text = JSON.stringify(record);
    expect(text).not.toContain("NEVER-SERVED-CODE");
    expect(text).not.toContain("INTERNAL ONLY");
    expect(text).not.toContain("Internal Category");
  });

  it("serves null price for on-quotation records even when a price is stored", () => {
    const record = projectLiveRecord(sourceRecord({ priceState: "ON_QUOTATION" }), new Date());
    expect(record.priceState).toBe("on-quotation");
    expect(record.sellingPriceCents).toBeNull();
  });

  it("previousSlugs dedupes, drops consumed rows and never includes the current slug", () => {
    const history = [
      { id: "h1", catalogueItemId: "rec-1", slug: "old-one", retiredAt: new Date("2026-12-01T00:00:00.000Z"), wasPublished: true, consumedAt: null },
      { id: "h2", catalogueItemId: "rec-1", slug: "old-one", retiredAt: new Date("2026-12-02T00:00:00.000Z"), wasPublished: true, consumedAt: null },
      { id: "h3", catalogueItemId: "rec-1", slug: "acme-widget", retiredAt: new Date("2026-12-03T00:00:00.000Z"), wasPublished: true, consumedAt: null },
      { id: "h4", catalogueItemId: "rec-1", slug: "consumed-one", retiredAt: new Date("2026-12-04T00:00:00.000Z"), wasPublished: true, consumedAt: new Date() },
      { id: "h5", catalogueItemId: "rec-1", slug: "never-live", retiredAt: new Date("2026-12-05T00:00:00.000Z"), wasPublished: false, consumedAt: null },
    ];
    const record = projectLiveRecord(sourceRecord({ slugHistory: history }), new Date());
    expect(record.previousSlugs).toEqual(["old-one"]);
  });
});

describe("feed checksum canonicalisation", () => {
  const at = new Date("2026-12-07T02:00:00.000Z");
  function live(sku: string, cents: number, changedAt: Date): LiveFeedRecord {
    const record = projectLiveRecord(
      sourceRecord({ sellingPrice: { toFixed: (d: number) => (cents / 100).toFixed(d) } }),
      changedAt,
    );
    return { ...record, sku, itemId: `item-${sku}` };
  }

  it("is a fingerprint of content: swapping two prices changes it, reordering input does not", () => {
    const a = live("SKU-A", 10000, at);
    const b = live("SKU-B", 20000, at);
    const swappedA = { ...a, sellingPriceCents: 20000 };
    const swappedB = { ...b, sellingPriceCents: 10000 };
    expect(feedChecksum([a, b])).toBe(feedChecksum([b, a]));
    expect(feedChecksum([a, b])).not.toBe(feedChecksum([swappedA, swappedB]));
    expect(feedChecksum([a, b])).toMatch(/^[0-9a-f]{64}$/);
  });

  it("ignores changedAt (a change stamp, not product content) but covers the S9 fields", () => {
    const a = live("SKU-A", 10000, at);
    const later = { ...a, changedAt: new Date("2026-12-08T02:00:00.000Z").toISOString() };
    expect(feedChecksum([a])).toBe(feedChecksum([later]));
    const withCaption = { ...a, photos: [{ ...a.photos[0]!, caption: "Different caption" }] };
    expect(feedChecksum([a])).not.toBe(feedChecksum([withCaption]));
    const withPrev = { ...a, previousSlugs: ["older-slug"] };
    expect(feedChecksum([a])).not.toBe(feedChecksum([withPrev]));
    const json = canonicalFeedJson([a]);
    expect(json).toContain('"previousSlugs"');
    expect(json).toContain('"searchTerms"');
    expect(json).toContain('"highlight"');
    expect(json).not.toContain("changedAt");
  });
});

describe("epoch witness", () => {
  let dir: string;
  afterEach(async () => {
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  });

  async function tempDir(): Promise<string> {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "sync-witness-"));
    return dir;
  }

  it("an absent witness reads as disagreement; a completed baseline then agrees", async () => {
    const d = await tempDir();
    expect(await readWitness(d)).toBeNull();
    expect(await witnessAgrees(d, "epoch-1", 10n)).toBe(false);
    expect(await recordWitnessBaseline(d, "epoch-1", 10n)).toBe(true);
    const written = await readWitness(d);
    expect(written?.epoch).toBe("epoch-1");
    expect(written?.head).toBe(10n);
    expect(await witnessAgrees(d, "epoch-1", 10n)).toBe(true);
    expect(await witnessAgrees(d, "epoch-1", 12n)).toBe(true);
  });

  it("disagrees on epoch mismatch in either direction and on a backwards head", async () => {
    const d = await tempDir();
    await recordWitnessBaseline(d, "epoch-2", 50n);
    expect(await witnessAgrees(d, "epoch-1", 60n)).toBe(false);
    expect(await witnessAgrees(d, "epoch-3", 60n)).toBe(false);
    expect(await witnessAgrees(d, "epoch-2", 49n)).toBe(false);
  });

  it("compare-before-rename is by observation time: a stale observation cannot regress the witness, a later one re-baselines even downwards", async () => {
    const d = await tempDir();
    const t1 = "2026-12-08T00:00:01.000Z";
    const t2 = "2026-12-08T00:00:02.000Z";
    const t3 = "2026-12-08T00:00:03.000Z";
    const t4 = "2026-12-08T00:00:04.000Z";
    await recordWitnessBaseline(d, "epoch-1", 100n, t2);
    // An out-of-order completion carrying an OLDER observation is skipped.
    await recordWitnessBaseline(d, "epoch-1", 90n, t1);
    expect((await readWitness(d))!.head).toBe(100n);
    // A LATER observation of a lower head is a post-restore recovery
    // (leg 2b): it re-baselines down so the endpoint recovers.
    await recordWitnessBaseline(d, "epoch-1", 90n, t3);
    expect((await readWitness(d))!.head).toBe(90n);
    // Across epochs the completing sync's pair replaces as well.
    await recordWitnessBaseline(d, "epoch-2", 5n, t4);
    const witness = await readWitness(d);
    expect(witness?.epoch).toBe("epoch-2");
    expect(witness?.head).toBe(5n);
  });

  it("a held lock makes the baseline skip (never blocks); a stale lock is abandoned", async () => {
    const d = await tempDir();
    const lockPath = path.join(d, WITNESS_LOCK_NAME);
    await fs.writeFile(lockPath, "held by someone else");
    const started = Date.now();
    expect(await recordWitnessBaseline(d, "epoch-1", 10n)).toBe(false);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(await readWitness(d)).toBeNull();
    // Age the lock past a minute: it is abandoned by construction.
    const old = new Date(Date.now() - 61_000);
    await fs.utimes(lockPath, old, old);
    expect(await recordWitnessBaseline(d, "epoch-1", 10n)).toBe(true);
    const witness = await readWitness(d);
    expect(witness?.epoch).toBe("epoch-1");
    expect(witness?.head).toBe(10n);
  });

  it("a corrupt witness reads as absent", async () => {
    const d = await tempDir();
    await fs.writeFile(path.join(d, "store-catalog-epoch-witness.json"), "{not json");
    expect(await readWitness(d)).toBeNull();
    expect(await witnessAgrees(d, "epoch-1", 10n)).toBe(false);
  });
});
