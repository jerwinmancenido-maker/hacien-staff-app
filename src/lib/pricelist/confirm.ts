// Pricelist plan §3.1.1(a)(5) — the bulk-confirm surface's service
// half (build item B5; the screen is
// src/app/(app)/pricelist/[batchId]/confirm).
//
// Candidates are NOT turned into Items in bulk — only Jerwin's Step A
// picks become Items. What bulk-confirm does is narrower: for the
// rows a list matched to existing Items by exact MPN, one person can
// confirm many matches with one action, an audit row each.
//
// The act is a review (B3's reviewBatch) whose decision set is built
// here: every selected exact-MPN row is confirmed (action "apply" —
// applying a matched row is the confirmation of that match), and
// every other actionable row of the batch is recorded as a SKIP
// decision in the same review, stated plainly on the screen — the
// review is a whole-batch act, so nothing rides along undecided.
// MATCHED_UNCHANGED rows need no decision (nothing changed) and are
// not counted as confirmations. One audit row per confirmed row
// records who confirmed that match — written INSIDE the review
// transaction (reviewBatch's withinReviewTx), so the audits commit
// or roll back with the review itself (fix round, PR #570
// Minor (c): in a second transaction after the review, a crash
// between the two would have left a REVIEWED batch whose per-match
// audits were unprovable).
//
// The surface data keeps the carried duties from S2/S3: a suggested
// match shows its suggested Item's kind and unit (a name alone is
// not enough to judge a match), and the row numbers shown are the
// staging report's data-row ordinals, labelled as such on screen.

import type { PricelistImportRow } from "@prisma/client";
import { writeAudit } from "../audit";
import { db } from "../db";
import { can } from "../permissions";
import { pricelistApply, type ApplyDecisions, type RowDecision } from "./apply";
import type { PricelistActor } from "./designations";
import { PricelistRuleError } from "./errors";

const EXACT_MPN_CLASSES = new Set(["MATCHED_CHANGED", "MATCHED_UNCHANGED", "DATES_ONLY", "REMOVED"]);

export interface ConfirmSurfaceItem {
  id: string;
  name: string;
  sku: string | null;
  kind: string;
  unit: string;
}

export interface ConfirmSurfaceRow {
  rowId: string;
  /** The staging report's data-row ordinal (blank separator rows in
   * the file can make it differ from the file's physical row). */
  rowNumber: number | null;
  distributorPartCode: string | null;
  name: string | null;
  dp: string | null;
  classification: string;
  exactMpn: boolean;
  /** Slice P2-O: an option row is decided in the batch's Phase B
   * (options) decision set — bulk-confirm is a Phase A act and
   * refuses it (see confirmMatches). Surfaced so the screen can
   * mark the row instead of offering it for confirmation. */
  optionAttach: boolean;
  matchedItem: ConfirmSurfaceItem | null;
  matchedItemActive: boolean | null;
  suggestedItem: ConfirmSurfaceItem | null;
}

async function itemSummary(itemId: string | null): Promise<ConfirmSurfaceItem | null> {
  if (!itemId) return null;
  const item = await db.item.findUnique({
    where: { id: itemId },
    select: { id: true, name: true, sku: true, kind: true, unit: true },
  });
  return item ? { id: item.id, name: item.name, sku: item.sku, kind: item.kind, unit: item.unit } : null;
}

/** The matched Item's active state AS IT STANDS NOW (fix round,
 * Minor (d)): the staged row's matchedItemActive is a staging-time
 * snapshot — an Item deactivated after staging must not still read
 * active on the confirm surface. */
async function liveMatchedItemActive(row: PricelistImportRow): Promise<boolean | null> {
  if (!row.matchedItemId) return row.matchedItemActive;
  const item = await db.item.findUnique({ where: { id: row.matchedItemId }, select: { active: true } });
  return item ? item.active : row.matchedItemActive;
}

export class PricelistConfirmService {
  /** Every staged row of the batch, shaped for the confirm screen. */
  async listConfirmable(batchId: string): Promise<ConfirmSurfaceRow[]> {
    const batch = await db.pricelistImportBatch.findUnique({ where: { id: batchId } });
    if (!batch) throw new PricelistRuleError("That import batch does not exist.", "batchId");
    // The read surface follows the act door (confirmMatches below):
    // a batch that cannot be confirmed — a retired one above all
    // (slice P2-R) — is not served for confirmation either.
    if (batch.status !== "STAGED") {
      throw new PricelistRuleError("This list is not waiting for review — only a staged list can be confirmed.", "batchId");
    }
    const rows = await db.pricelistImportRow.findMany({
      where: { batchId },
      orderBy: [{ rowNumber: "asc" }, { createdAt: "asc" }],
    });
    const out: ConfirmSurfaceRow[] = [];
    for (const row of rows) {
      const suggestion = ((row.suggestions as { itemId: string }[] | null) ?? [])[0] ?? null;
      out.push({
        rowId: row.id,
        rowNumber: row.rowNumber,
        distributorPartCode: row.distributorPartCode,
        name: row.name,
        dp: row.dp?.toFixed(2) ?? null,
        classification: row.classification,
        exactMpn: EXACT_MPN_CLASSES.has(row.classification),
        optionAttach: row.optionAttach,
        matchedItem: await itemSummary(row.matchedItemId),
        matchedItemActive: await liveMatchedItemActive(row),
        suggestedItem: await itemSummary(suggestion?.itemId ?? null),
      });
    }
    return out;
  }

  /** Confirm the selected exact-MPN matches of a STAGED batch: the
   * batch's review, with an audit row per confirmed match. */
  async confirmMatches(
    batchId: string,
    rowIds: string[],
    actor: PricelistActor,
  ): Promise<{ batchId: string; confirmedRowIds: string[] }> {
    if (!can(actor, "manage_settings")) {
      throw new PricelistRuleError("Only an admin can confirm pricelist matches.");
    }
    const batch = await db.pricelistImportBatch.findUnique({ where: { id: batchId } });
    if (!batch) throw new PricelistRuleError("That import batch does not exist.", "batchId");
    if (batch.status !== "STAGED") {
      throw new PricelistRuleError("This list is not waiting for review — only a staged list can be confirmed.", "batchId");
    }
    const rows: PricelistImportRow[] = await db.pricelistImportRow.findMany({ where: { batchId } });
    const rowById = new Map(rows.map((r) => [r.id, r]));
    const selected = new Set(rowIds);
    for (const rowId of selected) {
      const row = rowById.get(rowId);
      if (!row) throw new PricelistRuleError("A picked row is not in this batch — reload the list.", "rowIds");
      if (row.optionAttach) {
        throw new PricelistRuleError(
          `Row ${row.rowNumber ?? "?"} (${row.name ?? row.distributorPartCode ?? "unnamed"}) is an option row — options are decided in this list's Phase B (options) decision set, not by bulk-confirm.`,
          "rowIds",
        );
      }
      if (!EXACT_MPN_CLASSES.has(row.classification)) {
        throw new PricelistRuleError(
          `Row ${row.rowNumber ?? "?"} (${row.name ?? row.distributorPartCode ?? "unnamed"}) is not an exact part-number match — bulk-confirm covers exact matches only; decide that row in the full review.`,
          "rowIds",
        );
      }
    }
    const confirmedRowIds = rows
      .filter((r) => selected.has(r.id) && r.classification !== "MATCHED_UNCHANGED")
      .map((r) => r.id);
    if (confirmedRowIds.length === 0) {
      throw new PricelistRuleError("Pick at least one exact part-number match to confirm.", "rowIds");
    }
    // The decision set built here is the batch's Phase A set:
    // option rows are excluded (slice P2-O) — they are decided in
    // the Phase B set, and the Phase A validation refuses them.
    const decisions: ApplyDecisions = {
      rows: rows
        .filter((r) => r.classification !== "MATCHED_UNCHANGED" && !r.optionAttach)
        .map((r): RowDecision => ({
          rowId: r.id,
          action: confirmedRowIds.includes(r.id) ? "apply" : "skip",
        })),
    };
    // An audit row each — the confirmation of every single match is
    // on record, not just the review as a whole — written inside the
    // review transaction itself (Minor (c)).
    await pricelistApply.reviewBatch(batchId, decisions, actor, {
      withinReviewTx: async (tx) => {
        for (const rowId of confirmedRowIds) {
          const row = rowById.get(rowId)!;
          await writeAudit(tx, {
            userId: actor.id,
            entityType: "PricelistImportRow",
            entityId: rowId,
            action: "update",
            before: null,
            after: { confirmed: true, via: "bulk-confirm", batchId, classification: row.classification },
          });
        }
      },
    });
    return { batchId, confirmedRowIds };
  }
}

export const pricelistConfirm = new PricelistConfirmService();
