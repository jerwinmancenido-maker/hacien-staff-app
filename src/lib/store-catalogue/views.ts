// Read models for the Store Catalogue screens (catalogue plan §4.2/§4.3,
// detail plan §4 worklist). All rule verdicts come from the PR 1 service
// (publishIssues); this module only shapes what the screens render:
// publication state, the collision chip (derived at render from audit
// rows), the last price-bearing change (for the revalidation filter),
// and who last changed a record.

import type { Item, StoreCatalogueItem } from "@prisma/client";
import { db, type Db } from "../db";
import { deriveCollisionChip, type CollisionChip } from "./chip";
import { buildPrefetchedIssueContext, storeCatalogueService, type PublishIssues } from "./service";

/** Monthly price revalidation (plan §7 R6): a priced record is due when
 * its last price-bearing change is older than this many days. */
export const PRICE_REVALIDATION_DAYS = 30;

const PRICE_BEARING_FIELDS = ["sellingPrice", "priceState", "specSource"] as const;

export type ListingStateKey = "not_listed" | "in_preparation" | "live" | "deactivated" | "published" | "draft" | "published_hidden";

/** The settled state texts (detail plan §5.2): the display state derives
 * from intent + publishedAt + the Item's active flag — never a second
 * stored truth. */
export function listingState(
  record: Pick<StoreCatalogueItem, "publishedAt" | "showOnWebsite" | "itemId" | "availability">,
  item: Pick<Item, "active"> | null,
): { key: ListingStateKey; label: string } {
  // Shelf-2 records (itemId = null) use the settled plan's own wording —
  // published / draft — never the Shelf-1 state-machine texts (§5.2).
  if (record.itemId == null) {
    if (record.publishedAt) {
      if (record.availability === "HIDDEN") return { key: "published_hidden", label: "Published — hidden, not currently served" };
      return { key: "published", label: "Published" };
    }
    return { key: "draft", label: "Draft" };
  }
  if (record.publishedAt) {
    if (item && !item.active) return { key: "deactivated", label: "Not showing — product deactivated" };
    // A published-but-hidden record is not Live: it is published but not
    // currently served (review round 1).
    if (record.availability === "HIDDEN") return { key: "published_hidden", label: "Published — hidden, not currently served" };
    return { key: "live", label: "Live" };
  }
  if (record.showOnWebsite) return { key: "in_preparation", label: "In preparation" };
  return { key: "not_listed", label: "Not listed" };
}

export type CatalogueListRow = {
  record: StoreCatalogueItem & { item: Item | null; _count: { specs: number; photos: number } };
  issues: PublishIssues;
  collisionChip: (CollisionChip & { holderName: string | null }) | null;
  lastChangedByName: string | null;
  /** The last AuditLog change that touched a price-bearing field. */
  lastPriceChangeAt: Date | null;
  priceDueForRevalidation: boolean;
};

export type CatalogueListFilters = {
  shelf?: string | null;
  priceState?: string | null;
  publication?: string | null; // "published" | "draft"
  hasIssues?: boolean;
  revalidationDue?: boolean;
  worklist?: boolean; // drafts worklist view (detail plan §4)
  includeIgnored?: boolean;
};

function isPriceBearingRow(before: unknown, after: unknown): boolean {
  for (const side of [before, after]) {
    if (side != null && typeof side === "object") {
      const obj = side as Record<string, unknown>;
      if (PRICE_BEARING_FIELDS.some((f) => f in obj)) return true;
    }
  }
  return false;
}

/**
 * List every catalogue record with its rendered extras, filters applied.
 *
 * M5: the work is CONSTANT in the record count. Children (specs /
 * photos / faqs) load in one query each for the whole list, and every
 * per-record lookup inside computeIssues (price floor, served-SKU
 * holder, slug holder, category vocabulary, supplier names) is served
 * from a PrefetchedIssueContext loaded once — see
 * buildPrefetchedIssueContext in ./service. No DB-level paging: the
 * filters (hasIssues / revalidationDue / worklist) depend on computed
 * issues, so every record must be evaluated before any row may be
 * dropped; a `take` here would change which rows the UI receives.
 * The optional `client` exists so tests can thread a query-logging
 * Prisma client through; production callers use the app singleton.
 */
export async function listCatalogueRows(
  filters: CatalogueListFilters = {},
  client: Db = db,
): Promise<CatalogueListRow[]> {
  const records = await client.storeCatalogueItem.findMany({
    include: { item: true, _count: { select: { specs: true, photos: true } } },
    orderBy: { updatedAt: "desc" },
  });
  if (records.length === 0) return [];

  const ids = records.map((r) => r.id);
  const auditRows = await client.auditLog.findMany({
    where: { entityType: "StoreCatalogueItem", entityId: { in: ids } },
    orderBy: [{ at: "asc" }, { id: "asc" }],
    include: { user: { select: { name: true } } },
  });
  const auditsByRecord = new Map<string, typeof auditRows>();
  for (const row of auditRows) {
    if (!row.entityId) continue;
    const list = auditsByRecord.get(row.entityId) ?? [];
    list.push(row);
    auditsByRecord.set(row.entityId, list);
  }

  // Resolve collision-holder display names from their ids (§4.2: the id
  // is the historical fact; the name is resolved at render).
  const holderIds = new Set<string>();
  for (const record of records) {
    const chip = deriveCollisionChip(auditsByRecord.get(record.id) ?? []);
    if (chip?.holderId) holderIds.add(chip.holderId);
  }
  const holders = holderIds.size
    ? await client.storeCatalogueItem.findMany({
        where: { id: { in: [...holderIds] } },
        include: { item: { select: { name: true } } },
      })
    : [];
  const holderNameById = new Map(holders.map((h) => [h.id, h.planName ?? h.item?.name ?? null]));

  const now = Date.now();
  const rows: CatalogueListRow[] = await client.$transaction(async (tx) => {
    // One query per child kind for the WHOLE list, grouped in memory.
    // (The per-record queries carried no orderBy; grouping preserves
    // each record's rows in the order the single query returned them.)
    const [allSpecs, allPhotos, allFaqs] = await Promise.all([
      tx.storeCatalogueSpec.findMany({ where: { catalogueItemId: { in: ids } } }),
      tx.storeCataloguePhoto.findMany({ where: { catalogueItemId: { in: ids } } }),
      tx.storeCatalogueFaq.findMany({ where: { catalogueItemId: { in: ids } } }),
    ]);
    const groupByRecord = <T extends { catalogueItemId: string }>(rowsIn: T[]) => {
      const map = new Map<string, T[]>();
      for (const row of rowsIn) {
        const list = map.get(row.catalogueItemId) ?? [];
        list.push(row);
        map.set(row.catalogueItemId, list);
      }
      return map;
    };
    const specsByRecord = groupByRecord(allSpecs);
    const photosByRecord = groupByRecord(allPhotos);
    const faqsByRecord = groupByRecord(allFaqs);
    // Every per-record-invariant / batchable lookup, loaded once.
    const prefetched = await buildPrefetchedIssueContext(tx, records);
    const out: CatalogueListRow[] = [];
    for (const record of records) {
      const issues = await storeCatalogueService.computeIssues(
        tx,
        {
          ...record,
          specs: specsByRecord.get(record.id) ?? [],
          photos: photosByRecord.get(record.id) ?? [],
          faqs: faqsByRecord.get(record.id) ?? [],
        },
        undefined,
        prefetched,
      );
      const audits = auditsByRecord.get(record.id) ?? [];
      const chip = deriveCollisionChip(audits);
      let lastPriceChangeAt: Date | null = null;
      for (let i = audits.length - 1; i >= 0; i--) {
        if (isPriceBearingRow(audits[i]!.before, audits[i]!.after)) {
          lastPriceChangeAt = audits[i]!.at;
          break;
        }
      }
      const priceAnchor = lastPriceChangeAt ?? record.createdAt;
      const priceDueForRevalidation =
        record.sellingPrice != null &&
        now - priceAnchor.getTime() > PRICE_REVALIDATION_DAYS * 24 * 60 * 60 * 1000;
      out.push({
        record,
        issues,
        collisionChip: chip
          ? { ...chip, holderName: chip.holderId ? (holderNameById.get(chip.holderId) ?? null) : null }
          : null,
        lastChangedByName: audits.length ? (audits[audits.length - 1]!.user?.name ?? null) : null,
        lastPriceChangeAt,
        priceDueForRevalidation,
      });
    }
    return out;
  });

  return rows.filter((row) => {
    const r = row.record;
    if (filters.shelf && r.shelf !== filters.shelf) return false;
    if (filters.priceState && r.priceState !== filters.priceState) return false;
    if (filters.publication === "published" && !r.publishedAt) return false;
    if (filters.publication === "draft" && r.publishedAt) return false;
    // "Has issues" matches BLOCKING issues only — a warnings-only record
    // is not an issue record for the filter (§4.2, delta round 3 m3).
    if (filters.hasIssues && row.issues.blocking.length === 0) return false;
    if (filters.revalidationDue && !row.priceDueForRevalidation) return false;
    if (filters.worklist) {
      if (r.publishedAt) return false;
      // The worklist's default view excludes ignored drafts (§4).
      if (!filters.includeIgnored && r.draftDisposition === "ignored") return false;
    }
    return true;
  });
}

/** Active Items with no catalogue record yet (§4.2 gap view). */
export async function listNotYetCatalogued() {
  return db.item.findMany({
    // SERVICES Items are never offered Start (review round 1): they never
    // get a catalogue draft (PR 1's settled rule) and can never publish.
    where: { active: true, kind: "GOODS", storeCatalogueItem: null },
    orderBy: { name: "asc" },
    take: 200,
  });
}

/** One record for the edit screen, with its issues and collision chip. */
export async function getCatalogueEditData(id: string) {
  const record = await storeCatalogueService.getRecord(id);
  if (!record) return null;
  const slugHistory = await db.storeCatalogueSlugHistory.findMany({
    where: { catalogueItemId: id },
    orderBy: [{ retiredAt: "asc" }, { id: "asc" }],
  });
  const issues = await storeCatalogueService.publishIssues(id);
  const audits = await db.auditLog.findMany({
    where: { entityType: "StoreCatalogueItem", entityId: id },
    orderBy: [{ at: "asc" }, { id: "asc" }],
  });
  const chip = deriveCollisionChip(audits);
  let holderName: string | null = null;
  if (chip?.holderId) {
    const holder = await db.storeCatalogueItem.findUnique({
      where: { id: chip.holderId },
      include: { item: { select: { name: true } } },
    });
    holderName = holder?.planName ?? holder?.item?.name ?? null;
  }
  return { record, slugHistory, issues, collisionChip: chip ? { ...chip, holderName } : null };
}
