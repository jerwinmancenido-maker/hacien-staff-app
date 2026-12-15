// Typed quote products become Items on save (auto-Item plan, SETTLED
// 2026-12-12, rev 5): the §1 exact-match resolver in the quote service,
// §2 create + flag, §3 drawer-as-enrichment, §4 lot components, §5
// auto-draft, §7 migration-on-touch. Test numbers mirror plan §10.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});
import { db } from "@/lib/db";
import { copyQuote, createQuote, markQuoteLost, updateQuote, type DocActor } from "@/lib/services/quotes";
import type { ResolutionNotice } from "@/lib/quotes/catalog-resolution";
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

const noticesOf = (q: unknown): ResolutionNotice[] =>
  (q as { resolutionNotices: ResolutionNotice[] }).resolutionNotices ?? [];

async function storedLines(quoteId: string) {
  return db.quoteItem.findMany({
    where: { quoteId, removedAt: null },
    orderBy: { sortOrder: "asc" },
    include: { components: { where: { removedAt: null }, orderBy: { sortOrder: "asc" } } },
  });
}

async function itemByName(name: string) {
  return db.item.findFirst({ where: { name }, orderBy: { createdAt: "asc" } });
}

async function itemCountByName(name: string) {
  return db.item.count({ where: { name } });
}

describe.skipIf(!env.hasDb)("quote auto-Item resolution (db)", () => {
  let admin: DocActor;
  let year: number;

  beforeAll(async () => {
    admin = await makeUser("costs");
    year = await freshYear();
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  it("1. a typed goods line and a typed services line each create an Item on save (create + update paths)", async () => {
    const customer = await makeCustomer();
    const t = tag();
    const goodsName = `Auto Widget ${t}`;
    const svcName = `Auto Service ${t}`;
    const q = await createQuote(
      quoteInput(customer.id, year, {
        items: [
          line(goodsName, { unitPrice: "1500" }),
          line(svcName, { kind: "SERVICES", unit: "lot", unitPrice: "8000" }),
        ],
      }),
      admin,
    );
    const rows = await storedLines(q.id);
    expect(rows).toHaveLength(2);
    const goods = await itemByName(goodsName);
    const svc = await itemByName(svcName);
    expect(goods).not.toBeNull();
    expect(svc).not.toBeNull();
    expect(goods!.kind).toBe("GOODS");
    expect(goods!.unit).toBe("pc");
    expect(goods!.defaultUnitPrice?.toFixed(2)).toBe("1500.00");
    expect(svc!.kind).toBe("SERVICES");
    expect(rows[0]!.itemId).toBe(goods!.id);
    expect(rows[1]!.itemId).toBe(svc!.id);

    // Update path: a fresh typed line added on edit resolves in that save.
    const t2 = tag();
    const addedName = `Auto Added ${t2}`;
    const current = await storedLines(q.id);
    await updateQuote(
      q.id,
      quoteInput(customer.id, year, {
        items: [
          ...current.map((r) => ({
            id: r.id,
            description: r.description,
            kind: r.kind,
            qty: String(r.qty),
            unit: r.unit,
            supplierId: r.supplierId,
            supplierUnitCost: String(r.supplierUnitCost),
            unitPrice: String(r.unitPrice),
            itemId: r.itemId,
          })),
          line(addedName),
        ] as Line[],
      }),
      admin,
    );
    const after = await storedLines(q.id);
    const added = await itemByName(addedName);
    expect(added).not.toBeNull();
    expect(after.find((r) => r.description === addedName)!.itemId).toBe(added!.id);
  });

  it("2. exact match (normalised name + kind + unit) links and creates nothing; a different unit creates", async () => {
    const customer = await makeCustomer();
    const t = tag();
    const name = `Exact Widget ${t}`;
    const existing = await db.item.create({ data: { name, unit: "pc", kind: "GOODS" } });
    const before = await itemCountByName(name);
    const q = await createQuote(
      quoteInput(customer.id, year, { items: [line(`  exact   widget ${t} `, { unit: "PC" })] }),
      admin,
    );
    const rows = await storedLines(q.id);
    expect(rows[0]!.itemId).toBe(existing.id);
    expect(await itemCountByName(name)).toBe(before);

    const q2 = await createQuote(
      quoteInput(customer.id, year, { items: [line(name, { unit: "box" })] }),
      admin,
    );
    const rows2 = await storedLines(q2.id);
    expect(rows2[0]!.itemId).not.toBe(existing.id);
    expect(rows2[0]!.itemId).not.toBeNull();
    expect(await itemCountByName(name)).toBe(before + 1);
  });

  it("3. the same product typed twice in one save resolves to one Item", async () => {
    const customer = await makeCustomer();
    const name = `Twin Line ${tag()}`;
    const q = await createQuote(
      quoteInput(customer.id, year, { items: [line(name), line(name, { qty: "3" })] }),
      admin,
    );
    const rows = await storedLines(q.id);
    expect(rows[0]!.itemId).not.toBeNull();
    expect(rows[0]!.itemId).toBe(rows[1]!.itemId);
    expect(await itemCountByName(name)).toBe(1);
  });

  it("4. a near-match creates + flags (notice + audit marker), never blocks, never links", async () => {
    const customer = await makeCustomer();
    const t = tag();
    const existing = await db.item.create({ data: { name: `MAPP Gas 14.1 oz ${t}`, unit: "can", kind: "GOODS" } });
    const typed = `MAPP Gas 14.1oz ${t}`;
    const q = await createQuote(quoteInput(customer.id, year, { items: [line(typed, { unit: "can" })] }), admin);
    const rows = await storedLines(q.id);
    const created = await itemByName(typed);
    expect(created).not.toBeNull();
    expect(rows[0]!.itemId).toBe(created!.id);
    expect(rows[0]!.itemId).not.toBe(existing.id);
    const notices = noticesOf(q).filter((n) => n.kind === "possible-duplicate");
    expect(notices).toHaveLength(1);
    expect(notices[0]!.message).toContain(typed);
    expect(notices[0]!.message).toContain(existing.name);
    const audit = await db.auditLog.findFirst({
      where: { entityType: "Item", entityId: created!.id, action: "create" },
    });
    const after = audit!.after as { possibleDuplicateOf?: { id: string; name: string }[] };
    expect(after.possibleDuplicateOf).toEqual([{ id: existing.id, name: existing.name }]);
  });

  it("5. the duplicate-SKU hard stop fires only via a drawer SKU; enrichment writes only onto created Items", async () => {
    const customer = await makeCustomer();
    const t = tag();
    const sku = `SKU-HS-${t}`;
    const holder = await db.item.create({ data: { name: `Holder Product ${t}`, unit: "pc", kind: "GOODS", sku } });

    // Drawer SKU held by another Item -> hard stop naming the holder; nothing saves.
    await expect(
      createQuote(
        quoteInput(customer.id, year, {
          items: [line(`Other Product ${t}`, { newCatalog: { brand: null, model: null, category: null, sku, details: null } })],
        }),
        admin,
      ),
    ).rejects.toThrow(new RegExp(`SKU ${sku} is already used by`));
    expect(await itemByName(`Other Product ${t}`)).toBeNull();

    // Three-way: name matches A, drawer SKU held by B -> hard stop naming B.
    const a = await db.item.create({ data: { name: `Three Way A ${t}`, unit: "pc", kind: "GOODS" } });
    await expect(
      createQuote(
        quoteInput(customer.id, year, {
          items: [line(a.name, { newCatalog: { brand: null, model: null, category: null, sku, details: null } })],
        }),
        admin,
      ),
    ).rejects.toThrow(new RegExp(holder.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

    // A SKU-less typed line can never trigger the stop (same name as the
    // holder, different unit -> creates its own Item).
    const q = await createQuote(
      quoteInput(customer.id, year, { items: [line(holder.name, { unit: "box" })] }),
      admin,
    );
    const rows = await storedLines(q.id);
    expect(rows[0]!.itemId).not.toBe(holder.id);
    expect(rows[0]!.itemId).not.toBeNull();

    // Enrichment writes onto the Item the line creates.
    const t2 = tag();
    const enriched = await createQuote(
      quoteInput(customer.id, year, {
        items: [
          line(`Enriched Product ${t2}`, {
            newCatalog: { brand: "Acme", model: null, category: null, sku: `SKU-EN-${t2}`, details: null },
          }),
        ],
      }),
      admin,
    );
    const createdItem = await itemByName(`Enriched Product ${t2}`);
    expect(createdItem!.brand).toBe("Acme");
    expect(createdItem!.sku).toBe(`SKU-EN-${t2}`);
    expect((await storedLines(enriched.id))[0]!.itemId).toBe(createdItem!.id);

    // Enrichment never overwrites a linked Item: a line that links by name
    // keeps the existing Item's fields even when the drawer carries others.
    const t3 = tag();
    const existingItem = await db.item.create({
      data: { name: `Keep Fields ${t3}`, unit: "pc", kind: "GOODS", brand: "OldBrand" },
    });
    const linkQ = await createQuote(
      quoteInput(customer.id, year, {
        items: [
          line(existingItem.name, {
            newCatalog: { brand: "NewBrand", model: null, category: null, sku: null, details: null },
          }),
        ],
      }),
      admin,
    );
    expect((await storedLines(linkQ.id))[0]!.itemId).toBe(existingItem.id);
    const reread = await db.item.findUniqueOrThrow({ where: { id: existingItem.id } });
    expect(reread.brand).toBe("OldBrand");
  });

  it("6. lot components resolve like lines, and component Items hold no selling price", async () => {
    const customer = await makeCustomer();
    const t = tag();
    const compName = `Lot Part ${t}`;
    const linkName = `Lot Linked Part ${t}`;
    const linked = await db.item.create({ data: { name: linkName, unit: "pc", kind: "GOODS", defaultUnitPrice: "50" } });
    const q = await createQuote(
      quoteInput(customer.id, year, {
        items: [
          line(`Bundle ${t}`, {
            isLot: true,
            kind: "SERVICES",
            unit: "lot",
            unitPrice: "5000",
            components: [
              { id: null, itemId: null, description: compName, qty: "2", unit: "pc", supplierId: null, unitCost: "700" },
              { id: null, itemId: null, description: linkName, qty: "1", unit: "pc", supplierId: null, unitCost: "300" },
            ],
          }),
        ],
      }),
      admin,
    );
    const rows = await storedLines(q.id);
    expect(rows[0]!.components).toHaveLength(2);
    const created = await itemByName(compName);
    expect(created).not.toBeNull();
    expect(created!.kind).toBe("GOODS");
    // Cost never becomes a selling price: the component's 700 cost is not
    // on the Item, and no default price is set at all.
    expect(created!.defaultUnitPrice).toBeNull();
    expect(rows[0]!.components[0]!.itemId).toBe(created!.id);
    expect(rows[0]!.components[1]!.itemId).toBe(linked.id);
  });

  it("7. migration-on-touch: the first edit of a legacy quote resolves all its lines; a never-edited quote is untouched", async () => {
    const customer = await makeCustomer();
    const t = tag();
    const nameA = `Legacy A ${t}`;
    const nameB = `Legacy B ${t}`;
    const q = await createQuote(quoteInput(customer.id, year, { items: [line(nameA), line(nameB)] }), admin);
    // Surgery: rewind the stored lines to the pre-change legacy state.
    await db.quoteItem.updateMany({ where: { quoteId: q.id }, data: { itemId: null } });

    const untouched = await createQuote(quoteInput(customer.id, year, { items: [line(`Legacy Idle ${t}`)] }), admin);
    await db.quoteItem.updateMany({ where: { quoteId: untouched.id }, data: { itemId: null } });
    await markQuoteLost(untouched.id, admin);
    const idleRows = await storedLines(untouched.id);
    expect(idleRows[0]!.itemId).toBeNull();

    const current = await storedLines(q.id);
    await updateQuote(
      q.id,
      quoteInput(customer.id, year, {
        items: current.map((r) => ({
          id: r.id,
          description: r.description,
          kind: r.kind,
          qty: String(r.qty),
          unit: r.unit,
          supplierId: r.supplierId,
          supplierUnitCost: String(r.supplierUnitCost),
          unitPrice: String(r.unitPrice),
          itemId: r.itemId,
        })) as Line[],
      }),
      admin,
    );
    const after = await storedLines(q.id);
    expect(after.every((r) => r.itemId !== null)).toBe(true);
  });

  it("9. a quote-created GOODS Item gets its hidden catalogue draft; a SERVICES Item gets none", async () => {
    const customer = await makeCustomer();
    const t = tag();
    const q = await createQuote(
      quoteInput(customer.id, year, {
        items: [line(`Draft Goods ${t}`), line(`Draft Service ${t}`, { kind: "SERVICES", unit: "lot" })],
      }),
      admin,
    );
    void q;
    const goods = await itemByName(`Draft Goods ${t}`);
    const svc = await itemByName(`Draft Service ${t}`);
    const draft = await db.storeCatalogueItem.findUnique({ where: { itemId: goods!.id } });
    expect(draft).not.toBeNull();
    expect(draft!.showOnWebsite).toBe(false);
    expect(await db.storeCatalogueItem.findUnique({ where: { itemId: svc!.id } })).toBeNull();
  });

  it("10. a description over 191 characters stays text: no create, no link, no block, named in the notice", async () => {
    const customer = await makeCustomer();
    const t = tag();
    const longDesc = `Long product ${t} ${"x".repeat(200)}`;
    expect(longDesc.trim().length).toBeGreaterThan(191);
    const q = await createQuote(quoteInput(customer.id, year, { items: [line(longDesc)] }), admin);
    const rows = await storedLines(q.id);
    expect(rows[0]!.itemId).toBeNull();
    expect(await db.item.findFirst({ where: { name: longDesc.trim() } })).toBeNull();
    const notices = noticesOf(q).filter((n) => n.kind === "over-191");
    expect(notices).toHaveLength(1);
    expect(notices[0]!.message).toContain("191");

    // A component over 191 behaves the same.
    const q2 = await createQuote(
      quoteInput(customer.id, year, {
        items: [
          line(`Bundle Long ${t}`, {
            isLot: true,
            kind: "SERVICES",
            unit: "lot",
            unitPrice: "5000",
            components: [{ id: null, itemId: null, description: longDesc, qty: "1", unit: "pc", supplierId: null, unitCost: "10" }],
          }),
        ],
      }),
      admin,
    );
    const rows2 = await storedLines(q2.id);
    expect(rows2[0]!.components[0]!.itemId).toBeNull();
    expect(noticesOf(q2).filter((n) => n.kind === "over-191")).toHaveLength(1);

    // An existing quote carrying a long line edits and saves with the long
    // line still unlinked.
    const current = await storedLines(q.id);
    await updateQuote(
      q.id,
      quoteInput(customer.id, year, {
        items: current.map((r) => ({
          id: r.id,
          description: r.description,
          kind: r.kind,
          qty: String(r.qty),
          unit: r.unit,
          supplierId: r.supplierId,
          supplierUnitCost: String(r.supplierUnitCost),
          unitPrice: "2222",
          itemId: r.itemId,
        })) as Line[],
      }),
      admin,
    );
    expect((await storedLines(q.id))[0]!.itemId).toBeNull();
  });

  it("11. multiple matches link to the earliest-created and flag the rest; an inactive-only match creates fresh + flags the twin", async () => {
    const customer = await makeCustomer();
    const t = tag();
    const name = `Multi Match ${t}`;
    const earlier = await db.item.create({
      data: { name, unit: "pc", kind: "GOODS", createdAt: new Date(Date.UTC(2020, 0, 1)) },
    });
    const later = await db.item.create({
      data: { name, unit: "pc", kind: "GOODS", createdAt: new Date(Date.UTC(2021, 0, 1)) },
    });
    const q = await createQuote(quoteInput(customer.id, year, { items: [line(name)] }), admin);
    const rows = await storedLines(q.id);
    expect(rows[0]!.itemId).toBe(earlier.id);
    expect(noticesOf(q).filter((n) => n.kind === "multi-match")).toHaveLength(1);
    const marker = await db.auditLog.findFirst({
      where: { entityType: "Item", entityId: earlier.id },
      orderBy: { at: "desc" },
    });
    const mAfter = marker!.after as { possibleDuplicateOf?: { id: string }[] };
    expect(mAfter.possibleDuplicateOf?.map((m) => m.id)).toContain(later.id);

    // Inactive-only match: creates a fresh Item; the inactive twin is
    // flagged; the inactive Item is never linked or reactivated.
    const t2 = tag();
    const ghostName = `Ghost Match ${t2}`;
    const ghost = await db.item.create({ data: { name: ghostName, unit: "pc", kind: "GOODS", active: false } });
    const q2 = await createQuote(quoteInput(customer.id, year, { items: [line(ghostName)] }), admin);
    const rows2 = await storedLines(q2.id);
    expect(rows2[0]!.itemId).not.toBe(ghost.id);
    expect(rows2[0]!.itemId).not.toBeNull();
    const ghostAfter = await db.item.findUniqueOrThrow({ where: { id: ghost.id } });
    expect(ghostAfter.active).toBe(false);
    const createdAudit = await db.auditLog.findFirst({
      where: { entityType: "Item", entityId: rows2[0]!.itemId!, action: "create" },
    });
    const cAfter = createdAudit!.after as { possibleDuplicateOf?: { id: string }[] };
    expect(cAfter.possibleDuplicateOf?.map((m) => m.id)).toContain(ghost.id);
  });

  it("12. a lot line itself never resolves — its stored itemId is null even when a picked line becomes a lot", async () => {
    const customer = await makeCustomer();
    const t = tag();
    const picked = await db.item.create({ data: { name: `Picked Thing ${t}`, unit: "pc", kind: "GOODS" } });
    const q = await createQuote(
      quoteInput(customer.id, year, { items: [line(picked.name, { itemId: picked.id })] }),
      admin,
    );
    const rows = await storedLines(q.id);
    expect(rows[0]!.itemId).toBe(picked.id);
    // Convert the picked line into a lot before the next save.
    await updateQuote(
      q.id,
      quoteInput(customer.id, year, {
        items: [
          line(picked.name, {
            id: rows[0]!.id,
            itemId: picked.id,
            isLot: true,
            unitPrice: "9000",
            components: [
              { id: null, itemId: null, description: `Inner Part ${t}`, qty: "1", unit: "pc", supplierId: null, unitCost: "100" },
            ],
          }),
        ],
      }),
      admin,
    );
    const after = await storedLines(q.id);
    expect(after[0]!.isLot).toBe(true);
    expect(after[0]!.itemId).toBeNull();
    expect(after[0]!.components[0]!.itemId).not.toBeNull();
  });

  it("13. a retyped linked row drops its link at save and resolves fresh; an unchanged picked row keeps its link", async () => {
    const customer = await makeCustomer();
    const t = tag();
    const original = await db.item.create({ data: { name: `Original Pick ${t}`, unit: "pc", kind: "GOODS" } });
    const q = await createQuote(
      quoteInput(customer.id, year, { items: [line(original.name, { itemId: original.id })] }),
      admin,
    );
    const rows = await storedLines(q.id);
    const newName = `Retyped Product ${t}`;
    const updated = await updateQuote(
      q.id,
      quoteInput(customer.id, year, {
        items: [
          {
            id: rows[0]!.id,
            description: newName,
            kind: "GOODS",
            qty: "1",
            unit: "pc",
            supplierId: null,
            supplierUnitCost: "0",
            unitPrice: "1000",
            itemId: original.id,
          } as Line,
        ],
      }),
      admin,
    );
    const after = await storedLines(q.id);
    const created = await itemByName(newName);
    expect(created).not.toBeNull();
    expect(after[0]!.itemId).toBe(created!.id);
    const dropNotices = noticesOf(updated).filter((n) => n.kind === "link-dropped");
    expect(dropNotices).toHaveLength(1);
    expect(dropNotices[0]!.message).toContain(newName);

    // Unchanged text: the link stands, nothing is created, no notice.
    const q2 = await createQuote(
      quoteInput(customer.id, year, { items: [line(original.name, { itemId: original.id, unitPrice: "1200" })] }),
      admin,
    );
    const rows2 = await storedLines(q2.id);
    const updated2 = await updateQuote(
      q2.id,
      quoteInput(customer.id, year, {
        items: [
          {
            id: rows2[0]!.id,
            description: original.name,
            kind: "GOODS",
            qty: "2",
            unit: "pc",
            supplierId: null,
            supplierUnitCost: "0",
            unitPrice: "1300",
            itemId: original.id,
          } as Line,
        ],
      }),
      admin,
    );
    expect((await storedLines(q2.id))[0]!.itemId).toBe(original.id);
    expect(noticesOf(updated2).filter((n) => n.kind === "link-dropped")).toHaveLength(0);
  });

  it("14. copy resolves at copy time: a legacy copy is born linked/created; a resolved copy keeps its links", async () => {
    const customer = await makeCustomer();
    const t = tag();
    const name = `Copy Source ${t}`;
    const q = await createQuote(quoteInput(customer.id, year, { items: [line(name)] }), admin);
    const resolvedRows = await storedLines(q.id);
    const copyResolved = await copyQuote(q.id, admin, 1);
    expect((await storedLines(copyResolved.id))[0]!.itemId).toBe(resolvedRows[0]!.itemId);

    // Legacy: rewind links, then copy — the copy resolves its lines.
    await db.quoteItem.updateMany({ where: { quoteId: q.id }, data: { itemId: null } });
    const copyLegacy = await copyQuote(q.id, admin, 1);
    const copyRows = await storedLines(copyLegacy.id);
    expect(copyRows[0]!.itemId).not.toBeNull();
  });

  it("15. removed lines never resolve: a line dropped in an edit, and an already-removed stored line, create nothing", async () => {
    const customer = await makeCustomer();
    const t = tag();
    const keepName = `Keep Line ${t}`;
    const dropName = `Drop Line ${t}`;
    const q = await createQuote(
      quoteInput(customer.id, year, { items: [line(keepName), line(dropName)] }),
      admin,
    );
    const rows = await storedLines(q.id);
    const dropRow = rows.find((r) => r.description === dropName)!;
    const dropItem = await itemByName(dropName);
    expect(dropItem).not.toBeNull();
    // Rewind the dropped line to legacy state and retire its Item under a
    // different name, so any later resolution of that line is visible.
    await db.quoteItem.update({ where: { id: dropRow.id }, data: { itemId: null } });
    await db.item.update({ where: { id: dropItem!.id }, data: { name: `Renamed Away ${t}` } });

    const keepRow = rows.find((r) => r.description === keepName)!;
    await updateQuote(
      q.id,
      quoteInput(customer.id, year, {
        items: [
          {
            id: keepRow.id,
            description: keepName,
            kind: "GOODS",
            qty: "1",
            unit: "pc",
            supplierId: null,
            supplierUnitCost: "0",
            unitPrice: "1100",
            itemId: keepRow.itemId,
          } as Line,
        ],
      }),
      admin,
    );
    expect(await itemByName(dropName)).toBeNull();
    const storedDrop = await db.quoteItem.findUniqueOrThrow({ where: { id: dropRow.id } });
    expect(storedDrop.removedAt).not.toBeNull();
    expect(storedDrop.itemId).toBeNull();
  });

  it("16. concurrent saves of the same new product both succeed; a committed twin flags the later create", async () => {
    const customer = await makeCustomer();
    const t = tag();
    const name = `Race Product ${t}`;
    const [qa, qb] = await Promise.all([
      createQuote(quoteInput(customer.id, year, { items: [line(name)] }), admin),
      createQuote(quoteInput(customer.id, year, { items: [line(name)] }), admin),
    ]);
    expect(qa.id).not.toBe(qb.id);
    // §1 sanctions both concurrent outcomes, and which one a run lands
    // on is scheduler timing: strictly-overlapping transactions both
    // create (the later create is then flagged, proven deterministically
    // by the sequential twin case below); a transaction whose match
    // check runs after the other committed — including after a
    // transaction retry — simply links, the ordinary exact-match path.
    // What must never happen: a failed save or an unflagged duplicate.
    const raceCount = await itemCountByName(name);
    expect([1, 2]).toContain(raceCount);
    if (raceCount === 1) {
      const only = await itemByName(name);
      expect((await storedLines(qa.id))[0]!.itemId).toBe(only!.id);
      expect((await storedLines(qb.id))[0]!.itemId).toBe(only!.id);
    }

    const first = await createQuote(
      quoteInput(customer.id, year, { items: [line(`Twin Flag ${t}`)] }),
      admin,
    );
    const firstItem = await itemByName(`Twin Flag ${t}`);
    expect((await storedLines(first.id))[0]!.itemId).toBe(firstItem!.id);
    const second = await createQuote(
      quoteInput(customer.id, year, { items: [line(`Twin Flags ${t}`)] }),
      admin,
    );
    const secondItem = await itemByName(`Twin Flags ${t}`);
    expect(secondItem).not.toBeNull();
    const audit = await db.auditLog.findFirst({
      where: { entityType: "Item", entityId: secondItem!.id, action: "create" },
    });
    const after = audit!.after as { possibleDuplicateOf?: { id: string }[] };
    expect(after.possibleDuplicateOf?.map((m) => m.id)).toContain(firstItem!.id);
    expect(noticesOf(second).filter((n) => n.kind === "possible-duplicate")).toHaveLength(1);
  });

  it("17. a failure mid-resolution rolls the whole save back — no orphan Item persists", async () => {
    const customer = await makeCustomer();
    const t = tag();
    const sku = `SKU-RB-${t}`;
    await db.item.create({ data: { name: `Rollback Holder ${t}`, unit: "pc", kind: "GOODS", sku } });
    const orphanName = `Orphan Product ${t}`;
    await expect(
      createQuote(
        quoteInput(customer.id, year, {
          items: [
            line(orphanName),
            line(`Blocker Product ${t}`, {
              newCatalog: { brand: null, model: null, category: null, sku, details: null },
            }),
          ],
        }),
        admin,
      ),
    ).rejects.toThrow(/already used by/);
    expect(await itemByName(orphanName)).toBeNull();
    expect(await db.quote.count({ where: { customerId: customer.id } })).toBe(0);
  });
});
