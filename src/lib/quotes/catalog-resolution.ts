/**
 * Auto-Item plan (SETTLED 2026-12-12, rev 5) §1 + §11 G-1: the ONE
 * normalisation definition shared by every Item-creating system — the
 * quote resolver today, the pricelist ingestion when it lands. Trim,
 * collapse internal whitespace to a single space, case-insensitive
 * compare, applied to the name and the unit alike. This definition is
 * owned by the plan (§1); any change to it is a consensus amendment
 * recorded in the plan's §0, never a local edit — the two systems must
 * never silently drift onto different rules.
 */

/** `Item.name` is VarChar(191); a longer typed description never resolves (§1). */
export const CATALOG_NAME_LIMIT = 191;

export function normalizeCatalogText(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

/** The §1 exact-match key for a quote line: normalised name + kind + normalised unit. */
export function catalogMatchKey(name: string, kind: string, unit: string): string {
  return `${normalizeCatalogText(name)}|${kind}|${normalizeCatalogText(unit)}`;
}

/** Components carry no kind anywhere (§4, verified fact); their key is name + GOODS + unit. */
export function componentMatchKey(name: string, unit: string): string {
  return catalogMatchKey(name, "GOODS", unit);
}

export type ResolutionNoticeKind = "possible-duplicate" | "multi-match" | "over-191" | "link-dropped";

/**
 * One post-save notice (§2): non-blocking, shown with the saved quote,
 * never persisted on it. The save result carries these; the actions
 * layer renders them.
 */
export interface ResolutionNotice {
  kind: ResolutionNoticeKind;
  message: string;
}
