/**
 * PR-E — Books home tiles render pin.
 *
 * The Books home register list became tappable tiles (the Cash/Home
 * `.stat` tile language) in PR-E. Destinations and order must NOT
 * change: this test renders the real page (data services mocked, the
 * nav/banner stubbed so only the tiles carry links) and pins the
 * (name, href) sequence of the seven tiles to the pre-change list —
 * the four registers in REGISTER_KEYS order with the current period
 * query, then Monthly profit, Tax worksheets, Tax calendar — plus
 * each tile's one-line description. The (name, href) expectations are
 * LITERALS, deliberately not derived from REGISTER_CONFIGS /
 * REGISTER_KEYS or the tax constants the page renders from, so a
 * config rename, re-path or reorder cannot move the page and this
 * expectation together.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@/lib/auth/current-user", () => ({
  requirePagePermission: async () => ({ active: true, isAdmin: false }),
}));
vi.mock("@/lib/settings", () => ({
  getSettingsSnapshot: async () => ({
    settings: { identity: { appShortName: "HACIEN" }, taxYear: { isVatRegistered: false } },
  }),
}));
vi.mock("@/lib/services/period-close", () => ({
  isPeriodCloseEnabled: async () => false,
  listPeriodLocks: async () => [],
}));
vi.mock("@/lib/services/businesses", () => ({
  listBusinesses: async () => [],
}));
vi.mock("@/lib/services/books", () => ({
  getHeldForOthers: async () => null,
}));
vi.mock("@/components/books/BooksBanner", () => ({ BooksBanner: () => null }));
vi.mock("@/components/books/BooksNav", () => ({ BooksNav: () => null }));
vi.mock("@/components/books/PeriodCloseCard", () => ({ PeriodCloseCard: () => null }));

import BooksHomePage from "@/app/(app)/books/page";
import { REGISTER_CONFIGS, REGISTER_KEYS } from "@/lib/books/config";
import { parseBooksPeriod } from "@/lib/books/period";
import { TAX_WORKSHEET_PAGES } from "@/lib/tax/constants";
import { TAX_CALENDAR_PAGE } from "@/lib/tax/calendar-constants";

describe("PR-E Books home tiles", () => {
  it("renders the seven destinations as tiles, names/hrefs/order unchanged", async () => {
    const el = await BooksHomePage({ searchParams: Promise.resolve({}) });
    const html = renderToStaticMarkup(el);

    const period = parseBooksPeriod(undefined, undefined);
    const q = `?from=${period.fromYmd}&to=${period.toYmd}`;
    // The literal pre-change list, so a config rename/reorder/re-path
    // fails loudly instead of moving the expectation with the page.
    const expected: Array<[string, string]> = [
      ["Sales register", `/books/sales${q}`],
      ["Cash disbursements register", `/books/disbursements${q}`],
      ["Purchases register", `/books/purchases${q}`],
      ["General journal", `/books/journal${q}`],
      ["Monthly profit", "/books/profit"],
      ["Tax worksheets", "/books/tax"],
      ["Tax calendar", "/books/tax/calendar"],
    ];

    // The shared tax constants still resolve to the pinned hrefs.
    expect(TAX_WORKSHEET_PAGES.home.href).toBe("/books/tax");
    expect(TAX_CALENDAR_PAGE.href).toBe("/books/tax/calendar");

    const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => (m[1] ?? "").replaceAll("&amp;", "&"));
    const values = [...html.matchAll(/<div class="value">([^<]+)<\/div>/g)].map((m) => m[1] ?? "");
    expect(values).toEqual(expected.map(([name]) => name));
    expect(hrefs).toEqual(expected.map(([, href]) => href));

    // Tiles, not the old bullet list: seven stat-links inside the grid,
    // each register's one-line description riding as the tile foot.
    expect(html.match(/stat-link/g)).toHaveLength(7);
    expect(html).toContain("stat-grid");
    expect(html).not.toContain("plain-list");
    for (const key of REGISTER_KEYS) {
      const c = REGISTER_CONFIGS[key];
      if (c) expect(html).toContain(c.subtitle);
    }
    expect(html).toContain("Net profit for the month and margin by deal, with CSV export.");
    expect(html).toContain(TAX_WORKSHEET_PAGES.home.subtitle);
    expect(html).toContain(TAX_CALENDAR_PAGE.subtitle);
  });
});
