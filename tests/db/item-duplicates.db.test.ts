// The possible-duplicates surface (auto-Item plan §2, tests 18/19/22):
// flagged pairs are enumerable, a recorded review clears + suppresses a
// pair, and deactivation outside the list auto-clears the entry on read.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});
import { db } from "@/lib/db";
import { createQuote, type DocActor } from "@/lib/services/quotes";
import { setItemActive } from "@/lib/services/items";
import { listPossibleDuplicates, reviewDuplicatePair } from "@/lib/services/item-duplicates";
import type { QuoteInput } from "@/lib/validation/quotes";
import { freshYear, makeCustomer, makeUser, quoteInput, tag } from "./fixtures";

type Line = QuoteInput["items"][number];

const line = (description: string, extra: Partial<Line> = {}): Line =>
  ({
    id: null,
    description,
    kind: "GOODS",
    qty: "1",
    unit: "pc",
    supplierId: null,
    supplierUnitCost: "0",
    unitPrice: "1000",
    ...extra,
  }) as Line;

async function pairViaQuotes(customerId: string, year: number, base: string, variant: string) {
  const q1 = await createQuote(quoteInput(customerId, year, { items: [line(base)] }), admin);
  const q2 = await createQuote(quoteInput(customerId, year, { items: [line(variant)] }), admin);
  const first = await db.item.findFirstOrThrow({ where: { name: base } });
  const second = await db.item.findFirstOrThrow({ where: { name: variant } });
  return { q1, q2, first, second };
}

let admin: DocActor;
let year: number;

describe.skipIf(!env.hasDb)("possible-duplicates list (db)", () => {
  beforeAll(async () => {
    admin = await makeUser("costs");
    year = await freshYear();
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  it("18. a flagged pair appears with both Items and its raising quote; keep-both review clears it", async () => {
    const customer = await makeCustomer();
    const t = tag();
    const { q2, first, second } = await pairViaQuotes(customer.id, year, `Dup Base ${t}`, `Dup Bases ${t}`);
    const entries = await listPossibleDuplicates();
    const entry = entries.find((e) => e.hostItemId === second.id && e.otherItemId === first.id);
    expect(entry).toBeDefined();
    expect(entry!.hostItem.name).toBe(second.name);
    expect(entry!.otherItem.name).toBe(first.name);
    expect(entry!.newerItemId).toBe(second.id);
    expect(entry!.source.quoteId).toBe(q2.id);
    expect(entry!.source.quoteNumber).toBe(q2.number);

    await reviewDuplicatePair(second.id, first.id, "keep-both", admin.id);
    const after = await listPossibleDuplicates();
    expect(after.find((e) => e.hostItemId === second.id && e.otherItemId === first.id)).toBeUndefined();
  });

  it("18b. deactivating the duplicate from the list clears the entry and leaves stored quote lines intact", async () => {
    const customer = await makeCustomer();
    const t = tag();
    const { q2, first, second } = await pairViaQuotes(customer.id, year, `Dup Kill ${t}`, `Dup Kills ${t}`);
    const entries = await listPossibleDuplicates();
    expect(entries.find((e) => e.hostItemId === second.id)).toBeDefined();

    await setItemActive(second.id, false, admin.id);
    await reviewDuplicatePair(second.id, first.id, "deactivated", admin.id);
    const after = await listPossibleDuplicates();
    expect(after.find((e) => e.hostItemId === second.id && e.otherItemId === first.id)).toBeUndefined();

    const stored = await db.quoteItem.findFirstOrThrow({ where: { quoteId: q2.id, removedAt: null } });
    expect(stored.itemId).toBe(second.id);
    expect(stored.description).toBe(second.name);
  });

  it("19. entries are per-pair; a reviewed pair is not re-flagged; an ingestion-sourced entry names its batch", async () => {
    const customer = await makeCustomer();
    const t = tag();
    const name = `Triple Match ${t}`;
    const mk = (createdAt: Date) => db.item.create({ data: { name, unit: "pc", kind: "GOODS", createdAt } });
    const b = await mk(new Date(Date.UTC(2020, 0, 1)));
    const c = await mk(new Date(Date.UTC(2021, 0, 1)));
    const d = await mk(new Date(Date.UTC(2022, 0, 1)));

    await createQuote(quoteInput(customer.id, year, { items: [line(name)] }), admin);
    let entries = await listPossibleDuplicates();
    const pairBC = entries.find((e) => e.hostItemId === b.id && e.otherItemId === c.id);
    const pairBD = entries.find((e) => e.hostItemId === b.id && e.otherItemId === d.id);
    expect(pairBC).toBeDefined();
    expect(pairBD).toBeDefined();

    // Reviewing one pair leaves the marker row's other pair listed.
    await reviewDuplicatePair(b.id, c.id, "keep-both", admin.id);
    entries = await listPossibleDuplicates();
    expect(entries.find((e) => e.hostItemId === b.id && e.otherItemId === c.id)).toBeUndefined();
    expect(entries.find((e) => e.hostItemId === b.id && e.otherItemId === d.id)).toBeDefined();

    // A later save touching the same key writes no new marker for the
    // reviewed pair (suppression is durable, keyed by the unordered pair).
    const markerCount = () =>
      db.auditLog.count({
        where: { entityType: "Item", entityId: b.id },
      });
    const beforeCount = await markerCount();
    const again = await createQuote(quoteInput(customer.id, year, { items: [line(name)] }), admin);
    void again;
    const rows = await db.auditLog.findMany({ where: { entityType: "Item", entityId: b.id } });
    const cMentions = rows.filter((r) => {
      const after = r.after as { possibleDuplicateOf?: { id: string }[] } | null;
      return (after?.possibleDuplicateOf ?? []).some((m) => m.id === c.id);
    });
    expect(cMentions).toHaveLength(1);
    // The unreviewed pair (B, D) IS flagged again by the same save — the
    // suppression filters per pair, not per marker row.
    const dMentions = rows.filter((r) => {
      const after = r.after as { possibleDuplicateOf?: { id: string }[] } | null;
      return (after?.possibleDuplicateOf ?? []).some((m) => m.id === d.id);
    });
    expect(dMentions).toHaveLength(2);
    expect(await markerCount()).toBeGreaterThanOrEqual(beforeCount);

    // An ingestion-sourced marker (written by hand here — the read side is
    // this build's contract) names its batch as the raising source.
    const host = await db.item.create({ data: { name: `Ingest Host ${t}`, unit: "pc", kind: "GOODS" } });
    const other = await db.item.create({ data: { name: `Ingest Hosts ${t}`, unit: "pc", kind: "GOODS" } });
    await db.auditLog.create({
      data: {
        userId: null,
        entityType: "Item",
        entityId: host.id,
        action: "update",
        after: {
          possibleDuplicateOf: [{ id: other.id, name: other.name }],
          possibleDuplicateSource: { ingestionBatchId: `batch-${t}` },
        },
      },
    });
    entries = await listPossibleDuplicates();
    const ingestEntry = entries.find((e) => e.hostItemId === host.id && e.otherItemId === other.id);
    expect(ingestEntry).toBeDefined();
    expect(ingestEntry!.source.ingestionBatchId).toBe(`batch-${t}`);
  });

  it("22. auto-clear on read: deactivating one side outside the list hides the entry and writes no review row", async () => {
    const customer = await makeCustomer();
    const t = tag();
    const { first, second } = await pairViaQuotes(customer.id, year, `Auto Clear ${t}`, `Auto Clears ${t}`);
    let entries = await listPossibleDuplicates();
    expect(entries.find((e) => e.hostItemId === second.id && e.otherItemId === first.id)).toBeDefined();

    await setItemActive(first.id, false, admin.id);
    entries = await listPossibleDuplicates();
    expect(entries.find((e) => e.hostItemId === second.id && e.otherItemId === first.id)).toBeUndefined();
    entries = await listPossibleDuplicates();
    expect(entries.find((e) => e.hostItemId === second.id && e.otherItemId === first.id)).toBeUndefined();

    const reviews = await db.auditLog.findMany({ where: { entityType: "Item", entityId: second.id } });
    const reviewRows = reviews.filter((r) => {
      const after = r.after as { duplicatePairReviewed?: unknown } | null;
      return after?.duplicatePairReviewed != null;
    });
    expect(reviewRows).toHaveLength(0);
  });
});
