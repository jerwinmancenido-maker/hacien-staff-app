// Guarded-name value scrub (detail plan §5.3): every public-copy field is
// checked against the supplier names held in the ERP's Supplier table. A hit
// is a blocking publish issue; on a PUBLISHED record a save whose post-save
// public copy contains a hit is refused outright (no write, no stamp), with
// the refusal naming the field and the matched term (staff-facing only —
// the term is never served).

import type { StoreCatalogueFaq, StoreCataloguePhoto, StoreCatalogueSpec } from "@prisma/client";
import type { Tx } from "../db";

export type ScrubHit = { field: string; term: string };

export async function loadSupplierNames(tx: Tx): Promise<string[]> {
  const rows = await tx.supplier.findMany({ select: { name: true } });
  return rows.map((r) => r.name.trim()).filter((n) => n.length > 0);
}

export function scrubFields(fields: ReadonlyMap<string, string | null | undefined>, supplierNames: readonly string[]): ScrubHit[] {
  const hits: ScrubHit[] = [];
  for (const [field, value] of fields) {
    if (!value) continue;
    const lower = value.toLowerCase();
    for (const name of supplierNames) {
      if (lower.includes(name.toLowerCase())) {
        hits.push({ field, term: name });
        break;
      }
    }
  }
  return hits;
}

/** The full public-copy field set of a record, keyed by staff-readable field name. */
export function publicCopyFields(input: {
  publicShortDescription?: string | null;
  publicLongDescription?: string | null;
  seoTitle?: string | null;
  seoDescription?: string | null;
  searchTerms?: string | null;
  specs?: readonly Pick<StoreCatalogueSpec, "label" | "value">[];
  photos?: readonly Pick<StoreCataloguePhoto, "altText" | "caption">[];
  faqs?: readonly Pick<StoreCatalogueFaq, "question" | "answer">[];
}): Map<string, string | null | undefined> {
  const fields = new Map<string, string | null | undefined>();
  fields.set("publicShortDescription", input.publicShortDescription);
  fields.set("publicLongDescription", input.publicLongDescription);
  fields.set("seoTitle", input.seoTitle);
  fields.set("seoDescription", input.seoDescription);
  fields.set("searchTerms", input.searchTerms);
  for (const spec of input.specs ?? []) {
    fields.set(`spec label "${spec.label}"`, spec.label);
    fields.set(`spec value for "${spec.label}"`, spec.value);
  }
  for (const photo of input.photos ?? []) {
    fields.set("photo alt text", photo.altText);
    fields.set("photo caption", photo.caption);
  }
  for (const faq of input.faqs ?? []) {
    fields.set(`FAQ question "${faq.question}"`, faq.question);
    fields.set(`FAQ answer for "${faq.question}"`, faq.answer);
  }
  return fields;
}
