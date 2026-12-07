// Auto-draft creation (detail plan §4): a GOODS Item created on any path
// except CSV import (the Item form, the quotes create path) also gets its
// unpublished catalogue draft in the same transaction, so the product lands
// on the catalogue worklist instead of being forgotten. SERVICES Items
// never auto-draft. The creation writes its AuditLog row under the named
// system action `catalogue_auto_draft` — provenance keys on that action,
// never on the actor (the row is a system creation even though a human's
// save triggered it).

import type { Item, StoreCatalogueItem } from "@prisma/client";
import { writeAudit } from "../audit";
import type { Tx } from "../db";
import { toAuditPlain } from "./record-plain";
import { stampCatalogueChange } from "./stamp";

export async function ensureAutoDraft(
  tx: Tx,
  item: Pick<Item, "id" | "kind">,
  actorId: string | null,
): Promise<StoreCatalogueItem | null> {
  if (item.kind !== "GOODS") return null;
  const existing = await tx.storeCatalogueItem.findUnique({ where: { itemId: item.id } });
  if (existing) return existing;
  const created = await tx.storeCatalogueItem.create({
    data: {
      itemId: item.id,
      shelf: "PRODUCTS",
      priceState: "ON_QUOTATION",
      availability: "QUOTE_ONLY",
      showOnWebsite: false,
      draftDisposition: "in_preparation",
    },
  });
  await writeAudit(tx, {
    userId: actorId,
    entityType: "StoreCatalogueItem",
    entityId: created.id,
    action: "catalogue_auto_draft",
    after: toAuditPlain({ ...created }),
  });
  // A draft is never served, but its creation stamps itself like every
  // catalogue creation (detail plan C5's replacement census for the
  // quotes leg).
  await stampCatalogueChange(tx, created.id);
  return tx.storeCatalogueItem.findUniqueOrThrow({ where: { id: created.id } });
}
