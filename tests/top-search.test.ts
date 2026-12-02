import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  TOP_SEARCH_GROUP_LIMIT,
  TOP_SEARCH_MIN_Q,
  mergeReceivingSearchRows,
  normalizeTopSearchQuery,
  receivingSeeAllHref,
  takeTopSearchHits,
  topSearchListHref,
} from "@/lib/search/top-search";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

describe("top search query length", () => {
  it("requires at least 2 non-space characters", () => {
    expect(TOP_SEARCH_MIN_Q).toBe(2);
    expect(normalizeTopSearchQuery("")).toBeNull();
    expect(normalizeTopSearchQuery(" ")).toBeNull();
    expect(normalizeTopSearchQuery("a")).toBeNull();
    expect(normalizeTopSearchQuery(" a ")).toBeNull();
    expect(normalizeTopSearchQuery("ab")).toBe("ab");
    expect(normalizeTopSearchQuery("  QT-1  ")).toBe("QT-1");
  });

  it("coerces string[] searchParams (first value) and ignores non-strings", () => {
    expect(normalizeTopSearchQuery(["ab", "cd"])).toBe("ab");
    expect(normalizeTopSearchQuery(["  QT-1  ", "other"])).toBe("QT-1");
    expect(normalizeTopSearchQuery(["x"])).toBeNull();
    expect(normalizeTopSearchQuery([])).toBeNull();
    expect(normalizeTopSearchQuery(undefined)).toBeNull();
    expect(normalizeTopSearchQuery(null)).toBeNull();
  });
});

describe("top search helpers", () => {
  it("builds list hrefs with the same q", () => {
    expect(topSearchListHref("/sales-orders", "SN-9")).toBe("/sales-orders?q=SN-9");
    expect(topSearchListHref("/billing/billings", "ac me")).toBe("/billing/billings?q=ac+me");
    expect(topSearchListHref("/receiving", "SN-9", { history: "1" })).toBe("/receiving?q=SN-9&history=1");
  });

  it("caps each group at 5 hits", () => {
    expect(TOP_SEARCH_GROUP_LIMIT).toBe(5);
    const rows = Array.from({ length: 8 }, (_, i) => ({ id: String(i), name: `R${i}` }));
    const hits = takeTopSearchHits(rows, (r) => ({
      id: r.id,
      href: `/x/${r.id}`,
      primary: r.name,
      secondary: "Cust",
      status: "Open",
    }));
    expect(hits).toHaveLength(5);
    expect(hits[0]?.primary).toBe("R0");
    expect(hits[4]?.primary).toBe("R4");
  });

  it("merges receiving open + history without duplicate ids", () => {
    const open = [{ id: "a", number: "PO-1" }, { id: "b", number: "PO-2" }];
    const history = [{ id: "b", number: "PO-2" }, { id: "c", number: "PO-3" }];
    expect(mergeReceivingSearchRows(open, history).map((r) => r.id)).toEqual(["a", "b", "c"]);
  });

  it("adds history=1 on Receiving See all when shown hits are history-only", () => {
    const openIds = new Set(["a"]);
    expect(receivingSeeAllHref("SN", openIds, ["a"])).toBe("/receiving?q=SN");
    expect(receivingSeeAllHref("SN", openIds, ["c"])).toBe("/receiving?q=SN&history=1");
    expect(receivingSeeAllHref("SN", openIds, ["a", "c"])).toBe("/receiving?q=SN&history=1");
  });
});

describe("top search wiring", () => {
  it("breadcrumb labels Search for /search", async () => {
    const { breadcrumbLabelsForPath } = await import("@/components/Sidebar");
    expect(breadcrumbLabelsForPath("/search")).toEqual(["Search"]);
  });

  it("header search is a GET form to /search and no longer read-only", () => {
    const src = read("src/components/TopbarSearch.tsx");
    expect(src).not.toMatch(/readOnly/);
    expect(src).toContain('action="/search"');
    expect(src).toContain('method="get"');
    expect(src).toContain('name="q"');
    expect(src).toContain("normalizeTopSearchQuery");
    expect(src).toContain('e.key === "Escape"');
    // P3-F: the ⌘K/Ctrl+K hotkey moved to the Finder palette — the keys are
    // pinned there now; the header box opens the palette on click instead.
    const palette = read("src/components/FinderPalette.tsx");
    expect(palette).toContain("metaKey");
    expect(palette).toContain("ctrlKey");
  });

  it("F-F (1107): on /search the phone panel starts expanded — that page has no box of its own", () => {
    const src = read("src/components/TopbarSearch.tsx");
    expect(src).toContain("usePathname");
    expect(src).toContain('pathname === "/search"');
    expect(src).toContain("(max-width: 768px)");
    expect(src).toContain("useSyncExternalStore");
  });

  it("search page calls each list with q and the same permissions", () => {
    // P3-F: the calls live in the shared core (search/groups.ts) since the
    // Finder palette runs the same core; the page gates + renders.
    const src = read("src/app/(app)/search/groups.ts");
    const page = read("src/app/(app)/search/page.tsx");
    expect(page).toContain('requirePagePermission("view")');
    expect(page).toContain("getTopSearchResults(q, user)");
    expect(src).toContain("listQuotesView({ q }, user)");
    expect(src).toContain("listSalesOrdersView({ q })");
    expect(src).toContain("listCustomers({ q, matchTin: showTin, take: TOP_SEARCH_GROUP_LIMIT })");
    expect(src).toContain("listSuppliers({ q, matchTin: showTin, take: TOP_SEARCH_GROUP_LIMIT })");
    expect(src).toContain("listPurchaseOrdersView({ q }, user)");
    expect(src).toContain("listReceivingView({ q }, user)");
    expect(src).toContain("listReceivingView({ q, history: true }, user)");
    expect(src).toContain("listBillings({ q })");
    expect(src).toContain("receivingSeeAllHref");
    expect(src).toContain("See all in Sales orders →");
    expect(page).toContain('title="No matches"');
    expect(page).toContain("Try a number, a name, or a serial.");
    // P2-G #40 supersedes the old no-money-on-search-rows guard: rows now
    // show the record's own amount (contractPrice / billing amount / the
    // cost-gated PO subtotal). A billing's BALANCE still never shows —
    // the row amount is the record amount only.
    expect(src).not.toMatch(/\.balance/);
    expect(page).not.toMatch(/\.balance/);
  });

  it("L25 Fix B: empty /search offers Did-you-mean customer suggestions, fallback only", () => {
    // P3-F: the suggestion calls live in the shared core now; the page
    // still renders the Did-you-mean wording from the core's result.
    const src = read("src/app/(app)/search/groups.ts");
    const page = read("src/app/(app)/search/page.tsx");
    expect(src).toContain("suggestCustomersByName");
    expect(src).toContain("groups.length === 0 ? await suggestCustomersByName(q) : []");
    expect(page).toContain("Did you mean:");
  });

  it("L25 Fix B: customers list empty state offers the same suggestions", () => {
    const src = read("src/app/(app)/customers/page.tsx");
    expect(src).toContain("suggestCustomersByName");
    expect(src).toContain("customers.length === 0 ? await suggestCustomersByName(s.q) : []");
    expect(src).toContain("Did you mean:");
  });
});
