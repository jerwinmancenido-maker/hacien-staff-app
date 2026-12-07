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
import { db, type Tx } from "../db";
import { DELETE_ALLOWANCE_KEY } from "../delete-allowance-key";
import { requireMatchingUpdatedAt } from "../documents/common";
import { deleteAllowanceGate } from "../no-delete";
import { can, type PermissionUser } from "../permissions";
import { prismaSettingsStore } from "../settings";
import { getSettingsSnapshot } from "../settings/service";
import { CatalogueRuleError, PublishRefusal } from "./errors";
import { toAuditPlain } from "./record-plain";
import { SellingPrice } from "./selling-price";
import { loadSupplierNames, publicCopyFields, scrubFields } from "./scrub";
import { generateProductSlug, isWellFormedSlug, slugHeldByAnother } from "./slug";
import { isServed, lockSyncCounter, servedSkuHolderIdLocked, stampCatalogueChange } from "./stamp";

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
    if (!item.active) {
      blocking.push({ code: "item_inactive", message: "The product is deactivated — reactivate it before this can publish." });
    }
    if (item.kind !== "GOODS") {
      blocking.push({ code: "item_kind", message: "Services are not store products — a record linked to a Services item can never publish." });
    }
    if (!item.sku) {
      blocking.push({ code: "sku_missing", field: "sku", message: "The product needs a SKU before it can publish — the store keys on it." });
    } else {
      const holder = await servedSkuHolder(tx, item.sku, record.id);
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
      const vocabulary = await resolveVocabulary(tx, suppliedVocabulary);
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
    } else if (await slugHeldByAnother(tx, record.productSlug, record.id)) {
      blocking.push({ code: "slug_taken", field: "productSlug", message: `The slug "${record.productSlug}" is already used or retired by another listing.` });
    }

    // Guarded-name value scrub over every public-copy field.
    const supplierNames = await loadSupplierNames(tx);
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
    return db.$transaction(async (tx) => this.writeRecord(tx, null, input, actor), {
      isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
    });
  }

  async updateRecord(id: string, input: CatalogueRecordInput, actor: CatalogueActor): Promise<StoreCatalogueItem> {
    return db.$transaction(
      async (tx) => {
        const existing = await loadRecord(tx, id);
        return this.writeRecord(tx, existing, input, actor);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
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
    const itemId = input.itemId !== undefined ? input.itemId : (existing?.itemId ?? null);
    if (shelf === "PRODUCTS" && !itemId) {
      throw new CatalogueRuleError("A products record needs a linked Item.", "itemId");
    }
    if (shelf === "SUBSCRIPTIONS" && itemId) {
      throw new CatalogueRuleError("A subscription record has no linked Item — its plan fields carry its identity.", "itemId");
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
    // Slug uniqueness against live slugs and retired slugs (gate backstop
    // is the unique index; this is the friendly error at save time).
    if (merged.productSlug) {
      const selfId = existing?.id ?? "";
      if (await slugHeldByAnother(tx, merged.productSlug, selfId)) {
        throw new CatalogueRuleError(`The slug "${merged.productSlug}" is already used or retired by another listing. Pick a different slug.`, "productSlug");
      }
    }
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
      const created = await tx.storeCatalogueItem.create({ data });
      await writeAudit(tx, {
        userId: actor.id,
        entityType: "StoreCatalogueItem",
        entityId: created.id,
        action: input.auditAction ?? "create",
        after: toAuditPlain({ ...created }),
      });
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
    if (existing.publishedAt) await lockSyncCounter(tx);
    const updated = await tx.storeCatalogueItem.update({ where: { id: existing.id }, data });
    await writeAudit(tx, {
      userId: actor.id,
      entityType: "StoreCatalogueItem",
      entityId: existing.id,
      action: "update",
      before: toAuditPlain({ ...existing }),
      after: toAuditPlain({ ...updated }),
    });
    if (isUnhideEntry) {
      // Served-set entry: the deciding SKU re-check runs in the final
      // phase, under the counter lock (§3.4 G2).
      await lockSyncCounter(tx);
      const fresh = await loadRecord(tx, existing.id);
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
    try {
      const record = await db.$transaction(
        async (tx) => {
          const fresh = await loadRecord(tx, id);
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
        // Final phase: counter locked last; the FULL blocking list re-runs.
        await lockSyncCounter(tx);
        const recheck = await loadRecord(tx, id);
        const final = await this.computeIssues(tx, recheck);
        // The SKU predicate is re-run as a locking read: under the counter
        // lock it sees entries committed by racing transactions, which the
        // snapshot reads above cannot (catalogue plan §3.4 G2).
        if (recheck.item?.sku) {
          const holderId = await servedSkuHolderIdLocked(tx, recheck.item.sku, id);
          if (holderId) {
            throw new PublishRefusal(`Another live listing already uses SKU ${recheck.item.sku}. This listing stays unpublished.`);
          }
        }
        if (final.blocking.length > 0) {
          throw new PublishRefusal(
            `Not ready to publish: ${final.blocking.map((i) => i.message).join(" ")}`,
            final.blocking.map((i) => i.message),
          );
        }
          await stampCatalogueChange(tx, id);
          return tx.storeCatalogueItem.findUniqueOrThrow({ where: { id } });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
      );
      return { published: true, record };
    } catch (e) {
      if (e instanceof PublishRefusal) return { published: false, reason: e.message };
      throw e;
    }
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

  /** Shared unpublish inside a transaction. `stampIt` is false only for the
   * not-served OFF path (the record was already out of the served set, so
   * the served state does not change and nothing is owed to the feed). */
  async applyUnpublish(
    tx: Tx,
    record: RecordWithChildren,
    actor: CatalogueActor,
    opts: { stampIt: boolean; intentOff: boolean },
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
    if (opts.stampIt) await stampCatalogueChange(tx, record.id);
    return updated;
  }

  /** Deliberate unpublish. On an already-unpublished record this is a
   * no-op writing no audit row. A currently-served record stamps; a
   * published-but-not-served record takes the not-served path (no stamp). */
  async unpublish(id: string, actor: CatalogueActor): Promise<{ changed: boolean; record: StoreCatalogueItem }> {
    return db.$transaction(async (tx) => {
      const record = await loadRecord(tx, id);
      if (!record.publishedAt) return { changed: false, record };
      await lockSyncCounter(tx);
      const served = isServed(record, record.item);
      const updated = await this.applyUnpublish(tx, record, actor, { stampIt: served, intentOff: false });
      return { changed: true, record: updated };
    });
  }

  // ---------------------------------------------------------------------
  // The switch — intent operations (detail plan §5.2, T1–T12 semantics)
  // Intent flips never stamp.
  // ---------------------------------------------------------------------

  /** Slug generation at first intent-ON / first publish attempt (§6.2). */
  async ensureSlug(tx: Tx, record: RecordWithChildren): Promise<StoreCatalogueItem> {
    if (record.productSlug || !record.item) return record;
    const slug = await generateProductSlug(tx, [record.item.brand, record.item.model, record.item.name], record.id);
    return tx.storeCatalogueItem.update({ where: { id: record.id }, data: { productSlug: slug } });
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
  async setIntentOn(
    id: string,
    actor: CatalogueActor,
    opts: { surface: "panel" | "list" },
  ): Promise<SwitchResult> {
    const record = await db.$transaction(async (tx) => {
      const fresh = await loadRecord(tx, id);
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
    return this.completionEvaluation(id, actor, record);
  }

  /**
   * The ONE not-served OFF method, shared by every surface (T7/T8/T11):
   *  - currently served → unpublish (audited, stamped) + intent OFF;
   *  - published but NOT currently served → intent OFF + publishedAt
   *    cleared + slug-history row, in the same audited action, NO stamp;
   *  - unpublished → intent OFF only.
   */
  async setIntentOff(id: string, actor: CatalogueActor): Promise<{ changed: boolean; record: StoreCatalogueItem }> {
    return db.$transaction(async (tx) => {
      const record = await loadRecord(tx, id);
      if (record.publishedAt) {
        const served = isServed(record, record.item);
        const updated = await this.applyUnpublish(tx, record, actor, { stampIt: served, intentOff: true });
        return { changed: true, record: updated };
      }
      if (!record.showOnWebsite) return { changed: false, record };
      const updated = await tx.storeCatalogueItem.update({ where: { id }, data: { showOnWebsite: false } });
      await writeAudit(tx, {
        userId: actor.id,
        entityType: "StoreCatalogueItem",
        entityId: id,
        action: "update",
        before: toAuditPlain({ ...record }),
        after: toAuditPlain({ ...updated }),
      });
      return { changed: true, record: updated };
    });
  }

  /**
   * Explicit Publish (T11): intent ON is written first in its own
   * transaction, then publish() runs. A refused publish COMMITS the intent
   * write and reports the refusal — the record lands intent-ON
   * IN PREPARATION.
   */
  async explicitPublish(id: string, actor: CatalogueActor): Promise<PublishResult & { intentCommitted: boolean }> {
    await db.$transaction(async (tx) => {
      const fresh = await loadRecord(tx, id);
      return this.applyIntentOn(tx, fresh, actor);
    });
    const result = await this.publish(id, actor);
    return { ...result, intentCommitted: true };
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
      const record = await loadRecord(tx, id);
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
        const record = await loadRecord(tx, id);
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
      const record = await loadRecord(tx, recordId);
      if (record.publishedAt) await lockSyncCounter(tx);
      const existing = input.id ? record.specs.find((s) => s.id === input.id) : undefined;
      if (input.id && !existing) throw new CatalogueRuleError("That spec no longer exists. Reload and try again.");
      // Highlight cap: at most 4 highlighted rows per record, on any path.
      const resultingHighlight = input.isHighlight ?? existing?.isHighlight ?? false;
      const others = record.specs.filter((s) => s.id !== existing?.id && s.isHighlight).length;
      if (resultingHighlight && others + 1 > 4) {
        throw new CatalogueRuleError("At most 4 specs can be highlights. Un-highlight one first.", "isHighlight");
      }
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
              sortOrder: input.sortOrder ?? record.specs.length,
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
      const record = await loadRecord(tx, recordId);
      if (record.publishedAt) await lockSyncCounter(tx);
      const existing = record.specs.find((s) => s.id === specId);
      if (!existing) throw new CatalogueRuleError("That spec no longer exists. Reload and try again.");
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
    return db.$transaction(async (tx) => {
      const record = await loadRecord(tx, recordId);
      if (record.publishedAt) await lockSyncCounter(tx);
      const existing = input.id ? record.photos.find((p) => p.id === input.id) : undefined;
      if (input.id && !existing) throw new CatalogueRuleError("That photo no longer exists. Reload and try again.");
      if (!existing && !input.storageKey) throw new CatalogueRuleError("Upload the photo file first — a photo row needs its uploaded file.", "storageKey");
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
              sortOrder: input.sortOrder ?? record.photos.length,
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

  async deletePhoto(recordId: string, photoId: string, actor: CatalogueActor): Promise<void> {
    await db.$transaction(async (tx) => {
      const record = await loadRecord(tx, recordId);
      if (record.publishedAt) await lockSyncCounter(tx);
      const existing = record.photos.find((p) => p.id === photoId);
      if (!existing) throw new CatalogueRuleError("That photo no longer exists. Reload and try again.");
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
    return db.$transaction(async (tx) => {
      const record = await loadRecord(tx, recordId);
      if (record.publishedAt) await lockSyncCounter(tx);
      const existing = input.id ? record.faqs.find((f) => f.id === input.id) : undefined;
      if (input.id && !existing) throw new CatalogueRuleError("That FAQ no longer exists. Reload and try again.");
      const repr = (f: StoreCatalogueFaq) => ({ question: f.question, answer: f.answer, sortOrder: f.sortOrder });
      const saved = existing
        ? await tx.storeCatalogueFaq.update({
            where: { id: existing.id },
            data: { question: input.question, answer: input.answer, sortOrder: input.sortOrder ?? existing.sortOrder },
          })
        : await tx.storeCatalogueFaq.create({
            data: { catalogueItemId: recordId, question: input.question, answer: input.answer, sortOrder: input.sortOrder ?? record.faqs.length },
          });
      await this.auditChildChange(tx, actor.id, recordId, "faqs", existing ? { [existing.id]: repr(existing) } : null, { [saved.id]: repr(saved) });
      await stampCatalogueChange(tx, recordId);
      return saved;
    });
  }

  async deleteFaq(recordId: string, faqId: string, actor: CatalogueActor): Promise<void> {
    await db.$transaction(async (tx) => {
      const record = await loadRecord(tx, recordId);
      if (record.publishedAt) await lockSyncCounter(tx);
      const existing = record.faqs.find((f) => f.id === faqId);
      if (!existing) throw new CatalogueRuleError("That FAQ no longer exists. Reload and try again.");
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
}

export const storeCatalogueService = new StoreCatalogueService();
