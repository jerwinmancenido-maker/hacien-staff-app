// The store catalogue sync feed (sync plan §3): the read behind
// GET /api/v1/store-catalog. Serves an allowlisted change feed of
// Item-linked catalogue records — full syncs serve exactly the served
// set (published AND Item active AND availability ≠ hidden), incremental
// syncs serve one coalesced record per changed item (its latest state
// in the pull's pinned window), with removals as first-class tombstones.
//
// The serializer is built to the §3.4 allowlist as amended by the
// item-website-detail plan §6.1 (S1–S9): it reads the Item row and the
// catalogue row only. Item.details, specSource, costs, supplier data,
// Item.defaultUnitPrice and Item.category are never read into a served
// record, so they can never appear in one.
//
// Cursor, witness, and retention semantics are §3.2's: a cursor is
// honoured only while its epoch is the current incarnation, its
// position is within the retained range (at or above the counter's
// floorSeq), and the epoch witness agrees with the database. Anything
// else is refused 409 cursor_expired and the website full-syncs.

import { createHash } from "node:crypto";
import type {
  Item,
  StoreCatalogueFaq,
  StoreCatalogueItem,
  StoreCataloguePhoto,
  StoreCatalogueSlugHistory,
  StoreCatalogueSpec,
} from "@prisma/client";
import { db } from "../db";
import { COUNTER_ID, isServed } from "./stamp";
import { decodeSyncCursor, encodeSyncCursor, type SyncCursorMode } from "./sync-cursor";
import { recordWitnessBaseline, witnessAgrees, witnessDir } from "./sync-witness";

export const SYNC_PAGE_DEFAULT = 100;
export const SYNC_PAGE_MAX = 500;

/** Page size: default 100, max 500; out-of-range values clamp to the
 * bounds, they do not error (§3.1). A non-numeric value falls back to
 * the default. */
export function parseSyncLimit(raw: string | null): number {
  if (raw == null || raw === "") return SYNC_PAGE_DEFAULT;
  const n = Number(raw);
  if (!Number.isFinite(n)) return SYNC_PAGE_DEFAULT;
  return Math.min(SYNC_PAGE_MAX, Math.max(1, Math.floor(n)));
}

// ---------------------------------------------------------------------------
// Wire shape (§3.4 as amended by detail plan §6.1). Key order in these
// object literals is the canonical order the checksum serialises in —
// do not reorder casually (sync plan §4.2 / amendment S9).
// ---------------------------------------------------------------------------

export type FeedPhoto = { url: string; altText: string | null; caption: string | null; isPrimary: boolean };
export type FeedSpec = { label: string; value: string; highlight: boolean };
export type FeedFaq = { question: string; answer: string };

export type LiveFeedRecord = {
  itemId: string;
  sku: string;
  lifecycle: "live";
  changedAt: string;
  slug: string | null;
  previousSlugs: string[];
  name: string;
  brand: string | null;
  model: string | null;
  categorySlug: string | null;
  unit: string;
  shelf: "products";
  priceState: "firm" | "indicative" | "on-quotation";
  sellingPriceCents: number | null;
  availability: "orderable" | "quote-only";
  photos: FeedPhoto[];
  shortDescription: string | null;
  longDescription: string | null;
  publicSpecs: FeedSpec[];
  seoTitle: string | null;
  seoDescription: string | null;
  searchTerms: string | null;
  faqs: FeedFaq[];
};

export type RemovedReason = "deactivated" | "unpublished" | "hidden";

export type RemovedFeedRecord = {
  itemId: string;
  sku: string;
  lifecycle: "removed";
  removedReason: RemovedReason;
  changedAt: string;
  slug: string | null;
  previousSlugs: string[];
};

export type FeedRecord = LiveFeedRecord | RemovedFeedRecord;

export type FeedSourceRecord = StoreCatalogueItem & {
  item: Item | null;
  specs: StoreCatalogueSpec[];
  photos: StoreCataloguePhoto[];
  faqs: StoreCatalogueFaq[];
  slugHistory: StoreCatalogueSlugHistory[];
};

const PRICE_STATES = { FIRM: "firm", INDICATIVE: "indicative", ON_QUOTATION: "on-quotation" } as const;
const AVAILABILITIES = { ORDERABLE: "orderable", QUOTE_ONLY: "quote-only" } as const;

/** Exact Decimal → integer centavos from the fixed-point string — no
 * floats (the same conversion the catalogue preview uses, §3.4). */
function toCents(price: { toFixed: (digits: number) => string } | null): number | null {
  if (price == null) return null;
  const s = price.toFixed(2);
  const negative = s.startsWith("-");
  const [whole, frac = "0"] = (negative ? s.slice(1) : s).split(".");
  const cents = Number(whole) * 100 + Number(frac);
  return negative ? -cents : cents;
}

function bySortOrder<T extends { sortOrder: number; id: string }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
}

/** The record's published-then-renamed slugs (detail plan §6.2): the
 * unconsumed history rows, deduped, in retirement order, never
 * including the record's current slug — so a self-redirect is
 * impossible by construction. */
export function previousSlugsOf(record: FeedSourceRecord): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const rows = record.slugHistory
    .filter((r) => r.wasPublished && r.consumedAt == null)
    .sort((a, b) => a.retiredAt.getTime() - b.retiredAt.getTime() || a.id.localeCompare(b.id));
  for (const row of rows) {
    if (row.slug === record.productSlug) continue;
    if (seen.has(row.slug)) continue;
    seen.add(row.slug);
    out.push(row.slug);
  }
  return out;
}

export function projectLiveRecord(record: FeedSourceRecord, changedAt: Date): LiveFeedRecord {
  const item = record.item;
  if (!item) throw new Error("projectLiveRecord requires an Item-linked record.");
  const priceState = PRICE_STATES[record.priceState];
  return {
    itemId: item.id,
    sku: item.sku ?? "",
    lifecycle: "live",
    changedAt: changedAt.toISOString(),
    slug: record.productSlug,
    previousSlugs: previousSlugsOf(record),
    name: item.name,
    brand: item.brand,
    model: item.model,
    categorySlug: record.storeCategorySlug,
    unit: item.unit,
    shelf: "products",
    priceState,
    // §3.4: an on-quotation entry carries no price; firm/indicative
    // serve the catalogue record's selling price as integer centavos.
    sellingPriceCents: priceState === "on-quotation" ? null : toCents(record.sellingPrice),
    availability: AVAILABILITIES[record.availability as keyof typeof AVAILABILITIES],
    photos: bySortOrder(record.photos).map((p) => ({
      url: `/files/store-photo/${p.id}`,
      altText: p.altText,
      caption: p.caption,
      isPrimary: p.isPrimary,
    })),
    shortDescription: record.publicShortDescription,
    longDescription: record.publicLongDescription,
    publicSpecs: bySortOrder(record.specs).map((s) => ({ label: s.label, value: s.value, highlight: s.isHighlight })),
    seoTitle: record.seoTitle,
    seoDescription: record.seoDescription,
    searchTerms: record.searchTerms,
    faqs: bySortOrder(record.faqs).map((f) => ({ question: f.question, answer: f.answer })),
  };
}

function removedReasonOf(record: FeedSourceRecord): RemovedReason {
  // The record is outside the served set; the reason names the operative
  // exit in a fixed precedence: Item deactivation dominates (it is the
  // trading-level off switch), then unpublish, then hide — the only
  // remaining way out of the set.
  if (record.item && !record.item.active) return "deactivated";
  if (!record.publishedAt) return "unpublished";
  return "hidden";
}

export function projectRemovedRecord(record: FeedSourceRecord, changedAt: Date): RemovedFeedRecord {
  const item = record.item;
  if (!item) throw new Error("projectRemovedRecord requires an Item-linked record.");
  return {
    itemId: item.id,
    sku: item.sku ?? "",
    lifecycle: "removed",
    removedReason: removedReasonOf(record),
    changedAt: changedAt.toISOString(),
    // S8: a removal tombstone carries the record's full slug set
    // (current + previous) so the website 404s every slug the product
    // ever served.
    slug: record.productSlug,
    previousSlugs: previousSlugsOf(record),
  };
}

// ---------------------------------------------------------------------------
// Checksum (§4.2 as amended by S9): SHA-256 over the canonical
// serialisation of the full projected live items array — every served
// field of every live record (changedAt excluded: it is the change
// record's stamp, not product content, and the website's snapshot items
// carry no such field), records ordered by sku, fields in the
// projection's fixed order, arrays in served order, the price as the
// integer centavos exactly as served. Canonical JSON: UTF-8, no
// insignificant whitespace.
// ---------------------------------------------------------------------------

export function canonicalFeedJson(records: readonly LiveFeedRecord[]): string {
  const sorted = [...records].sort((a, b) =>
    a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0,
  );
  return JSON.stringify(
    sorted.map((record) => {
      const content: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(record)) {
        if (key !== "changedAt") content[key] = value;
      }
      return content;
    }),
  );
}

export function feedChecksum(records: readonly LiveFeedRecord[]): string {
  return createHash("sha256").update(canonicalFeedJson(records), "utf8").digest("hex");
}

// ---------------------------------------------------------------------------
// The feed itself.
// ---------------------------------------------------------------------------

export type SyncFeedResult =
  | { type: "ok"; data: { cursor: string; hasMore: boolean; changes: FeedRecord[]; checksum: string } }
  | { type: "cursor_expired" };

type PullWindow = { mode: SyncCursorMode; start: bigint; head: bigint; pos: bigint };

type ChangeRow = { syncSeq: bigint; served: boolean; at: Date };

function resolveWitnessDir(): string | null {
  try {
    return witnessDir();
  } catch {
    // Broken storage config: the witness is unusable, which the plan
    // treats as an absent witness — incremental pulls refuse and full
    // syncs still serve. Degraded, never wrong.
    return null;
  }
}

const FEED_INCLUDE = { item: true, specs: true, photos: true, faqs: true, slugHistory: true } as const;

export async function getStoreCatalogFeed(input: {
  since: string | null;
  limit: number;
  /** Test seam: the witness directory. Defaults to UPLOAD_DIR. */
  dir?: string | null;
}): Promise<SyncFeedResult> {
  const counter = await db.storeCatalogueSyncCounter.findUnique({ where: { id: COUNTER_ID } });
  if (!counter) {
    throw new Error("The store catalogue sync counter row is missing — the catalogue migration seeds it.");
  }
  const dbEpoch = counter.epoch;
  const dbHead = counter.value;
  const floorSeq = counter.floorSeq;
  const dir = input.dir === undefined ? resolveWitnessDir() : input.dir;

  let pull: PullWindow;
  if (input.since === null) {
    pull = { mode: "full", start: 0n, head: dbHead, pos: 0n };
  } else {
    const cursor = decodeSyncCursor(input.since);
    if (!cursor) return { type: "cursor_expired" };
    if (cursor.epoch !== dbEpoch) return { type: "cursor_expired" };
    // The witness check (§3.2): on any disagreement the cursor is
    // refused, whatever position it claims. The one continuation it
    // does not gate is a full sync's own page cursor: that pull IS the
    // recovery the refusal prescribes, and on a fresh deployment (no
    // witness yet) gating it would make a multi-page full sync
    // uncompletable — page 2 would be refused by the absence the sync
    // exists to cure. Its window stays pinned to the head captured at
    // its first page, and the epoch check above plus the
    // ahead-of-head check below still refuse it across any restore:
    // an epoch change fails the epoch comparison, and a same-epoch
    // rewind drops the database head below the pinned window's head.
    const continuesFullSync = !cursor.done && cursor.mode === "full";
    if (!continuesFullSync && (dir === null || !(await witnessAgrees(dir, dbEpoch, dbHead)))) {
      return { type: "cursor_expired" };
    }
    if (cursor.done) {
      // A stored cursor starts a NEW incremental pull from its position.
      if (cursor.pos > dbHead) return { type: "cursor_expired" };
      if (cursor.pos < floorSeq) return { type: "cursor_expired" };
      pull = { mode: "inc", start: cursor.pos, head: dbHead, pos: cursor.pos };
    } else {
      // A page cursor continues its own pull, inside its pinned window.
      if (cursor.head > dbHead) return { type: "cursor_expired" };
      if (cursor.mode === "inc" && cursor.start < floorSeq) return { type: "cursor_expired" };
      pull = { mode: cursor.mode, start: cursor.start, head: cursor.head, pos: cursor.pos };
    }
  }

  const candidates = (await db.storeCatalogueItem.findMany({
    where: { itemId: { not: null }, syncSeq: { gt: pull.pos, lte: pull.head } },
    include: FEED_INCLUDE,
    orderBy: { syncSeq: "asc" },
  })) as FeedSourceRecord[];

  // Change history for the candidates: membership at the pull's start
  // (tombstone vs never-served), each record's change time, and the exit
  // row a tombstone represents.
  const rowsByEntry = new Map<string, ChangeRow[]>();
  if (candidates.length > 0) {
    const rows = await db.storeCatalogueChange.findMany({
      where: { catalogueItemId: { in: candidates.map((c) => c.id) } },
      orderBy: { syncSeq: "asc" },
      select: { catalogueItemId: true, syncSeq: true, served: true, at: true },
    });
    for (const row of rows) {
      const list = rowsByEntry.get(row.catalogueItemId) ?? [];
      list.push({ syncSeq: row.syncSeq, served: row.served, at: row.at });
      rowsByEntry.set(row.catalogueItemId, list);
    }
  }
  if (pull.mode === "inc") {
    const recheck = await db.storeCatalogueSyncCounter.findUnique({ where: { id: COUNTER_ID } });
    if (!recheck || recheck.epoch !== dbEpoch || recheck.floorSeq > pull.start) {
      return { type: "cursor_expired" };
    }
  }

  const changeAt = (entry: FeedSourceRecord): Date => {
    const rows = rowsByEntry.get(entry.id) ?? [];
    const own = rows.find((r) => r.syncSeq === entry.syncSeq);
    return own?.at ?? entry.updatedAt;
  };
  const servedAtStart = (entry: FeedSourceRecord): boolean => {
    const rows = rowsByEntry.get(entry.id) ?? [];
    let served = false;
    for (const row of rows) {
      if (row.syncSeq > pull.start) break;
      served = row.served;
    }
    return served;
  };
  const exitAt = (entry: FeedSourceRecord): Date => {
    const rows = rowsByEntry.get(entry.id) ?? [];
    let state = servedAtStart(entry);
    for (const row of rows) {
      if (row.syncSeq <= pull.start) continue;
      if (row.syncSeq > entry.syncSeq) break;
      if (state && !row.served) return row.at;
      state = row.served;
    }
    return changeAt(entry);
  };

  const changes: FeedRecord[] = [];
  let nextPos = pull.pos;
  let hasMore = false;
  for (let i = 0; i < candidates.length; i++) {
    const entry = candidates[i];
    if (!entry || !entry.item) continue;
    let record: FeedRecord | null = null;
    if (pull.mode === "full") {
      // Full sync serves the served set as of the pull's pinned window
      // (§3.2: no snapshot isolation — a change stamped mid-sync moves
      // its entry past the pin, so that sync does not serve it; the
      // stored cursor's position guarantees the next incremental
      // delivers it exactly once — the plan's honoured leg). A
      // candidate whose latest stamp is inside the window but which is
      // not currently served was never the website's to hold (a fresh
      // cache starts empty) — full syncs serve no tombstones.
      if (isServed(entry, entry.item)) record = projectLiveRecord(entry, changeAt(entry));
    } else if (isServed(entry, entry.item)) {
      record = projectLiveRecord(entry, changeAt(entry));
    } else if (servedAtStart(entry)) {
      record = projectRemovedRecord(entry, exitAt(entry));
    }
    nextPos = entry.syncSeq;
    if (record) {
      changes.push(record);
      if (changes.length >= input.limit) {
        hasMore = i + 1 < candidates.length;
        break;
      }
    }
  }

  // The checksum covers the full projected live set as of the pull's
  // pinned head — the set the website converges to by applying this
  // pull to a correct prior snapshot.
  const liveSet = (await db.storeCatalogueItem.findMany({
    where: { itemId: { not: null }, syncSeq: { lte: pull.head } },
    include: FEED_INCLUDE,
  })) as FeedSourceRecord[];
  const liveRecords = liveSet
    .filter((entry) => entry.item && isServed(entry, entry.item))
    .map((entry) => projectLiveRecord(entry, entry.updatedAt));
  const checksum = feedChecksum(liveRecords);

  let responseCursor: string;
  if (hasMore) {
    responseCursor = encodeSyncCursor({
      epoch: dbEpoch,
      mode: pull.mode,
      start: pull.start,
      head: pull.head,
      pos: nextPos,
      done: false,
    });
  } else {
    if (pull.mode === "full") {
      // A full sync served to completion re-baselines the witness with
      // the pair the database holds at completion (§3.2). A skipped or
      // failed update never blocks the response.
      const observedAt = new Date().toISOString();
      const fresh = await db.storeCatalogueSyncCounter.findUnique({ where: { id: COUNTER_ID } });
      if (fresh && dir !== null) await recordWitnessBaseline(dir, fresh.epoch, fresh.value, observedAt);
    }
    responseCursor = encodeSyncCursor({
      epoch: dbEpoch,
      mode: "inc",
      start: nextPos,
      head: nextPos,
      pos: nextPos,
      done: true,
    });
  }

  return { type: "ok", data: { cursor: responseCursor, hasMore, changes, checksum } };
}
