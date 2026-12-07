// SKU divergence detection for the quotes create path (catalogue plan §3.4,
// delta rounds 5–7). Pure: the quote save action runs it over the submitted
// lines BEFORE the service is called (the duplicate-name gate's pre-save
// position), and the service re-verifies it inside the transaction.
//
// Lines are grouped by SKU (case-insensitive); SKU-less lines never group.
// Item-defining fields are name / brand / model / category / unit / kind /
// details — the line price is NOT one of them (each line keeps its own
// quoted price; only the creating line's price seeds the Item default).

export const ITEM_DEFINING_FIELDS = ["name", "brand", "model", "category", "unit", "kind", "details"] as const;
export type ItemDefiningField = (typeof ITEM_DEFINING_FIELDS)[number];

export type SkuLineFields = Record<ItemDefiningField, string | null>;

export type SkuDivergence = {
  /** The SKU as written on the group's first line. */
  sku: string;
  /** Case-insensitive group key. */
  skuKey: string;
  fields: ItemDefiningField[];
};

const norm = (v: string | null | undefined): string | null => {
  const t = (v ?? "").trim();
  return t === "" ? null : t;
};

export function skuLineFields(input: {
  name: string;
  brand?: string | null;
  model?: string | null;
  category?: string | null;
  unit: string;
  kind: string;
  details?: string | null;
}): SkuLineFields {
  return {
    name: norm(input.name),
    brand: norm(input.brand),
    model: norm(input.model),
    category: norm(input.category),
    unit: norm(input.unit),
    kind: norm(input.kind),
    details: norm(input.details),
  };
}

/**
 * Groups in submission order. A group diverges when a later line's
 * Item-defining fields differ from the first line's.
 */
export function computeSkuDivergences(
  lines: readonly { sku: string | null | undefined; fields: SkuLineFields }[],
): SkuDivergence[] {
  const groups = new Map<string, { sku: string; first: SkuLineFields; fields: Set<ItemDefiningField> }>();
  for (const line of lines) {
    const sku = norm(line.sku);
    if (!sku) continue;
    const key = sku.toLowerCase();
    const group = groups.get(key);
    if (!group) {
      groups.set(key, { sku, first: line.fields, fields: new Set() });
      continue;
    }
    for (const field of ITEM_DEFINING_FIELDS) {
      if (norm(group.first[field]) !== norm(line.fields[field])) group.fields.add(field);
    }
  }
  return [...groups.values()]
    .filter((g) => g.fields.size > 0)
    .map((g) => ({ sku: g.sku, skuKey: g.sku.toLowerCase(), fields: [...g.fields] }));
}

export function divergenceWarningLine(d: SkuDivergence): string {
  return `SKU ${d.sku}: the new-product lines with this SKU differ on ${d.fields.join(", ")}. The first line's details will be used for the new Item, and every line keeps its own quoted price.`;
}

/** One echoed confirmation: the SKU whose warning was displayed, plus the
 * differing-field set that was displayed for it (review round 1, fix 7 —
 * the settled delta-7 rule: a newly-appearing divergence is withheld and
 * displayed again, so a confirmation covers exactly the field set that was
 * shown, never a later, larger one). */
export type DivergenceConfirmation = { sku: string; fields: readonly string[] };

/** Order-insensitive field-set equality. */
export function sameFieldSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((f) => set.has(f));
}

/**
 * A group is confirmed only when the echo carries its SKU (case-insensitive
 * matching, noted Minor m2's pinned rule) AND the echoed field set equals
 * the group's recomputed differing-field set. If the same SKU now diverges
 * on a NEW field since display, the old confirmation does not cover it.
 */
export function isDivergenceConfirmed(d: SkuDivergence, echoed: readonly DivergenceConfirmation[]): boolean {
  return echoed.some(
    (e) => e.sku.trim().toLowerCase() === d.skuKey && sameFieldSet(e.fields, d.fields),
  );
}
