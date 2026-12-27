// Pricelist plan §3.1.2 — the review-and-restore act (build item B5).
//
// When an apply, a rollback or a designation revocation flags an
// Item, its published price is set aside and the Item waits in the
// review queue. This module is the queue's service half (the screen
// is src/app/(app)/pricelist/[batchId]/restore):
//
//   listReviewQueue(batchId) — every flagged Item of one batch with
//     the §3.1.2 columns: old/new governing DP, old/new proposed
//     formula price, the floor result (B4's mechanism), committed-
//     source status, and the Item's §5.1 state. Old figures come from
//     the batch journal's affectedDetail (written by apply/rollback
//     from B5 on, and by a designation revocation's demotion — the
//     demotion section of the revoked batch's journal, fix round
//     Minor (a)); journals written before B5 have no detail and the
//     old columns read null — the screen shows "—".
//
//   restore(batchId, decisions, actor) — a person restores many
//     flagged Items with one action. Each Item's restore is one of:
//       · a PRICE restore — write a price back (the proposed formula
//         price by default, or the person's own figure): gated by
//         the §4.7 floor (B4), the §5.1 state (the supplier data must
//         be Fresh — anything else maps to ON_QUOTATION), the
//         readiness gate for published listings (the catalogue's
//         computeIssues), and §3.1.2's committed footing: a price
//         INCREASE over the price that was set aside, and any FIRM
//         restore, need every governing record on a committed list
//         (AT-S2); a FIRM restore also needs an `approve` holder,
//         mirroring B3's attach discipline. A landed price is a
//         re-confirmation: price_valid_until is re-stamped by the
//         K5 formula and the flag clears.
//       · a FLAG-CLEAR only (price: null) — "reviewed, leave as it
//         stands": the flag clears and nothing else moves. This is
//         the restore for unpublished records and for Items whose
//         data no longer supports a price.
//     The act validates EVERY selected row first and refuses as a
//     whole, naming each failing row — a bulk restore never lands
//     half-way. Each landed restore writes its OWN audit row (§3.1.2)
//     and stamps the sync change.
//     The write phase RE-VALIDATES every price row under the
//     catalogue entry lock (fix round, PR #570 Major 4): validation
//     and writing are separate transactions, and a designation
//     revocation landing in the gap used to leave a live FIRM price
//     on a revoked source with the flag cleared — the revocation's
//     demotion ran while the record was still price-less, and the
//     restore then wrote over the settled revocation. The gates
//     (Fresh state, floor, committed footing) are therefore re-run
//     on state read inside the write transaction, and any failure
//     refuses the whole act exactly as a phase-1 failure does.
//
// The standing ingestionPriceNote markers are NOT cleared here: the
// note-clearing act belongs to Jerwin's pick-and-price pass (the
// phase map's carried item), not to the review queue.

import { Prisma, type StoreCatalogueItem } from "@prisma/client";
import { writeAudit } from "../audit";
import { db } from "../db";
import { can } from "../permissions";
import { storeCatalogueService } from "../store-catalogue";
import { lockCatalogueEntry, stampCatalogueChange } from "../store-catalogue/stamp";
import { proposeFormulaPrice, type AffectedDetailEntry } from "./apply";
import type { PricelistActor } from "./designations";
import { PricelistRuleError } from "./errors";
import { checkItemPriceFloor, formatPesos, governingCostRecords, highestGoverningDp, itemFloor } from "./floor";
import { computePriceValidUntil, loadItemFreshness, type FreshnessState } from "./freshness";
import { clearReviewFlag } from "./review-flag";

type JournalShape = {
  apply?: { affectedDetail?: AffectedDetailEntry[] };
  rollback?: { affectedItemIds?: string[]; affectedDetail?: AffectedDetailEntry[] };
  demotion?: { affectedDetail?: AffectedDetailEntry[] };
};

export interface ReviewQueueRow {
  catalogueItemId: string;
  itemId: string;
  itemName: string;
  sku: string | null;
  published: boolean;
  currentPrice: string | null;
  currentPriceState: string;
  /** The public price that was set aside when the Item was flagged. */
  beforePrice: string | null;
  oldGoverningDp: string | null;
  newGoverningDp: string | null;
  oldProposedPrice: string | null;
  newProposedPrice: string | null;
  floorPrice: string | null;
  proposedClearsFloor: boolean | null;
  /** Every governing record sits on a committed list (§3.3). */
  committed: boolean;
  freshnessState: FreshnessState;
  flaggedAt: string | null;
}

export interface RestoreDecision {
  itemId: string;
  /** undefined → the proposed formula price (or a re-confirmation of
   * the stored price when one stands); a string → the person's
   * figure; null → flag-clear only, leave the record as it stands. */
  price?: string | null;
  /** Restore as FIRM — needs every governing record committed and an
   * `approve` holder (AT-S2). */
  firm?: boolean;
}

export interface RestoredItem {
  itemId: string;
  catalogueItemId: string;
  sellingPrice: string | null;
  priceState: string;
}

function requireAdmin(actor: PricelistActor): void {
  if (!can(actor, "manage_settings")) {
    throw new PricelistRuleError("Only an admin can work the pricelist review queue.");
  }
}

function detailMapFor(journal: JournalShape | null): Map<string, AffectedDetailEntry> {
  const map = new Map<string, AffectedDetailEntry>();
  for (const e of journal?.apply?.affectedDetail ?? []) map.set(e.itemId, e);
  const rolled = new Set(journal?.rollback?.affectedItemIds ?? []);
  for (const e of journal?.rollback?.affectedDetail ?? []) {
    if (rolled.has(e.itemId)) map.set(e.itemId, e);
  }
  // A revocation's demotion detail overlays last: for a row the
  // revocation flagged, ITS set-aside price is the current baseline
  // (the apply-era entry describes an earlier act on the same batch).
  for (const e of journal?.demotion?.affectedDetail ?? []) map.set(e.itemId, e);
  return map;
}

export class PricelistRestoreService {
  /** The §3.1.2 queue for one batch: its flagged Items, with the
   * old/new figures the screen shows. */
  async listReviewQueue(batchId: string, opts?: { today?: Date }): Promise<ReviewQueueRow[]> {
    const today = opts?.today ?? new Date();
    const batch = await db.pricelistImportBatch.findUnique({ where: { id: batchId } });
    if (!batch) throw new PricelistRuleError("That import batch does not exist.", "batchId");
    const details = detailMapFor(batch.applyJournal as JournalShape | null);
    const flagged = await db.storeCatalogueItem.findMany({
      where: { reviewFlag: true, reviewFlagBatchId: batchId },
      include: { item: { select: { name: true, sku: true } } },
      orderBy: [{ reviewFlaggedAt: "asc" }, { id: "asc" }],
    });
    return db.$transaction(async (tx) => {
      const rows: ReviewQueueRow[] = [];
      for (const record of flagged) {
        if (!record.itemId) continue;
        const loaded = await loadItemFreshness(tx, record.itemId, { today });
        const activeRecords = loaded.records.filter((r) => r.status === "ACTIVE");
        const governingDp = highestGoverningDp(activeRecords, today);
        const floor = await itemFloor(tx, record.itemId, { today });
        const proposed = governingDp ? proposeFormulaPrice(governingDp) : null;
        const detail = details.get(record.itemId);
        rows.push({
          catalogueItemId: record.id,
          itemId: record.itemId,
          itemName: record.item?.name ?? "(product removed)",
          sku: record.item?.sku ?? null,
          published: record.publishedAt != null,
          currentPrice: record.sellingPrice?.toFixed(2) ?? null,
          currentPriceState: record.priceState,
          beforePrice: detail?.beforePrice ?? null,
          oldGoverningDp: detail?.beforeGoverningDp ?? null,
          newGoverningDp: governingDp?.toFixed(2) ?? null,
          oldProposedPrice: detail?.beforeFormulaPrice ?? null,
          newProposedPrice: proposed?.toFixed(2) ?? null,
          floorPrice: floor?.floorPrice.toFixed(2) ?? null,
          proposedClearsFloor:
            floor === null || proposed === null
              ? null
              : proposed.mul(floor.divisor).greaterThanOrEqualTo(floor.governingDp),
          committed: loaded.freshness.firmEligible,
          freshnessState: loaded.freshness.itemState,
          flaggedAt: record.reviewFlaggedAt?.toISOString() ?? null,
        });
      }
      return rows;
    });
  }

  /** Restore many flagged Items of one batch with one action. */
  async restore(
    batchId: string,
    decisions: RestoreDecision[],
    actor: PricelistActor,
    opts?: { today?: Date },
  ): Promise<{ restored: RestoredItem[] }> {
    requireAdmin(actor);
    if (decisions.length === 0) throw new PricelistRuleError("Pick at least one product to restore.", "decisions");
    const today = opts?.today ?? new Date();
    const batch = await db.pricelistImportBatch.findUnique({ where: { id: batchId } });
    if (!batch) throw new PricelistRuleError("That import batch does not exist.", "batchId");
    // Slice P2-R (full-scope plan §6.2): a retired batch is
    // non-actionable at every door, this one included — refused
    // expressly rather than by the accident of an empty queue.
    if (batch.status === "RETIRED") {
      throw new PricelistRuleError("That import batch is retired — a retired batch cannot be acted on.", "batchId");
    }
    const details = detailMapFor(batch.applyJournal as JournalShape | null);

    interface Plan {
      record: StoreCatalogueItem;
      label: string;
      mode: "price" | "clear-only";
      price: Prisma.Decimal | null;
      priceState: "FIRM" | "INDICATIVE" | null;
      specSource: string | null;
    }

    // Phase 1 — validate EVERY row before anything is written.
    const failures: string[] = [];
    const plans = await db.$transaction(async (tx) => {
      const out: Plan[] = [];
      for (const decision of decisions) {
        const record = await tx.storeCatalogueItem.findFirst({
          where: { itemId: decision.itemId, reviewFlag: true, reviewFlagBatchId: batchId },
        });
        const itemRow = await tx.item.findUnique({ where: { id: decision.itemId }, select: { name: true } });
        const label = itemRow ? `"${itemRow.name}"` : `Item ${decision.itemId}`;
        if (!record || !record.itemId) {
          failures.push(`${label}: it is not in this batch's review queue.`);
          continue;
        }
        const loaded = await loadItemFreshness(tx, record.itemId, { today });
        if (decision.price === null) {
          out.push({ record, label, mode: "clear-only", price: null, priceState: null, specSource: null });
          continue;
        }
        // Resolve the target price: the person's figure, else the
        // proposed formula price, else a re-confirmation of the
        // stored price when one still stands.
        const activeRecords = loaded.records.filter((r) => r.status === "ACTIVE");
        const governingDp = highestGoverningDp(activeRecords, today);
        const proposed = governingDp ? proposeFormulaPrice(governingDp) : null;
        let price: Prisma.Decimal | null = null;
        if (decision.price !== undefined) {
          // Centavo guard: a typed price is a money input like every
          // other in the app (moneyStr, src/lib/validation/billing.ts)
          // — more than 2 decimals is refused, never silently rounded
          // to the centavo by the Decimal(15,2) column on write.
          if (!/^\d{1,13}(\.\d{1,2})?$/.test(decision.price.trim())) {
            failures.push(`${label}: "${decision.price}" is not a usable price — enter an amount with up to 2 decimals.`);
            continue;
          }
          try {
            price = new Prisma.Decimal(decision.price);
          } catch {
            price = null;
          }
          if (price === null || price.lessThanOrEqualTo(0)) {
            failures.push(`${label}: "${decision.price}" is not a usable price.`);
            continue;
          }
        } else if (record.sellingPrice == null) {
          price = proposed;
        } else {
          price = new Prisma.Decimal(record.sellingPrice);
        }
        if (price === null) {
          failures.push(`${label}: there is no governing price to restore from — clear the flag only, or wait for a priced list.`);
          continue;
        }
        const freshness = loaded.freshness;
        if (freshness.itemState !== "FRESH") {
          failures.push(
            `${label}: its supplier data is ${freshness.itemState.toLowerCase()} — the price stays on quotation until a fresh list lands.`,
          );
          continue;
        }
        const priceState: "FIRM" | "INDICATIVE" =
          decision.firm === true
            ? "FIRM"
            : decision.price === undefined && record.sellingPrice != null && record.priceState === "FIRM"
              ? "FIRM"
              : "INDICATIVE";
        if (priceState === "FIRM") {
          if (!freshness.firmEligible) {
            failures.push(
              `${label}: a FIRM price needs every governing record on a committed source — this one's list is not committed.`,
            );
            continue;
          }
          if (!can(actor, "approve")) {
            failures.push(`${label}: a FIRM restore needs an approver.`);
            continue;
          }
        }
        const beforePrice = details.get(record.itemId)?.beforePrice ?? null;
        if (beforePrice !== null && price.greaterThan(new Prisma.Decimal(beforePrice)) && !freshness.firmEligible) {
          failures.push(
            `${label}: restoring at ${formatPesos(price)} raises the price that was set aside (${formatPesos(new Prisma.Decimal(beforePrice))}) — a price increase needs the governing list to be a committed source.`,
          );
          continue;
        }
        const floorCheck = await checkItemPriceFloor(tx, record.itemId, price, { today });
        if (!floorCheck.ok) {
          failures.push(
            `${label}: ${formatPesos(price)} is below the store floor — the lowest public price is ${formatPesos(floorCheck.floor.floorPrice)}.`,
          );
          continue;
        }
        // The price's source: the batch whose record supplies the
        // governing DP (the §4.1 figure's provenance, as on attach).
        const governingRecords = governingCostRecords(activeRecords, today);
        let specSource = record.specSource;
        if (governingRecords.length > 0) {
          const top = governingRecords.reduce((a, b) => (b.dp.greaterThan(a.dp) ? b : a));
          const topBatch = loaded.batches.find((b) => b.id === top.batchId);
          if (topBatch) specSource = `pricelist:${topBatch.supplierCode}:${topBatch.id}`;
        }
        out.push({ record, label, mode: "price", price, priceState, specSource });
      }
      return out;
    });
    // The readiness gate for published listings (their price goes
    // live again on restore): the catalogue's own publish gate, read
    // on the record as it stands — demoted, so its price limbs are
    // silent and what remains is exactly the readiness set.
    for (const plan of plans) {
      if (plan.mode !== "price" || !plan.record.publishedAt) continue;
      const issues = await storeCatalogueService.publishIssues(plan.record.id);
      // The review_flag blocking code (§5.3 step 1's publish limb) is
      // set aside here: every row of this queue is flagged BY
      // DEFINITION, and this act is the person's review the step
      // waits for. What remains is exactly the readiness set.
      const readiness = issues.blocking.filter((i) => i.code !== "review_flag");
      if (readiness.length > 0) {
        failures.push(`Item ${plan.record.itemId} is not ready to publish — ${readiness[0]!.message}`);
      }
    }
    if (failures.length > 0) {
      throw new PricelistRuleError(`Nothing was restored. ${failures.join(" ")}`, "decisions");
    }

    // Phase 2 — write, one transaction, one audit row per Item.
    return db.$transaction(
      async (tx) => {
        const restored: RestoredItem[] = [];
        const stampIds: string[] = [];
        for (const plan of plans) {
          const record = plan.record;
          await lockCatalogueEntry(tx, record.id);
          const fresh = await tx.storeCatalogueItem.findUnique({ where: { id: record.id } });
          if (!fresh || !fresh.reviewFlag || fresh.reviewFlagBatchId !== batchId) {
            throw new PricelistRuleError(
              "The review queue changed while this restore was being prepared — reload it and try again.",
              "decisions",
            );
          }
          if (plan.mode === "price" && plan.price && plan.priceState) {
            // Major 4 re-validation (see the header): the phase-1
            // gates re-run HERE, on state read inside this write
            // transaction under the entry lock — Fresh state, the
            // floor, and the committed footing (a FIRM restore, and
            // an increase over the set-aside price, both need every
            // governing record committed). A revocation that landed
            // between the phases is seen now, and the whole act
            // refuses rather than writing over it.
            const loadedNow = await loadItemFreshness(tx, record.itemId!, { today });
            const fresh2 = loadedNow.freshness;
            if (fresh2.itemState !== "FRESH") {
              throw new PricelistRuleError(
                `Nothing was restored. ${plan.label}: its supplier data is ${fresh2.itemState.toLowerCase()} now — the price stays on quotation until a fresh list lands. Reload the queue and try again.`,
                "decisions",
              );
            }
            if (plan.priceState === "FIRM" && !fresh2.firmEligible) {
              throw new PricelistRuleError(
                `Nothing was restored. ${plan.label}: a FIRM price needs every governing record on a committed source — that footing changed while this restore was being prepared. Reload the queue and try again.`,
                "decisions",
              );
            }
            const beforePriceNow = details.get(record.itemId!)?.beforePrice ?? null;
            if (
              beforePriceNow !== null &&
              plan.price.greaterThan(new Prisma.Decimal(beforePriceNow)) &&
              !fresh2.firmEligible
            ) {
              throw new PricelistRuleError(
                `Nothing was restored. ${plan.label}: restoring at ${formatPesos(plan.price)} raises the price that was set aside (${formatPesos(new Prisma.Decimal(beforePriceNow))}) — a price increase needs the governing list to be a committed source. Reload the queue and try again.`,
                "decisions",
              );
            }
            const floorNow = await checkItemPriceFloor(tx, record.itemId!, plan.price, { today });
            if (!floorNow.ok) {
              throw new PricelistRuleError(
                `Nothing was restored. ${plan.label}: ${formatPesos(plan.price)} is below the store floor now — the lowest public price is ${formatPesos(floorNow.floor.floorPrice)}. Reload the queue and try again.`,
                "decisions",
              );
            }
            const governingValidUntils = loadedNow.records
              .filter((r) => fresh2.governingRecordIds.includes(r.id))
              .map((r) => r.validUntil);
            const updated = await tx.storeCatalogueItem.update({
              where: { id: record.id },
              data: {
                sellingPrice: plan.price,
                priceState: plan.priceState,
                specSource: plan.specSource,
                priceValidUntil: computePriceValidUntil(today, governingValidUntils),
              },
            });
            await writeAudit(tx, {
              userId: actor.id,
              entityType: "StoreCatalogueItem",
              entityId: record.id,
              action: "update",
              before: { sellingPrice: fresh.sellingPrice?.toFixed(2) ?? null, priceState: fresh.priceState, reviewFlag: true },
              after: {
                sellingPrice: updated.sellingPrice?.toFixed(2) ?? null,
                priceState: updated.priceState,
                reviewFlag: false,
                restoredFromBatch: batchId,
              },
            });
            restored.push({
              itemId: record.itemId!,
              catalogueItemId: record.id,
              sellingPrice: updated.sellingPrice?.toFixed(2) ?? null,
              priceState: updated.priceState,
            });
          } else {
            await writeAudit(tx, {
              userId: actor.id,
              entityType: "StoreCatalogueItem",
              entityId: record.id,
              action: "update",
              before: { reviewFlag: true },
              after: { reviewFlag: false, restoredFromBatch: batchId, priceLeftAs: fresh.sellingPrice?.toFixed(2) ?? null },
            });
            restored.push({
              itemId: record.itemId!,
              catalogueItemId: record.id,
              sellingPrice: fresh.sellingPrice?.toFixed(2) ?? null,
              priceState: fresh.priceState,
            });
          }
          await clearReviewFlag(tx, record.id);
          stampIds.push(record.id);
        }
        // Stamps last — the counter lock closes the act (stamp.ts discipline).
        for (const id of stampIds) await stampCatalogueChange(tx, id);
        return { restored };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 120_000, maxWait: 10_000 },
    );
  }
}

export const pricelistRestore = new PricelistRestoreService();
