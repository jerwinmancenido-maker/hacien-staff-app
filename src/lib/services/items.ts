import { Prisma, type Item } from "@prisma/client";
import { writeAudit } from "../audit";
import { db, type Tx } from "../db";
import { duplicateConfirmNote, type NameMatch } from "../duplicates";
import { requireMatchingUpdatedAt, STALE_EDIT_MESSAGE_ITEM } from "../documents/common";
import { ensureAutoDraft } from "../store-catalogue/auto-draft";
import { toAuditPlain } from "../store-catalogue/record-plain";
import { lockCatalogueEntry, lockSyncCounter, servedSkuHolderIdLocked, stampCatalogueChange } from "../store-catalogue/stamp";
import type { ItemInput } from "../validation/items";

export class ItemRuleError extends Error {
  constructor(
    message: string,
    public field?: string,
  ) {
    super(message);
    this.name = "ItemRuleError";
  }
}

/** Item catalog, Step 1 (Option A). History rows stay unlinked until Step 2. */

/**
 * SKUs are unique across the catalog (no DB constraint — enforced here, the
 * one write path for the catalog form). Blank SKU is fine; a used SKU refuses
 * and names the item that owns it, mirroring the TIN rule for customers.
 */
async function assertSkuFree(tx: Tx, sku: string | null, exceptId: string | null) {
  if (!sku) return;
  // Plain equality: MySQL's ci collation matches SKUs case-insensitively
  // (the same reliance as the CSV import's existing-SKU lookup).
  const other = await tx.item.findFirst({
    where: { sku: { equals: sku }, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
    select: { name: true },
  });
  if (other) throw new ItemRuleError(`SKU ${sku} is already used by ${other.name}.`, "sku");
}

export async function listItems({
  q,
  includeInactive = false,
  skip,
  take,
}: {
  q?: string;
  includeInactive?: boolean;
  /** Page window for /api/v1. The staff UI omits these. */
  skip?: number;
  take?: number;
}) {
  const query = (q ?? "").trim();
  return db.item.findMany({
    where: {
      ...(includeInactive ? {} : { active: true }),
      ...(query
        ? {
            OR: [
              { name: { contains: query } },
              { brand: { contains: query } },
              { model: { contains: query } },
              { category: { contains: query } },
              { sku: { contains: query } },
            ],
          }
        : {}),
    },
    orderBy: [{ name: "asc" }],
    ...(skip != null ? { skip } : {}),
    ...(take != null ? { take } : {}),
  });
}

export function getItem(id: string) {
  return db.item.findUnique({ where: { id } });
}

export async function saveItem(id: string | null, input: ItemInput, actorId: string, opts?: { duplicateNameWarningConfirmed?: readonly NameMatch[] | null }) {
  // ReadCommitted, like setItemActiveWithReport below and every
  // catalogue-service transaction: the kind-edit and SKU rules decide on a
  // re-read taken under the catalogue entry lock, and only a
  // per-statement snapshot lets that re-read see a publish that
  // committed while this save waited on its locks - a REPEATABLE
  // READ snapshot is fixed at this transaction's first read, which
  // predates the lock, and would hide the publish (PR-C M1).
  return db.$transaction(async (tx) => {
    await assertSkuFree(tx, input.sku, id);
    const { updatedAt: expectedUpdatedAt, ...data } = input;
    if (!id) {
      // Finding 1364: a confirmed near-duplicate warning is recorded on
      // the create audit row (check lives at the entry points).
      const created = await tx.item.create({ data });
      const dupeNote = duplicateConfirmNote(opts?.duplicateNameWarningConfirmed ?? []);
      await writeAudit(tx, {
        userId: actorId,
        entityType: "Item",
        entityId: created.id,
        action: "create",
        after: dupeNote ? { ...created, duplicateNameWarningConfirmed: dupeNote } : created,
      });
      // Detail plan §4: a GOODS create on the form also creates the item's
      // unpublished catalogue draft in the same save (SERVICES never does;
      // CSV import is the named exception and does not call saveItem).
      await ensureAutoDraft(tx, created, actorId);
      return created;
    }
    const before = await tx.item.findUniqueOrThrow({ where: { id } });
    // F21: stale-edit guard — only when the editor sent its loaded token.
    if (expectedUpdatedAt) requireMatchingUpdatedAt(before.updatedAt, expectedUpdatedAt, STALE_EDIT_MESSAGE_ITEM);
    const catalogue = await tx.storeCatalogueItem.findUnique({ where: { itemId: id } });
    // Kind-edit rule (detail plan §4): GOODS -> SERVICES while the record
    // is published refuses the WHOLE save; with an unpublished record the
    // same audited action retires the draft (below). SERVICES -> GOODS
    // mints nothing. The refusal is decided on the LOCKED re-read inside
    // the catalogue block below, not on the `catalogue` snapshot above:
    // that snapshot predates the entry lock, so a publish landing in
    // between would be invisible to a refusal run on it (PR-C M1).
    const kindChangeToServices = before.kind === "GOODS" && data.kind === "SERVICES";
    const after = await tx.item.update({ where: { id }, data });
    await writeAudit(tx, { userId: actorId, entityType: "Item", entityId: id, action: "update", before, after });
    if (catalogue) {
      // Lock order (review round 1, fix 4): Item row → catalogue entry row
      // → counter (at stamp time). Locking the entry here keeps a stamp at
      // the end of this transaction from ever waiting on an entry row
      // while holding the counter.
      await lockCatalogueEntry(tx, catalogue.id);
      // Re-read the entry UNDER its lock (PR-C M1): the snapshot above
      // was taken before the lock, so it can miss a publish that landed
      // while this save was in flight - and the transaction's
      // ReadCommitted level is what makes this re-read see it. The
      // kind and SKU refusals run on this locked row (a throw here still
      // refuses the WHOLE save - this transaction rolls back), and
      // the retire's audit `before` is
      // this row: diffing the retire against the stale snapshot
      // recorded a true->false flip of showOnWebsite as NO change
      // (stale before=false, after=false), so the OFF landing never
      // reached the audit trail the publish witness reads - and the
      // flip landed under a by-then-published record.
      const lockedCatalogue = await tx.storeCatalogueItem.findUniqueOrThrow({ where: { id: catalogue.id } });
      // SKU immutability while published (catalogue plan §3.4, C-M1):
      // the website keys its cache on the SKU, so a change or clear is
      // refused while the record is published; the correction path is
      // named in the error. The check runs on this locked row, not on
      // the pre-lock snapshot above: the snapshot can miss a publish
      // that landed while this save was in flight, and a SKU change
      // decided on it would slip past the lock (same staleness class
      // as M1). A throw here refuses the WHOLE save, like the kind
      // refusal below - this transaction rolls back.
      if (lockedCatalogue.publishedAt && (data.sku ?? null) !== (before.sku ?? null)) {
        throw new ItemRuleError(
          "This product's SKU is locked while its store listing is published. Unpublish the listing first, then change the SKU, then publish again.",
          "sku",
        );
      }
      if (kindChangeToServices && lockedCatalogue.publishedAt) {
        throw new ItemRuleError(
          "This product's store listing is published, so its kind can't change to Services yet. Unpublish the listing first, then change the kind.",
          "kind",
        );
      }
      if (kindChangeToServices) {
        const retired = await tx.storeCatalogueItem.update({
          where: { id: catalogue.id },
          data: { draftDisposition: "ignored", ignoreReason: "kind changed to SERVICES", showOnWebsite: false },
        });
        await writeAudit(tx, {
          userId: actorId,
          entityType: "StoreCatalogueItem",
          entityId: catalogue.id,
          action: "update",
          before: toAuditPlain({ ...lockedCatalogue }),
          after: toAuditPlain({ ...retired }),
        });
      }
      // Served-field edits stamp through the funnel (catalogue plan §3.4):
      // name, brand, model, SKU, unit — and category, which stamps though
      // the category value itself is never served.
      const servedChanged = (["name", "brand", "model", "category", "sku", "unit"] as const).some(
        (f) => (data[f] ?? null) !== (before[f] ?? null),
      );
      if (servedChanged) await stampCatalogueChange(tx, catalogue.id);
    }
    return after;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}

export type SetItemActiveResult = {
  item: Item;
  /** Set when reactivation force-unpublished the item's catalogue record
   * because another served record had taken its SKU (catalogue plan §3.4,
   * the reactivation gate). The action reports this to the actor. */
  forcedUnpublish: { catalogueItemId: string; holderCatalogueItemId: string; sku: string } | null;
};

/** Items are never deleted: inactive hides them from the picker (Step 3). History stays. */
export async function setItemActiveWithReport(id: string, active: boolean, actorId: string): Promise<SetItemActiveResult> {
  return db.$transaction(
    async (tx) => {
    const before = await tx.item.findUniqueOrThrow({ where: { id } });
    const after = await tx.item.update({ where: { id }, data: { active } });
    await writeAudit(tx, {
      userId: actorId,
      entityType: "Item",
      entityId: id,
      action: active ? "restore" : "archive",
      before,
      after,
    });
    const catalogue = await tx.storeCatalogueItem.findUnique({ where: { itemId: id } });
    let forcedUnpublish: SetItemActiveResult["forcedUnpublish"] = null;
    if (catalogue && before.active !== active) {
      // Lock order (review round 1, fix 4): Item row → catalogue entry row
      // → counter. The entry lock is taken BEFORE the final phase so the
      // gate's writes below (and the stamp's own entry update) never wait
      // on this entry while the counter is held.
      await lockCatalogueEntry(tx, catalogue.id);
      if (active && catalogue.publishedAt && catalogue.availability !== "HIDDEN" && after.sku) {
        // Reactivation gate (§3.4): served-set entry, decided in the final
        // phase under the counter lock. Trading is never held hostage: on
        // a collision the reactivation proceeds and the record is
        // force-unpublished in the same transaction instead.
        await lockSyncCounter(tx);
        const holderId = await servedSkuHolderIdLocked(tx, after.sku, catalogue.id);
        const holder = holderId ? { id: holderId } : null;
        if (holder) {
          if (catalogue.productSlug) {
            const existingRow = await tx.storeCatalogueSlugHistory.findFirst({
              where: { catalogueItemId: catalogue.id, slug: catalogue.productSlug, consumedAt: null },
            });
            if (!existingRow) {
              await tx.storeCatalogueSlugHistory.create({
                data: { catalogueItemId: catalogue.id, slug: catalogue.productSlug, wasPublished: true },
              });
            }
          }
          const unpublished = await tx.storeCatalogueItem.update({
            where: { id: catalogue.id },
            data: { publishedAt: null },
          });
          await writeAudit(tx, {
            userId: actorId,
            entityType: "StoreCatalogueItem",
            entityId: catalogue.id,
            action: "update",
            diff: false,
            before: { publishedAt: catalogue.publishedAt ? catalogue.publishedAt.toISOString() : null },
            after: { publishedAt: null, unpublishReason: "sku-collision", skuCollisionHolderId: holder.id },
          });
          void unpublished;
          forcedUnpublish = { catalogueItemId: catalogue.id, holderCatalogueItemId: holder.id, sku: after.sku };
        }
      }
      // Active transitions on Items with catalogue records stamp (§3.4).
      await stampCatalogueChange(tx, catalogue.id);
    }
      return { item: after, forcedUnpublish };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
  );
}

export async function setItemActive(id: string, active: boolean, actorId: string) {
  const { item } = await setItemActiveWithReport(id, active, actorId);
  return item;
}
