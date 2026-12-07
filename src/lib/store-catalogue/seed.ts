// Store Catalogue PR 5 — the seed (catalogue plan §6 PR 5, clause (h);
// detail plan §5.2 T12 + §6.4 C7).
//
// The seed reads the Website lane's then-current store entries (the
// interim data file's store entries, frozen as JSON for the run) and
// creates catalogue records through the catalogue service, so the
// write-rule matrix, the firm guard and the audit all apply. It never
// force-creates an Item, never modifies an existing record's data, and
// never publishes what publish() would refuse.
//
// Two plan decisions the seed implements where the settled texts meet:
// - Photos (detail plan C3 over catalogue plan §3.6): external-URL photo
//   rows are not entered in v1 — the service refuses them and the public
//   route does not serve them. The seed therefore FETCHES the file
//   entry's photo URL and stores the bytes through the app's upload
//   machinery, so the seeded photo is an ordinary upload row (no hotlink,
//   no liveness risk). A photo that cannot be fetched or is not a real
//   PNG/JPEG/WebP lands no row: the entry is named in the report and a
//   file-live entry is held by the gate on photo_missing. The seeded
//   photo's alt text is the entry's name (the website's own hero-alt
//   source), named in the report so staff can refine it.
// - SEO fields: the gate (§5.3) requires the SEO pair on Shelf-1 records.
//   The file shape carries them optionally; an entry without them seeds
//   complete except for the gate, and a file-live entry lands held by
//   the gate with the SEO issues named — the worklist, not a surprise.
//
// Report classes are the settled names (catalogue plan §6 PR 5 +
// detail plan C7). Every file entry reconciles into exactly one class,
// with counts.

import type { Item, Prisma, StoreCatalogueItem } from "@prisma/client";
import { Prisma as PrismaNs } from "@prisma/client";
import { writeAudit } from "../audit";
import { discardUnreferencedFile, newStorageKey, saveFile } from "../business-docs/storage";
import { uploadMaxBytes } from "../business-docs/sniff";
import { db, type Tx } from "../db";
import { can } from "../permissions";
import { CatalogueRuleError } from "./errors";
import { checkCataloguePhotoUpload } from "./photo-upload";
import { toAuditPlain } from "./record-plain";
import { SellingPrice, COLUMN_MAX_SCALED, OUTLIER_LIMIT_SCALED } from "./selling-price";
import { storeCatalogueService } from "./service";
import type { CatalogueActor, CatalogueRecordInput, PublishIssue } from "./service";
import { isWellFormedSlug, slugHeldByAnother } from "./slug";

/** The G13 launch floor (clause (e)): the published set is stated
 * against 15 SKUs in every run report. */
export const SEED_PUBLISHED_FLOOR = 15;

/** The CLOSED system action set (detail plan C7): a record is
 * human-owned when ANY of its AuditLog rows carries an action outside
 * this set. The set grows only by a plan amendment, never here. */
export const SEED_SYSTEM_ACTIONS: ReadonlySet<string> = new Set([
  "seed_create",
  "seed_publish_attempt",
  "catalogue_auto_draft",
]);

// ---------------------------------------------------------------------
// The file entry shape (the Website lane's StoreProduct, frozen as JSON)
// ---------------------------------------------------------------------

export type StoreSeedEntry = {
  sku?: string;
  slug: string;
  name: string;
  shelf: "products" | "subscriptions";
  categorySlug?: string;
  priceState?: "firm" | "indicative" | "on-quotation";
  availability?: "orderable" | "quote-only" | "hidden";
  /** Website shape: integer centavos. */
  priceCents?: number;
  /** Template shape: a peso string ("12,450.00"). Used only when
   * priceCents is absent. */
  price?: string;
  shortDescription?: string;
  longDescription?: string;
  specs?: string[];
  technicalSpecs?: { label: string; value: string }[];
  image?: string;
  specSource?: string;
  seoTitle?: string;
  seoDescription?: string;
  searchTerms?: string;
  // Shelf-2 extras.
  publisher?: string;
  termOptions?: string[];
  seats?: { min?: number; max?: number; step?: number };
  billingShape?: "fixed" | "consumption";
  renewalBehaviour?: string;
};

const PRICE_STATES = new Set(["firm", "indicative", "on-quotation"]);
const AVAILABILITIES = new Set(["orderable", "quote-only", "hidden"]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function optString(v: unknown): string | undefined {
  return typeof v === "string" && v !== "" ? v : undefined;
}

/** Parse one raw JSON value into a seed entry, or name the problem.
 * Pure — the shape rules are unit-tested without a database. */
export function parseSeedEntry(raw: unknown): { entry: StoreSeedEntry } | { problem: string } {
  if (!isRecord(raw)) return { problem: "the entry is not an object" };
  const shelf = raw.shelf;
  if (shelf === undefined) return { problem: "not a store entry (no shelf) — legacy entries are not seeded" };
  if (shelf !== "products" && shelf !== "subscriptions") return { problem: `unknown shelf ${JSON.stringify(shelf)}` };
  const slug = optString(raw.slug);
  if (!slug) return { problem: "the entry carries no slug" };
  const name = optString(raw.name);
  if (!name) return { problem: "the entry carries no name" };
  // The website's completeness rule (isStoreProduct): a store entry
  // missing its companions renders nowhere, so it is malformed here too.
  if (!PRICE_STATES.has(String(raw.priceState))) return { problem: "the entry carries no usable priceState" };
  if (!AVAILABILITIES.has(String(raw.availability))) return { problem: "the entry carries no usable store availability" };
  if (shelf === "subscriptions" && raw.billingShape !== "fixed" && raw.billingShape !== "consumption") {
    return { problem: "a subscriptions entry carries no billingShape" };
  }
  const entry: StoreSeedEntry = {
    slug,
    name,
    shelf,
    priceState: raw.priceState as StoreSeedEntry["priceState"],
    availability: raw.availability as StoreSeedEntry["availability"],
  };
  entry.sku = optString(raw.sku);
  entry.categorySlug = optString(raw.categorySlug);
  entry.shortDescription = optString(raw.shortDescription);
  entry.longDescription = optString(raw.longDescription);
  entry.image = optString(raw.image);
  entry.specSource = optString(raw.specSource);
  entry.seoTitle = optString(raw.seoTitle);
  entry.seoDescription = optString(raw.seoDescription);
  entry.searchTerms = optString(raw.searchTerms);
  entry.publisher = optString(raw.publisher);
  entry.renewalBehaviour = optString(raw.renewalBehaviour);
  if (typeof raw.priceCents === "number") entry.priceCents = raw.priceCents;
  if (typeof raw.price === "string" && raw.price !== "") entry.price = raw.price;
  if (Array.isArray(raw.specs)) entry.specs = raw.specs.filter((s): s is string => typeof s === "string");
  if (Array.isArray(raw.technicalSpecs)) {
    entry.technicalSpecs = raw.technicalSpecs
      .filter(isRecord)
      .map((r) => ({ label: String(r.label ?? ""), value: String(r.value ?? "") }))
      .filter((r) => r.label !== "" || r.value !== "");
  }
  if (Array.isArray(raw.termOptions)) entry.termOptions = raw.termOptions.filter((s): s is string => typeof s === "string");
  if (isRecord(raw.seats)) {
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
    entry.seats = { min: num(raw.seats.min), max: num(raw.seats.max), step: num(raw.seats.step) };
  }
  if (raw.billingShape === "fixed" || raw.billingShape === "consumption") entry.billingShape = raw.billingShape;
  // Length caps the service enforces at write time — checked here so a
  // dry run names the problem while the file can still be corrected.
  const caps: [string, string | undefined, number][] = [
    ["specSource", entry.specSource, 120],
    ["categorySlug", entry.categorySlug, 120],
    ["shortDescription", entry.shortDescription, 600],
    ["longDescription", entry.longDescription, 4000],
    ["seoTitle", entry.seoTitle, 191],
    ["seoDescription", entry.seoDescription, 320],
    ["searchTerms", entry.searchTerms, 300],
    ["publisher", entry.publisher, 191],
    ["renewalBehaviour", entry.renewalBehaviour, 300],
  ];
  for (const [field, value, max] of caps) {
    if (value != null && value.length > max) return { problem: `${field} is ${value.length} characters — the catalogue holds at most ${max}` };
  }
  if (entry.categorySlug != null && !isWellFormedSlug(entry.categorySlug)) {
    return { problem: `categorySlug "${entry.categorySlug}" is not a well-formed slug` };
  }
  for (const spec of mapSpecs(entry)) {
    if (spec.label.length > 120) return { problem: `a spec label is ${spec.label.length} characters — the catalogue holds at most 120` };
    if (spec.value.length > 300) return { problem: `a spec value is ${spec.value.length} characters — the catalogue holds at most 300` };
  }
  return { entry };
}

/** File-live (the website's own rule): a complete store entry whose
 * availability is not hidden — hidden entries are absent everywhere. */
export function isFileLive(entry: StoreSeedEntry): boolean {
  return entry.availability !== "hidden";
}

/** Spec rows for a file entry: the structured technicalSpecs when the
 * entry carries them; otherwise the one-per-line bullets, split on the
 * first ":" when they carry one. The bullet list itself is a display
 * subset of the same facts (detail plan §7.1 regenerates bullets from
 * highlighted rows), so it is not seeded twice. */
export function mapSpecs(entry: StoreSeedEntry): { label: string; value: string }[] {
  if (entry.technicalSpecs && entry.technicalSpecs.length > 0) {
    return entry.technicalSpecs.map((s) => ({ label: s.label.trim(), value: s.value.trim() }));
  }
  return (entry.specs ?? []).map((line) => {
    const i = line.indexOf(":");
    if (i > 0) return { label: line.slice(0, i).trim(), value: line.slice(i + 1).trim() };
    return { label: line.trim(), value: "" };
  });
}

// ---------------------------------------------------------------------
// The price landing (catalogue plan §3.4 rule (3) + §6 PR 5 categories)
// ---------------------------------------------------------------------

export type PriceLanding = {
  priceState: "FIRM" | "INDICATIVE" | "ON_QUOTATION";
  /** Canonical peso string, or null when no price lands. */
  priceText: string | null;
  writeRuleCoerced?: string;
  firmDowngraded?: boolean;
  priceRefused?: string;
  priceCleared?: boolean;
  consumptionReference?: boolean;
};

/** The entry's file price as a canonical peso string + scaled value, or
 * a problem. priceCents (integer centavos) wins over the peso string. */
export function filePrice(entry: StoreSeedEntry): { priceText: string; scaled: bigint } | { problem: string } | null {
  if (entry.priceCents != null) {
    if (!Number.isSafeInteger(entry.priceCents) || entry.priceCents < 0) {
      return { problem: `priceCents ${entry.priceCents} is not a usable centavo amount` };
    }
    const scaled = BigInt(entry.priceCents);
    if (scaled > COLUMN_MAX_SCALED) return { problem: "the price is too large to record" };
    const pesos = `${scaled / 100n}.${String(scaled % 100n).padStart(2, "0")}`;
    return { priceText: pesos, scaled };
  }
  if (entry.price != null) {
    try {
      const parsed = SellingPrice.parse(entry.price, { priceConfirmed: true });
      return { priceText: parsed.pesos, scaled: parsed.scaled };
    } catch (e) {
      return { problem: e instanceof Error ? e.message : "the price is not usable" };
    }
  }
  return null;
}

/** Pre-coercion at the seed boundary (§3.4 rule (3)): the service never
 * coerces a firm claim, so the seed lands every refused combination
 * itself and names it. Pure — unit-tested without a database. */
export function planPriceLanding(entry: StoreSeedEntry, price: { priceText: string; scaled: bigint } | null): PriceLanding {
  const claimed = entry.priceState!;
  if (claimed === "on-quotation") {
    if (!price) return { priceState: "ON_QUOTATION", priceText: null };
    // §3.3: a consumption plan may carry a stored reference price, held
    // under INDICATIVE — choosing on-quotation would clear it.
    if (entry.billingShape === "consumption") {
      if (price.scaled > OUTLIER_LIMIT_SCALED) return { priceState: "ON_QUOTATION", priceText: null, priceRefused: price.priceText };
      return { priceState: "INDICATIVE", priceText: price.priceText, consumptionReference: true };
    }
    return { priceState: "ON_QUOTATION", priceText: null, priceCleared: true };
  }
  if (!price) {
    return {
      priceState: "ON_QUOTATION",
      priceText: null,
      writeRuleCoerced: `${claimed} requires a price (write-rule matrix: ${claimed.toLowerCase()} without a price is refused)`,
    };
  }
  if (price.scaled > OUTLIER_LIMIT_SCALED) {
    // The seed never carries the price-confirmed flag (§6 PR 5).
    return { priceState: "ON_QUOTATION", priceText: null, priceRefused: price.priceText };
  }
  if (claimed === "firm") {
    if (!entry.specSource) return { priceState: "INDICATIVE", priceText: price.priceText, firmDowngraded: true };
    return { priceState: "FIRM", priceText: price.priceText };
  }
  return { priceState: "INDICATIVE", priceText: price.priceText };
}

// ---------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------

export type SeedEntryClass =
  | "published"
  | "held_by_gate"
  | "refused_at_publish"
  | "completed_on_rerun"
  | "already_attempted"
  | "human_owned"
  | "slug_collision"
  | "created_draft"
  | "existing_skipped"
  | "unmatched"
  | "ambiguous"
  | "file_duplicate"
  | "malformed";

export type SeedEntryOutcome = {
  name: string;
  sku?: string;
  shelf: "products" | "subscriptions";
  class: SeedEntryClass;
  detail: string;
  /** Blocking gate issues, for held entries. */
  issues?: string[];
  writeRuleCoerced?: string;
  firmDowngraded?: boolean;
  priceRefused?: string;
  priceCleared?: boolean;
  consumptionReference?: boolean;
  /** What happened to the entry's photo (fetched / unavailable + why /
   * not attempted on a dry run). */
  photo?: string;
  recordId?: string;
};

export type SeedReport = {
  actorId: string;
  dryRun: boolean;
  totalEntries: number;
  counts: Record<SeedEntryClass, number>;
  entries: SeedEntryOutcome[];
  /** Served PRODUCTS records (published + active Item + not hidden). */
  publishedCount: number;
  floor: number;
  floorShortfall: number;
};

const CLASS_LABELS: Record<SeedEntryClass, string> = {
  published: "published",
  held_by_gate: "live in file, held by the gate — intent ON",
  refused_at_publish: "live in file, refused at publish — intent ON",
  completed_on_rerun: "publish attempt completed on re-run",
  already_attempted: "already attempted — skipped",
  human_owned: "matches file-live, human-owned — not attempted",
  slug_collision: "slug collision at seed — slug left unset",
  created_draft: "created as draft",
  existing_skipped: "existing record — skipped",
  unmatched: "unmatched — no active Item with that SKU",
  ambiguous: "ambiguous — SKU matches multiple active Items",
  file_duplicate: "file duplicate — SKU appears more than once in the file",
  malformed: "malformed — not seeded",
};

const DRY_CLASS_LABELS: Partial<Record<SeedEntryClass, string>> = {
  published: "would publish",
  held_by_gate: "would be held by the gate — intent ON",
  completed_on_rerun: "would complete on this run",
};

export function seedClassLabel(cls: SeedEntryClass, dryRun: boolean): string {
  if (dryRun && DRY_CLASS_LABELS[cls]) return DRY_CLASS_LABELS[cls]!;
  return CLASS_LABELS[cls];
}

export function formatSeedReport(report: SeedReport): string {
  const lines: string[] = [];
  lines.push(`Store catalogue seed — ${report.dryRun ? "DRY RUN (nothing was written)" : "LIVE RUN"}`);
  lines.push(`Acting admin: ${report.actorId}`);
  lines.push(`File entries: ${report.totalEntries}`);
  lines.push("");
  lines.push("Counts by class:");
  for (const [cls, n] of Object.entries(report.counts)) {
    if (n > 0) lines.push(`  ${seedClassLabel(cls as SeedEntryClass, report.dryRun)}: ${n}`);
  }
  lines.push("");
  lines.push(
    `Published set after the run: ${report.publishedCount} SKU(s) against the launch floor of ${report.floor}` +
      (report.floorShortfall > 0 ? ` — SHORTFALL of ${report.floorShortfall}.` : " — floor met."),
  );
  if (report.floorShortfall > 0) {
    lines.push("Worklist to clear the shortfall:");
    lines.push("  - draft-with-issues records: clear the named issues in the ERP, then publish.");
    lines.push("  - write-rule-coerced drafts: supply the price and committed source to restore the intended state.");
    lines.push("  - price-refused drafts: re-enter the price with the price-confirmed tick and restore the claimed priceState (the committed source is already seeded).");
  }
  lines.push("");
  lines.push("Every entry:");
  for (const e of report.entries) {
    const flags: string[] = [];
    if (e.writeRuleCoerced) flags.push(`write-rule-coerced (${e.writeRuleCoerced})`);
    if (e.firmDowngraded) flags.push("claimed firm with no committed source — landed indicative (clause (c))");
    if (e.priceRefused) flags.push(`price-refused (file price ${e.priceRefused} is over the ₱1,000,000.00 outlier bound; the seed carries no price-confirmed flag)`);
    if (e.priceCleared) flags.push("price-cleared (the file carried a price with priceState on-quotation; the matrix clears it on landing)");
    if (e.consumptionReference) flags.push("consumption reference price stored under indicative (§3.3)");
    if (e.photo) flags.push(`photo: ${e.photo}`);
    lines.push(`  [${seedClassLabel(e.class, report.dryRun)}] ${e.name}${e.sku ? ` (SKU ${e.sku})` : ""} — ${e.detail}${flags.length ? ` [${flags.join("; ")}]` : ""}`);
    if (e.issues && e.issues.length > 0) {
      for (const issue of e.issues) lines.push(`      gate: ${issue}`);
    }
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------
// Photo fetching (injectable — tests never touch the network)
// ---------------------------------------------------------------------

export type SeedPhotoFetcher = (url: string) => Promise<Uint8Array>;

/** The production fetcher: https only, bounded time, bytes only — the
 * caller validates the bytes by sniffing, never by the URL or headers. */
export const fetchSeedPhoto: SeedPhotoFetcher = async (url) => {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:") throw new Error("the photo address is not https");
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000), redirect: "follow" });
  if (!res.ok) throw new Error(`the photo address answered ${res.status}`);
  // Bound the body while it buffers — the size check inside
  // checkCataloguePhotoUpload runs only on complete bytes, so an
  // unbounded body would be fully downloaded before it could refuse.
  const cap = uploadMaxBytes();
  const declared = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > cap) throw new Error("the photo is larger than the upload limit");
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => undefined);
      throw new Error("the photo is larger than the upload limit");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
};

type PhotoPrep =
  | { kind: "stored"; key: string; mime: string; sizeBytes: number; note: string }
  | { kind: "unavailable"; note: string }
  | { kind: "none" }
  | { kind: "dry_run"; note: string };

// ---------------------------------------------------------------------
// The seed engine
// ---------------------------------------------------------------------

export type SeedRunOptions = {
  dryRun?: boolean;
  fetchPhoto?: SeedPhotoFetcher;
};

const svc = storeCatalogueService;

function normalizeSku(sku: string): string {
  return sku.trim().toLowerCase();
}

function availabilityOf(entry: StoreSeedEntry): "ORDERABLE" | "QUOTE_ONLY" | "HIDDEN" {
  return entry.availability === "orderable" ? "ORDERABLE" : entry.availability === "hidden" ? "HIDDEN" : "QUOTE_ONLY";
}

async function loadSeedRecord(tx: Tx, id: string) {
  return tx.storeCatalogueItem.findUniqueOrThrow({
    where: { id },
    include: {
      specs: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] },
      photos: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] },
      faqs: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] },
      item: true,
    },
  });
}

/** Audit provenance for one record (C7): the attempt-row marker and the
 * human-ownership test, keyed on audit ACTION, never on the actor. */
async function provenance(recordId: string): Promise<{ hasAttemptRow: boolean; humanOwned: boolean; hasSeedRow: boolean; rowCount: number }> {
  const rows = await db.auditLog.findMany({
    where: { entityType: "StoreCatalogueItem", entityId: recordId },
    select: { action: true },
  });
  return {
    hasAttemptRow: rows.some((r) => r.action === "seed_publish_attempt"),
    // Zero rows = provenance unknown (no in-app path creates a record
    // without an audit row). Unknown resolves toward human-owned —
    // the same direction C7 resolves unknown ACTIONS — so the seed
    // never attempts or modifies such a record.
    humanOwned: rows.length === 0 || rows.some((r) => !SEED_SYSTEM_ACTIONS.has(r.action)),
    hasSeedRow: rows.some((r) => r.action === "seed_create"),
    rowCount: rows.length,
  };
}

/** The seed's intent-ON write. Deliberately NOT the service's
 * applyIntentOn: that path mints a generated slug when the record has
 * none, and the seed never generates slugs (§6.2 — a seeded record
 * carries the file slug verbatim, or none when it collided). Mirrors
 * applyIntentOn's audit shape otherwise: intent ON, an ignored
 * disposition resets in the same action, no stamp. */
async function applySeedIntentOn(tx: Tx, record: StoreCatalogueItem, actor: CatalogueActor): Promise<StoreCatalogueItem> {
  const data: Prisma.StoreCatalogueItemUpdateInput = {};
  if (!record.showOnWebsite) data.showOnWebsite = true;
  if (record.draftDisposition === "ignored") {
    data.draftDisposition = "in_preparation";
    data.ignoreReason = null;
  }
  if (Object.keys(data).length === 0) return record;
  const updated = await tx.storeCatalogueItem.update({ where: { id: record.id }, data });
  await writeAudit(tx, {
    userId: actor.id,
    entityType: "StoreCatalogueItem",
    entityId: record.id,
    action: "update",
    before: toAuditPlain({ ...record }),
    after: toAuditPlain({ ...updated }),
  });
  return updated;
}

export async function runStoreCatalogueSeed(
  rawEntries: readonly unknown[],
  actor: CatalogueActor,
  opts: SeedRunOptions = {},
): Promise<SeedReport> {
  if (!can(actor, "approve")) {
    throw new CatalogueRuleError("The seed needs an Admin actor — its publish attempts and firm landings require the approve permission.");
  }
  const dryRun = opts.dryRun ?? false;
  const fetcher = opts.fetchPhoto ?? fetchSeedPhoto;

  const entries: SeedEntryOutcome[] = [];
  const counts = Object.fromEntries(
    [
      "published", "held_by_gate", "refused_at_publish", "completed_on_rerun", "already_attempted",
      "human_owned", "slug_collision", "created_draft", "existing_skipped", "unmatched",
      "ambiguous", "file_duplicate", "malformed",
    ].map((k) => [k, 0]),
  ) as Record<SeedEntryClass, number>;
  const push = (o: SeedEntryOutcome) => {
    entries.push(o);
    counts[o.class] += 1;
  };

  // Parse + file-level duplicate SKUs (reported by name, not seeded).
  type Parsed = { entry: StoreSeedEntry; rawIndex: number };
  const parsed: Parsed[] = [];
  rawEntries.forEach((raw, i) => {
    const r = parseSeedEntry(raw);
    if ("problem" in r) {
      const rawObj = isRecord(raw) ? raw : {};
      push({
        name: optString(rawObj.name) ?? optString(rawObj.slug) ?? `entry ${i + 1}`,
        sku: optString(rawObj.sku),
        shelf: rawObj.shelf === "subscriptions" ? "subscriptions" : "products",
        class: "malformed",
        detail: r.problem,
      });
    } else {
      parsed.push({ entry: r.entry, rawIndex: i });
    }
  });
  const skuGroups = new Map<string, Parsed[]>();
  for (const p of parsed) {
    if (p.entry.shelf !== "products" || !p.entry.sku) continue;
    const key = normalizeSku(p.entry.sku);
    skuGroups.set(key, [...(skuGroups.get(key) ?? []), p]);
  }
  const duplicateParsed = new Set<Parsed>();
  for (const group of skuGroups.values()) {
    if (group.length < 2) continue;
    for (const p of group) {
      duplicateParsed.add(p);
      push({
        name: p.entry.name,
        sku: p.entry.sku,
        shelf: "products",
        class: "file_duplicate",
        detail: `SKU ${p.entry.sku!.trim()} appears ${group.length} times in the file — none of them is seeded.`,
      });
    }
  }
  const live = parsed.filter((p) => !duplicateParsed.has(p));

  // Matching indexes, loaded once: active Items by normalized SKU (the
  // comparison is done here, never left to a collation), inactive Items
  // for the unmatched detail, and Shelf-2 records by plan name.
  const activeItems = await db.item.findMany({ where: { active: true, sku: { not: null } } });
  const itemsBySku = new Map<string, Item[]>();
  for (const item of activeItems) {
    const key = normalizeSku(item.sku!);
    itemsBySku.set(key, [...(itemsBySku.get(key) ?? []), item]);
  }
  const inactiveSkus = new Set(
    (await db.item.findMany({ where: { active: false, sku: { not: null } }, select: { sku: true } })).map((r) => normalizeSku(r.sku!)),
  );
  const shelf2 = await db.storeCatalogueItem.findMany({ where: { shelf: "SUBSCRIPTIONS" }, select: { id: true, planName: true } });
  const shelf2ByName = new Map<string, string[]>();
  const planKey = (name: string) => name.trim().toLowerCase();
  for (const r of shelf2) {
    if (!r.planName) continue;
    const key = planKey(r.planName);
    shelf2ByName.set(key, [...(shelf2ByName.get(key) ?? []), r.id]);
  }

  /** Fetch + validate + store one entry's photo (before its
   * transaction opens). On any failure the entry proceeds photoless and
   * the report names why. */
  async function prepPhoto(entry: StoreSeedEntry): Promise<PhotoPrep> {
    if (!entry.image) return { kind: "none" };
    if (dryRun) return { kind: "dry_run", note: "photo fetch not attempted on a dry run — the gate is evaluated as if the photo lands" };
    let bytes: Uint8Array;
    try {
      bytes = await fetcher(entry.image);
    } catch (e) {
      return { kind: "unavailable", note: `photo not fetched (${e instanceof Error ? e.message : "fetch failed"}) — no photo row seeded` };
    }
    const check = checkCataloguePhotoUpload({ size: bytes.byteLength }, bytes);
    if (!check.ok) return { kind: "unavailable", note: `photo refused (${check.error}) — no photo row seeded` };
    const key = newStorageKey();
    await saveFile(key, bytes);
    const altNote = entry.name.length <= 300 ? "alt text set from the entry name" : "photo carries no alt text (the entry name is over the 300-character alt cap)";
    return { kind: "stored", key, mime: check.mime, sizeBytes: bytes.byteLength, note: `photo fetched from the file URL and stored as an upload (${altNote})` };
  }

  /** Create the record + its children inside the caller's transaction,
   * audited as a seed creation. Returns the created record. */
  async function createSeeded(
    tx: Tx,
    entry: StoreSeedEntry,
    landing: PriceLanding,
    slug: string | null,
    photo: PhotoPrep,
    itemId: string | null,
  ): Promise<StoreCatalogueItem> {
    const input: CatalogueRecordInput = {
      shelf: entry.shelf === "products" ? "PRODUCTS" : "SUBSCRIPTIONS",
      itemId,
      sellingPrice: landing.priceText ?? undefined,
      priceState: landing.priceState,
      availability: availabilityOf(entry),
      specSource: entry.specSource ?? null,
      publicShortDescription: entry.shortDescription ?? null,
      publicLongDescription: entry.longDescription ?? null,
      storeCategorySlug: entry.categorySlug ?? null,
      seoTitle: entry.seoTitle ?? null,
      seoDescription: entry.seoDescription ?? null,
      productSlug: slug,
      searchTerms: entry.searchTerms ?? null,
      planName: entry.shelf === "subscriptions" ? entry.name : null,
      publisher: entry.publisher ?? null,
      termOptions: entry.termOptions ?? null,
      seatsMin: entry.seats?.min ?? null,
      seatsMax: entry.seats?.max ?? null,
      seatsStep: entry.seats?.step ?? null,
      billingShape: entry.billingShape ? entry.billingShape.toUpperCase() : null,
      renewalBehaviour: entry.renewalBehaviour ?? null,
      auditAction: "seed_create",
    };
    const created = await svc.writeRecord(tx, null, input, actor);
    // Children in the same transaction, recorded under the creation
    // action in the §3.7 child representation (photo entries never
    // carry the storage key).
    const childAfter: Record<string, unknown> = {};
    const specs = mapSpecs(entry);
    if (specs.length > 0) {
      const specRepr: Record<string, unknown> = {};
      for (const [i, spec] of specs.entries()) {
        const row = await tx.storeCatalogueSpec.create({
          data: { catalogueItemId: created.id, label: spec.label, value: spec.value, sortOrder: i, isHighlight: false },
        });
        specRepr[row.id] = { label: row.label, value: row.value, sortOrder: row.sortOrder, isHighlight: row.isHighlight };
      }
      childAfter.specs = specRepr;
    }
    if (photo.kind === "stored") {
      const row = await tx.storeCataloguePhoto.create({
        data: {
          catalogueItemId: created.id,
          storageKey: photo.key,
          mime: photo.mime,
          sizeBytes: photo.sizeBytes,
          altText: entry.name.length <= 300 ? entry.name : null,
          sortOrder: 0,
          isPrimary: true,
          createdById: actor.id,
        },
      });
      childAfter.photos = {
        [row.id]: { sourceType: "upload", sortOrder: row.sortOrder, isPrimary: row.isPrimary, altText: row.altText },
      };
    }
    if (Object.keys(childAfter).length > 0) {
      await writeAudit(tx, {
        userId: actor.id,
        entityType: "StoreCatalogueItem",
        entityId: created.id,
        action: "seed_create",
        diff: false,
        after: childAfter,
      });
    }
    return created;
  }

  function isUniqueRace(e: unknown): boolean {
    return e instanceof PrismaNs.PrismaClientKnownRequestError && e.code === "P2002";
  }

  function landingFlags(landing: PriceLanding) {
    return {
      writeRuleCoerced: landing.writeRuleCoerced,
      firmDowngraded: landing.firmDowngraded,
      priceRefused: landing.priceRefused,
      priceCleared: landing.priceCleared,
      consumptionReference: landing.consumptionReference,
    };
  }

  /** Run one publish attempt inside the caller's transaction (the
   * record already exists there with intent ON). */
  async function attemptInTx(
    tx: Tx,
    recordId: string,
): Promise<{ outcome: "published" } | { outcome: "held"; issues: PublishIssue[] } | { outcome: "refused"; reason: string }> {
    const fresh = await loadSeedRecord(tx, recordId);
    const advisory = await svc.computeIssues(tx, fresh);
    if (advisory.blocking.length > 0) {
      await svc.recordSeedPublishAttempt(tx, recordId, actor.id, "held_by_gate");
      return { outcome: "held", issues: advisory.blocking };
    }
    const res = await svc.seedPublishInTx(tx, recordId, actor);
    await svc.recordSeedPublishAttempt(tx, recordId, actor.id, res.published ? "published" : "refused_at_publish");
    return res.published ? { outcome: "published" } : { outcome: "refused", reason: res.reason };
  }

  // -------------------------------------------------------------------
  // PRODUCTS entries
  // -------------------------------------------------------------------
  for (const { entry } of live.filter((p) => p.entry.shelf === "products")) {
    const base = { name: entry.name, sku: entry.sku, shelf: "products" as const };
    if (!entry.sku) {
      push({ ...base, class: "unmatched", detail: "the file entry carries no SKU — there is nothing to match an Item to." });
      continue;
    }
    const matches = itemsBySku.get(normalizeSku(entry.sku)) ?? [];
    if (matches.length === 0) {
      push({
        ...base,
        class: "unmatched",
        detail: inactiveSkus.has(normalizeSku(entry.sku))
          ? `SKU ${entry.sku.trim()} exists only on a deactivated Item — reactivate it in the ERP first (clause (b)), then re-run.`
          : `no active Item carries SKU ${entry.sku.trim()} — create it in the ERP first (clause (b)), then re-run.`,
      });
      continue;
    }
    if (matches.length > 1) {
      push({
        ...base,
        class: "ambiguous",
        detail: `SKU ${entry.sku.trim()} matches ${matches.length} active Items (${matches.map((m) => m.name).join("; ")}) — never matched to the first; fix the duplicate SKU in the ERP (clause (b)), then re-run.`,
      });
      continue;
    }
    const item = matches[0]!;
    const price = filePrice(entry);
    if (price && "problem" in price) {
      push({ ...base, class: "malformed", detail: price.problem });
      continue;
    }
    const landing = planPriceLanding(entry, price);
    const fileLive = isFileLive(entry);
    const existing = await db.storeCatalogueItem.findUnique({ where: { itemId: item.id } });

    if (existing) {
      const prov = await provenance(existing.id);
      if (!fileLive) {
        push({
          ...base,
          class: "existing_skipped",
          recordId: existing.id,
          detail: prov.rowCount === 0
            ? "a record already exists but carries no audit history — a re-run never modifies an existing record."
            : prov.humanOwned
              ? "a record already exists and carries changes made outside the seed — a re-run never modifies an existing record."
              : "a record already exists from an earlier run — a re-run never modifies an existing record.",
        });
        continue;
      }
      if (prov.hasAttemptRow) {
        push({ ...base, class: "already_attempted", recordId: existing.id, detail: "this record already carries a seed publish attempt — later runs leave it untouched." });
        continue;
      }
      if (prov.humanOwned) {
        push({
          ...base,
          class: "human_owned",
          recordId: existing.id,
          detail: prov.rowCount === 0
            ? "the record carries no audit history at all — its provenance is unknown, so it is treated as human-owned and never attempted. Its intent is untouched."
            : "the record carries human edits — a deliberate not-yet the seed never reverses. Its intent is untouched.",
        });
        continue;
      }
      // The C7 completion leg: a system-owned record that pre-dates its
      // file-live match gets its T12 attempt in this run.
      if (dryRun) {
        const issues = await svc.publishIssues(existing.id);
        const drySlugProblem = !isWellFormedSlug(entry.slug) || entry.slug.length > 140
          ? "the file slug is not a well-formed slug — it would be left unset"
          : (await slugHeldByAnother(db as never, entry.slug, existing.id)) ? "the file slug is already used or retired by another listing — it would be left unset" : null;
        const slugWouldBeSet = !existing.productSlug && !drySlugProblem;
        const effective = slugWouldBeSet ? issues.blocking.filter((i) => i.code !== "slug_missing") : issues.blocking;
        push({
          ...base,
          class: "completed_on_rerun",
          recordId: existing.id,
          detail:
            (effective.length > 0 ? "the completion attempt would land held by the gate." : "the completion attempt would publish.") +
            (drySlugProblem && !existing.productSlug ? ` (${drySlugProblem})` : ""),
          issues: effective.map((i) => i.message),
        });
        continue;
      }
      const legSlugProblem = !isWellFormedSlug(entry.slug) || entry.slug.length > 140
        ? "the file slug is not a well-formed slug — left unset"
        : (await slugHeldByAnother(db as never, entry.slug, existing.id)) ? "the file slug is already used or retired by another listing — the record's own slug stands" : null;
      try {
        const result = await db.$transaction(async (tx) => {
          let record = await loadSeedRecord(tx, existing.id);
          if (!record.productSlug && !legSlugProblem) {
            record = await loadSeedRecord(tx, (await svc.writeRecord(tx, record, { productSlug: entry.slug }, actor)).id);
          }
          await applySeedIntentOn(tx, record, actor);
          return attemptInTx(tx, existing.id);
        });
        const slugNote = legSlugProblem ? ` (${legSlugProblem})` : "";
        push({
          ...base,
          class: "completed_on_rerun",
          recordId: existing.id,
          detail:
            result.outcome === "published"
              ? `the completion attempt published the record.${slugNote}`
              : result.outcome === "held"
                ? `the completion attempt landed held by the gate — intent ON, in preparation.${slugNote}`
                : `the completion attempt was refused at publish — intent ON, in preparation. ${result.reason}${slugNote}`,
          issues: result.outcome === "held" ? result.issues?.map((i) => i.message) : undefined,
        });
      } catch (e) {
        if (e instanceof CatalogueRuleError) {
          push({ ...base, class: "malformed", recordId: existing.id, detail: `the service refused the completion attempt: ${e.message}` });
          continue;
        }
        throw e;
      }
      continue;
    }

    if (item.kind !== "GOODS") {
      push({
        ...base,
        class: "malformed",
        detail: "the matched Item is a Services item — services are not store products, so no catalogue record can be created for it. Change the Item's kind in the ERP or remove the entry from the file.",
      });
      continue;
    }

    // Fresh record. Slug: the file slug verbatim, unless it is malformed
    // or already held (live or retired) by another record — then it is
    // left UNSET and the entry reconciles under the collision class.
    const slugProblem = !isWellFormedSlug(entry.slug) || entry.slug.length > 140
      ? "the file slug is not a well-formed slug"
      : (await slugHeldByAnother(db as never, entry.slug, "")) ? "the slug is already used or retired by another listing" : null;
    const slug = slugProblem ? null : entry.slug;
    const photo = await prepPhoto(entry);

    if (dryRun) {
      // Evaluate the would-be gate on the would-be record (read-only).
      const fake = {
        id: "seed-dry-run",
        itemId: item.id,
        item,
        shelf: "PRODUCTS",
        sellingPrice: landing.priceText ? new PrismaNs.Decimal(landing.priceText) : null,
        priceState: landing.priceState,
        availability: availabilityOf(entry),
        specSource: entry.specSource ?? null,
        publicShortDescription: entry.shortDescription ?? null,
        publicLongDescription: entry.longDescription ?? null,
        storeCategorySlug: entry.categorySlug ?? null,
        seoTitle: entry.seoTitle ?? null,
        seoDescription: entry.seoDescription ?? null,
        productSlug: slug,
        searchTerms: entry.searchTerms ?? null,
        showOnWebsite: true,
        publishedAt: null,
        specs: mapSpecs(entry).map((s, i) => ({ id: `dry-spec-${i}`, catalogueItemId: "seed-dry-run", sortOrder: i, isHighlight: false, ...s })),
        photos: entry.image
          ? [{ id: "dry-photo", catalogueItemId: "seed-dry-run", storageKey: "dry", externalUrl: null, mime: "image/png", sizeBytes: 1, altText: entry.name.slice(0, 300), caption: null, sortOrder: 0, isPrimary: true, createdAt: new Date(), createdById: null }]
          : [],
        faqs: [],
      };
      const issues = await db.$transaction(async (tx) => svc.computeIssues(tx, fake as never));
      if (slugProblem) {
        push({ ...base, ...landingFlags(landing), class: "slug_collision", detail: `${slugProblem} — the record would seed as a draft with the slug left unset.`, issues: issues.blocking.map((i) => i.message), photo: photo.kind === "dry_run" ? photo.note : undefined });
      } else if (!fileLive) {
        push({ ...base, ...landingFlags(landing), class: "created_draft", detail: "the entry is not live in the file — it would seed as a draft with intent OFF and no publish attempted." });
      } else {
        push({
          ...base,
          ...landingFlags(landing),
          class: issues.blocking.length > 0 ? "held_by_gate" : "published",
          detail: issues.blocking.length > 0 ? "the publish attempt would land held by the gate." : "the publish attempt would publish.",
          issues: issues.blocking.map((i) => i.message),
          photo: photo.kind === "dry_run" ? photo.note : undefined,
        });
      }
      continue;
    }

    try {
      if (!fileLive) {
        const created = await db.$transaction(async (tx) => createSeeded(tx, entry, landing, slug, photo, item.id));
        push({
          ...base,
          ...landingFlags(landing),
          class: slugProblem ? "slug_collision" : "created_draft",
          recordId: created.id,
          detail: slugProblem
            ? `${slugProblem} — seeded as a draft with the slug left unset.`
            : "the entry is not live in the file — seeded as a draft with intent OFF and no publish attempted.",
          photo: photo.kind !== "none" ? photo.note : undefined,
        });
      } else {
        // T12: create + intent + attempt in ONE per-entry transaction.
        const result = await db.$transaction(async (tx) => {
          const created = await createSeeded(tx, entry, landing, slug, photo, item.id);
          const withChildren = await loadSeedRecord(tx, created.id);
          await applySeedIntentOn(tx, withChildren, actor);
          const attempt = await attemptInTx(tx, created.id);
          return { created, attempt };
        });
        push({
          ...base,
          ...landingFlags(landing),
          class: slugProblem ? "slug_collision" : result.attempt.outcome === "published" ? "published" : result.attempt.outcome === "held" ? "held_by_gate" : "refused_at_publish",
          recordId: result.created.id,
          detail:
            result.attempt.outcome === "published"
              ? slugProblem
                ? `${slugProblem} — slug left unset.`
                : "published through publish() in the seed transaction."
              : result.attempt.outcome === "held"
                ? slugProblem
                  ? `${slugProblem} — slug left unset; the attempt landed held by the gate.`
                  : "the publish attempt landed held by the gate — the record stands as an intent-ON draft, in preparation."
                : `the publish attempt was refused at the final-phase re-check — the record stands as an intent-ON draft, in preparation. ${result.attempt.reason}`,
          issues: result.attempt.outcome === "held" ? result.attempt.issues?.map((i) => i.message) : undefined,
          photo: photo.kind !== "none" ? photo.note : undefined,
        });
      }
    } catch (e) {
      if (photo.kind === "stored") await discardUnreferencedFile(photo.key).catch(() => undefined);
      if (e instanceof CatalogueRuleError) {
        push({ ...base, class: "malformed", detail: `the service refused the write: ${e.message}` });
        continue;
      }
      if (isUniqueRace(e)) {
        // A parallel run won a unique key (the record itself, or the
        // slug). The run completes with a full report; a re-run
        // reconciles this entry against whatever the winner created.
        const now = await db.storeCatalogueItem.findUnique({ where: { itemId: item.id } });
        push({
          ...base,
          class: now ? "existing_skipped" : "slug_collision",
          recordId: now?.id,
          detail: now
            ? "a concurrent run created this record first — skipped; this run never modifies an existing record."
            : "a concurrent run took this entry's slug first — not seeded this run; re-run to seed it with the slug left unset.",
        });
        continue;
      }
      throw e;
    }
  }

  // -------------------------------------------------------------------
  // SUBSCRIPTIONS entries — always drafts, never auto-published.
  // -------------------------------------------------------------------
  for (const { entry } of live.filter((p) => p.entry.shelf === "subscriptions")) {
    const base = { name: entry.name, sku: entry.sku, shelf: "subscriptions" as const };
    const price = filePrice(entry);
    if (price && "problem" in price) {
      push({ ...base, class: "malformed", detail: price.problem });
      continue;
    }
    const landing = planPriceLanding(entry, price);
    const existingIds = shelf2ByName.get(entry.name.trim().toLowerCase()) ?? [];
    if (existingIds.length > 0) {
      push({
        ...base,
        class: "existing_skipped",
        recordId: existingIds[0],
        detail: existingIds.length > 1
          ? "several subscription records carry this plan name — skipped; a re-run never modifies an existing record."
          : "a subscription record with this plan name already exists — a re-run never modifies an existing record.",
      });
      continue;
    }
    const slugProblem = !isWellFormedSlug(entry.slug) || entry.slug.length > 140
      ? "the file slug is not a well-formed slug"
      : (await slugHeldByAnother(db as never, entry.slug, "")) ? "the slug is already used or retired by another listing" : null;
    const slug = slugProblem ? null : entry.slug;
    const photo = await prepPhoto(entry);
    if (dryRun) {
      push({
        ...base,
        ...landingFlags(landing),
        class: slugProblem ? "slug_collision" : "created_draft",
        detail: slugProblem ? `${slugProblem} — the record would seed as a draft with the slug left unset.` : "would seed as a draft subscription record — subscriptions are never auto-published.",
        photo: photo.kind === "dry_run" ? photo.note : undefined,
      });
      continue;
    }
    try {
      const created = await db.$transaction(async (tx) => createSeeded(tx, entry, landing, slug, photo, null));
      const key = entry.name.trim().toLowerCase();
      shelf2ByName.set(key, [...(shelf2ByName.get(key) ?? []), created.id]);
      push({
        ...base,
        ...landingFlags(landing),
        class: slugProblem ? "slug_collision" : "created_draft",
        recordId: created.id,
        detail: slugProblem
          ? `${slugProblem} — seeded as a draft with the slug left unset.`
          : "seeded as a draft subscription record — subscriptions are never auto-published; staff publish through the guard.",
        photo: photo.kind !== "none" ? photo.note : undefined,
      });
    } catch (e) {
      if (photo.kind === "stored") await discardUnreferencedFile(photo.key).catch(() => undefined);
      if (e instanceof CatalogueRuleError) {
        push({ ...base, class: "malformed", detail: `the service refused the write: ${e.message}` });
        continue;
      }
      if (isUniqueRace(e)) {
        const nowIds = (await db.storeCatalogueItem.findMany({ where: { shelf: "SUBSCRIPTIONS", planName: entry.name }, select: { id: true } })).map((r) => r.id);
        push({
          ...base,
          class: nowIds.length > 0 ? "existing_skipped" : "slug_collision",
          recordId: nowIds[0],
          detail: nowIds.length > 0
            ? "a concurrent run created this subscription record first — skipped; this run never modifies an existing record."
            : "a concurrent run took this entry's slug first — not seeded this run; re-run to seed it with the slug left unset.",
        });
        continue;
      }
      throw e;
    }
  }

  const publishedCount = await db.storeCatalogueItem.count({
    where: { publishedAt: { not: null }, availability: { not: "HIDDEN" }, item: { active: true } },
  });
  return {
    actorId: actor.id,
    dryRun,
    totalEntries: rawEntries.length,
    counts,
    entries,
    publishedCount,
    floor: SEED_PUBLISHED_FLOOR,
    floorShortfall: Math.max(0, SEED_PUBLISHED_FLOOR - publishedCount),
  };
}
