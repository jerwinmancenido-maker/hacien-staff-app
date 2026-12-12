/**
 * The possible-duplicates surface (auto-Item plan §2): the read + review
 * side of the `possibleDuplicateOf` audit marker the quote resolver (and,
 * later, the pricelist ingestion per G-3) writes on Item audit rows.
 *
 * Entries are PER PAIR, exploded from marker rows: one marker row naming
 * several targets produces one entry per (host, target) pair. A pair is
 * identified by its suppression key — the unordered pair of Item ids —
 * and a recorded review (`duplicatePairReviewed` on the Item whose audit
 * row carried the marker) removes the pair from the list AND suppresses
 * re-flagging by the resolver. A pair whose either side has since been
 * deactivated is filtered out on read (auto-clear): deactivation is a
 * clearing outcome wherever it happens, and the read records nothing —
 * no review row is written for a pair resolved by deactivation.
 */
import { writeAudit } from "../audit";
import { db, type Db, type Tx } from "../db";

export interface DuplicatePairSource {
  quoteId?: string;
  quoteNumber?: string | null;
  ingestionBatchId?: string;
}

export interface PossibleDuplicateEntry {
  hostItemId: string;
  otherItemId: string;
  hostItem: { id: string; name: string; active: boolean; createdAt: Date };
  otherItem: { id: string; name: string; active: boolean; createdAt: Date };
  /** The later-created of the two — the usual deactivation candidate. */
  newerItemId: string;
  source: DuplicatePairSource;
  raisedAt: Date;
}

export function duplicatePairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

type MarkerAfter = {
  possibleDuplicateOf?: { id: string; name: string }[];
  possibleDuplicateSource?: { quoteId?: string; ingestionBatchId?: string };
  duplicatePairReviewed?: { otherId: string; decision: string };
};

async function itemAuditRows(client: Db | Tx) {
  return client.auditLog.findMany({ where: { entityType: "Item" }, orderBy: { at: "desc" } });
}

/** The durable suppression set: unordered Item-id pairs with a recorded review. */
export async function loadReviewedDuplicatePairs(client: Db | Tx): Promise<Set<string>> {
  const rows = await itemAuditRows(client);
  const reviewed = new Set<string>();
  for (const row of rows) {
    const mark = (row.after as MarkerAfter | null)?.duplicatePairReviewed;
    if (row.entityId && mark?.otherId) reviewed.add(duplicatePairKey(row.entityId, mark.otherId));
  }
  return reviewed;
}

export async function listPossibleDuplicates(client: Db | Tx = db): Promise<PossibleDuplicateEntry[]> {
  const rows = await itemAuditRows(client);
  const reviewed = new Set<string>();
  type RawPair = { hostItemId: string; otherItemId: string; source: DuplicatePairSource; raisedAt: Date };
  const pairs = new Map<string, RawPair>();
  for (const row of rows) {
    const after = row.after as MarkerAfter | null;
    if (!after || !row.entityId) continue;
    if (after.duplicatePairReviewed?.otherId) {
      reviewed.add(duplicatePairKey(row.entityId, after.duplicatePairReviewed.otherId));
    }
    if (Array.isArray(after.possibleDuplicateOf)) {
      for (const target of after.possibleDuplicateOf) {
        const key = duplicatePairKey(row.entityId, target.id);
        // Rows arrive newest-first: the first sighting of a pair is its
        // newest marker, which is the entry the list shows.
        if (!pairs.has(key)) {
          pairs.set(key, {
            hostItemId: row.entityId,
            otherItemId: target.id,
            source: {
              quoteId: after.possibleDuplicateSource?.quoteId,
              ingestionBatchId: after.possibleDuplicateSource?.ingestionBatchId,
            },
            raisedAt: row.at,
          });
        }
      }
    }
  }
  const visible = [...pairs.values()].filter((p) => !reviewed.has(duplicatePairKey(p.hostItemId, p.otherItemId)));
  if (!visible.length) return [];
  const itemIds = [...new Set(visible.flatMap((p) => [p.hostItemId, p.otherItemId]))];
  const items = await client.item.findMany({ where: { id: { in: itemIds } } });
  const byId = new Map(items.map((i) => [i.id, i]));
  const quoteIds = [...new Set(visible.map((p) => p.source.quoteId).filter((v): v is string => !!v))];
  const quotes = quoteIds.length
    ? await client.quote.findMany({ where: { id: { in: quoteIds } }, select: { id: true, number: true } })
    : [];
  const quoteNumberById = new Map(quotes.map((q) => [q.id, q.number]));
  const out: PossibleDuplicateEntry[] = [];
  for (const p of visible) {
    const host = byId.get(p.hostItemId);
    const other = byId.get(p.otherItemId);
    if (!host || !other) continue;
    // Auto-clear on read (§2): a deactivated side clears the entry,
    // wherever the deactivation happened. The read writes nothing.
    if (!host.active || !other.active) continue;
    out.push({
      hostItemId: p.hostItemId,
      otherItemId: p.otherItemId,
      hostItem: { id: host.id, name: host.name, active: host.active, createdAt: host.createdAt },
      otherItem: { id: other.id, name: other.name, active: other.active, createdAt: other.createdAt },
      newerItemId: host.createdAt >= other.createdAt ? host.id : other.id,
      source: {
        ...p.source,
        quoteNumber: p.source.quoteId ? (quoteNumberById.get(p.source.quoteId) ?? null) : undefined,
      },
      raisedAt: p.raisedAt,
    });
  }
  return out.sort((a, b) => b.raisedAt.getTime() - a.raisedAt.getTime());
}

/**
 * Record a pair review on the Item whose audit row carried the pair's
 * marker (the host). Decisions: "keep-both" (genuinely two products) or
 * "deactivated" (the duplicate was deactivated as the clearing act).
 */
export async function reviewDuplicatePair(
  hostItemId: string,
  otherItemId: string,
  decision: "keep-both" | "deactivated",
  actorId: string,
): Promise<void> {
  await writeAudit(db, {
    userId: actorId,
    entityType: "Item",
    entityId: hostItemId,
    action: "update",
    after: { duplicatePairReviewed: { otherId: otherItemId, decision } },
  });
}
