import { describe, expect, it } from "vitest";
import { bookletGrid, type BookletRange } from "@/lib/billing/booklet";
import * as bookletModule from "@/lib/billing/booklet";

// The bound the fix must hold. Read from the module when present, but do not
// hard-import the new export: on the pre-fix code this test must fail on the
// slot-count / heap assertions below (the stated reason), not on a missing
// import.
import { settingsSchema } from "@/lib/settings/schema";
import { DEFAULT_SETTINGS } from "@/lib/settings/defaults";

const BOOKLET_PAGE_SIZE: number =
  (bookletModule as { BOOKLET_PAGE_SIZE?: number }).BOOKLET_PAGE_SIZE ?? 500;

// Finding 1670 (Major): bookletGrid built one slot per serial across the full
// configured range; seriesTo = 9,999,999 OOM-killed the Node process.
// Budgets named here: at most BOOKLET_PAGE_SIZE materialised slots, the call
// finishes in < 2s, and heap growth stays < 64MB for a 1-9,999,999 range.
describe("booklet grid memory bound (finding 1670)", () => {
  const huge: BookletRange = { seriesFrom: 1, seriesTo: 9_999_999 };

  it("builds a 1-9,999,999 grid model within budget: <=500 slots, <2s, <64MB heap growth", () => {
    const used = [
      { invoiceNo: 1, id: "b1", number: "BL-001", status: "POSTED" },
      { invoiceNo: 2, id: "b2", number: "BL-002", status: "VOID" },
      { invoiceNo: 9_999_999, id: "b3", number: "BL-9999999", status: "POSTED" },
    ];
    const spoiled = [{ number: 3, id: "s3", reason: "Paper jam" }];
    const heapBefore = process.memoryUsage().heapUsed;
    const t0 = performance.now();
    const g = bookletGrid(huge, used, spoiled, "Sales Invoice");
    const elapsedMs = performance.now() - t0;
    const heapGrowthMb = (process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024);

    expect(g.slots.length).toBeLessThanOrEqual(BOOKLET_PAGE_SIZE);
    expect(elapsedMs).toBeLessThan(2000);
    expect(heapGrowthMb).toBeLessThan(64);
    // Counts and next-free stay exact across the whole range, not just the page.
    expect(g.usedCount).toBe(2);
    expect(g.voidedCount).toBe(1);
    expect(g.spoiledCount).toBe(1);
    expect(g.freeCount).toBe(9_999_999 - 4);
    expect(g.nextFree).toBe(4);
    expect(g.totalSlots).toBe(9_999_999);
    expect(g.pageCount).toBe(Math.ceil(9_999_999 / BOOKLET_PAGE_SIZE));
  });

  it("pages the huge range: page 2 starts at serial 501 and the last page holds the tail slot", () => {
    const used = [{ invoiceNo: 9_999_999, id: "b3", number: "BL-9999999", status: "POSTED" }];
    const p2 = bookletGrid(huge, used, [], "Sales Invoice", 2);
    expect(p2.page).toBe(2);
    expect(p2.pageStart).toBe(501);
    expect(p2.slots[0]!.invoiceNo).toBe(501);
    expect(p2.slots.length).toBe(BOOKLET_PAGE_SIZE);
    const last = bookletGrid(huge, used, [], "Sales Invoice", 999_999);
    expect(last.page).toBe(last.pageCount);
    expect(last.slots[last.slots.length - 1]!.invoiceNo).toBe(9_999_999);
    expect(last.slots[last.slots.length - 1]!.status).toBe("used");
  });

  it("clamps an out-of-range page to the last page", () => {
    const g = bookletGrid({ seriesFrom: 1, seriesTo: 500 }, [], [], "Sales Invoice", 42);
    expect(g.page).toBe(1);
    expect(g.slots.length).toBe(500);
  });

  it("default 1-500 range still materialises the full grid on one page", () => {
    const g = bookletGrid({ seriesFrom: 1, seriesTo: 500 }, [], [], "Sales Invoice");
    expect(g.slots.length).toBe(500);
    expect(g.pageCount).toBe(1);
  });

  it("settings save accepts a wide booklet range (1-9,999,999): stored wide ranges are legitimate", () => {
    // No save-time span cap: real stored settings snapshots already hold
    // seriesTo = 9,999,999 (finding 1670's own record), so re-saving those
    // settings must succeed. The paged booklet grid is the fix for the OOM,
    // not a save-side cap.
    const wide = {
      ...DEFAULT_SETTINGS,
      invoiceBooklet: {
        ...DEFAULT_SETTINGS.invoiceBooklet,
        seriesFrom: 1,
        seriesTo: 9_999_999,
        salesInvoice: { ...DEFAULT_SETTINGS.invoiceBooklet.salesInvoice, seriesFrom: 1, seriesTo: 9_999_999 },
        deliveryReceipt: { ...DEFAULT_SETTINGS.invoiceBooklet.deliveryReceipt, seriesFrom: 1, seriesTo: 9_999_999 },
        collectionReceipt: { ...DEFAULT_SETTINGS.invoiceBooklet.collectionReceipt, seriesFrom: 1, seriesTo: 9_999_999 },
      },
    };
    expect(settingsSchema.safeParse(wide).success).toBe(true);
  });
});
