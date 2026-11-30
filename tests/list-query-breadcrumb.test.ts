// Finding 1362 (wave-2 F-9): list query state (?q=, ?status=, ?page=) must
// survive the return from a record page — the sidebar item and the
// breadcrumb trail carry the list's last query back via one shared memory.
import { describe, expect, it, beforeEach } from "vitest";

const ID = "cmvuh5exf000k3yhw1v604o62";

class MemoryStorage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  clear() {
    this.map.clear();
  }
}

describe("list query memory (finding 1362)", () => {
  beforeEach(() => {
    (globalThis as { sessionStorage?: unknown }).sessionStorage = new MemoryStorage();
  });

  it("record -> read round-trips per path, and a bare visit clears the entry", async () => {
    const { recordListQuery, readListQueryMemory } = await import("@/components/Sidebar");
    recordListQuery("/sales-orders", "q=SO-2026-002");
    recordListQuery("/quotes", "q=acme&status=DRAFT&page=2");
    expect(readListQueryMemory()).toEqual({
      "/sales-orders": "q=SO-2026-002",
      "/quotes": "q=acme&status=DRAFT&page=2",
    });
    recordListQuery("/sales-orders", "");
    expect(readListQueryMemory()).toEqual({ "/quotes": "q=acme&status=DRAFT&page=2" });
  });

  it("listQueryHref re-attaches the remembered query, bare when none", async () => {
    const { listQueryHref } = await import("@/components/Sidebar");
    const memory = { "/sales-orders": "q=SO-2026-002" };
    expect(listQueryHref("/sales-orders", memory)).toBe("/sales-orders?q=SO-2026-002");
    expect(listQueryHref("/customers", memory)).toBe("/customers");
    expect(listQueryHref("/sales-orders", {})).toBe("/sales-orders");
  });

  it("no storage (SSR) degrades to bare hrefs, never throws", async () => {
    (globalThis as { sessionStorage?: unknown }).sessionStorage = undefined;
    const { recordListQuery, readListQueryMemory, listQueryHref } = await import("@/components/Sidebar");
    expect(() => recordListQuery("/quotes", "q=x")).not.toThrow();
    expect(readListQueryMemory()).toEqual({});
    expect(listQueryHref("/quotes", readListQueryMemory())).toBe("/quotes");
  });
});

describe("breadcrumb trail hrefs (finding 1362)", () => {
  it("record page: the list segment links to the list, the record is the tail", async () => {
    const { breadcrumbTrailForPath } = await import("@/components/Sidebar");
    expect(breadcrumbTrailForPath(`/sales-orders/${ID}`, "SO-2026-0021")).toEqual([
      { label: "Sales Orders", href: "/sales-orders" },
      { label: "SO-2026-0021", href: `/sales-orders/${ID}` },
    ]);
  });

  it("nested list: every ancestor segment carries its cumulative path", async () => {
    const { breadcrumbTrailForPath } = await import("@/components/Sidebar");
    expect(breadcrumbTrailForPath(`/billing/billings/${ID}`)).toEqual([
      { label: "Billing & Collections", href: "/billing" },
      { label: "Billings", href: "/billing/billings" },
    ]);
  });

  it("tax special cases keep their settled labels and paths", async () => {
    const { breadcrumbTrailForPath } = await import("@/components/Sidebar");
    expect(breadcrumbTrailForPath("/books/tax/calendar")).toEqual([
      { label: "Books", href: "/books" },
      { label: "Tax calendar", href: "/books/tax/calendar" },
    ]);
    expect(breadcrumbTrailForPath("/books/tax/income")).toEqual([
      { label: "Books", href: "/books" },
      { label: "Tax worksheets", href: "/books/tax" },
      { label: "1701Q", href: "/books/tax/income" },
    ]);
  });

  it("trail labels always equal breadcrumbLabelsForPath (one label source)", async () => {
    const { breadcrumbTrailForPath, breadcrumbLabelsForPath } = await import("@/components/Sidebar");
    const paths: [string, string?][] = [
      ["/"],
      ["/customers"],
      [`/customers/${ID}`, "Acme Corp"],
      [`/quotes/${ID}`],
      [`/sales-orders/${ID}`, "SO-2026-0021"],
      [`/sales-orders/${ID}/edit`, "SO-2026-0021"],
      [`/billing/collections/${ID}`],
      ["/books/tax/calendar"],
      ["/books/tax/ewt-withheld"],
      ["/contacts"],
    ];
    for (const [path, label] of paths) {
      expect(
        breadcrumbTrailForPath(path, label).map((e) => e.label),
        path,
      ).toEqual(breadcrumbLabelsForPath(path, label));
    }
  });
});

describe("contacts nav entry (finding 1363)", () => {
  it("the sidebar source carries Contacts beside Customers in MAIN", async () => {
    const fs = await import("node:fs");
    const src = fs.readFileSync(new URL("../src/components/Sidebar.tsx", import.meta.url), "utf8");
    const customersAt = src.indexOf('{ href: "/customers", label: "Customers"');
    const contactsAt = src.indexOf('{ href: "/contacts", label: "Contacts"');
    const suppliersAt = src.indexOf('{ href: "/suppliers", label: "Suppliers"');
    expect(customersAt).toBeGreaterThan(-1);
    expect(contactsAt).toBeGreaterThan(customersAt);
    expect(suppliersAt).toBeGreaterThan(contactsAt);
  });
});

describe("in-page list-return links (finding 1362 census)", () => {
  it("the five bare list-return links go through ListQueryLink; items/history keeps its explicit tab href", async () => {
    const fs = await import("node:fs");
    const read = (rel: string) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");
    const covered: [string, string][] = [
      ["../src/app/(app)/items/[id]/page.tsx", '<ListQueryLink className="btn secondary" href="/items">'],
      ["../src/app/(app)/items/compare/page.tsx", '<ListQueryLink className="btn secondary" href="/items">'],
      ["../src/app/(app)/items/import/page.tsx", '<ListQueryLink href="/items">Back to items</ListQueryLink>'],
      ["../src/app/(app)/sales-orders/aging/page.tsx", '<ListQueryLink className="btn secondary" href="/sales-orders">'],
      ["../src/app/(app)/sales-orders/dispatch/page.tsx", '<ListQueryLink className="btn secondary" href="/sales-orders">'],
    ];
    for (const [rel, needle] of covered) {
      expect(read(rel), rel).toContain(needle);
    }
    // The history page's return carries its own state (the history tab) by design.
    expect(read("../src/app/(app)/items/history/page.tsx")).toContain('href="/items?tab=history"');
  });
});
