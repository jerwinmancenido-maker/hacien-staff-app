// Change history read model (catalogue plan §4.3 + §3.7): the
// record's AuditLog rows, newest first, shaped into human-labelled
// old → new entries for the edit screen's Change history panel.
//
// The shared audit-render strip — stripCosts + stripSpecSource from
// src/lib/permissions, the same functions the shared Activity
// component and the Settings audit tab use — is applied to each
// row's before/after BEFORE any shaping, so a restricted value never
// enters the shaped data at all: the strip is data-level (§3.7),
// and it applies whether or not a viewer is passed (a null viewer
// strips). The changed-field NAMES are computed from the stored
// row — a field's name is not its value — so a view-only user sees
// THAT the committed source changed, never what it changed to.

import { db } from "../db";
import { formatDateTime, formatPeso } from "../format";
import { stripCosts, stripSpecSource, type PermissionUser } from "../permissions";

export type HistoryEntry = {
  label: string;
  before: string | null;
  after: string | null;
  /** True when the field's values are restricted for this viewer:
   * the entry names the change but carries no values (§3.7). */
  restricted?: boolean;
};

export type HistoryRow = {
  id: string;
  at: Date;
  actorName: string | null;
  actionLabel: string;
  entries: HistoryEntry[];
};

const ACTION_LABELS: Record<string, string> = {
  create: "created the record",
  update: "updated the record",
  seed_create: "created the record (seed)",
  seed_publish_attempt: "ran a seed publish attempt",
  catalogue_auto_draft: "auto-created the draft from a quote",
};

const FIELD_LABELS: Record<string, string> = {
  sellingPrice: "Selling price",
  priceState: "Price state",
  availability: "Availability",
  specSource: "Committed source",
  publicShortDescription: "Short description",
  publicLongDescription: "Long description",
  storeCategorySlug: "Store category",
  seoTitle: "SEO title",
  seoDescription: "SEO description",
  productSlug: "Product slug",
  searchTerms: "Search terms",
  showOnWebsite: "Show on website",
  publishedAt: "Publication",
  shelf: "Shelf",
  planName: "Plan name",
  publisher: "Publisher",
  termOptions: "Term options",
  seatsMin: "Seats — minimum",
  seatsMax: "Seats — maximum",
  seatsStep: "Seats — step",
  billingShape: "Billing shape",
  renewalBehaviour: "Renewal behaviour",
  draftDisposition: "Worklist disposition",
  outcome: "Outcome",
  ignoreReason: "Ignore reason",
  everPublished: "Ever published",
  itemId: "Linked item",
};

/** Bookkeeping fields the history never renders (syncSeq changes on
 * every stamp; ids and timestamps are the row's own furniture). */
const SKIP_FIELDS = new Set(["id", "syncSeq", "createdAt", "updatedAt"]);

/** Fields whose VALUES are permission-restricted (§3.7): below their
 * permission the strip removes them from the data, and the panel
 * renders a restricted entry — the change is visible, the value
 * never is. */
const RESTRICTED_FIELDS = new Set(["specSource"]);

const PRICE_STATE_TEXT: Record<string, string> = { FIRM: "Firm", INDICATIVE: "Indicative", ON_QUOTATION: "On quotation" };
const AVAILABILITY_TEXT: Record<string, string> = { ORDERABLE: "Orderable", QUOTE_ONLY: "Quote only", HIDDEN: "Hidden" };
const SHELF_TEXT: Record<string, string> = { PRODUCTS: "Products", SUBSCRIPTIONS: "Subscriptions" };
const BILLING_TEXT: Record<string, string> = { FIXED: "Fixed", CONSUMPTION: "Consumption" };
const DISPOSITION_TEXT: Record<string, string> = { in_preparation: "In preparation", ready: "Ready", ignored: "Ignored" };

function asRecord(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function formatValue(field: string, value: unknown): string | null {
  if (value == null) return null;
  if (field === "sellingPrice") {
    const n = typeof value === "number" ? value : Number(value);
    return Number.isFinite(n) ? formatPeso(value as string | number) : String(value);
  }
  if (field === "priceState") return PRICE_STATE_TEXT[String(value)] ?? String(value);
  if (field === "availability") return AVAILABILITY_TEXT[String(value)] ?? String(value);
  if (field === "shelf") return SHELF_TEXT[String(value)] ?? String(value);
  if (field === "billingShape") return BILLING_TEXT[String(value)] ?? String(value);
  if (field === "draftDisposition") return DISPOSITION_TEXT[String(value)] ?? String(value);
  if (field === "publishedAt") return `Published (${formatDateTime(new Date(String(value)))})`;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) return value.map((v) => (v != null && typeof v === "object" ? JSON.stringify(v) : String(v))).join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function specSummary(repr: Record<string, unknown>): string {
  const parts = [`${String(repr.label ?? "")} — ${String(repr.value ?? "")}`];
  if (repr.isHighlight) parts.push("highlight");
  if (typeof repr.sortOrder === "number") parts.push(`position ${repr.sortOrder + 1}`);
  return parts.join(" · ");
}

function photoSummary(repr: Record<string, unknown>): string {
  const parts: string[] = [repr.sourceType === "externalUrl" ? "Linked photo" : "Uploaded photo"];
  if (repr.isPrimary) parts.push("main photo");
  if (typeof repr.altText === "string" && repr.altText) parts.push(`alt “${repr.altText}”`);
  if (typeof repr.caption === "string" && repr.caption) parts.push(`caption “${repr.caption}”`);
  if (typeof repr.sortOrder === "number") parts.push(`position ${repr.sortOrder + 1}`);
  return parts.join(" · ");
}

function faqSummary(repr: Record<string, unknown>): string {
  const base = `“${String(repr.question ?? "")}” — ${String(repr.answer ?? "")}`;
  return typeof repr.sortOrder === "number" ? `${base} · position ${repr.sortOrder + 1}` : base;
}

const CHILD_KINDS = [
  { key: "specs", singular: "Spec", summary: specSummary },
  { key: "photos", singular: "Photo", summary: photoSummary },
  { key: "faqs", singular: "FAQ", summary: faqSummary },
] as const;

function childEntries(kind: (typeof CHILD_KINDS)[number], beforeRaw: unknown, afterRaw: unknown): HistoryEntry[] {
  const before = asRecord(beforeRaw) ?? {};
  const after = asRecord(afterRaw) ?? {};
  const ids = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  const entries: HistoryEntry[] = [];
  for (const id of ids) {
    const b = asRecord(before[id]);
    const a = asRecord(after[id]);
    const name = (a ?? b)?.label ?? (a ?? b)?.question;
    const label = name ? `${kind.singular} “${String(name)}”` : kind.singular;
    if (b && !a) entries.push({ label: `${label} — removed`, before: kind.summary(b), after: null });
    else if (!b && a) entries.push({ label: `${label} — added`, before: null, after: kind.summary(a) });
    else if (b && a) {
      const beforeText = kind.summary(b);
      const afterText = kind.summary(a);
      if (beforeText !== afterText) entries.push({ label, before: beforeText, after: afterText });
    }
  }
  return entries;
}

function shapeRow(
  row: { id: string; at: Date; action: string; before: unknown; after: unknown; user: { name: string } | null },
  viewer: PermissionUser | null,
): HistoryRow {
  const rawBefore = asRecord(row.before);
  const rawAfter = asRecord(row.after);
  // Data-level strip, before shaping (§3.7): restricted values never
  // enter the entries below.
  const before = asRecord(stripSpecSource(stripCosts(row.before, viewer), viewer));
  const after = asRecord(stripSpecSource(stripCosts(row.after, viewer), viewer));

  const entries: HistoryEntry[] = [];
  const rawKeys = [...new Set([...Object.keys(rawBefore ?? {}), ...Object.keys(rawAfter ?? {})])];
  for (const kind of CHILD_KINDS) {
    if (rawKeys.includes(kind.key)) {
      entries.push(...childEntries(kind, before?.[kind.key], after?.[kind.key]));
    }
  }
  for (const key of rawKeys) {
    if (SKIP_FIELDS.has(key) || CHILD_KINDS.some((k) => k.key === key)) continue;
    const label = FIELD_LABELS[key] ?? key;
    const inBefore = before != null && key in before;
    const inAfter = after != null && key in after;
    if (RESTRICTED_FIELDS.has(key) && !inBefore && !inAfter) {
      // Present in the stored row, stripped for this viewer: the
      // change is named, its values never render.
      entries.push({ label, before: null, after: null, restricted: true });
      continue;
    }
    entries.push({ label, before: formatValue(key, before?.[key]), after: formatValue(key, after?.[key]) });
  }

  return {
    id: row.id,
    at: row.at,
    actorName: row.user?.name ?? null,
    actionLabel: ACTION_LABELS[row.action] ?? row.action,
    entries,
  };
}

export type CatalogueHistory = {
  rows: HistoryRow[];
  /** True when the record has more history than the panel shows. */
  truncated: boolean;
};

export const HISTORY_LIMIT = 200;

/** The record's change history, newest first, shaped for the viewer.
 * Capped at the latest HISTORY_LIMIT changes; `truncated` says when
 * older changes exist beyond the cap (one extra row is fetched to
 * know), so the panel can say so instead of silently dropping them. */
export async function getCatalogueHistory(id: string, viewer: PermissionUser | null): Promise<CatalogueHistory> {
  const rows = await db.auditLog.findMany({
    where: { entityType: "StoreCatalogueItem", entityId: id },
    orderBy: [{ at: "desc" }, { id: "desc" }],
    take: HISTORY_LIMIT + 1,
    include: { user: { select: { name: true } } },
  });
  return {
    rows: rows.slice(0, HISTORY_LIMIT).map((row) => shapeRow(row, viewer)),
    truncated: rows.length > HISTORY_LIMIT,
  };
}
