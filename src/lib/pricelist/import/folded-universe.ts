/**
 * N-H2 — the folded-set universe's staged-row half.
 *
 * The folded-code set (identity.ts, §4.1.1) decides whether a
 * model-less row on a shared code may match the sole ACTIVE
 * sibling or must surface as a NEAR_MATCH: it may match only when
 * the code is NOT folded. A code folds when UNIT rows/records
 * carry more than one distinct model for it — and a second model
 * may exist ONLY as staged-but-unapplied rows in another batch
 * (same brand). Classification that looked only at this batch's
 * rows + ACTIVE records was blind to that sibling, so the
 * model-less row silently matched (and apply, composing from the
 * batch snapshot of the same blind set, overwrote / re-dated)
 * the sole ACTIVE sibling's record — Jerwin's make-sure
 * (identity is verified from the sheet, never guessed) broken by
 * an incomplete universe.
 *
 * This loader mirrors apply.ts's legacy folded-set fallback
 * query shape exactly: every staged row of the brand whose batch
 * status is not REJECTED, not ROLLED_BACK and not RETIRED
 * (slice P2-R: a retired batch is invisible to the machinery). The scope loaded
 * is brand-wide across suppliers — the same as apply's fallback —
 * which is harmless for classification because foldScopeKeyOf
 * namespaces every folded key by supplierCode, so another
 * supplier's rows can never fold this scope's codes.
 *
 * BOUNDARY: these components feed the FOLDED-SET computation
 * ONLY (foldedCodesForClassification). They are never added to
 * the candidate/match universes, the covers()/REMOVED presence
 * universes, or the in-batch conflict keys, and no cross-batch
 * row is ever classified, matched, or written by this change.
 */
import type { Tx } from "../../db";
import { identityComponentsFor, type IdentityComponents } from "./identity";
import type { RowClass } from "./profiles";

/** Identity components of staged rows from OTHER batches of the
 * brand (batches not REJECTED / not ROLLED_BACK / not RETIRED), for the
 * folded-set computation only. `excludeBatchId` drops the
 * caller's own batch (re-classification: its rows already enter
 * the folded set as the classification input rows). */
export async function loadFoldedExtraComponents(
  tx: Tx,
  brand: string,
  excludeBatchId?: string,
): Promise<IdentityComponents[]> {
  const stagedRows = await tx.pricelistImportRow.findMany({
    where: {
      batch: { vendorBrand: brand, status: { notIn: ["REJECTED", "ROLLED_BACK", "RETIRED"] } },
      ...(excludeBatchId ? { batchId: { not: excludeBatchId } } : {}),
    },
    select: {
      distributorPartCode: true,
      normalizedMpn: true,
      model: true,
      configuration: true,
      name: true,
      section: true,
      rowClass: true,
      configKey: true,
      batch: { select: { supplierCode: true } },
    },
  });
  return stagedRows.map((r) =>
    identityComponentsFor(
      {
        distributorPartCode: r.distributorPartCode,
        normalizedMpn: r.normalizedMpn,
        model: r.model,
        configuration: r.configuration,
        name: r.name,
        section: r.section,
        rowClass: (r.rowClass as RowClass | null) ?? null,
        configKey: r.configKey,
      },
      { supplierCode: r.batch.supplierCode, brand, profile: null },
    ),
  );
}
