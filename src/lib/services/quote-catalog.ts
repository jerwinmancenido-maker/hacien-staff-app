/**
 * The quotes-only catalogue resolver (auto-Item plan, SETTLED 2026-12-12
 * rev 5, §§1–4 + §6–§7). Every line and lot component a quote save stores
 * is resolved here, inside the save's transaction: link on an exact match
 * (normalised name + kind + normalised unit, active Items only, earliest
 * created wins), create otherwise, near-match → create + flag (§2: never
 * blocks, never silently links). Lot lines themselves never resolve (§4).
 *
 * This module is the §6 fence: only the quote service calls it. Sales
 * orders share the validation schema and the line planner but never this
 * resolver, so SO lines keep behaving exactly as they always have (§8).
 */
import type { Item } from "@prisma/client";
import { writeAudit } from "../audit";
import type { Tx } from "../db";
import { DocRuleError } from "../documents/common";
import { findDuplicateNames } from "../duplicates";
import {
  CATALOG_NAME_LIMIT,
  catalogMatchKey,
  componentMatchKey,
  type ResolutionNotice,
} from "../quotes/catalog-resolution";
import { ensureAutoDraft } from "../store-catalogue/auto-draft";
import { duplicatePairKey, loadReviewedDuplicatePairs } from "./item-duplicates";

export interface NewCatalogFields {
  brand?: string | null;
  model?: string | null;
  category?: string | null;
  sku?: string | null;
  details?: string | null;
}

export interface ResolvableComponent {
  itemId?: string | null;
  description: string;
  unit: string;
}

export interface ResolvableLine {
  itemId?: string | null;
  description: string;
  kind: "GOODS" | "SERVICES";
  unit: string;
  /** The line's selling price — a created Item's default. Components never carry one. */
  unitPrice?: string | null;
  /** Drawer enrichment (§3): fields for the Item this line CREATES, never an overwrite. */
  newCatalog?: NewCatalogFields | null;
  isLot?: boolean;
  components?: readonly ResolvableComponent[];
}

export interface ResolvedLine {
  itemId: string | null;
  components: (string | null)[];
}

interface ResolutionState {
  tx: Tx;
  actorId: string;
  quoteId: string;
  /** Active Items, earliest-created first; this save's creations append in order. */
  activeItems: Item[];
  itemById: Map<string, Item>;
  createdIds: Set<string>;
  /** Intra-save SKU grouping (§3): lowercase SKU → the Item the first line created. */
  skuGroup: Map<string, string>;
  reviewedPairs: Set<string>;
  notices: ResolutionNotice[];
}

const blankToNull = (v: string | null | undefined) => (v == null || v === "" ? null : v);

async function newState(tx: Tx, actorId: string, quoteId: string): Promise<ResolutionState> {
  const activeItems = await tx.item.findMany({
    where: { active: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return {
    tx,
    actorId,
    quoteId,
    activeItems,
    itemById: new Map(activeItems.map((i) => [i.id, i])),
    createdIds: new Set(),
    skuGroup: new Map(),
    reviewedPairs: await loadReviewedDuplicatePairs(tx),
    notices: [],
  };
}

async function loadItem(state: ResolutionState, id: string): Promise<Item | null> {
  const cached = state.itemById.get(id);
  if (cached) return cached;
  const item = await state.tx.item.findUnique({ where: { id } });
  if (item) state.itemById.set(id, item);
  return item;
}

function over191Notice(description: string): ResolutionNotice {
  const preview = description.length > 60 ? `${description.slice(0, 60)}…` : description;
  return {
    kind: "over-191",
    message: `"${preview}" is over the ${CATALOG_NAME_LIMIT}-character product-name limit — it stays as text on the line. Shorten it to the product name if this product should be catalogued.`,
  };
}

/**
 * Create an Item inside the save, with its §5 auto-draft and its §2
 * near-match flag. The flag runs against every Item that existed before
 * the save plus every Item created earlier in it (the transaction sees
 * both), active or not — an inactive twin is exactly what it exists to
 * surface. Reviewed pairs are suppressed before anything is written.
 */
async function createCatalogItem(
  state: ResolutionState,
  fields: {
    name: string;
    brand: string | null;
    model: string | null;
    category: string | null;
    sku: string | null;
    unit: string;
    kind: "GOODS" | "SERVICES";
    details: string | null;
    defaultUnitPrice: string | null;
  },
): Promise<Item> {
  const created = await state.tx.item.create({ data: fields });
  state.createdIds.add(created.id);
  state.activeItems.push(created);
  state.itemById.set(created.id, created);
  if (fields.sku) state.skuGroup.set(fields.sku.toLowerCase(), created.id);
  // §5: a quote-created GOODS Item gets its hidden catalogue draft in the
  // same transaction (SERVICES never does) — the existing mechanism.
  await ensureAutoDraft(state.tx, created, state.actorId);
  const near = await findDuplicateNames(state.tx, "item", created.name, created.id);
  const flagged = near.filter((m) => !state.reviewedPairs.has(duplicatePairKey(created.id, m.id)));
  await writeAudit(state.tx, {
    userId: state.actorId,
    entityType: "Item",
    entityId: created.id,
    action: "create",
    after: {
      ...created,
      ...(flagged.length
        ? {
            // §2: an explicitly UNCONFIRMED marker — no reader may treat
            // it as the old staff-confirmed duplicate note.
            possibleDuplicateOf: flagged.map((m) => ({ id: m.id, name: m.name })),
            possibleDuplicateSource: { quoteId: state.quoteId },
          }
        : {}),
    },
  });
  for (const m of flagged) {
    state.notices.push({
      kind: "possible-duplicate",
      message: `New product "${created.name}" looks similar to existing "${m.name}" — saved as its own product.`,
    });
  }
  return created;
}

/** §1 multi-match: link to the earliest-created; flag the rest on the linked Item's audit. */
async function flagMultiMatch(
  state: ResolutionState,
  description: string,
  linked: Item,
  others: readonly Item[],
): Promise<void> {
  if (!others.length) return;
  const flagged = others.filter((m) => !state.reviewedPairs.has(duplicatePairKey(linked.id, m.id)));
  if (!flagged.length) return;
  await writeAudit(state.tx, {
    userId: state.actorId,
    entityType: "Item",
    entityId: linked.id,
    action: "update",
    after: {
      possibleDuplicateOf: flagged.map((m) => ({ id: m.id, name: m.name })),
      possibleDuplicateSource: { quoteId: state.quoteId },
    },
  });
  state.notices.push({
    kind: "multi-match",
    message: `Line "${description}" matches more than one product — linked to "${linked.name}"; the other ${flagged.length === 1 ? "match was" : "matches were"} flagged as possible duplicates.`,
  });
}

function matchCandidates(state: ResolutionState, key: string): Item[] {
  return state.activeItems.filter((i) => catalogMatchKey(i.name, i.kind, i.unit) === key);
}

/**
 * Fresh resolution for a row with no standing link: SKU grouping, the §3
 * holder check (before name linking), exact-match linking, creation.
 * `enrichment` is null for rows that arrived linked (their drawer fields
 * are discarded by §3's ruled combination) and for components.
 */
async function resolveFresh(
  state: ResolutionState,
  row: {
    description: string;
    kind: "GOODS" | "SERVICES";
    unit: string;
    unitPrice: string | null;
    enrichment: NewCatalogFields | null;
    component: boolean;
  },
): Promise<Item> {
  const trimmed = row.description.trim();
  const sku = row.component ? null : blankToNull(row.enrichment?.sku);
  if (sku) {
    const grouped = state.skuGroup.get(sku.toLowerCase());
    if (grouped) {
      const item = await loadItem(state, grouped);
      if (item) return item;
    }
  }
  const key = row.component
    ? componentMatchKey(row.description, row.unit)
    : catalogMatchKey(row.description, row.kind, row.unit);
  const candidates = matchCandidates(state, key);
  if (sku) {
    // §3: the holder check runs before name linking. The holder is judged
    // against Items that existed before this save (this save's own
    // creations are the grouping case above, never a collision).
    const holder = await state.tx.item.findFirst({
      where: {
        sku: { equals: sku },
        ...(state.createdIds.size ? { NOT: { id: { in: [...state.createdIds] } } } : {}),
      },
      select: { id: true, name: true },
    });
    if (holder) {
      // Holder = the Item the line would link to by name: not a conflict.
      if (candidates.length && candidates[0]!.id === holder.id) return candidates[0]!;
      // Any other holder — including the three-way case (name matches A,
      // SKU held by B) — is the hard stop, naming the holder.
      throw new DocRuleError(
        `SKU ${sku} is already used by ${holder.name}. Pick a different SKU, or use that product instead.`,
        "items",
      );
    }
  }
  if (candidates.length) {
    const linked = candidates[0]!;
    await flagMultiMatch(state, trimmed, linked, candidates.slice(1));
    return linked;
  }
  return createCatalogItem(state, {
    name: trimmed,
    brand: blankToNull(row.enrichment?.brand),
    model: blankToNull(row.enrichment?.model),
    category: blankToNull(row.enrichment?.category),
    sku,
    unit: row.unit.trim(),
    kind: row.component ? "GOODS" : row.kind,
    details: blankToNull(row.enrichment?.details),
    // §4: a component has no selling price — its cost stays on the
    // component row and is never copied into this price field.
    defaultUnitPrice: row.component ? null : row.unitPrice,
  });
}

/**
 * Resolve one row (line or component): the 191 rule first, then the §1
 * re-check for a link that arrived with the save, then fresh resolution.
 * The re-check compares key fields only and ignores active status — a
 * link to an Item deactivated after linking stands while its key holds.
 */
async function resolveRow(
  state: ResolutionState,
  row: {
    itemId?: string | null;
    description: string;
    kind: "GOODS" | "SERVICES";
    unit: string;
    unitPrice: string | null;
    enrichment: NewCatalogFields | null;
    component: boolean;
  },
): Promise<string | null> {
  const trimmed = row.description.trim();
  // The 191 rule (§1): a long description does not resolve — it creates
  // nothing, links to nothing, and never blocks the save.
  if (trimmed.length > CATALOG_NAME_LIMIT) {
    state.notices.push(over191Notice(trimmed));
    return null;
  }
  if (row.itemId) {
    const item = await loadItem(state, row.itemId);
    const key = row.component
      ? componentMatchKey(row.description, row.unit)
      : catalogMatchKey(row.description, row.kind, row.unit);
    const itemKey = item
      ? row.component
        ? componentMatchKey(item.name, item.unit)
        : catalogMatchKey(item.name, item.kind, item.unit)
      : null;
    if (item && itemKey === key && (!row.component || item.kind === "GOODS")) {
      return item.id;
    }
    // The link is dropped and the row resolves fresh — by name only: §3's
    // ruled combination discards any enrichment a linked row carries and
    // does not run the holder check for it.
    const resolved = await resolveFresh(state, { ...row, enrichment: null });
    state.notices.push({
      kind: "link-dropped",
      message: `"${trimmed}" no longer matched the product it was linked to${item ? ` ("${item.name}")` : ""} — saved against "${resolved.name}".`,
    });
    return resolved.id;
  }
  const resolved = await resolveFresh(state, row);
  return resolved.id;
}

/**
 * Resolve every line (and lot component) of one quote save. Runs inside
 * the save's transaction; a throw (the §3 SKU hard stop, ordinary
 * validation) rolls the whole save back, so a failed save leaves no
 * orphan Item (§1).
 */
export async function resolveQuoteCatalog(
  tx: Tx,
  lines: readonly ResolvableLine[],
  opts: { actorId: string; quoteId: string },
): Promise<{ resolved: ResolvedLine[]; notices: ResolutionNotice[] }> {
  const state = await newState(tx, opts.actorId, opts.quoteId);
  const resolved: ResolvedLine[] = [];
  for (const line of lines) {
    if (line.isLot) {
      // §4: the lot line itself never resolves — the components are the
      // products. A link a picked line carried into lot-hood is cleared.
      const components: (string | null)[] = [];
      for (const comp of line.components ?? []) {
        components.push(
          await resolveRow(state, {
            itemId: comp.itemId,
            description: comp.description,
            kind: "GOODS",
            unit: comp.unit,
            unitPrice: null,
            enrichment: null,
            component: true,
          }),
        );
      }
      resolved.push({ itemId: null, components });
      continue;
    }
    const itemId = await resolveRow(state, {
      itemId: line.itemId,
      description: line.description,
      kind: line.kind,
      unit: line.unit,
      unitPrice: line.unitPrice ?? null,
      enrichment: line.newCatalog ?? null,
      component: false,
    });
    resolved.push({ itemId, components: [] });
  }
  return { resolved, notices: state.notices };
}
