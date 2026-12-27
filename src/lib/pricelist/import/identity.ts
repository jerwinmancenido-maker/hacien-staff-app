/**
 * Identity composition — full-scope staging plan §4.1 / §4.1.1 /
 * §4.2, slice P2.
 *
 * A staged row's product identity is composed, never the raw part
 * code alone:
 *
 *   identity = (supplierCode, vendorBrand, codeKey, configKey)
 *              + modelKey where §4.1.1 scopes it in
 *   codeKey  = normalised part code, or "name:" + normalised
 *              (model + name) when the row has no code
 *   configKey = normalised configuration text, or "" when the sheet
 *              carries none
 *   modelKey = normalised model text — a component ONLY for
 *              folded-series unit rows (see below); for code-less
 *              rows the model already rides inside codeKey and is
 *              never counted twice
 *
 * ORDER OF OPERATIONS (§4.1, rev 5): staging stores the identity's
 * COMPONENTS (supplier, brand, codeKey, configKey, model, section,
 * row class) and composes the PROVISIONAL key —
 * (supplier, brand, codeKey, configKey) — on which staging-time
 * in-batch conflict detection and Item matching run (the folded
 * set computed over the staging call's own universe gates the
 * model-sensitive rules there: on a folded code, model separates
 * products even at staging; the stored key stays provisional).
 * The FINAL
 * identity is computed at the start of the classification pass,
 * once every run has landed: the folded-code set is derived from
 * the staged model fields programme-wide, modelKey scoping is
 * applied, and identities are recomputed. The divergence is
 * one-directional by construction: the final key only ever SPLITS
 * provisional identities (a provisional conflict between two folded
 * siblings dissolves at classification; nothing merges).
 *
 * THE §4.1.1 SCOPING: a row's model means two different things —
 * the PRODUCT model (the row's own product is that model) and the
 * COMPATIBILITY model (the row's product fits that model). Only
 * the first is identity. Row class comes from the section the row
 * sits in under its sheet's layout profile (profiles.ts — profile
 * data, pinned in fixtures): a row is unit-class iff its section
 * is a unit section under the profile; on dedicated sheets the
 * profile declares the whole sheet's class. modelKey is scoped
 * into the final identity in exactly one case: unit-class rows
 * whose code belongs to the folded-code set (codes whose staged
 * rows carry more than one distinct model value — speed models
 * folded into one series code, separable only on model).
 *
 * CONFIGURATION SOURCE: the captured configuration field where the
 * sheet carries one (configurator Configuration columns, WSI's
 * Config Name, WAP's "For Item Model"). On configurator sheets the
 * configuration lives in the SECTION label instead ("Single Tray
 * Configuration", "Standard Configuration", "4 Cassette
 * Configuration" — §4.1.1's own example is a section label), so for
 * unit-class rows of the configurator profile the section supplies
 * the configuration when the field itself is empty. Compatibility
 * rows never take configuration from a section: their sections are
 * category titles ("Hardware Accessories", "Print Option"), not
 * configurations.
 *
 * COVERAGE DURATION (P4 fix): a warranty/coverage duration stated
 * in a row's own name text ("Standard Warranty + one (1) year
 * Additional Warranty" vs the same text with "two (2) years") is
 * a product discriminator of the same kind as configuration: the
 * Canon WAP sheet lists one part code per model family per
 * duration at different prices, so the two durations are two
 * products. The duration composes into the identity as
 * coverageKey and rides inside the provisional key, so in-batch
 * conflict detection, matching and apply all separate the
 * durations — while a genuine same-identity price disagreement
 * still conflicts. Only a duration tied to warranty/coverage
 * words counts; a bare year in a name is not identity.
 *
 * Jerwin's make-sure (2026-12-15) rides on this module: identity is
 * derived only from fields verifiable against the source sheet
 * (model + configuration + part code, as captured by parser v2).
 * A row whose captured fields cannot separate it from a sibling
 * keeps its sibling's identity and surfaces as a conflict — it is
 * reported, never guessed apart.
 */
import { createHash } from "node:crypto";
import { normalizeCatalogText } from "../../quotes/catalog-resolution";
import {
  getLayoutProfile,
  sectionMatchesLabels,
  type LayoutProfile,
  type LayoutProfileId,
  type RowClass,
} from "./profiles";

export type { RowClass };

/** The fields of a parsed or staged row the identity derivation reads. */
export interface IdentityRowInput {
  distributorPartCode: string | null;
  normalizedMpn?: string | null;
  model: string | null;
  configuration: string | null;
  name: string | null;
  section: string | null;
  /** A class already derived for this row (stored on the staged row
   * at staging time; the lineage re-classification passes it back so
   * a stored row keeps the class its own staging derived). */
  rowClass?: RowClass | null;
  /** A configuration key already derived for this row (same
   * carry-through as rowClass: the re-classification has no profile
   * to re-derive a section-carried configuration from, so the stored
   * key is authoritative). */
  configKey?: string | null;
}

export interface IdentityComponents {
  supplierCode: string;
  brand: string;
  /** Normalised part code, or the "name:" key for code-less rows. */
  codeKey: string;
  /** The part code exactly as captured (null for code-less rows) —
   * a bare identity's SKU is the code itself, verbatim, as apply
   * has always written it. */
  partCode: string | null;
  /** Normalised configuration text; "" when the sheet carries none. */
  configKey: string;
  /** Coverage-duration key (P4): the warranty/coverage duration
   * stated in the row's name text, as "<n>y" ("1y", "2y"); "" when
   * the name states none. Part of the composed identity — it rides
   * inside the provisional key (see the module header). */
  coverageKey: string;
  /** The row's model text as captured (null when none). */
  model: string | null;
  /** Normalised model text (null when none). */
  modelKey: string | null;
  rowClass: RowClass;
  /** True when the row carries no part code (codeKey is a name key). */
  codeLess: boolean;
  /** Record-side only: the record never captured a configuration
   * (a pre-P2 record — configuration AND row class both NULL).
   * Its empty configKey means "unknown", not "none": matching
   * treats it the way it treats a missing model — it proves
   * nothing, so a configured successor still finds its product
   * (H-M3). Always false for row-side components. */
  configUnknown: boolean;
}

/** Text normalisation for identity components: the G-1 family
 * (trim, collapse whitespace, case-insensitive). */
export function normalizeIdentityText(value: string): string {
  return normalizeCatalogText(value);
}

/** §3.1.1(a)(1): trim, upper-case, remove spaces/hyphens/dots.
 * Defined here (and re-exported by match.ts, its historical home)
 * so identity.ts — the lower-level module — imports nothing from
 * match.ts. */
export function normalizeMpn(value: string): string {
  return value.trim().toUpperCase().replace(/[\s\-.]+/g, "");
}

/** The identity form of a model string: normalised text with
 * spaces/hyphens/dots removed — the same punctuation-insensitivity
 * as the part-code normalisation, so one product's model captured
 * with different punctuation across list generations keys
 * identically (and never phantom-folds its code). */
export function normalizeModelKey(value: string): string {
  return normalizeIdentityText(value).replace(/[\s\-.]+/g, "");
}

export function codeKeyFor(input: {
  distributorPartCode: string | null;
  normalizedMpn?: string | null;
  model: string | null;
  name: string | null;
}): string {
  const mpn = input.normalizedMpn ?? (input.distributorPartCode ? normalizeMpn(input.distributorPartCode) : null);
  if (mpn) return mpn;
  // Code-less basis: the model when the row carries one (the
  // server-block family embeds it as the description's first line,
  // so it IS the product's name-line), else the name itself (the
  // WAP continuation shape). The cost record stores the model, so
  // the record side reproduces this key exactly; the name alone
  // could not be reproduced (a created Item's name is composed).
  const basis = input.model && input.model.trim().length > 0 ? input.model : input.name;
  return `name:${basis ? normalizeIdentityText(basis) : ""}`;
}

/** The row's class under its sheet's profile (§4.1.1): the section
 * label decides on mixed sheets; the profile declares the class of
 * a dedicated sheet outright. A mixed-sheet section matching
 * neither list defaults to "unit" — product-model semantics, the
 * direction that can only split identities, never merge distinct
 * products. No profile (a sheet staged outside the programme's
 * manifest) likewise reads as unit: without a profile the parser
 * captures model only from a MODEL column, which is product-model
 * data by construction. */
export function rowClassFor(profile: LayoutProfile | null, section: string | null): RowClass {
  if (!profile) return "unit";
  if (profile.sheetClass === "unit") return "unit";
  if (profile.sheetClass === "compatibility") return "compatibility";
  if (section) {
    if (sectionMatchesLabels(section, profile.compatibilitySectionLabels)) return "compatibility";
    if (sectionMatchesLabels(section, profile.unitSectionLabels)) return "unit";
  }
  return "unit";
}

/** The configuration key: the captured configuration field; for
 * unit-class configurator rows, the section label that carries the
 * configuration when the field is empty. */
export function configKeyFor(input: {
  configuration: string | null;
  section: string | null;
  rowClass: RowClass;
  profile: LayoutProfile | null;
}): string {
  if (input.configuration && input.configuration.trim().length > 0) {
    return normalizeIdentityText(input.configuration);
  }
  if (input.rowClass === "unit" && input.profile?.id === "configurator" && input.section) {
    return normalizeIdentityText(input.section);
  }
  return "";
}

/** The coverage-duration key (P4): the warranty/coverage duration
 * a row's name (or, failing that, its configuration text) states —
 * a number word or digit, an optional "(n)" twin, "year(s)", then
 * warranty/coverage words ("one (1) year additional warranty",
 * "2 years coverage"). Returns "<n>y", or "" when the text states
 * no such duration. Deliberately narrow: a duration NOT tied to
 * warranty/coverage words is not a product discriminator. */
const COVERAGE_YEARS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};
export function coverageKeyFor(input: { name: string | null; configuration?: string | null }): string {
  const text = [input.name, input.configuration].filter(Boolean).join(" ");
  if (!text) return "";
  const m =
    /(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s*(?:\(\s*\d+\s*\))?\s*years?\s+(?:additional\s+)?(?:warranty|coverage)/.exec(
      normalizeIdentityText(text),
    );
  if (!m) return "";
  const years = /^\d+$/.test(m[1]!) ? Number(m[1]) : COVERAGE_YEARS[m[1]!];
  return years ? `${years}y` : "";
}

export function identityComponentsFor(
  row: IdentityRowInput,
  scope: { supplierCode: string; brand: string; profile?: LayoutProfileId | LayoutProfile | null },
): IdentityComponents {
  const profile =
    scope.profile == null || typeof scope.profile !== "string"
      ? ((scope.profile as LayoutProfile | null) ?? null)
      : getLayoutProfile(scope.profile);
  const rowClass = row.rowClass ?? rowClassFor(profile, row.section);
  const codeKey = codeKeyFor(row);
  return {
    supplierCode: scope.supplierCode,
    brand: scope.brand,
    codeKey,
    partCode: row.distributorPartCode,
    configKey: row.configKey ?? configKeyFor({ configuration: row.configuration, section: row.section, rowClass, profile }),
    coverageKey: coverageKeyFor(row),
    model: row.model,
    modelKey: row.model ? normalizeModelKey(row.model) || null : null,
    rowClass,
    codeLess: codeKey.startsWith("name:"),
    configUnknown: false,
  };
}

/** The identity components of an existing cost record (the Item
 * side of a match): the record stores the creating row's model and
 * EFFECTIVE configuration text, so the components rebuild exactly —
 * the configuration key is the normalised stored text, never a
 * section re-derivation. Records written before P2 carry nulls and
 * derive as a bare code identity, exactly as their Items matched
 * before this slice. */
export function identityComponentsForRecord(
  rec: {
    normalizedMpn: string;
    distributorPartCode?: string | null;
    model: string | null;
    configuration: string | null;
    rowClass: string | null;
    supplierCode: string;
    /** The Item's name — the code-less fallback basis (see below). */
    itemName?: string | null;
  },
  brand: string,
): IdentityComponents {
  let codeKey = rec.normalizedMpn;
  if (!codeKey) {
    // A code-less product's record: rebuild the row's name key.
    // The model is stored, so it reproduces the basis exactly;
    // without a model, the Item's name is the basis with the
    // composed configuration suffix stripped (a code-less row's
    // composed name can carry only that one suffix part).
    let basis: string | null = rec.model && rec.model.trim().length > 0 ? rec.model : null;
    if (!basis && rec.itemName) {
      basis = rec.itemName;
      if (rec.configuration) {
        const suffix = ` — ${rec.configuration}`;
        if (basis.endsWith(suffix)) basis = basis.slice(0, basis.length - suffix.length);
      }
    }
    codeKey = basis ? `name:${normalizeIdentityText(basis)}` : "";
  }
  return {
    supplierCode: rec.supplierCode,
    brand,
    codeKey,
    partCode: rec.distributorPartCode ?? null,
    configKey: rec.configuration ? normalizeIdentityText(rec.configuration) || "" : "",
    coverageKey: coverageKeyFor({ name: rec.itemName ?? null, configuration: rec.configuration }),
    model: rec.model,
    modelKey: rec.model ? normalizeModelKey(rec.model) || null : null,
    rowClass: rec.rowClass === "compatibility" ? "compatibility" : "unit",
    codeLess: !rec.normalizedMpn,
    configUnknown: rec.configuration == null && rec.rowClass == null,
  };
}

/** The composed identity an Item carries on itself (slice P2-O,
 * panel M3): written at creation from the creating row's composed
 * components, so a RECORD-LESS Item — a check-price creation, or an
 * Item whose records were all retired by a rollback — keeps its
 * exact composed identity. Without it, a record-less Item's identity
 * could only be re-derived from its SKU, and composeItemSku's
 * suffixed forms (code + configuration slug, the name slug, the
 * collision hash tail) do not reverse: a configured check-price
 * product's successor row would never match it and would duplicate
 * the product. The SKU derivation remains the fallback for Items
 * that carry no snapshot (hand-created Items, pre-P2-O creations). */
export interface StoredItemIdentity {
  codeKey: string;
  configKey: string;
  /** Coverage-duration key (P4); absent on snapshots written before it. */
  coverageKey?: string;
  partCode: string | null;
  model: string | null;
  rowClass: RowClass;
}

/** The snapshot to store for a row's composed components. */
export function storedItemIdentityOf(c: IdentityComponents): StoredItemIdentity {
  return { codeKey: c.codeKey, configKey: c.configKey, coverageKey: c.coverageKey, partCode: c.partCode, model: c.model, rowClass: c.rowClass };
}

/** Rebuild an Item's composed identity from its stored snapshot.
 * Returns null for anything that is not a well-formed snapshot —
 * the caller falls back to the SKU derivation. */
export function identityComponentsForStoredItem(
  stored: unknown,
  scope: { supplierCode: string; brand: string },
): IdentityComponents | null {
  if (!stored || typeof stored !== "object") return null;
  const v = stored as Record<string, unknown>;
  if (typeof v.codeKey !== "string" || !v.codeKey) return null;
  if (typeof v.configKey !== "string") return null;
  const rowClass = v.rowClass === "compatibility" ? "compatibility" : "unit";
  const model = typeof v.model === "string" && v.model ? v.model : null;
  return {
    supplierCode: scope.supplierCode,
    brand: scope.brand,
    codeKey: v.codeKey,
    partCode: typeof v.partCode === "string" && v.partCode ? v.partCode : null,
    configKey: v.configKey,
    coverageKey: typeof v.coverageKey === "string" ? v.coverageKey : "",
    model,
    modelKey: model ? normalizeModelKey(model) || null : null,
    rowClass,
    codeLess: v.codeKey.startsWith("name:"),
    configUnknown: false,
  };
}

/** The provisional key (§4.1): (supplier, brand, codeKey, configKey).
 * Supplier and brand are the scope every consumer already holds, so
 * the key string carries the row-varying components; two rows share
 * a provisional identity iff their key strings are equal under the
 * same supplier+brand. */
export function provisionalKeyOf(c: Pick<IdentityComponents, "codeKey" | "configKey" | "coverageKey">): string {
  const base = `${c.codeKey}|${c.configKey}`;
  return c.coverageKey ? `${base}|w:${c.coverageKey}` : base;
}

/** The scope a code folds in: identity is (supplier, brand,
 * codeKey, configKey) (§4.1), so the folded set is keyed by
 * supplier + brand + code — a code folded under one supplier or
 * brand never folds another scope's identities, whatever universe
 * the caller computed over. */
export function foldScopeKeyOf(c: Pick<IdentityComponents, "supplierCode" | "brand" | "codeKey">): string {
  return `${c.supplierCode}|${c.brand}|${c.codeKey}`;
}

/** The folded-code set (§4.1.1), computed — never consulted from an
 * external list: a code is folded iff its rows carry more than one
 * distinct model value. Computed over whatever row universe the
 * caller supplies (the classification pass: every staged row of
 * the programme; apply: the brand's staged rows + cost records). */
export function computeFoldedCodes(
  rows: readonly { supplierCode: string; brand: string; codeKey: string; modelKey: string | null; rowClass?: RowClass | null }[],
): Set<string> {
  const modelsByCode = new Map<string, Set<string>>();
  for (const row of rows) {
    if (row.rowClass != null && row.rowClass !== "unit") continue;
    if (!row.modelKey) continue;
    const scope = foldScopeKeyOf(row);
    const set = modelsByCode.get(scope) ?? new Set<string>();
    set.add(row.modelKey);
    modelsByCode.set(scope, set);
  }
  const folded = new Set<string>();
  for (const [code, models] of modelsByCode) {
    if (models.size > 1) folded.add(code);
  }
  return folded;
}

/** Whether modelKey is scoped into this row's FINAL identity:
 * exactly the §4.1.1 case — a unit-class row whose code is in the
 * folded set. Code-less rows never scope it in (the model already
 * rides inside their codeKey). */
export function modelKeyScopedIn(c: IdentityComponents, foldedCodes: ReadonlySet<string>): boolean {
  if (c.codeLess) return false;
  if (c.rowClass !== "unit") return false;
  if (!c.modelKey) return false;
  return foldedCodes.has(foldScopeKeyOf(c));
}

/** The final identity key (§4.1): the provisional key plus the
 * modelKey component where scoped in. */
export function finalKeyOf(c: IdentityComponents, foldedCodes: ReadonlySet<string>): string {
  const base = provisionalKeyOf(c);
  return modelKeyScopedIn(c, foldedCodes) ? `${base}|m:${c.modelKey}` : base;
}

/** The full composed identity string — the deterministic input to
 * §4.2's collision suffix hash: every component, scope included. */
export function fullIdentityString(c: IdentityComponents, foldedCodes: ReadonlySet<string>): string {
  return [c.supplierCode, c.brand, finalKeyOf(c, foldedCodes)].join("|");
}

/** The final identities of a whole row universe, computed in one
 * pass (the classification pass's first step, §4.1): the folded
 * set is derived from the universe itself, then every row's final
 * key is composed. Returns the folded set alongside so the caller
 * can print it (the classification report shows it, §4.1.1). */
export function computeFinalIdentities<T extends IdentityRowInput>(
  rows: readonly T[],
  scope: { supplierCode: string; brand: string; profile?: LayoutProfileId | LayoutProfile | null },
): { components: IdentityComponents[]; foldedCodes: Set<string>; finalKeys: string[] } {
  const components = rows.map((row) => identityComponentsFor(row, scope));
  const foldedCodes = computeFoldedCodes(components);
  return { components, foldedCodes, finalKeys: components.map((c) => finalKeyOf(c, foldedCodes)) };
}

/** §4.2 slug text: upper-case, non-alphanumerics collapsed to single
 * hyphens, trimmed. */
export function slugifyIdentityPart(value: string): string {
  return value
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export const ITEM_SKU_LIMIT = 60;

/**
 * §4.2 — a created Item's SKU, composed from its identity:
 * - a bare identity (code only: no configuration, no scoped model)
 *   keeps the part code itself, exactly as apply has always written
 *   it (and null when the code cannot fit the 60-char column);
 * - an identity carrying a model/configuration composes a slug of
 *   its distinguishing parts — code (or model for code-less
 *   products, §4.2's own wording) + scoped model + configuration —
 *   truncated to the 60-char `Item.sku` limit;
 * - when the truncated slug would collide within the brand, the
 *   deterministic suffix — the first 8 hex characters of the
 *   sha256 of the full composed identity string — replaces the
 *   tail.
 * `brandSkuKeys` is the brand's collision domain: the normalised
 * SKUs already carried by the brand's Items plus any composed
 * earlier in the same apply.
 */
export function composeItemSku(
  c: IdentityComponents,
  foldedCodes: ReadonlySet<string>,
  brandSkuKeys: ReadonlySet<string>,
): string | null {
  const scopedModel = modelKeyScopedIn(c, foldedCodes) ? c.model : null;
  if (!c.codeLess && !c.configKey && !c.coverageKey && !scopedModel) {
    // The bare identity's SKU is the part code itself, verbatim
    // (trimmed) — the value apply has always written — UNLESS the
    // brand already carries that SKU (a hand-made Item, or the
    // same code under another supplier): then the composed slug
    // below separates the two products deterministically.
    const code = (c.partCode ?? c.codeKey).trim();
    if (code.length > ITEM_SKU_LIMIT) return null;
    if (!brandSkuKeys.has(normalizeMpn(code))) return code;
  }
  const parts: string[] = [];
  if (c.codeLess) {
    // §4.2: the model + configuration slug for code-less products.
    // The codeKey's basis IS the normalised model + name text, so
    // the slug is built from it (the name stands in where the sheet
    // carried no model text of its own, e.g. WAP's continuations).
    parts.push(c.codeKey.replace(/^name:/, ""));
  } else {
    parts.push(c.codeKey);
  }
  if (scopedModel) parts.push(scopedModel);
  if (c.coverageKey) parts.push(`warranty ${c.coverageKey}`);
  if (c.configKey) parts.push(c.configKey);
  if (c.codeLess && parts.length === 0) return null;
  let slug = parts.map(slugifyIdentityPart).filter(Boolean).join("-");
  if (!slug) return null;
  if (slug.length > ITEM_SKU_LIMIT) slug = slug.slice(0, ITEM_SKU_LIMIT).replace(/-+$/, "");
  if (!brandSkuKeys.has(normalizeMpn(slug))) return slug;
  const hash = createHash("sha256").update(fullIdentityString(c, foldedCodes)).digest("hex");
  // Every tailed candidate is checked against the domain, the
  // tail extending until one is free; null (no SKU) is the loud
  // last resort rather than a silently duplicated SKU.
  for (const tailLength of [8, 16, 24, 32, 40, 48, 56]) {
    const tailed = `${slug.slice(0, ITEM_SKU_LIMIT - tailLength - 1).replace(/-+$/, "")}-${hash.slice(0, tailLength)}`;
    if (!brandSkuKeys.has(normalizeMpn(tailed))) return tailed;
  }
  return null;
}

/**
 * The Item name a defaulted create decision carries (§4.1.1 +
 * the typed-product plan's identity convention): the row's name
 * with the identity's distinguishing discriminator appended — the
 * model where it is scoped into the identity, and the
 * configuration where the identity carries one — so two variants
 * of one code are distinct products with distinct names, and the
 * G-1/G-2 name keys can never attach one variant to its sibling.
 * A part already present in the name is not repeated. The result
 * is capped at the Item name column's 191 characters, the
 * discriminator preserved over the name's tail.
 */
export function composeItemName(
  c: IdentityComponents,
  foldedCodes: ReadonlySet<string>,
  rowName: string | null,
  configDisplay?: string | null,
): string {
  const base = (rowName ?? "").trim();
  const parts: string[] = [];
  const scopedModel = modelKeyScopedIn(c, foldedCodes) ? c.model : null;
  if (scopedModel && !normalizeIdentityText(base).includes(normalizeIdentityText(scopedModel))) {
    parts.push(scopedModel.trim());
  }
  if (c.configKey) {
    // The configuration's own text is the readable discriminator
    // (for section-derived configurations the caller passes the
    // section label); the normalised key is the fallback.
    const configText = (configDisplay ?? "").trim() || c.configKey;
    if (!normalizeIdentityText(base).includes(normalizeIdentityText(configText))) parts.push(configText);
  }
  if (!parts.length) return base.slice(0, 191);
  let suffix = ` — ${parts.join(" · ")}`;
  // The configuration field runs to 1000 chars; a suffix longer
  // than the name column is truncated itself (the identity lives
  // on the cost record and in the SKU — the name is display).
  if (suffix.length > 191) suffix = suffix.slice(0, 191);
  if ((base + suffix).length <= 191) return base + suffix;
  return base.slice(0, Math.max(0, 191 - suffix.length)).trimEnd() + suffix;
}
