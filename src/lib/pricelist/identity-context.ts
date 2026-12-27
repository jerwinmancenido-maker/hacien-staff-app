// Pricelist — the shared apply-identity context (§4, slice P2).
//
// ONE implementation of identity composition, called by every
// side that must resolve a staged row to the Item apply would
// resolve it to: Phase A apply, Phase B apply, and the limb-(iii)
// verification mirror in ./lineage. Extracted so those sides can
// never drift apart — limb (iii) once resolved CONFLICT winners by
// a brand-scoped normalised-MPN match on SKU and CANDIDATE/create
// targets by the raw row name, while apply resolves by composed
// final identity and the composed Item name; for variant products
// the mirror then checked the wrong Item (or none) and passed when
// it should have refused.

import type { Item, PricelistImportBatch, PricelistImportRow } from "@prisma/client";
import type { Tx } from "../db";
import { normalizeCatalogText } from "../quotes/catalog-resolution";
import { normalizeMpn } from "./import/match";
import {
  composeItemName,
  computeFoldedCodes,
  finalKeyOf,
  identityComponentsFor,
  identityComponentsForRecord,
  identityComponentsForStoredItem,
  modelKeyScopedIn,
  normalizeIdentityText,
  type IdentityComponents,
} from "./import/identity";

export { composeItemName, finalKeyOf, modelKeyScopedIn, type IdentityComponents };

/** match.ts's brand scope: an Item with no brand is in scope for
 * every list; otherwise the normalised brands must agree. */
export function brandInScope(itemBrand: string | null, batchBrand: string): boolean {
  if (!itemBrand || !batchBrand) return true;
  return normalizeCatalogText(itemBrand) === normalizeCatalogText(batchBrand);
}

export interface ApplyIdentityContext {
  identityOfRow: (row: PricelistImportRow) => IdentityComponents;
  foldedCodes: Set<string>;
  itemIdentityById: Map<string, IdentityComponents>;
  brandSkuKeys: Set<string>;
  effectiveConfigurationOf: (row: PricelistImportRow) => string | null;
}

/** The identity context an apply phase composes from (§4, slice
 * P2): each row's FINAL identity — the folded-code set derived from
 * the brand's whole staged universe plus its ACTIVE cost records,
 * recomputed here from the same stored components — and each
 * existing Item's identity, from its latest ACTIVE record (or its
 * SKU for a record-less Item). Extracted by slice P2-O so Phase A
 * and Phase B compose identities through ONE implementation and
 * can never drift apart. */
export async function composeApplyIdentities(
  tx: Tx,
  batch: PricelistImportBatch,
  allItems: Item[],
): Promise<ApplyIdentityContext> {
  // Identity composition (full-scope plan §4, slice P2): apply
  // composes each row's FINAL identity — the folded-code set is
  // derived from the brand's whole staged universe plus its
  // ACTIVE cost records (the classification pass's set, recomputed
  // here from the same stored components), and each existing
  // Item's identity is its latest ACTIVE record's. The staged
  // row's STORED configKey is authoritative (staging derived it
  // with the sheet's profile; apply does not re-derive it).
  const identityOfRow = (row: PricelistImportRow): IdentityComponents => {
    const c = identityComponentsFor(
      {
        distributorPartCode: row.distributorPartCode,
        normalizedMpn: row.normalizedMpn,
        model: row.model,
        configuration: row.configuration,
        name: row.name,
        section: row.section,
        rowClass: (row.rowClass as IdentityComponents["rowClass"] | null) ?? null,
      },
      { supplierCode: batch.supplierCode, brand: batch.vendorBrand, profile: null },
    );
    return row.configKey !== null ? { ...c, configKey: row.configKey } : c;
  };
  const stagedUniverse = await tx.pricelistImportRow.findMany({
    where: { batch: { vendorBrand: batch.vendorBrand, status: { notIn: ["REJECTED", "ROLLED_BACK", "RETIRED"] } } },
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
  const activeRecords = await tx.itemCostRecord.findMany({
    where: { status: "ACTIVE" },
    include: { item: { select: { brand: true, name: true } } },
  });
  const foldedCodes: Set<string> = Array.isArray(batch.foldedCodeKeys)
    ? new Set(batch.foldedCodeKeys as string[])
    : computeFoldedCodes([
    ...stagedUniverse.map((r) =>
      identityComponentsFor(
        {
          distributorPartCode: r.distributorPartCode,
          normalizedMpn: r.normalizedMpn,
          model: r.model,
          configuration: r.configuration,
          name: r.name,
          section: r.section,
          rowClass: (r.rowClass as IdentityComponents["rowClass"] | null) ?? null,
          configKey: r.configKey,
        },
        { supplierCode: r.batch.supplierCode, brand: batch.vendorBrand, profile: null },
      ),
    ),
    ...activeRecords
      .filter((r) => brandInScope(r.item.brand, batch.vendorBrand))
      .map((r) => identityComponentsForRecord(r, batch.vendorBrand)),
    ]);
  const itemIdentityById = new Map<string, IdentityComponents>();
  {
    const latestByItem = new Map<string, (typeof activeRecords)[number]>();
    for (const rec of activeRecords) {
      const cur = latestByItem.get(rec.itemId);
      if (!cur || rec.createdAt.getTime() > cur.createdAt.getTime() || (rec.createdAt.getTime() === cur.createdAt.getTime() && rec.id > cur.id)) {
        latestByItem.set(rec.itemId, rec);
      }
    }
    for (const [itemId, rec] of latestByItem) {
      itemIdentityById.set(
        itemId,
        identityComponentsForRecord({ ...rec, itemName: rec.item.name }, batch.vendorBrand),
      );
    }
  }
  // A record-less Item's identity is its SKU, exactly as in
  // classification — the CONFLICT winner resolution (and the
  // G-2 guard) must reach Items a person created by hand, not
  // only Items carrying cost records.
  for (const item of allItems) {
    if (itemIdentityById.has(item.id)) continue;
    // A record-less Item that carries its creation identity
    // (panel M3): the snapshot is exact, where the SKU is not.
    const stored = identityComponentsForStoredItem(item.pricelistIdentity, {
      supplierCode: batch.supplierCode,
      brand: batch.vendorBrand,
    });
    if (stored) {
      itemIdentityById.set(item.id, stored);
      continue;
    }
    if (!item.sku) continue;
    itemIdentityById.set(
      item.id,
      identityComponentsFor(
        { distributorPartCode: item.sku, model: null, configuration: null, name: item.name, section: null },
        { supplierCode: batch.supplierCode, brand: batch.vendorBrand, profile: null },
      ),
    );
  }
  const brandSkuKeys = new Set<string>();
  for (const item of allItems) {
    if (item.sku && brandInScope(item.brand, batch.vendorBrand)) brandSkuKeys.add(normalizeMpn(item.sku));
  }
  /** The configuration text a cost record carries (§4.2: the full
   * identity stays on the record): the captured field, or the
   * section that supplied the row's stored configuration key. */
  const effectiveConfigurationOf = (row: PricelistImportRow): string | null => {
    if (row.configuration) return row.configuration;
    if (row.configKey && row.section && normalizeIdentityText(row.section) === row.configKey) return row.section;
    return null;
  };
  return { identityOfRow, foldedCodes, itemIdentityById, brandSkuKeys, effectiveConfigurationOf };
}

