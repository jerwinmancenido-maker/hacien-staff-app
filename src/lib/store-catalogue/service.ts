// StoreCatalogueService (catalogue plan §3.4 + detail plan §5.2/§5.3):
// every catalogue rule lives here. Server actions and screens only call
// this service. All writes are audited in-transaction via writeAudit
// (entityType "StoreCatalogueItem", changed fields only), and every
// served-fact change stamps through stampCatalogueChange in the
// transaction's final phase, counter locked last.
//
// The service exposes NO record delete. Child-row deletes (spec / photo /
// faq rows) ride the app's delete-allowance mechanism, scoped to exactly
// StoreCatalogueSpec + StoreCataloguePhoto + StoreCatalogueFaq.

import type {
  Item,
  StoreAvailability,
  StoreCatalogueFaq,
  StoreCatalogueItem,
  StoreCataloguePhoto,
  StoreCatalogueSpec,
  StorePriceState,
  StoreShelf,
} from "@prisma/client";
import { Prisma } from "@prisma/client";
import { writeAudit } from "../audit";
import { db, isForeignKeyViolation, isUniqueViolation, type Db, type Tx } from "../db";
import { DELETE_ALLOWANCE_KEY } from "../delete-allowance-key";
import { DocRuleError, requireMatchingUpdatedAt } from "../documents/common";
import { deleteAllowanceGate } from "../no-delete";
import { can, type PermissionUser } from "../permissions";
import { prismaSettingsStore } from "../settings";
import { getSettingsSnapshot } from "../settings/service";
import { CatalogueRuleError, PublishRefusal } from "./errors";
import { toAuditPlain } from "./record-plain";
import { SellingPrice } from "./selling-price";
import {
  checkItemPriceFloor,
  floorPriceFor,
  formatPesos,
  highestGoverningDp,
  priceClearsFloor,
  readFloorDivisor,
  type FloorCheck,
  type ItemFloor,
} from "../pricelist/floor";
import { computePriceValidUntil, selectGoverningRecords } from "../pricelist/freshness";
import { loadSupplierNames, publicCopyFields, scrubFields } from "./scrub";
import { generateProductSlug, isWellFormedSlug, slugHeldByAnother, stepToFreeSlug } from "./slug";
import { isServed, lockCatalogueEntry, lockSyncCounter, servedSkuHolderIdLocked, stampCatalogueChange } from "./stamp";

const withDeleteAllowance = deleteAllowanceGate[DELETE_ALLOWANCE_KEY];
const CATALOGUE_CHILD_MODELS = ["StoreCatalogueSpec", "StoreCataloguePhoto", "StoreCatalogueFaq"] as const;

export const STALE_EDIT_MESSAGE_CATALOGUE =
  "This catalogue record was changed by someone else. Reload the page and try again.";

export type CatalogueActor = PermissionUser & { id: string };

export type CatalogueRecordInput = {
  shelf?: StoreShelf;
  itemId?: string | null;
  /** Peso string ("12,500.00") or null to clear. Undefined = leave as stored. */
  sellingPrice?: string | null;
  priceState?: StorePriceState;
  /** The editor's second-look tick for prices over ₱1,000,000.00. */
  priceConfirmed?: boolean;
  availability?: StoreAvailability;
  specSource?: string | null;
  publicShortDescription?: string | null;
  publicLongDescription?: string | null;
  storeCategorySlug?: string | null;
  seoTitle?: string | null;
  seoDescription?: string | null;
  productSlug?: string | null;
  searchTerms?: string | null;
  planName?: string | null;
  publisher?: string | null;
  termOptions?: Prisma.InputJsonValue | null;
  seatsMin?: number | null;
  seatsMax?: number | null;
  seatsStep?: number | null;
  billingShape?: string | null;
  renewalBehaviour?: string | null;
  /** Stale-edit token (the record's updatedAt the editor loaded). */
  expectedUpdatedAt?: string;
  /** Seed path only: the creation audit row uses this action instead of "create". */
  auditAction?: "create" | "seed_create";
};

export type PublishIssue = { code: string; message: string; field?: string };
export type PublishIssues = { blocking: PublishIssue[]; warnings: PublishIssue[] };

export type PublishResult =
  | { published: true; record: StoreCatalogueItem }
  | { published: false; reason: string; issues?: PublishIssues };

export type SwitchResult = {
  record: StoreCatalogueItem;
  published: boolean;
  outcome: "live" | "in_preparation" | "not_listed";
  /** Gate-empty and waiting only for an Approver's qualifying save. */
  ready?: boolean;
  missing?: string[];
  publishRefusal?: string;
  message: string;
};

type RecordWithChildren = StoreCatalogueItem & {
  specs: StoreCatalogueSpec[];
  photos: StoreCataloguePhoto[];
  faqs: StoreCatalogueFaq[];
  item: Item | null;
};

const SLUG_FORMAT_MESSAGE = "Use a lowercase slug: letters, numbers and single hyphens only.";

function cap(value: string | null | undefined, max: number, label: string): void {
  if (value != null && value.length > max) {
    throw new CatalogueRuleError(`${label} is too long — keep it under ${max} characters.`);
  }
}

function validateLengths(input: CatalogueRecordInput): void {
  cap(input.specSource, 120, "The committed source code");
  cap(input.publicShortDescription, 600, "The short description");
  cap(input.publicLongDescription, 4000, "The long description");
  cap(input.storeCategorySlug, 120, "The store category slug");
  cap(input.seoTitle, 191, "The SEO title");
  cap(input.seoDescription, 320, "The SEO description");
  cap(input.productSlug, 140, "The product slug");
  cap(input.searchTerms, 300, "The search terms");
  cap(input.planName, 191, "The plan name");
  cap(input.publisher, 191, "The publisher");
  cap(input.renewalBehaviour, 300, "The renewal behaviour");
  if (input.storeCategorySlug != null && input.storeCategorySlug !== "" && !isWellFormedSlug(input.storeCategorySlug)) {
    throw new CatalogueRuleError(SLUG_FORMAT_MESSAGE, "storeCategorySlug");
  }
  if (input.productSlug != null && input.productSlug !== "" && !isWellFormedSlug(input.productSlug)) {
    throw new CatalogueRuleError(SLUG_FORMAT_MESSAGE, "productSlug");
  }
  if (input.billingShape != null && input.billingShape !== "FIXED" && input.billingShape !== "CONSUMPTION") {
    throw new CatalogueRuleError('Billing shape must be "fixed" or "consumption".', "billingShape");
  }
}

/** The OFF landings in a set of audit rows, as a comparable mark:
 * the ids of EVERY OFF-landing row - the full landing set. An OFF
 * landing is an audit row whose changed fields carry showOnWebsite
 * to false; every OFF writer (the switch, unpublish, the
 * kind-change retire) writes that row inside the same entry-locked
 * transaction as the intent write itself, so a landing becomes
 * visible to a committed read exactly when it has committed.
 * Timestamps play no part in the mark: a landing's `at` is whatever
 * the writing host's clock said, and a clock that steps backward
 * stamps a genuinely new landing OLDER than the landing before it -
 * its row id is still new to the set, and the set comparison below
 * catches it. */
type OffLandingMark = { rowIds: string[] };

function offLandingMark(rows: readonly { id: string; after: unknown }[]): OffLandingMark | null {
  const rowIds: string[] = [];
  for (const row of rows) {
    const after = (row.after ?? null) as Record<string, unknown> | null;
    if (after === null || after.showOnWebsite !== false) continue;
    rowIds.push(row.id);
  }
  return rowIds.length > 0 ? { rowIds } : null;
}

/** True when the locked re-read's landing set is anything other
 * than EXACTLY the start set. A strict superset means an OFF
 * landed during the call (first-lander-wins - refuse). Anything
 * else - a set that shrank, lost a row, or diverged at the same
 * size - cannot be explained by any writer, because audit rows
 * are never deleted or rewritten; it is doubt, and doubt resolves
 * toward refusal, never toward publish. */
function offLandedSince(current: OffLandingMark | null, start: OffLandingMark | null): boolean {
  const currentIds = new Set(current?.rowIds ?? []);
  const startIds = new Set(start?.rowIds ?? []);
  if (currentIds.size !== startIds.size) return true;
  for (const rowId of currentIds) if (!startIds.has(rowId)) return true;
  return false;
}

/** A record's current OFF-landing mark, from committed state. The
 * audit scan is unbounded (a fixed window could slide past a fresh
 * OFF row behind newer child-write rows). */
async function readOffLandingMark(client: Db | Tx, id: string): Promise<OffLandingMark | null> {
  const rows = await client.auditLog.findMany({
    where: { entityType: "StoreCatalogueItem", entityId: id },
    select: { id: true, after: true },
  });
  return offLandingMark(rows);
}

async function loadRecord(tx: Tx, id: string): Promise<RecordWithChildren> {
  return tx.storeCatalogueItem.findUniqueOrThrow({
    where: { id },
    include: { specs: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] }, photos: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] }, faqs: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] }, item: true },
  });
}

/** Another record currently in the served set holding this SKU, if any. */
async function servedSkuHolder(tx: Tx, sku: string, exceptRecordId: string): Promise<StoreCatalogueItem | null> {
  const rows = await tx.storeCatalogueItem.findMany({
    where: {
      publishedAt: { not: null },
      availability: { not: "HIDDEN" },
      NOT: { id: exceptRecordId },
      item: { active: true, sku: { equals: sku } },
    },
    include: { item: { select: { sku: true } } },
  });
  return rows[0] ?? null;
}

async function resolveVocabulary(tx: Tx, supplied: readonly string[] | null | undefined): Promise<string[] | null> {
  if (supplied !== undefined) return supplied && supplied.length > 0 ? [...supplied] : null;
  const snap = await getSettingsSnapshot(prismaSettingsStore(tx));
  const vocab = snap.settings.storeCatalogue.categoryVocabulary;
  return vocab.length > 0 ? vocab : null;
}

/**
 * M5: everything computeIssues would otherwise load PER RECORD, loaded
 * ONCE for a whole list. Built by buildPrefetchedIssueContext and passed
 * to computeIssues by list views; single-record callers never pass it
 * and keep the exact per-record queries. Every map reproduces the
 * per-record query's semantics (same rows considered, same screens):
 *  - floorByItemId: itemFloor over the Item's ACTIVE cost records with
 *    one shared `today` and one shared divisor read (checkItemPriceFloor
 *    re-read both per record; the values are the same within one list).
 *    Only Items the floor limb can fire for (Shelf-1, FIRM/INDICATIVE,
 *    priced) are present; a missing key means the limb cannot fire.
 *  - servedHolderIdsBySku: ids of records in the served set (published,
 *    not HIDDEN, active Item) per SKU — servedSkuHolder's row set.
 *  - slugLiveHolderIdsBySlug / slugRetiredHolderIdsBySlug: live holders
 *    per slug and unconsumed retired-slug holders per slug —
 *    slugHeldByAnother's two row sets.
 *  - vocabulary / supplierNames: the per-record-invariant loads,
 *    resolved once (resolveVocabulary with nothing supplied, and
 *    loadSupplierNames).
 */
export type PrefetchedIssueContext = {
  supplierNames: string[];
  vocabulary: string[] | null;
  floorByItemId: Map<string, ItemFloor | null>;
  servedHolderIdsBySku: Map<string, Set<string>>;
  slugLiveHolderIdsBySlug: Map<string, Set<string>>;
  slugRetiredHolderIdsBySlug: Map<string, Set<string>>;
};

export type PrefetchRecordShape = Pick<StoreCatalogueItem, "id" | "itemId" | "priceState" | "sellingPrice" | "productSlug"> & {
  item: Pick<Item, "sku"> | null;
};

/** Load the PrefetchedIssueContext for a list of records in a constant
 * number of queries (~7), however long the list is. */
export async function buildPrefetchedIssueContext(
  tx: Tx,
  records: readonly PrefetchRecordShape[],
): Promise<PrefetchedIssueContext> {
  const supplierNames = await loadSupplierNames(tx);
  const vocabulary = await resolveVocabulary(tx, undefined);

  // Floor: only the records the floor limb fires for need a floor.
  const floorItemIds = [
    ...new Set(
      records
        .filter(
          (r) =>
            r.itemId != null &&
            (r.priceState === "FIRM" || r.priceState === "INDICATIVE") &&
            r.sellingPrice != null,
        )
        .map((r) => r.itemId!),
    ),
  ];
  const floorByItemId = new Map<string, ItemFloor | null>();
  if (floorItemIds.length > 0) {
    const costRows = await tx.itemCostRecord.findMany({
      where: { itemId: { in: floorItemIds }, status: "ACTIVE" },
    });
    const byItem = new Map<string, typeof costRows>();
    for (const row of costRows) {
      const list = byItem.get(row.itemId) ?? [];
      list.push(row);
      byItem.set(row.itemId, list);
    }
    const today = new Date();
    const governingByItem = new Map<string, Prisma.Decimal | null>();
    let anyGoverning = false;
    for (const itemId of floorItemIds) {
      const governingDp = highestGoverningDp(byItem.get(itemId) ?? [], today);
      governingByItem.set(itemId, governingDp);
      if (governingDp) anyGoverning = true;
    }
    // The divisor is read only when some Item actually has a floor —
    // exactly when itemFloor would have read it.
    const divisor = anyGoverning ? await readFloorDivisor(tx) : null;
    for (const itemId of floorItemIds) {
      const governingDp = governingByItem.get(itemId) ?? null;
      floorByItemId.set(
        itemId,
        governingDp && divisor ? { governingDp, divisor, floorPrice: floorPriceFor(governingDp, divisor) } : null,
      );
    }
  }

  // Served-SKU holders: servedSkuHolder's row set, for every SKU on the
  // list in one query.
  const skus = [...new Set(records.map((r) => r.item?.sku).filter((s): s is string => !!s))];
  const servedHolderIdsBySku = new Map<string, Set<string>>();
  if (skus.length > 0) {
    const served = await tx.storeCatalogueItem.findMany({
      where: {
        publishedAt: { not: null },
        availability: { not: "HIDDEN" },
        item: { active: true, sku: { in: skus } },
      },
      select: { id: true, item: { select: { sku: true } } },
    });
    for (const row of served) {
      if (!row.item?.sku) continue;
      const set = servedHolderIdsBySku.get(row.item.sku) ?? new Set<string>();
      set.add(row.id);
      servedHolderIdsBySku.set(row.item.sku, set);
    }
  }

  // Slug holders: slugHeldByAnother's two row sets (live holders +
  // unconsumed retired slugs), for every well-formed slug on the list.
  const slugs = [
    ...new Set(
      records
        .map((r) => r.productSlug)
        .filter((s): s is string => !!s && isWellFormedSlug(s)),
    ),
  ];
  const slugLiveHolderIdsBySlug = new Map<string, Set<string>>();
  const slugRetiredHolderIdsBySlug = new Map<string, Set<string>>();
  if (slugs.length > 0) {
    const live = await tx.storeCatalogueItem.findMany({
      where: { productSlug: { in: slugs } },
      select: { id: true, productSlug: true },
    });
    for (const row of live) {
      if (!row.productSlug) continue;
      const set = slugLiveHolderIdsBySlug.get(row.productSlug) ?? new Set<string>();
      set.add(row.id);
      slugLiveHolderIdsBySlug.set(row.productSlug, set);
    }
    const retired = await tx.storeCatalogueSlugHistory.findMany({
      where: { slug: { in: slugs }, consumedAt: null },
      select: { slug: true, catalogueItemId: true },
    });
    for (const row of retired) {
      const set = slugRetiredHolderIdsBySlug.get(row.slug) ?? new Set<string>();
      set.add(row.catalogueItemId);
      slugRetiredHolderIdsBySlug.set(row.slug, set);
    }
  }

  return { supplierNames, vocabulary, floorByItemId, servedHolderIdsBySku, slugLiveHolderIdsBySlug, slugRetiredHolderIdsBySlug };
}

function prefetchedFloorCheck(ctx: PrefetchedIssueContext, itemId: string, price: Prisma.Decimal): FloorCheck {
  const floor = ctx.floorByItemId.get(itemId) ?? null;
  if (!floor) return { ok: true, floor: null };
  return priceClearsFloor(price, floor.governingDp, floor.divisor) ? { ok: true, floor } : { ok: false, floor };
}

function setHasOther(set: Set<string> | undefined, selfId: string): boolean {
  if (!set) return false;
  for (const id of set) if (id !== selfId) return true;
  return false;
}

function prefetchedServedHolder(ctx: PrefetchedIssueContext, sku: string, selfId: string): boolean {
  return setHasOther(ctx.servedHolderIdsBySku.get(sku), selfId);
}

function prefetchedSlugHeld(ctx: PrefetchedIssueContext, slug: string, selfId: string): boolean {
  return (
    setHasOther(ctx.slugLiveHolderIdsBySlug.get(slug), selfId) ||
    setHasOther(ctx.slugRetiredHolderIdsBySlug.get(slug), selfId)
  );
}

/** Pricelist plan §5.1 (K5), B5: the price_valid_until horizon for a
 * price set or re-confirmed by hand — the earliest of (set date + 15
 * days), the next monthly refresh, and the governing supplier
 * valid_until, over the Item's §5.1 governing set. */
async function priceValidUntilFor(tx: Tx, itemId: string, setAt: Date): Promise<Date> {
  const records = await tx.itemCostRecord.findMany({ where: { itemId } });
  const batchIds = [...new Set(records.map((r) => r.batchId))];
  const batches =
    batchIds.length > 0 ? await tx.pricelistImportBatch.findMany({ where: { id: { in: batchIds } } }) : [];
  const governing = selectGoverningRecords(records, batches, setAt);
  return computePriceValidUntil(setAt, governing.map((r) => r.validUntil));
}

export class StoreCatalogueService {
  // ---------------------------------------------------------------------
  // Reads
  // ---------------------------------------------------------------------

  async getRecord(id: string): Promise<RecordWithChildren | null> {
    return db.storeCatalogueItem.findUnique({
      where: { id },
      include: { specs: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] }, photos: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] }, faqs: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] }, item: true },
    });
  }

  /** Worklist drafts with the times-quoted prioritisation aggregate
   * (detail plan §4): a read-time aggregate over the Item's quote lines on
   * quotes with status SENT / WON / LOST — count + max Quote.date. */
  async listDraftWorklist(): Promise<
    { record: RecordWithChildren; timesQuoted: number; lastQuotedAt: Date | null }[]
  > {
    const drafts = await db.storeCatalogueItem.findMany({
      where: { publishedAt: null },
      include: { specs: true, photos: true, faqs: true, item: true },
      orderBy: { updatedAt: "desc" },
    });
    const itemIds = drafts.map((d) => d.itemId).filter((v): v is string => !!v);
    const lines = itemIds.length
      ? await db.quoteItem.findMany({
          where: { itemId: { in: itemIds }, quote: { status: { in: ["SENT", "WON", "LOST"] } } },
          select: { itemId: true, quote: { select: { date: true } } },
        })
      : [];
    const agg = new Map<string, { count: number; last: Date | null }>();
    for (const line of lines) {
      if (!line.itemId) continue;
      const cur = agg.get(line.itemId) ?? { count: 0, last: null };
      cur.count += 1;
      if (!cur.last || line.quote.date > cur.last) cur.last = line.quote.date;
      agg.set(line.itemId, cur);
    }
    return drafts.map((record) => {
      const a = record.itemId ? agg.get(record.itemId) : undefined;
      return { record, timesQuoted: a?.count ?? 0, lastQuotedAt: a?.last ?? null };
    });
  }

  // ---------------------------------------------------------------------
  // publishIssues — the readiness gate (catalogue §3.4 + detail §5.3)
  // ---------------------------------------------------------------------

  async publishIssues(id: string, opts?: { vocabulary?: string[] | null }): Promise<PublishIssues> {
    return db.$transaction(async (tx) => {
      const record = await loadRecord(tx, id);
      return this.computeIssues(tx, record, opts?.vocabulary);
    });
  }

  async computeIssues(
    tx: Tx,
    record: RecordWithChildren,
    suppliedVocabulary?: readonly string[] | null,
    prefetched?: PrefetchedIssueContext,
  ): Promise<PublishIssues> {
    const blocking: PublishIssue[] = [];
    const warnings: PublishIssue[] = [];
    const shelf1 = record.itemId != null;

    // Price backstop (the write-rule matrix makes these unreachable for
    // service-written data; they guard data written outside the service).
    if (record.priceState === "FIRM" || record.priceState === "INDICATIVE") {
      if (record.sellingPrice == null) {
        blocking.push({ code: "price_missing", field: "sellingPrice", message: "A selling price is needed before this can publish." });
      }
    }
    if (record.priceState === "FIRM" && !record.specSource) {
      blocking.push({ code: "firm_source_missing", field: "specSource", message: "A firm price needs a committed source code before this can publish." });
    }

    if (!shelf1) {
      // Shelf 2 keeps exactly its settled gate — none of the Shelf-1
      // additions (SEO pair, slug, photo alt text) are ever demanded of it.
      if (!record.planName) blocking.push({ code: "plan_name_missing", field: "planName", message: "Give the plan a name before it can publish." });
      if (!record.publisher) blocking.push({ code: "publisher_missing", field: "publisher", message: "Name the publisher before this plan can publish." });
      if (!record.billingShape) blocking.push({ code: "billing_shape_missing", field: "billingShape", message: "Set the billing shape (fixed or consumption) before this plan can publish." });
      if (record.billingShape === "FIXED") {
        const terms = Array.isArray(record.termOptions) ? record.termOptions : [];
        if (terms.length === 0) blocking.push({ code: "term_options_missing", field: "termOptions", message: "A fixed-shape plan needs at least one term option before it can publish." });
      }
      if (record.billingShape === "CONSUMPTION") {
        warnings.push({ code: "consumption", message: "Consumption billing: the store treats this plan as on-quotation whatever price state is stored." });
      }
      return { blocking, warnings };
    }

    const item = record.item;
    if (!item) {
      blocking.push({ code: "item_missing", message: "This record has no linked Item." });
      return { blocking, warnings };
    }
    // The §4.7 store floor, publish half (pricelist plan B4, AT-F3):
    // a stored public price under the CURRENT floor blocks publish.
    // The floor can rise under a stored price (a pricier governing
    // list lands, or the divisor setting drops), and no publish path
    // — publish, explicit publish, unhide, the website toggle — may
    // carry a below-floor price live. The save-time refusal lives in
    // writeRecord; the remedy for a live below-floor price is the
    // apply/sweep demotion, never a publish over the floor.
    if (
      (record.priceState === "FIRM" || record.priceState === "INDICATIVE") &&
      record.sellingPrice != null
    ) {
      const floorCheck = prefetched
        ? prefetchedFloorCheck(prefetched, item.id, record.sellingPrice)
        : await checkItemPriceFloor(tx, item.id, record.sellingPrice);
      if (!floorCheck.ok) {
        blocking.push({
          code: "price_below_floor",
          field: "sellingPrice",
          message: `This price is below the store floor — the lowest public price for this product is ${formatPesos(floorCheck.floor.floorPrice)}. Raise the price to at least the floor before this can publish.`,
        });
      }
    }
    // §5.3 step 1 (pricelist plan B5, fix round PR #570 Major 3): a
    // review-flagged record shows ON_QUOTATION until a person's review
    // clears the flag — so it can never publish while flagged. This
    // limb is what makes the step bind at publish time: demotion sets
    // the flag and (for published records) sets the price aside, but
    // an UNPUBLISHED flagged record keeps its stored price by design,
    // and without this limb an ordinary publish carried that price
    // live over a revoked committed source. Every publish path —
    // publish, explicit publish, unhide, the website toggle — runs
    // this gate, so every path inherits the limb. The pricelist
    // restore act reads this gate for readiness and sets this one
    // code aside: the restore IS the person's review.
    if (record.reviewFlag) {
      blocking.push({
        code: "review_flag",
        field: "reviewFlag",
        message: "This listing is flagged for review — it stays on quotation and cannot publish until the review is finished in the pricelist review queue.",
      });
    }
    if (!item.active) {
      blocking.push({ code: "item_inactive", message: "The product is deactivated — reactivate it before this can publish." });
    }
    if (item.kind !== "GOODS") {
      blocking.push({ code: "item_kind", message: "Services are not store products — a record linked to a Services item can never publish." });
    }
    if (!item.sku) {
      blocking.push({ code: "sku_missing", field: "sku", message: "The product needs a SKU before it can publish — the store keys on it." });
    } else {
      const holder = prefetched
        ? prefetchedServedHolder(prefetched, item.sku, record.id)
        : await servedSkuHolder(tx, item.sku, record.id);
      if (holder) {
        blocking.push({ code: "sku_served_collision", field: "sku", message: `Another live listing already uses SKU ${item.sku}. Unpublish that listing first.` });
      }
    }
    if (record.photos.length === 0) {
      blocking.push({ code: "photo_missing", message: "Add at least one photo before this can publish." });
    } else {
      const primary = record.photos.find((p) => p.isPrimary) ?? record.photos[0]!;
      if (!primary.altText) {
        blocking.push({ code: "primary_photo_alt_missing", field: "altText", message: "The main photo needs alt text before this can publish." });
      }
    }
    if (!record.publicShortDescription) {
      blocking.push({ code: "short_description_missing", field: "publicShortDescription", message: "Write the public short description before this can publish." });
    }
    if (!record.storeCategorySlug) {
      blocking.push({ code: "category_missing", field: "storeCategorySlug", message: "Pick the store category before this can publish." });
    } else if (!isWellFormedSlug(record.storeCategorySlug)) {
      blocking.push({ code: "category_malformed", field: "storeCategorySlug", message: "The store category must be a lowercase slug." });
    } else {
      const vocabulary = prefetched ? prefetched.vocabulary : await resolveVocabulary(tx, suppliedVocabulary);
      if (vocabulary && !vocabulary.includes(record.storeCategorySlug)) {
        blocking.push({ code: "category_not_in_vocabulary", field: "storeCategorySlug", message: `The store category "${record.storeCategorySlug}" is not in the governed category list.` });
      }
    }
    if (!record.seoTitle) blocking.push({ code: "seo_title_missing", field: "seoTitle", message: "Write the SEO title before this can publish." });
    if (!record.seoDescription) blocking.push({ code: "seo_description_missing", field: "seoDescription", message: "Write the SEO description before this can publish." });
    if (!record.productSlug) {
      blocking.push({ code: "slug_missing", field: "productSlug", message: "This listing needs its product slug before it can publish." });
    } else if (!isWellFormedSlug(record.productSlug)) {
      blocking.push({ code: "slug_malformed", field: "productSlug", message: "The product slug must be lowercase letters, numbers and single hyphens." });
    } else if (
      prefetched
        ? prefetchedSlugHeld(prefetched, record.productSlug, record.id)
        : await slugHeldByAnother(tx, record.productSlug, record.id)
    ) {
      blocking.push({ code: "slug_taken", field: "productSlug", message: `The slug "${record.productSlug}" is already used or retired by another listing.` });
    }

    // Guarded-name value scrub over every public-copy field.
    const supplierNames = prefetched ? prefetched.supplierNames : await loadSupplierNames(tx);
    const hits = scrubFields(publicCopyFields(record), supplierNames);
    for (const hit of hits) {
      blocking.push({ code: "scrub_hit", field: hit.field, message: `The ${hit.field} mentions "${hit.term}", a supplier name — public copy must never name a supplier.` });
    }

    if (!record.publicLongDescription) warnings.push({ code: "long_description_empty", message: "The long description is empty." });
    if (!record.specs.some((s) => s.isHighlight)) warnings.push({ code: "no_highlight_specs", message: "No highlight specs are picked." });
    if (record.faqs.length === 0) warnings.push({ code: "no_faq", message: "No FAQ rows yet." });
    if (!item.brand || !item.model) warnings.push({ code: "brand_model_empty", message: "The product's brand or model is empty." });
    return { blocking, warnings };
  }

  // ---------------------------------------------------------------------
  // upsertRecord — the write-rule matrix on the RESULTING record (§3.4)
  // ---------------------------------------------------------------------

  async createRecord(input: CatalogueRecordInput, actor: CatalogueActor): Promise<StoreCatalogueItem> {
    try {
      return await db.$transaction(async (tx) => this.writeRecord(tx, null, input, actor), {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
      });
    } catch (e) {
      // Start race (review round 1): two Starts for the same Item — the
      // loser hits the itemId unique index. The loser lands on the
      // existing record instead of a raw 500: re-read and return it.
      if (input.itemId && isUniqueViolation(e)) {
        const existing = await db.storeCatalogueItem.findUnique({ where: { itemId: input.itemId } });
        if (existing) return existing;
      }
      // The Item disappeared between render and click: a plain-words
      // not-found outcome, never a raw FK error.
      if (input.itemId && isForeignKeyViolation(e)) {
        throw new CatalogueRuleError(
          "That product no longer exists — it may have been removed. Reload the list and try again.",
          "itemId",
        );
      }
      throw e;
    }
  }

  async updateRecord(id: string, input: CatalogueRecordInput, actor: CatalogueActor): Promise<StoreCatalogueItem> {
    return db.$transaction(
      async (tx) => {
        // The entry lock comes FIRST and the deciding read happens under
        // it (the same discipline as publish / unpublish / setIntentOff):
        // the hide/unhide approve gate in writeRecord is decided on this
        // LOCKED record, so a publish that lands first wins the lock and
        // the gate then meets the record as it actually is.
        await lockCatalogueEntry(tx, id);
        const existing = await loadRecord(tx, id);
        return this.writeRecord(tx, existing, input, actor);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }

  /** A unique violation on a save that SETS the slug (review round 2):
   * the unlocked slug-held check above raced a concurrent save of the
   * same slug and the productSlug unique index caught it. Report the
   * same plain-words slug-taken refusal the check produces — a
   * human-chosen slug is never silently suffixed, and a raw Prisma
   * P2002 never surfaces. A violation on any OTHER index (e.g. the
   * itemId unique) is not a slug problem and is rethrown untouched. */
  private slugWriteError(e: unknown, slugBeingSet: boolean, slug: string | null): unknown {
    if (!isUniqueViolation(e) || !slugBeingSet || !slug) return e;
    const target = (e as { meta?: { target?: unknown } }).meta?.target;
    const targetText = Array.isArray(target) ? target.join(" ") : String(target ?? "");
    if (targetText && !targetText.includes("productSlug")) return e;
    return new CatalogueRuleError(
      `The slug "${slug}" is already used or retired by another listing. Pick a different slug.`,
      "productSlug",
    );
  }

  /** The shared write path. Runs inside the caller's transaction. */
  async writeRecord(
    tx: Tx,
    existing: RecordWithChildren | null,
    input: CatalogueRecordInput,
    actor: CatalogueActor,
  ): Promise<StoreCatalogueItem> {
    validateLengths(input);
    const shelf: StoreShelf = input.shelf ?? existing?.shelf ?? "PRODUCTS";
    if (existing && input.shelf && input.shelf !== existing.shelf && existing.everPublished) {
      throw new CatalogueRuleError("This record has been published, so its shelf can't change. Start a new record on the other shelf instead.", "shelf");
    }
    if (existing && shelf === "SUBSCRIPTIONS" && existing.shelf !== "SUBSCRIPTIONS" && existing.faqs.length > 0) {
      throw new CatalogueRuleError("This listing has FAQs \u2014 plans do not carry FAQs. Delete the FAQs before switching this record to Subscriptions.", "shelf");
    }
    const itemId = input.itemId !== undefined ? input.itemId : (existing?.itemId ?? null);
    if (shelf === "PRODUCTS" && !itemId) {
      throw new CatalogueRuleError("A products record needs a linked Item.", "itemId");
    }
    if (shelf === "SUBSCRIPTIONS" && itemId) {
      throw new CatalogueRuleError("A subscription record has no linked Item — its plan fields carry its identity.", "itemId");
    }
    if (!existing && itemId) {
      // Start guards (review round 1): a missing Item is a plain-words
      // not-found, and a SERVICES Item never gets a catalogue record —
      // PR 1's settled rule (auto-draft.ts): SERVICES Items never draft,
      // and a SERVICES record can never publish (item_kind blocking).
      const linkedItem = await tx.item.findUnique({ where: { id: itemId }, select: { kind: true } });
      if (!linkedItem) {
        throw new CatalogueRuleError(
          "That product no longer exists — it may have been removed. Reload the list and try again.",
          "itemId",
        );
      }
      if (linkedItem.kind === "SERVICES") {
        throw new CatalogueRuleError("Services are not store products — a Services item can't have a catalogue entry.", "itemId");
      }
    }
    if (existing && input.expectedUpdatedAt) {
      requireMatchingUpdatedAt(existing.updatedAt, input.expectedUpdatedAt, STALE_EDIT_MESSAGE_CATALOGUE);
    }
    if (
      existing?.publishedAt &&
      input.productSlug !== undefined &&
      (input.productSlug ?? null) !== existing.productSlug
    ) {
      throw new CatalogueRuleError(
        "The slug is locked while this listing is published — unpublish it, change the slug, then publish again.",
        "productSlug",
      );
    }

    // Merge onto the resulting record.
    const pick = <K extends keyof CatalogueRecordInput>(key: K, fallback: unknown) =>
      input[key] !== undefined ? input[key] : fallback;
    let priceText: string | null;
    if (input.sellingPrice !== undefined) {
      priceText = input.sellingPrice === null ? null : SellingPrice.parse(input.sellingPrice, { priceConfirmed: input.priceConfirmed }).pesos;
    } else {
      priceText = existing?.sellingPrice != null ? String(existing.sellingPrice) : null;
    }
    const priceProvided = input.sellingPrice !== undefined && input.sellingPrice !== null;
    let priceState: StorePriceState =
      input.priceState ?? existing?.priceState ?? (priceProvided ? "INDICATIVE" : "ON_QUOTATION");
    // Unspecified state on a fresh write carrying a price defaults to
    // INDICATIVE (clause (c)) — never FIRM.
    if (!existing && input.priceState === undefined && priceProvided) priceState = "INDICATIVE";

    const merged = {
      shelf,
      itemId,
      priceState,
      availability: (pick("availability", existing?.availability ?? "QUOTE_ONLY") as StoreAvailability) ?? "QUOTE_ONLY",
      specSource: (pick("specSource", existing?.specSource ?? null) as string | null) ?? null,
      publicShortDescription: (pick("publicShortDescription", existing?.publicShortDescription ?? null) as string | null) ?? null,
      publicLongDescription: (pick("publicLongDescription", existing?.publicLongDescription ?? null) as string | null) ?? null,
      storeCategorySlug: (pick("storeCategorySlug", existing?.storeCategorySlug ?? null) as string | null) ?? null,
      seoTitle: (pick("seoTitle", existing?.seoTitle ?? null) as string | null) ?? null,
      seoDescription: (pick("seoDescription", existing?.seoDescription ?? null) as string | null) ?? null,
      productSlug: (pick("productSlug", existing?.productSlug ?? null) as string | null) ?? null,
      searchTerms: (pick("searchTerms", existing?.searchTerms ?? null) as string | null) ?? null,
      planName: (pick("planName", existing?.planName ?? null) as string | null) ?? null,
      publisher: (pick("publisher", existing?.publisher ?? null) as string | null) ?? null,
      termOptions: (pick("termOptions", existing?.termOptions ?? null) as Prisma.InputJsonValue | null) ?? null,
      seatsMin: (pick("seatsMin", existing?.seatsMin ?? null) as number | null) ?? null,
      seatsMax: (pick("seatsMax", existing?.seatsMax ?? null) as number | null) ?? null,
      seatsStep: (pick("seatsStep", existing?.seatsStep ?? null) as number | null) ?? null,
      billingShape: (pick("billingShape", existing?.billingShape ?? null) as string | null) ?? null,
      renewalBehaviour: (pick("renewalBehaviour", existing?.renewalBehaviour ?? null) as string | null) ?? null,
    };

    // The hide/unhide approve gate (Release 26 cold-review Major,
    // mirroring the PR #533 switch-off gate in setIntentOff): hiding a
    // PUBLISHED listing takes it off the website - writeRecord stamps
    // the change and the sync feed emits a tombstone, the identical
    // website effect to switching off, which #533 reserved to
    // Approvers - and unhiding a published listing returns it INTO the
    // served set, the mirror image. Both transitions are therefore
    // Approver actions when the stored record is published, decided
    // here on the record inside the transaction (the updateRecord
    // caller holds the entry lock on it). A refusal throws before any
    // write, so no state, audit, stamp or change-feed row lands.
    // Transitions on never-published records stay edit_data, and a
    // no-op transition (already HIDDEN -> HIDDEN, or a save that keeps
    // a served availability) is not gated.
    if (existing?.publishedAt && !can(actor, "approve")) {
      if (merged.availability === "HIDDEN" && existing.availability !== "HIDDEN") {
        throw new CatalogueRuleError(
          "Only an Approver can hide a published listing - hiding it takes it off the website. Ask an Approver to hide it.",
          "availability",
        );
      }
      if (existing.availability === "HIDDEN" && merged.availability !== "HIDDEN") {
        throw new CatalogueRuleError(
          "Only an Approver can unhide a published listing - unhiding it puts it back on the website. Ask an Approver to unhide it.",
          "availability",
        );
      }
    }

    // The write-rule matrix, evaluated on the resulting record.
    if (priceState === "ON_QUOTATION") {
      priceText = null; // cleared in the same audited write (§3.4 matrix row)
    } else if (priceState === "FIRM") {
      if (priceText == null) throw new CatalogueRuleError("A firm price needs a selling price. Enter the price, or choose Indicative or On quotation.", "sellingPrice");
      if (!merged.specSource) throw new CatalogueRuleError("A firm price needs a committed source code. Add the source code, or choose Indicative.", "specSource");
    } else if (priceState === "INDICATIVE") {
      if (priceText == null) throw new CatalogueRuleError("An indicative price needs a selling price — the store shows a price for indicative listings. Enter the price, or choose On quotation.", "sellingPrice");
    }
    // The keep-firm rule: a FIRM result — set or merely kept — needs approve.
    if (priceState === "FIRM" && !can(actor, "approve")) {
      throw new CatalogueRuleError("Only an Approver can set or keep a firm price. Ask an Approver to save this record, or choose Indicative.", "priceState");
    }
    // The §4.7 store floor, save half (pricelist plan B4, AT-F1/F2/F4):
    // a save that SETS the price or the price state — or creates the
    // record — may not land a FIRM/INDICATIVE price under the floor,
    // for any actor, Approvers included; there is no override. A save
    // that RELINKS the record to a different Item establishes the pair
    // too (fix round, scenario hunt on PR #569): the stored price is
    // checked against the NEW Item's floor — §4.7 admits no exception,
    // and a published record relinked to a higher-floor Item would
    // otherwise carry a below-floor price live without ever re-facing
    // the publish gate. A save touching none of these (an availability
    // flip, a copy edit) does not re-litigate a stored price: the
    // publish gate refuses (re)publish while below floor
    // (computeIssues), and apply/sweep demotion is the remedy for a
    // floor that rose under a live price.
    // ON_QUOTATION carries no price and is never floor-checked, and
    // an Item with no governing cost records has no floor (§4.7).
    const itemRelinked = !!existing && itemId !== existing.itemId;
    const pricePairEstablished =
      !existing || input.sellingPrice !== undefined || input.priceState !== undefined || itemRelinked;
    if (pricePairEstablished && merged.itemId && priceState !== "ON_QUOTATION" && priceText != null) {
      const floorCheck = await checkItemPriceFloor(tx, merged.itemId, new Prisma.Decimal(priceText));
      if (!floorCheck.ok) {
        throw new CatalogueRuleError(
          `That price is below the store floor — the lowest public price for this product is ${formatPesos(floorCheck.floor.floorPrice)}. Raise the price to at least the floor, or choose On quotation. Nothing was changed.`,
          "sellingPrice",
        );
      }
    }
    // Slug uniqueness against live slugs and retired slugs (gate backstop
    // is the unique index; this is the friendly error at save time).
    if (merged.productSlug) {
      const selfId = existing?.id ?? "";
      if (await slugHeldByAnother(tx, merged.productSlug, selfId)) {
        throw new CatalogueRuleError(`The slug "${merged.productSlug}" is already used or retired by another listing. Pick a different slug.`, "productSlug");
      }
    }
    // Whether THIS save sets or changes the slug (rather than merely
    // keeping the stored one): decides whether a unique-index hit on the
    // write below is reported as the slug-taken refusal (round 2).
    const slugBeingSet =
      input.productSlug !== undefined && merged.productSlug !== (existing?.productSlug ?? null);
    // Published-record edit scrub (§5.3): the post-save public-copy set is
    // checked whole; a hit refuses the save — no write, no stamp.
    if (existing?.publishedAt) {
      const supplierNames = await loadSupplierNames(tx);
      const hits = scrubFields(
        publicCopyFields({
          ...merged,
          specs: existing.specs,
          photos: existing.photos,
          faqs: existing.faqs,
        }),
        supplierNames,
      );
      if (hits.length > 0) {
        const hit = hits[0]!;
        throw new CatalogueRuleError(
          `This save was refused: the ${hit.field} mentions "${hit.term}", a supplier name. Public copy must never name a supplier — fix that field and save again. Nothing was changed.`,
          hit.field,
        );
      }
    }

    const data: Prisma.StoreCatalogueItemUncheckedCreateInput = {
      shelf: merged.shelf,
      itemId: merged.itemId,
      sellingPrice: priceText,
      priceState,
      availability: merged.availability,
      specSource: merged.specSource,
      publicShortDescription: merged.publicShortDescription,
      publicLongDescription: merged.publicLongDescription,
      storeCategorySlug: merged.storeCategorySlug,
      seoTitle: merged.seoTitle,
      seoDescription: merged.seoDescription,
      productSlug: merged.productSlug,
      searchTerms: merged.searchTerms,
      planName: merged.planName,
      publisher: merged.publisher,
      termOptions: merged.termOptions ?? undefined,
      seatsMin: merged.seatsMin,
      seatsMax: merged.seatsMax,
      seatsStep: merged.seatsStep,
      billingShape: merged.billingShape,
      renewalBehaviour: merged.renewalBehaviour,
    };

    if (!existing) {
      let created: StoreCatalogueItem;
      try {
        created = await tx.storeCatalogueItem.create({ data });
      } catch (e) {
        throw this.slugWriteError(e, slugBeingSet, merged.productSlug);
      }
      await writeAudit(tx, {
        userId: actor.id,
        entityType: "StoreCatalogueItem",
        entityId: created.id,
        action: input.auditAction ?? "create",
        after: toAuditPlain({ ...created }),
      });
      // B5 (K5): a price set at creation carries its validity horizon.
      if (created.itemId && created.sellingPrice != null && created.priceState !== "ON_QUOTATION") {
        await tx.storeCatalogueItem.update({
          where: { id: created.id },
          data: { priceValidUntil: await priceValidUntilFor(tx, created.itemId, new Date()) },
        });
      }
      await stampCatalogueChange(tx, created.id);
      return tx.storeCatalogueItem.findUniqueOrThrow({ where: { id: created.id } });
    }

    // No-change save: not a mutation — no audit row, no stamp.
    const beforePlain = toAuditPlain({ ...existing });
    const afterPlain = toAuditPlain({ ...existing, ...data, sellingPrice: priceText });
    const changedKeys = Object.keys(data).filter(
      (k) =>
        (data as Record<string, unknown>)[k] !== undefined &&
        JSON.stringify(beforePlain[k] ?? null) !== JSON.stringify(afterPlain[k] ?? null),
    );
    if (changedKeys.length === 0) return existing;

    const isUnhideEntry =
      existing.availability === "HIDDEN" && merged.availability !== "HIDDEN" && !!existing.publishedAt;
    // The stale-edit token is enforced IN the update itself (review round
    // 1, minor 9b): the version condition rides the WHERE, so a second
    // token-carrying save that read the same updatedAt cannot silently
    // overwrite the first — its update matches no row and is refused.
    let updated: StoreCatalogueItem;
    try {
      if (input.expectedUpdatedAt) {
        const res = await tx.storeCatalogueItem.updateMany({
          where: { id: existing.id, updatedAt: new Date(input.expectedUpdatedAt) },
          data,
        });
        if (res.count === 0) throw new DocRuleError(STALE_EDIT_MESSAGE_CATALOGUE);
        updated = await tx.storeCatalogueItem.findUniqueOrThrow({ where: { id: existing.id } });
      } else {
        updated = await tx.storeCatalogueItem.update({ where: { id: existing.id }, data });
      }
    } catch (e) {
      throw this.slugWriteError(e, slugBeingSet, merged.productSlug);
    }
    await writeAudit(tx, {
      userId: actor.id,
      entityType: "StoreCatalogueItem",
      entityId: existing.id,
      action: "update",
      before: toAuditPlain({ ...existing }),
      after: toAuditPlain({ ...updated }),
    });
    // B5 (K5): a save that sets or changes the price pair re-stamps
    // the validity horizon — the save IS the price-set/re-confirm
    // act §5.1's clock runs from. Copy-only saves never reach here
    // (pricePairEstablished is false for them).
    if (pricePairEstablished && updated.itemId && updated.sellingPrice != null && updated.priceState !== "ON_QUOTATION") {
      const pvu = await priceValidUntilFor(tx, updated.itemId, new Date());
      await tx.storeCatalogueItem.update({ where: { id: existing.id }, data: { priceValidUntil: pvu } });
      updated = { ...updated, priceValidUntil: pvu };
    } else if (pricePairEstablished && updated.priceValidUntil != null && (updated.sellingPrice == null || updated.priceState === "ON_QUOTATION")) {
      // The mirror image (fix round, PR #570 Minor (e)): a save that
      // CLEARS the price pair — to ON_QUOTATION, price nulled by the
      // write-rule matrix — clears the horizon with it. A stale
      // price_valid_until left on a price-less record is wrong data,
      // and a later resurrected price must never be read against a
      // horizon set for an earlier one.
      await tx.storeCatalogueItem.update({ where: { id: existing.id }, data: { priceValidUntil: null } });
      updated = { ...updated, priceValidUntil: null };
    }
    if (isUnhideEntry) {
      // Served-set entry (review round 1, fix 6): the deciding phase —
      // counter locked last, at stamp time — re-runs the FULL publishIssues
      // blocking list (vocabulary membership included), exactly as
      // publish() does (§3.4), plus the locking SKU read (§3.4 G2). Any
      // blocking issue refuses the unhide; the transaction rolls back and
      // the record stays hidden.
      await lockSyncCounter(tx);
      const fresh = await loadRecord(tx, existing.id);
      const final = await this.computeIssues(tx, fresh);
      if (final.blocking.length > 0) {
        throw new CatalogueRuleError(
          `This record stays hidden: ${final.blocking.map((i) => i.message).join(" ")}`,
          "availability",
        );
      }
      if (fresh.item?.sku) {
        const holderId = await servedSkuHolderIdLocked(tx, fresh.item.sku, fresh.id);
        if (holderId) {
          throw new CatalogueRuleError(`Another live listing already uses SKU ${fresh.item.sku}. This record stays hidden.`, "availability");
        }
      }
    }
    await stampCatalogueChange(tx, existing.id);
    return tx.storeCatalogueItem.findUniqueOrThrow({ where: { id: existing.id } });
  }

  // ---------------------------------------------------------------------
  // publish / unpublish
  // ---------------------------------------------------------------------

  /**
   * Publish semantics (§3.4 + §5.2): refuses only on blocking issues.
   * Item-linked records also refuse while the Item is inactive, and
   * re-verify the stored intent inside the transaction (Shelf-1 only —
   * a Shelf-2 record's inert showOnWebsite is never consulted). The
   * deciding re-check re-runs the FULL blocking list in the final phase,
   * under the counter lock, against the vocabulary current at that phase.
   * Refusals are returned, not thrown.
   */
  async publish(id: string, actor: CatalogueActor): Promise<PublishResult> {
    const result = await this.runPublish(id, actor, { intentOnFirst: false });
    return result.published ? { published: true, record: result.record } : { published: false, reason: result.reason };
  }

  /**
   * The one publish implementation (review round 1, fixes 2 + 5).
   * Permission: only approve actors publish — the check lives HERE, in the
   * service primitive, so every caller inherits it (§5.2 + §4.5).
   * Intent: with `intentOnFirst` (explicit Publish, T11) the intent-ON
   * write is the first step of THIS transaction — the same transaction the
   * final phase re-reads — and a refusal is caught inside the transaction
   * so the intent write still commits (the T11 landing). Without it
   * (completion saves), a refusal rolls the publish back whole.
   * Final phase: the counter is locked LAST; the stored intent (Shelf-1
   * only), the Item-active condition and the FULL blocking list are all
   * re-verified there against the locked re-read — an OFF that landed
   * first wins and nothing publishes.
   */
  private async runPublish(
    id: string,
    actor: CatalogueActor,
    opts: { intentOnFirst: boolean },
  ): Promise<(PublishResult & { intentCommitted: boolean })> {
    if (!can(actor, "approve")) {
      return {
        published: false,
        reason: "Only an Approver can publish a listing. Ask an Approver to publish it.",
        intentCommitted: false,
      };
    }
    let intentCommitted = false;
    const publishProgress = { entryWriteLanded: false };
    // The OFF-landing witness, read as this call's first database
    // act: every OFF landing committed at that instant, as a set
    // of audit-row ids (see offLandingMark). LINEARIZATION POINT:
    // "landed first" (S5.5) is defined at that read - the only
    // instant this call can observe the world before its
    // transaction takes the entry lock:
    // - an OFF committed before that instant stands complete in
    //   the start set, and the locked re-read inside the
    //   transaction finds the same set - so this call never
    //   refuses over it: a settled OFF is the deliberate T11 case
    //   and publishes (its intent-ON write below is the deliberate
    //   act that supersedes the settled OFF);
    // - an OFF landing in flight at that instant is invisible to
    //   the start set (its audit row commits with its transaction),
    //   and its writer holds the entry lock, so this call's
    //   transaction waits for it and then decides on the locked
    //   re-read, where the landing's row has joined the set: the
    //   OFF wins (first-lander-wins) and the publish refuses and
    //   writes nothing. A concurrent write that lands no OFF does
    //   not move the set and cannot refuse this publish: an
    //   unrelated edit writes no OFF row at all, and an unpublish
    //   of a record whose intent is ALREADY off writes an audit
    //   row whose diff carries no showOnWebsite change - there is
    //   no landing to record, because the intent was off before
    //   this call. That is correct, not a gap: the publish then
    //   decides on the record as re-read under the lock, after
    //   that write has serialized;
    // - an OFF landing after that instant likewise joins the set
    //   in the locked re-read - whatever timestamp it carries,
    //   even one stamped older than the settled landing before it
    //   (a host clock stepping backward) - or it serializes on
    //   this publish's entry lock and lands after the publish
    //   instead.
    // The comparison is by row identity over the FULL landing
    // set, never by timestamps and never by this call's wall
    // clock: an OFF committed in the same millisecond as a settled
    // one is still classified exactly - its row is either in the
    // start set (it settled before the call) or it is not (it
    // landed during the call). And any divergence between the two
    // sets that is not a pure addition - a row missing, a set
    // shrunk - is doubt, and doubt refuses (see offLandedSince).
    const offMarkAtStart = opts.intentOnFirst ? await readOffLandingMark(db, id) : null;
    try {
      const outcome = await db.$transaction(
        async (tx) => {
          // The entry lock comes FIRST, before the deciding read (the
          // same fix-5 discipline as unpublish / setIntentOn /
          // setIntentOff): an OFF that lands first holds this lock while
          // it commits, so this publish re-reads the record as it
          // actually landed and decides on locked state - an OFF and a
          // publish can never both win off one pre-commit snapshot
          // (catalogue S5.5 first-lander-wins).
          await lockCatalogueEntry(tx, id);
          let fresh = await loadRecord(tx, id);
          if (opts.intentOnFirst) {
            if (fresh.itemId && !fresh.showOnWebsite) {
              const offMarkNow = await readOffLandingMark(tx, id);
              if (offLandedSince(offMarkNow, offMarkAtStart)) {
                // An OFF landed first while this publish was in flight
                // (or the two witness sets diverged, which no writer
                // can explain - doubt refuses the same way): the OFF
                // wins, and the publish writes nothing at all.
                return { refused: "The listing was switched off — nothing published. Switch it on to publish.", record: null };
              }
            }
            await this.applyIntentOn(tx, fresh, actor);
            intentCommitted = true;
            fresh = await loadRecord(tx, id);
          }
          try {
            const record = await this.publishWithinTx(tx, fresh, actor, publishProgress);
            return { refused: null as string | null, record };
          } catch (e) {
            if (opts.intentOnFirst && e instanceof PublishRefusal) {
              // T11 landing: undo ONLY the publish's own entry write (the
              // audit row and slug consumption are written after the final
              // phase, so a refusal never produced them) and let the
              // transaction commit the intent write. The revert runs ONLY
              // when the publish write actually landed (round 2, minor
              // a): a refusal raised BEFORE the entry write needs no
              // revert, and the unconditional value-identical UPDATE
              // would still bump updatedAt — spuriously invalidating
              // another editor's expectedUpdatedAt token.
              if (publishProgress.entryWriteLanded) {
                await tx.storeCatalogueItem.update({
                  where: { id },
                  data: { publishedAt: fresh.publishedAt, everPublished: fresh.everPublished },
                });
              }
              return { refused: e.message, record: null };
            }
            throw e;
          }
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
      );
      if (outcome.refused != null) {
        return { published: false, reason: outcome.refused, intentCommitted };
      }
      return { published: true, record: outcome.record!, intentCommitted };
    } catch (e) {
      if (e instanceof PublishRefusal) return { published: false, reason: e.message, intentCommitted };
      throw e;
    }
  }

  /** The publish steps inside the caller's transaction. Throws
   * PublishRefusal on any refusal; writes the publishedAt entry update
   * BEFORE the final phase (so this transaction holds the entry row while
   * the counter lock is taken — entry first, counter last), and the audit
   * row + slug-history consumption only AFTER every final-phase check has
   * passed, immediately before the stamp. */
  private async publishWithinTx(
    tx: Tx,
    fresh: RecordWithChildren,
    actor: CatalogueActor,
    progress?: { entryWriteLanded: boolean },
  ): Promise<StoreCatalogueItem> {
    const id = fresh.id;
    if (fresh.itemId) {
      if (!fresh.item) throw new PublishRefusal("This record has no linked Item.");
      if (!fresh.item.active) {
        throw new PublishRefusal(`"${fresh.item.name}" is deactivated — a listing can't publish while its product is deactivated. Reactivate the product first.`);
      }
      if (!fresh.showOnWebsite) {
        throw new PublishRefusal("The listing was switched off — nothing published. Switch it on to publish.");
      }
    }
    const advisory = await this.computeIssues(tx, fresh);
    if (advisory.blocking.length > 0) {
      throw new PublishRefusal(
        `Not ready to publish: ${advisory.blocking.map((i) => i.message).join(" ")}`,
        advisory.blocking.map((i) => i.message),
      );
    }
    const now = new Date();
    const updated = await tx.storeCatalogueItem.update({
      where: { id },
      data: { publishedAt: now, everPublished: true },
    });
    if (progress) progress.entryWriteLanded = true;
    // Final phase: counter locked last; everything is re-verified against
    // the locked re-read (§5.2 commit-time re-verification).
    await lockSyncCounter(tx);
    const recheck = await loadRecord(tx, id);
    if (recheck.itemId) {
      if (!recheck.item) throw new PublishRefusal("This record has no linked Item.");
      if (!recheck.item.active) {
        throw new PublishRefusal(`"${recheck.item.name}" is deactivated — a listing can't publish while its product is deactivated. Reactivate the product first.`);
      }
      // The intent re-read (Shelf-1 only — a Shelf-2 record's inert
      // showOnWebsite is never consulted): an OFF that landed first wins.
      if (!recheck.showOnWebsite) {
        throw new PublishRefusal("The listing was switched off — nothing published. Switch it on to publish.");
      }
    }
    const final = await this.computeIssues(tx, recheck);
    if (final.blocking.length > 0) {
      throw new PublishRefusal(
        `Not ready to publish: ${final.blocking.map((i) => i.message).join(" ")}`,
        final.blocking.map((i) => i.message),
      );
    }
    // The SKU predicate is re-run as a locking read: under the counter
    // lock it sees entries committed by racing transactions, which the
    // snapshot reads above cannot (catalogue plan §3.4 G2).
    if (recheck.item?.sku) {
      const holderId = await servedSkuHolderIdLocked(tx, recheck.item.sku, id);
      if (holderId) {
        throw new PublishRefusal(`Another live listing already uses SKU ${recheck.item.sku}. This listing stays unpublished.`);
      }
    }
    await writeAudit(tx, {
      userId: actor.id,
      entityType: "StoreCatalogueItem",
      entityId: id,
      action: "update",
      before: toAuditPlain({ ...fresh }),
      after: toAuditPlain({ ...updated }),
    });
    // Slug-history consumption (§6.2): publishing under a slug consumes
    // this record's history rows for that slug, in the same action.
    if (updated.productSlug) {
      await tx.storeCatalogueSlugHistory.updateMany({
        where: { catalogueItemId: id, slug: updated.productSlug, consumedAt: null },
        data: { consumedAt: now },
      });
    }
    await stampCatalogueChange(tx, id);
    return tx.storeCatalogueItem.findUniqueOrThrow({ where: { id } });
  }

  /** The slug-history row for a published → unpublished transition (§5.1:
   * state-based, whatever action caused it), carrying the slug it was live
   * under. Deduped per slug while unconsumed. */
  async writeSlugHistoryRow(tx: Tx, record: StoreCatalogueItem): Promise<void> {
    if (!record.productSlug) return;
    const existing = await tx.storeCatalogueSlugHistory.findFirst({
      where: { catalogueItemId: record.id, slug: record.productSlug, consumedAt: null },
    });
    if (existing) return;
    await tx.storeCatalogueSlugHistory.create({
      data: { catalogueItemId: record.id, slug: record.productSlug, wasPublished: true },
    });
  }

  /** Shared unpublish writes inside a transaction (slug-history row +
   * publishedAt cleared + audit). Never stamps: the CALLER decides the
   * stamp in its final phase, from the locked re-read (review round 1,
   * fix 5) — a currently-served record stamps; a published-but-not-served
   * record takes the not-served path (no stamp). */
  async applyUnpublish(
    tx: Tx,
    record: RecordWithChildren,
    actor: CatalogueActor,
    opts: { intentOff: boolean },
  ): Promise<StoreCatalogueItem> {
    await this.writeSlugHistoryRow(tx, record);
    const updated = await tx.storeCatalogueItem.update({
      where: { id: record.id },
      data: { publishedAt: null, ...(opts.intentOff ? { showOnWebsite: false } : {}) },
    });
    await writeAudit(tx, {
      userId: actor.id,
      entityType: "StoreCatalogueItem",
      entityId: record.id,
      action: "update",
      before: toAuditPlain({ ...record }),
      after: toAuditPlain({ ...updated }),
    });
    return updated;
  }

  /** The final phase shared by unpublish and the OFF path: with the entry
   * row already locked and the unpublish writes done, lock the counter
   * LAST and decide the stamp from the pre-unpublish, entry-locked
   * snapshot (the `locked` record — its publishedAt / availability are
   * exactly the served state being unpublished, which the post-unpublish
   * row no longer shows) plus a fresh Item read taken now, under the
   * counter lock, so a racing publish / deactivation / reactivation
   * resolves deterministically (fix 5). */
  private async stampIfServedLocked(tx: Tx, locked: RecordWithChildren): Promise<void> {
    await lockSyncCounter(tx);
    const itemNow = locked.itemId
      ? await tx.item.findUnique({ where: { id: locked.itemId }, select: { active: true } })
      : null;
    if (isServed(locked, itemNow)) await stampCatalogueChange(tx, locked.id);
  }

  /** Deliberate unpublish. Only approve actors unpublish — the check lives
   * here in the service primitive (fix 2). On an already-unpublished
   * record this is a no-op writing no audit row. Unpublish ALWAYS clears
   * intent too (the "unpublish ⇒ intent OFF" invariant belongs to this
   * primitive, fix 5). A currently-served record stamps; a
   * published-but-not-served record takes the not-served path (no stamp) —
   * decided from the locked re-read, never a pre-lock snapshot. */
  async unpublish(id: string, actor: CatalogueActor): Promise<{ changed: boolean; record: StoreCatalogueItem }> {
    if (!can(actor, "approve")) {
      throw new CatalogueRuleError("Only an Approver can unpublish a listing. Ask an Approver to unpublish it.");
    }
    return db.$transaction(async (tx) => {
      // The entry lock comes FIRST, before the deciding read: an unpublish
      // that starts while a publish is mid-flight waits for the publish to
      // commit, then re-reads and unpublishes what actually landed — it is
      // never lost to a stale "not published" snapshot (fix 5).
      await lockCatalogueEntry(tx, id);
      const locked = await loadRecord(tx, id);
      if (!locked.publishedAt) return { changed: false, record: locked };
      await this.applyUnpublish(tx, locked, actor, { intentOff: true });
      await this.stampIfServedLocked(tx, locked);
      const final = await tx.storeCatalogueItem.findUniqueOrThrow({ where: { id } });
      return { changed: true, record: final };
    });
  }

  // ---------------------------------------------------------------------
  // The switch — intent operations (detail plan §5.2, T1–T12 semantics)
  // Intent flips never stamp.
  // ---------------------------------------------------------------------

  /** Slug generation at first intent-ON / first publish attempt (§6.2).
   * Concurrent minting (review round 2): two DIFFERENT records whose
   * Items share name/brand/model, saved at the same time, both generate
   * the identical base slug from unlocked reads, and the loser's write
   * hits the productSlug unique index. On that violation, re-run
   * generateProductSlug — the winner's slug is now committed, so the
   * retry mints the -2 suffix — and retry the write, bounded at 3
   * attempts; after that a plain-words CatalogueRuleError. A raw Prisma
   * P2002 never surfaces from this path, so every caller (intent-ON,
   * explicit Publish, saveWebsiteRecord completion) inherits the fix. */
  async ensureSlug(tx: Tx, record: RecordWithChildren): Promise<StoreCatalogueItem> {
    if (record.productSlug || !record.item) return record;
    const parts = [record.item.brand, record.item.model, record.item.name];
    let slug = await generateProductSlug(tx, parts, record.id);
    // Candidates already attempted in THIS call: never reselected, even
    // when a snapshot-isolated re-read still cannot see why they failed
    // (review round 3 — this also closes the round-2 oscillation minor).
    const tried = new Set<string>();
    for (let attempt = 1; ; attempt++) {
      try {
        tried.add(slug);
        return await tx.storeCatalogueItem.update({ where: { id: record.id }, data: { productSlug: slug } });
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
        if (attempt >= 3) {
          throw new CatalogueRuleError(
            "We couldn't set this listing's web address — several listings with the same name were saved at the same time. Save again and the address will be set.",
            "productSlug",
          );
        }
        const regenerated = await generateProductSlug(tx, parts, record.id);
        // A snapshot-isolated re-read can still miss the winner's
        // just-committed slug and hand back the candidate that just
        // failed. NEVER step blind (round 2 did, and the stepped
        // candidate could be a retired slug or another product's base
        // slug): stepToFreeSlug passes every stepped candidate through
        // the taken-check (live + unconsumed retired) in this
        // transaction and skips anything already tried above.
        slug = await stepToFreeSlug(tx, regenerated, record.id, tried);
      }
    }
  }

  /** The intent-ON write alone (its own transaction): intent ON, an ignored
   * disposition resets to in_preparation in the same action, slug minted if
   * this is the first intent-ON. No stamp. */
  async applyIntentOn(tx: Tx, record: RecordWithChildren, actor: CatalogueActor): Promise<StoreCatalogueItem> {
    let current: StoreCatalogueItem = await this.ensureSlug(tx, record);
    const data: Prisma.StoreCatalogueItemUpdateInput = {};
    if (!current.showOnWebsite) data.showOnWebsite = true;
    if (current.draftDisposition === "ignored") {
      data.draftDisposition = "in_preparation";
      data.ignoreReason = null;
    }
    if (Object.keys(data).length === 0) return current;
    const updated = await tx.storeCatalogueItem.update({ where: { id: record.id }, data });
    await writeAudit(tx, {
      userId: actor.id,
      entityType: "StoreCatalogueItem",
      entityId: record.id,
      action: "update",
      before: toAuditPlain({ ...current }),
      after: toAuditPlain({ ...updated }),
    });
    current = updated;
    return current;
  }

  /**
   * Switch ON. The list surface flips intent only (T6 — never publishes).
   * The Website-panel / catalogue-editor surface (T1/T2/T3) additionally
   * runs the completion evaluation: an approve actor with an empty gate
   * and an active Item publishes in the same action.
   */
  /** Shelf-2 guard (detail plan §5.2, review round 1): a Shelf-2 record
   * (itemId = null) renders NO intent switch in v1 and no §5.2 transition
   * fires for it — its showOnWebsite is inert and its publication is
   * publish()/unpublish() alone (approve). Every intent entry point
   * refuses it in plain words, so a forged form cannot fire one either. */
  private assertIntentSwitchApplies(record: { itemId: string | null }): void {
    if (record.itemId == null) {
      throw new CatalogueRuleError(
        "This is a subscription (Shelf-2) record — it has no Show-on-website switch in this version. Use Publish and Unpublish to control whether it is live.",
      );
    }
  }

  async setIntentOn(
    id: string,
    actor: CatalogueActor,
    opts: { surface: "panel" | "list" },
  ): Promise<SwitchResult> {
    const record = await db.$transaction(async (tx) => {
      // The entry lock comes FIRST and kind/active are re-verified under
      // it (the same treatment publish/unpublish got in fix 5): a kind
      // edit to SERVICES or a deactivation that commits first WINS — its
      // transaction holds this lock while it retires the record — so
      // intent never lands on a retired record or a deactivated product
      // off a stale pre-transaction read.
      await lockCatalogueEntry(tx, id);
      const fresh = await loadRecord(tx, id);
      this.assertIntentSwitchApplies(fresh);
      if (fresh.item && fresh.item.kind !== "GOODS") {
        throw new CatalogueRuleError("Services are not store products — they have no website listing.");
      }
      if (fresh.item && !fresh.item.active) {
        throw new CatalogueRuleError(
          "This product is deactivated — reactivate it before switching its listing on.",
        );
      }
      return this.applyIntentOn(tx, fresh, actor);
    });
    if (opts.surface === "list" || record.itemId == null) {
      return { record, published: !!record.publishedAt, outcome: record.publishedAt ? "live" : "in_preparation", message: "Show on website is on. The listing is in preparation." };
    }
    return this.completionEvaluation(id, actor, record);
  }

  /** T4/T5 evaluation after an intent-ON or a Website-panel/catalogue save:
   * publish through publish() when the actor holds approve, intent is ON
   * (stored), the Item is active and the gate is empty. On ANY refusal
   * everything but the publish stands and the result reports the reason
   * (delta round 8 noted item m1's general rule). */
  async completionEvaluation(id: string, actor: CatalogueActor, known?: StoreCatalogueItem): Promise<SwitchResult> {
    const record = known ?? (await this.getRecord(id))!;
    if (!record.showOnWebsite) {
      return { record, published: false, outcome: "not_listed", message: "The listing is off — this save did not publish it." };
    }
    if (record.publishedAt) {
      return { record, published: true, outcome: "live", message: "Live on the website." };
    }
    const issues = await this.publishIssues(id);
    const ready = issues.blocking.length === 0;
    const item = record.itemId ? await db.item.findUnique({ where: { id: record.itemId } }) : null;
    if (!can(actor, "approve")) {
      return {
        record,
        published: false,
        outcome: "in_preparation",
        ready,
        missing: issues.blocking.map((i) => i.message),
        message: !item?.active
          ? "The listing is ready, but the product is deactivated — no save can publish it until the product is reactivated, and then an Approver's save."
          : ready
            ? "The listing is ready — it will publish on an Approver's next qualifying save."
            : "The listing is in preparation.",
      };
    }
    if (item && !item.active) {
      return {
        record,
        published: false,
        outcome: "in_preparation",
        ready,
        missing: issues.blocking.map((i) => i.message),
        publishRefusal: `"${item.name}" is deactivated — a listing can't publish while its product is deactivated.`,
        message: "The listing is in preparation — the product is deactivated, so it can't publish yet.",
      };
    }
    const result = await this.publish(id, actor);
    if (result.published) {
      return { record: result.record, published: true, outcome: "live", message: "Now live on the website." };
    }
    return {
      record,
      published: false,
      outcome: "in_preparation",
      ready,
      publishRefusal: result.reason,
      missing: issues.blocking.map((i) => i.message),
      message: `The listing is in preparation. ${result.reason}`,
    };
  }

  /**
   * A Website-panel / catalogue-editor save (T4/T5): the record fields are
   * written through the matrix (the save NEVER writes the intent column —
   * the stale-render rule), then the completion evaluation runs.
   */
  async saveWebsiteRecord(id: string, input: CatalogueRecordInput, actor: CatalogueActor): Promise<SwitchResult> {
    const { showOnWebsite: _ignored, ...rest } = input as CatalogueRecordInput & { showOnWebsite?: unknown };
    void _ignored;
    const record = await this.updateRecord(id, rest, actor);
    // A completion save is a publish attempt (T4): a slug-less record
    // mints its slug here, through the same ensureSlug path intent-ON and
    // explicit Publish use (review round 1, minor 9d) — otherwise the
    // record would stay blocked on slug_missing forever.
    let current: StoreCatalogueItem = record;
    if (current.itemId && !current.productSlug) {
      current = await db.$transaction(async (tx) => {
        const fresh = await loadRecord(tx, id);
        return this.ensureSlug(tx, fresh);
      });
    }
    return this.completionEvaluation(id, actor, current);
  }

  /**
   * The ONE not-served OFF method, shared by every surface (T7/T8/T11):
   *  - currently served → unpublish (audited, stamped) + intent OFF;
   *  - published but NOT currently served → intent OFF + publishedAt
   *    cleared + slug-history row, in the same audited action, NO stamp;
   *  - unpublished → intent OFF only.
   *
   * The two published cases UNPUBLISH, and unpublishing is an Approver
   * action (§5.5) — a non-Approver actor is refused, decided on the
   * locked record below. The unpublished case stays edit_data:
   * withdrawing intent changes nothing public.
   */
  async setIntentOff(id: string, actor: CatalogueActor): Promise<{ changed: boolean; record: StoreCatalogueItem }> {
    return db.$transaction(async (tx) => {
      // Re-verify LIVE inside this transaction (fix 5): the entry lock is
      // taken FIRST and the deciding read happens under it, so an OFF that
      // starts while a publish is mid-flight waits, then sees the record
      // as it actually landed (published → the served/not-served path;
      // unpublished → intent OFF only) — never a pre-lock snapshot.
      await lockCatalogueEntry(tx, id);
      const locked = await loadRecord(tx, id);
      this.assertIntentSwitchApplies(locked);
      // The approve gate (fix round on PR #532): an OFF on a PUBLISHED
      // record unpublishes it — publishedAt cleared, slug-history row,
      // and a stamp when it was being served — and unpublishing is an
      // Approver action (§5.5: "approve publishes/unpublishes"; the
      // deliberate unpublish() primitive above refuses non-Approvers
      // the same way, for every published record, served or not — a
      // published-but-not-served OFF still cancels the listing's
      // return-to-live). The check reads the LOCKED record, so the
      // decision is made on the state this write will actually act on:
      // a publish that lands first wins the entry lock, and this OFF
      // then meets the published record and is refused — the authority
      // no longer depends on any surface's submit-time confirmation.
      if (locked.publishedAt && !can(actor, "approve")) {
        throw new CatalogueRuleError(
          "Only an Approver can switch off a published listing — switching off unpublishes it. Ask an Approver to switch it off.",
        );
      }
      if (locked.publishedAt) {
        await this.applyUnpublish(tx, locked, actor, { intentOff: true });
        await this.stampIfServedLocked(tx, locked);
        const final = await tx.storeCatalogueItem.findUniqueOrThrow({ where: { id } });
        return { changed: true, record: final };
      }
      if (!locked.showOnWebsite) return { changed: false, record: locked };
      const updated = await tx.storeCatalogueItem.update({ where: { id }, data: { showOnWebsite: false } });
      await writeAudit(tx, {
        userId: actor.id,
        entityType: "StoreCatalogueItem",
        entityId: id,
        action: "update",
        before: toAuditPlain({ ...locked }),
        after: toAuditPlain({ ...updated }),
      });
      return { changed: true, record: updated };
    });
  }

  /**
   * Explicit Publish (T11): intent ON is the first step of the SAME
   * transaction publish() re-reads (fix 5) — one transaction, run by
   * runPublish with intentOnFirst. A refused publish COMMITS the intent
   * write and reports the refusal — the record lands intent-ON
   * IN PREPARATION.
   */
  async explicitPublish(id: string, actor: CatalogueActor): Promise<PublishResult & { intentCommitted: boolean }> {
    return this.runPublish(id, actor, { intentOnFirst: true });
  }

  /** Explicit Unpublish (T11) routes through the same not-served path as
   * the switch surfaces — one method, never a divergent state change. */
  async explicitUnpublish(id: string, actor: CatalogueActor): Promise<{ changed: boolean; record: StoreCatalogueItem }> {
    return this.setIntentOff(id, actor);
  }

  /** Seed primitive for PR 5's T12 (detail plan §5.2/§6.4 C7): the attempt
   * AuditLog row that marks a file-live entry's publish attempt. Written
   * inside the entry's own transaction by the seed's named acting Admin. */
  async recordSeedPublishAttempt(tx: Tx, recordId: string, actorId: string, outcome: string): Promise<void> {
    await writeAudit(tx, {
      userId: actorId,
      entityType: "StoreCatalogueItem",
      entityId: recordId,
      action: "seed_publish_attempt",
      after: { outcome },
    });
  }

  /**
   * Seed primitive for PR 5's T12 (detail plan §5.2/§6.4 C7): the publish
   * attempt INSIDE the seed entry's own transaction — the record, its
   * children, the intent write and the attempt row all commit together,
   * so an interrupted attempt leaves no record at all. The landing is
   * explicitPublish's T11 landing: a final-phase refusal is caught, the
   * publish's own entry write is reverted, and the refusal is RETURNED —
   * the caller's transaction still commits the record as the intent-ON
   * draft. The caller runs the advisory publishIssues evaluation first
   * (a blocking advisory lands the entry as gate-held without calling
   * this); a refusal out of this method is therefore the final-phase
   * class, "refused at publish".
   */
  async seedPublishInTx(
    tx: Tx,
    id: string,
    actor: CatalogueActor,
  ): Promise<{ published: true; record: StoreCatalogueItem } | { published: false; reason: string }> {
    if (!can(actor, "approve")) {
      return { published: false, reason: "Only an Approver can publish a listing. Ask an Approver to publish it." };
    }
    const fresh = await loadRecord(tx, id);
    const progress = { entryWriteLanded: false };
    try {
      const record = await this.publishWithinTx(tx, fresh, actor, progress);
      return { published: true, record };
    } catch (e) {
      if (e instanceof PublishRefusal) {
        if (progress.entryWriteLanded) {
          await tx.storeCatalogueItem.update({
            where: { id },
            data: { publishedAt: fresh.publishedAt, everPublished: fresh.everPublished },
          });
        }
        return { published: false, reason: e.message };
      }
      throw e;
    }
  }

  /** The record's live previous slugs (unconsumed history, deduped, never
   * including the current slug — §6.2's unconditional serve rule). */
  async previousSlugs(recordId: string): Promise<string[]> {
    const record = await db.storeCatalogueItem.findUnique({ where: { id: recordId }, select: { productSlug: true } });
    const rows = await db.storeCatalogueSlugHistory.findMany({
      where: { catalogueItemId: recordId, consumedAt: null },
      orderBy: { retiredAt: "asc" },
    });
    const seen = new Set<string>();
    for (const row of rows) {
      if (row.slug !== record?.productSlug) seen.add(row.slug);
    }
    return [...seen];
  }

  // ---------------------------------------------------------------------
  // Disposition (worklist bookkeeping — audited, never stamped)
  // ---------------------------------------------------------------------

  async setDisposition(
    id: string,
    input: { ignored: boolean; reason?: string | null },
    actor: CatalogueActor,
  ): Promise<StoreCatalogueItem> {
    if (input.ignored && !input.reason?.trim()) {
      throw new CatalogueRuleError("Give a reason for ignoring this draft — it is what the worklist shows.", "ignoreReason");
    }
    return db.$transaction(async (tx) => {
      // Serialised on the record's entry lock (review round 1), and a
      // PUBLISHED record refuses ignore — disposition is a draft-worklist
      // tool, never a way to shelve a live listing.
      await lockCatalogueEntry(tx, id);
      const record = await loadRecord(tx, id);
      if (input.ignored && record.publishedAt) {
        throw new CatalogueRuleError(
          "This listing is published — unpublish it before ignoring it. Ignoring is a tool for drafts on the worklist.",
          "ignoreReason",
        );
      }
      const updated = await tx.storeCatalogueItem.update({
        where: { id },
        data: input.ignored
          ? { draftDisposition: "ignored", ignoreReason: input.reason!.trim().slice(0, 200) }
          : { draftDisposition: "in_preparation", ignoreReason: null },
      });
      await writeAudit(tx, {
        userId: actor.id,
        entityType: "StoreCatalogueItem",
        entityId: id,
        action: "update",
        before: toAuditPlain({ ...record }),
        after: toAuditPlain({ ...updated }),
      });
      return updated;
    });
  }

  /** Bulk dismiss: many drafts ignored with one reason, one transaction. */
  async bulkDismiss(ids: readonly string[], reason: string, actor: CatalogueActor): Promise<number> {
    if (!reason.trim()) throw new CatalogueRuleError("Give a reason for ignoring these drafts.", "ignoreReason");
    let count = 0;
    await db.$transaction(async (tx) => {
      for (const id of ids) {
        await lockCatalogueEntry(tx, id);
        const record = await loadRecord(tx, id);
        if (record.publishedAt) {
          throw new CatalogueRuleError(
            "One of the picked records is published — unpublish it before dismissing it. Dismissing is a tool for drafts on the worklist.",
            "ignoreReason",
          );
        }
        if (record.draftDisposition === "ignored") continue;
        const updated = await tx.storeCatalogueItem.update({
          where: { id },
          data: { draftDisposition: "ignored", ignoreReason: reason.trim().slice(0, 200) },
        });
        await writeAudit(tx, {
          userId: actor.id,
          entityType: "StoreCatalogueItem",
          entityId: id,
          action: "update",
          before: toAuditPlain({ ...record }),
          after: toAuditPlain({ ...updated }),
        });
        count += 1;
      }
    });
    return count;
  }

  // ---------------------------------------------------------------------
  // Child-row writes (specs / photos / faqs): parent touch + stamp in the
  // same transaction; audit in the §3.7 child representation — only the
  // affected rows, keyed by child id. Photo entries never carry the
  // storage key.
  // ---------------------------------------------------------------------

  /** Published-record scrub for child writes (detail plan §5.3; review
   * round 1, fix 1): ANY public-copy edit on a PUBLISHED record — child
   * writes and deletes included — re-runs the blocking guarded-name scrub
   * over the POST-SAVE set of all public-copy fields; a hit refuses the
   * save with the same semantics writeRecord uses for scalar fields: no
   * write, no stamp. Callers build the post-save child arrays and call
   * this BEFORE performing the write. No-op on unpublished records (the
   * publish gate carries the scrub there). */
  private async assertChildScrubClear(
    tx: Tx,
    record: RecordWithChildren,
    postSave: {
      specs: readonly Pick<StoreCatalogueSpec, "label" | "value">[];
      photos: readonly Pick<StoreCataloguePhoto, "altText" | "caption">[];
      faqs: readonly Pick<StoreCatalogueFaq, "question" | "answer">[];
    },
  ): Promise<void> {
    if (!record.publishedAt) return;
    const supplierNames = await loadSupplierNames(tx);
    const hits = scrubFields(
      publicCopyFields({
        publicShortDescription: record.publicShortDescription,
        publicLongDescription: record.publicLongDescription,
        seoTitle: record.seoTitle,
        seoDescription: record.seoDescription,
        searchTerms: record.searchTerms,
        specs: postSave.specs,
        photos: postSave.photos,
        faqs: postSave.faqs,
      }),
      supplierNames,
    );
    if (hits.length > 0) {
      const hit = hits[0]!;
      throw new CatalogueRuleError(
        `This save was refused: the ${hit.field} mentions "${hit.term}", a supplier name. Public copy must never name a supplier — fix that field and save again. Nothing was changed.`,
        hit.field,
      );
    }
  }

  private async auditChildChange(
    tx: Tx,
    actorId: string,
    recordId: string,
    kind: "specs" | "photos" | "faqs",
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null,
  ): Promise<void> {
    await writeAudit(tx, {
      userId: actorId,
      entityType: "StoreCatalogueItem",
      entityId: recordId,
      action: "update",
      diff: false,
      before: before ? { [kind]: before } : null,
      after: after ? { [kind]: after } : null,
    });
  }

  async upsertSpec(
    recordId: string,
    input: { id?: string; label: string; value: string; sortOrder?: number; isHighlight?: boolean },
    actor: CatalogueActor,
  ): Promise<StoreCatalogueSpec> {
    cap(input.label, 120, "The spec label");
    cap(input.value, 300, "The spec value");
    return db.$transaction(async (tx) => {
      // Child writes serialise on the parent row (fix 9c + fix 4's lock
      // order): the entry lock is taken first, the counter only at stamp.
      await lockCatalogueEntry(tx, recordId);
      const record = await loadRecord(tx, recordId);
      const existing = input.id ? record.specs.find((s) => s.id === input.id) : undefined;
      if (input.id && !existing) throw new CatalogueRuleError("That spec no longer exists. Reload and try again.");
      // Highlight cap: at most 4 highlighted rows per record, on any path.
      const resultingHighlight = input.isHighlight ?? existing?.isHighlight ?? false;
      const others = record.specs.filter((s) => s.id !== existing?.id && s.isHighlight).length;
      if (resultingHighlight && others + 1 > 4) {
        throw new CatalogueRuleError("At most 4 specs can be highlights. Un-highlight one first.", "isHighlight");
      }
      const postSaveSpecs = existing
        ? record.specs.map((s) => (s.id === existing.id ? { ...s, label: input.label, value: input.value } : s))
        : [...record.specs, { label: input.label, value: input.value }];
      await this.assertChildScrubClear(tx, record, { specs: postSaveSpecs, photos: record.photos, faqs: record.faqs });
      const repr = (s: StoreCatalogueSpec) => ({ label: s.label, value: s.value, sortOrder: s.sortOrder, isHighlight: s.isHighlight });
      const saved = existing
        ? await tx.storeCatalogueSpec.update({
            where: { id: existing.id },
            data: { label: input.label, value: input.value, sortOrder: input.sortOrder ?? existing.sortOrder, isHighlight: resultingHighlight },
          })
        : await tx.storeCatalogueSpec.create({
            data: {
              catalogueItemId: recordId,
              label: input.label,
              value: input.value,
              sortOrder:
                input.sortOrder ??
                (record.specs.length > 0 ? Math.max(...record.specs.map((sp) => sp.sortOrder)) + 1 : 0),
              isHighlight: resultingHighlight,
            },
          });
      await this.auditChildChange(
        tx,
        actor.id,
        recordId,
        "specs",
        existing ? { [existing.id]: repr(existing) } : null,
        { [saved.id]: repr(saved) },
      );
      await stampCatalogueChange(tx, recordId);
      return saved;
    });
  }

  async deleteSpec(recordId: string, specId: string, actor: CatalogueActor): Promise<void> {
    await db.$transaction(async (tx) => {
      await lockCatalogueEntry(tx, recordId);
      const record = await loadRecord(tx, recordId);
      const existing = record.specs.find((s) => s.id === specId);
      if (!existing) throw new CatalogueRuleError("That spec no longer exists. Reload and try again.");
      await this.assertChildScrubClear(tx, record, {
        specs: record.specs.filter((s) => s.id !== specId),
        photos: record.photos,
        faqs: record.faqs,
      });
      await withDeleteAllowance(CATALOGUE_CHILD_MODELS, async () => {
        await tx.storeCatalogueSpec.delete({ where: { id: specId } });
      });
      await this.auditChildChange(
        tx,
        actor.id,
        recordId,
        "specs",
        { [existing.id]: { label: existing.label, value: existing.value, sortOrder: existing.sortOrder, isHighlight: existing.isHighlight } },
        null,
      );
      await stampCatalogueChange(tx, recordId);
    });
  }

  /**
   * Move one spec one step up/down — the photo swap's twin
   * (swapPhotoOrder): positions are exchanged and every spec is
   * renumbered to its sequential position in ONE transaction, so the
   * swap takes one entry lock, writes one audit row carrying every
   * spec whose sortOrder actually changed, and stamps once. Returns
   * false when the spec is already at that end: no write, no audit,
   * no stamp.
   */
  async swapSpecOrder(
    recordId: string,
    specId: string,
    direction: "up" | "down",
    actor: CatalogueActor,
  ): Promise<boolean> {
    return db.$transaction(async (tx) => {
      await lockCatalogueEntry(tx, recordId);
      const record = await tx.storeCatalogueItem.findUnique({
        where: { id: recordId },
        include: { specs: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] }, photos: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] }, faqs: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] }, item: true },
      });
      if (!record) throw new CatalogueRuleError("That catalogue record no longer exists.");
      const ordered = [...record.specs].sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
      const idx = ordered.findIndex((s) => s.id === specId);
      if (idx < 0) throw new CatalogueRuleError("That spec no longer exists. Reload and try again.");
      const swapIdx = direction === "up" ? idx - 1 : idx + 1;
      if (swapIdx < 0 || swapIdx >= ordered.length) return false;
      const repr = (s: StoreCatalogueSpec) => ({ label: s.label, value: s.value, sortOrder: s.sortOrder, isHighlight: s.isHighlight });
      const reordered = [...ordered];
      const tmp = reordered[idx]!;
      reordered[idx] = reordered[swapIdx]!;
      reordered[swapIdx] = tmp;
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      for (const [position, spec] of reordered.entries()) {
        if (spec.sortOrder === position) continue;
        before[spec.id] = repr(spec);
        const updated = await tx.storeCatalogueSpec.update({ where: { id: spec.id }, data: { sortOrder: position } });
        after[updated.id] = repr(updated);
      }
      // A swap whose renumber changes nothing (a crossed duplicate
      // pair can already sit at its target positions) is a no-op:
      // no audit row, no stamp, reported as not moved.
      if (Object.keys(after).length === 0) return false;
      await this.auditChildChange(tx, actor.id, recordId, "specs", before, after);
      await stampCatalogueChange(tx, recordId);
      return true;
    });
  }

  async upsertPhoto(
    recordId: string,
    input: {
      id?: string;
      storageKey?: string | null;
      externalUrl?: string | null;
      mime?: string | null;
      sizeBytes?: number | null;
      altText?: string | null;
      caption?: string | null;
      sortOrder?: number;
      isPrimary?: boolean;
    },
    actor: CatalogueActor,
  ): Promise<StoreCataloguePhoto> {
    // Photos are uploads only in v1 (detail plan C3): the schema column
    // stays, but no externalUrl row is created.
    if (input.externalUrl) {
      throw new CatalogueRuleError(
        "Store photos are uploads only — a photo link can't be used. Upload the photo file instead.",
        "externalUrl",
      );
    }
    cap(input.caption, 200, "The photo caption");
    cap(input.altText, 300, "The photo alt text");
    return db.$transaction(async (tx) => {
      await lockCatalogueEntry(tx, recordId);
      const record = await loadRecord(tx, recordId);
      const existing = input.id ? record.photos.find((p) => p.id === input.id) : undefined;
      if (input.id && !existing) throw new CatalogueRuleError("That photo no longer exists. Reload and try again.");
      if (!existing && !input.storageKey) throw new CatalogueRuleError("Upload the photo file first — a photo row needs its uploaded file.", "storageKey");
      const postAlt = input.altText !== undefined ? input.altText : (existing?.altText ?? null);
      const postCaption = input.caption !== undefined ? input.caption : (existing?.caption ?? null);
      const postSavePhotos = existing
        ? record.photos.map((p) => (p.id === existing.id ? { ...p, altText: postAlt, caption: postCaption } : p))
        : [...record.photos, { altText: postAlt, caption: postCaption }];
      await this.assertChildScrubClear(tx, record, { specs: record.specs, photos: postSavePhotos, faqs: record.faqs });
      const repr = (p: StoreCataloguePhoto) => ({
        sourceType: p.storageKey ? "upload" : "externalUrl",
        sortOrder: p.sortOrder,
        isPrimary: p.isPrimary,
        altText: p.altText,
        caption: p.caption,
      });
      const wantPrimary = input.isPrimary ?? existing?.isPrimary ?? record.photos.length === 0;
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      if (existing) before[existing.id] = repr(existing);
      if (wantPrimary) {
        // Exactly one primary, enforced in-transaction: setting a primary
        // clears the others (they are affected rows in the audit too).
        for (const other of record.photos) {
          if (other.id !== existing?.id && other.isPrimary) {
            before[other.id] = repr(other);
            const cleared = await tx.storeCataloguePhoto.update({ where: { id: other.id }, data: { isPrimary: false } });
            after[other.id] = repr(cleared);
          }
        }
      }
      const saved = existing
        ? await tx.storeCataloguePhoto.update({
            where: { id: existing.id },
            data: {
              altText: input.altText !== undefined ? input.altText : existing.altText,
              caption: input.caption !== undefined ? input.caption : existing.caption,
              sortOrder: input.sortOrder ?? existing.sortOrder,
              isPrimary: wantPrimary,
              mime: input.mime !== undefined ? input.mime : existing.mime,
              sizeBytes: input.sizeBytes !== undefined ? input.sizeBytes : existing.sizeBytes,
            },
          })
        : await tx.storeCataloguePhoto.create({
            data: {
              catalogueItemId: recordId,
              storageKey: input.storageKey!,
              mime: input.mime ?? null,
              sizeBytes: input.sizeBytes ?? null,
              altText: input.altText ?? null,
              caption: input.caption ?? null,
              sortOrder:
                input.sortOrder ??
                (record.photos.length > 0 ? Math.max(...record.photos.map((p) => p.sortOrder)) + 1 : 0),
              isPrimary: wantPrimary,
              createdById: actor.id,
            },
          });
      after[saved.id] = repr(saved);
      await this.auditChildChange(tx, actor.id, recordId, "photos", Object.keys(before).length ? before : null, after);
      await stampCatalogueChange(tx, recordId);
      return saved;
    });
  }

  /**
   * Move one photo one step up/down by exchanging its POSITION with
   * its neighbour's and renumbering sequentially (fixes M1 + M-A) —
   * ONE transaction for the whole swap: the entry
   * lock serialises the pair, one audit row carries both affected
   * photos, and stampCatalogueChange runs once, so the record's syncSeq
   * advances by exactly 1. Returns false when the photo is already at
   * that end (no neighbour): no write, no audit, no stamp. Reordering
   * never moves the primary flag (detail plan 5.4).
   */
  async swapPhotoOrder(
    recordId: string,
    photoId: string,
    direction: "up" | "down",
    actor: CatalogueActor,
  ): Promise<boolean> {
    return db.$transaction(async (tx) => {
      await lockCatalogueEntry(tx, recordId);
      // Fix m-B: a missing record is a plain-words rule error here, not
      // loadRecord's raw Prisma P2025 — the move action's runAction only
      // turns CatalogueRuleError into "That catalogue record no longer
      // exists."; a P2025 would escape as a raw 500.
      const record = await tx.storeCatalogueItem.findUnique({
        where: { id: recordId },
        include: { specs: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] }, photos: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] }, faqs: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] }, item: true },
      });
      if (!record) throw new CatalogueRuleError("That catalogue record no longer exists.");
      const ordered = [...record.photos].sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
      const idx = ordered.findIndex((p) => p.id === photoId);
      if (idx < 0) throw new CatalogueRuleError("That photo no longer exists. Reload and try again.");
      const swapIdx = direction === "up" ? idx - 1 : idx + 1;
      if (swapIdx < 0 || swapIdx >= ordered.length) return false;
      const repr = (p: StoreCataloguePhoto) => ({
        sourceType: p.storageKey ? "upload" : "externalUrl",
        sortOrder: p.sortOrder,
        isPrimary: p.isPrimary,
        altText: p.altText,
        caption: p.caption,
      });
      // Fix M-A: renumber by POSITION instead of exchanging the two
      // stored values. Exchanging wedges permanently when the pair
      // holds duplicate sortOrder values (reachable via delete-without-
      // renumber + the old length-based create default, and via legacy
      // half-swaps): the exchange writes identical values, the order
      // never changes, yet the swap reported success. Here the two
      // photos' positions are exchanged and every photo is rewritten
      // to its sequential position 0..n-1, so duplicates are healed by
      // the swap itself. Still ONE transaction: one lock, one audit
      // row (carrying every photo whose sortOrder actually changed),
      // one stamp.
      const reordered = [...ordered];
      const tmp = reordered[idx]!;
      reordered[idx] = reordered[swapIdx]!;
      reordered[swapIdx] = tmp;
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      for (const [position, photo] of reordered.entries()) {
        if (photo.sortOrder === position) continue;
        before[photo.id] = repr(photo);
        const updated = await tx.storeCataloguePhoto.update({ where: { id: photo.id }, data: { sortOrder: position } });
        after[updated.id] = repr(updated);
      }
      await this.auditChildChange(tx, actor.id, recordId, "photos", before, after);
      await stampCatalogueChange(tx, recordId);
      return true;
    });
  }

  async deletePhoto(recordId: string, photoId: string, actor: CatalogueActor): Promise<void> {
    await db.$transaction(async (tx) => {
      await lockCatalogueEntry(tx, recordId);
      const record = await loadRecord(tx, recordId);
      const existing = record.photos.find((p) => p.id === photoId);
      if (!existing) throw new CatalogueRuleError("That photo no longer exists. Reload and try again.");
      await this.assertChildScrubClear(tx, record, {
        specs: record.specs,
        photos: record.photos.filter((p) => p.id !== photoId),
        faqs: record.faqs,
      });
      const repr = (p: StoreCataloguePhoto) => ({
        sourceType: p.storageKey ? "upload" : "externalUrl",
        sortOrder: p.sortOrder,
        isPrimary: p.isPrimary,
        altText: p.altText,
        caption: p.caption,
      });
      const before: Record<string, unknown> = { [existing.id]: repr(existing) };
      const after: Record<string, unknown> = {};
      await withDeleteAllowance(CATALOGUE_CHILD_MODELS, async () => {
        await tx.storeCataloguePhoto.delete({ where: { id: photoId } });
      });
      if (existing.isPrimary) {
        // Deleting the primary promotes the next photo by sortOrder.
        const next = record.photos.filter((p) => p.id !== photoId).sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id))[0];
        if (next) {
          before[next.id] = repr(next);
          const promoted = await tx.storeCataloguePhoto.update({ where: { id: next.id }, data: { isPrimary: true } });
          after[next.id] = repr(promoted);
        }
      }
      await this.auditChildChange(tx, actor.id, recordId, "photos", before, Object.keys(after).length ? after : null);
      await stampCatalogueChange(tx, recordId);
    });
  }

  async upsertFaq(
    recordId: string,
    input: { id?: string; question: string; answer: string; sortOrder?: number },
    actor: CatalogueActor,
  ): Promise<StoreCatalogueFaq> {
    cap(input.question, 300, "The FAQ question");
    cap(input.answer, 2000, "The FAQ answer");
    return db.$transaction(async (tx) => {
      await lockCatalogueEntry(tx, recordId);
      const record = await loadRecord(tx, recordId);
      if (record.shelf === "SUBSCRIPTIONS") {
        throw new CatalogueRuleError("FAQs belong to product listings \u2014 plans are not shown on the store, so they do not carry FAQs.");
      }
      const existing = input.id ? record.faqs.find((f) => f.id === input.id) : undefined;
      if (input.id && !existing) throw new CatalogueRuleError("That FAQ no longer exists. Reload and try again.");
      const postSaveFaqs = existing
        ? record.faqs.map((f) => (f.id === existing.id ? { ...f, question: input.question, answer: input.answer } : f))
        : [...record.faqs, { question: input.question, answer: input.answer }];
      await this.assertChildScrubClear(tx, record, { specs: record.specs, photos: record.photos, faqs: postSaveFaqs });
      const repr = (f: StoreCatalogueFaq) => ({ question: f.question, answer: f.answer, sortOrder: f.sortOrder });
      const saved = existing
        ? await tx.storeCatalogueFaq.update({
            where: { id: existing.id },
            data: { question: input.question, answer: input.answer, sortOrder: input.sortOrder ?? existing.sortOrder },
          })
        : await tx.storeCatalogueFaq.create({
            data: { catalogueItemId: recordId, question: input.question, answer: input.answer, sortOrder: input.sortOrder ?? (record.faqs.length > 0 ? Math.max(...record.faqs.map((f) => f.sortOrder)) + 1 : 0) },
          });
      await this.auditChildChange(tx, actor.id, recordId, "faqs", existing ? { [existing.id]: repr(existing) } : null, { [saved.id]: repr(saved) });
      await stampCatalogueChange(tx, recordId);
      return saved;
    });
  }

  async deleteFaq(recordId: string, faqId: string, actor: CatalogueActor): Promise<void> {
    await db.$transaction(async (tx) => {
      await lockCatalogueEntry(tx, recordId);
      const record = await loadRecord(tx, recordId);
      // No shelf guard on delete: removing an FAQ is cleanup, not
      // authoring — a plan that somehow carries FAQ rows (a shelf
      // switch, older data) must always be able to shed them.
      const existing = record.faqs.find((f) => f.id === faqId);
      if (!existing) throw new CatalogueRuleError("That FAQ no longer exists. Reload and try again.");
      // No scrub on delete (unlike the upsert above): a delete only
      // ever REMOVES public copy, so the whole-set scrub could only
      // trap — with two dirty rows present, each delete would refuse
      // because the other remains, and neither could ever be shed.
      // The remaining set is re-scrubbed at publish and at every
      // content write, which is where the protection belongs.
      await withDeleteAllowance(CATALOGUE_CHILD_MODELS, async () => {
        await tx.storeCatalogueFaq.delete({ where: { id: faqId } });
      });
      await this.auditChildChange(
        tx,
        actor.id,
        recordId,
        "faqs",
        { [existing.id]: { question: existing.question, answer: existing.answer, sortOrder: existing.sortOrder } },
        null,
      );
      await stampCatalogueChange(tx, recordId);
    });
  }

  /**
   * Move one FAQ one step up/down — the spec swap's twin
   * (swapSpecOrder): positions are exchanged and every FAQ is
   * renumbered to its sequential position in ONE transaction, so the
   * swap takes one entry lock, writes one audit row carrying every
   * FAQ whose sortOrder actually changed, and stamps once. Returns
   * false when the FAQ is already at that end: no write, no audit,
   * no stamp.
   */
  async swapFaqOrder(
    recordId: string,
    faqId: string,
    direction: "up" | "down",
    actor: CatalogueActor,
  ): Promise<boolean> {
    return db.$transaction(async (tx) => {
      await lockCatalogueEntry(tx, recordId);
      const record = await tx.storeCatalogueItem.findUnique({
        where: { id: recordId },
        include: { specs: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] }, photos: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] }, faqs: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] }, item: true },
      });
      if (!record) throw new CatalogueRuleError("That catalogue record no longer exists.");
      if (record.shelf === "SUBSCRIPTIONS") {
        throw new CatalogueRuleError("FAQs belong to product listings \u2014 plans are not shown on the store, so they do not carry FAQs.");
      }
      const ordered = [...record.faqs].sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
      const idx = ordered.findIndex((f) => f.id === faqId);
      if (idx < 0) throw new CatalogueRuleError("That FAQ no longer exists. Reload and try again.");
      const swapIdx = direction === "up" ? idx - 1 : idx + 1;
      if (swapIdx < 0 || swapIdx >= ordered.length) return false;
      const repr = (f: StoreCatalogueFaq) => ({ question: f.question, answer: f.answer, sortOrder: f.sortOrder });
      const reordered = [...ordered];
      const tmp = reordered[idx]!;
      reordered[idx] = reordered[swapIdx]!;
      reordered[swapIdx] = tmp;
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      for (const [position, faq] of reordered.entries()) {
        if (faq.sortOrder === position) continue;
        before[faq.id] = repr(faq);
        const updated = await tx.storeCatalogueFaq.update({ where: { id: faq.id }, data: { sortOrder: position } });
        after[updated.id] = repr(updated);
      }
      // A swap whose renumber changes nothing (a crossed duplicate
      // pair can already sit at its target positions) is a no-op:
      // no audit row, no stamp, reported as not moved.
      if (Object.keys(after).length === 0) return false;
      await this.auditChildChange(tx, actor.id, recordId, "faqs", before, after);
      await stampCatalogueChange(tx, recordId);
      return true;
    });
  }
}

export const storeCatalogueService = new StoreCatalogueService();
