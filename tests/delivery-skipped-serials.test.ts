import { describe, expect, it } from "vitest";
import * as bookletModule from "@/lib/billing/booklet";

// Scenario-hunt BREAK (fix round 3, PR #504): DeliverySection built
// `skippedNos` by pushing one array element per serial in the gap between
// nextDrNo and the typed DR number, on every render/keystroke, and only
// afterwards checked length > 8. The DR input has no maxLength/clamp, so
// typing a far-forward in-range serial (e.g. 5000000) against a wide stored
// DR range materialised millions of numbers in the browser tab -> freeze/OOM
// (same class as finding 1670).
//
// The fix computes the skip count arithmetically and only materialises the
// array when the gap is small (<= 8, the existing threshold). Read the helper
// through the module namespace so on the pre-fix code this test fails on the
// assertions below (helper absent / gap materialised), not on a missing
// import.
type SkippedBookletSerials = {
  count: number;
  numbers: number[];
  first: number | null;
  last: number | null;
};
const skippedBookletSerials = (
  bookletModule as {
    skippedBookletSerials?: (nextNo: number | null, typedNo: number | null) => SkippedBookletSerials;
  }
).skippedBookletSerials;

describe("skipped DR serials are counted arithmetically, not materialised (PR #504 fix round 3)", () => {
  it("a huge gap (next 1, typed 5000000) does not materialise the array", () => {
    expect(skippedBookletSerials).toBeTypeOf("function");
    const heapBefore = process.memoryUsage().heapUsed;
    const t0 = performance.now();
    const r = skippedBookletSerials!(1, 5_000_000);
    const elapsedMs = performance.now() - t0;
    const heapGrowthMb = (process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024);

    expect(r.count).toBe(4_999_999);
    expect(r.numbers).toEqual([]);
    // The >8 warning renders the range endpoints, so they stay available
    // without the array.
    expect(r.first).toBe(1);
    expect(r.last).toBe(4_999_999);
    expect(elapsedMs).toBeLessThan(2000);
    expect(heapGrowthMb).toBeLessThan(64);
  });

  it("a gap of exactly 8 materialises every skipped serial (existing <=8 warning list)", () => {
    const r = skippedBookletSerials!(10, 18);
    expect(r.count).toBe(8);
    expect(r.numbers).toEqual([10, 11, 12, 13, 14, 15, 16, 17]);
    expect(r.first).toBe(10);
    expect(r.last).toBe(17);
  });

  it("a gap of 9 does not materialise, but keeps the range endpoints", () => {
    const r = skippedBookletSerials!(10, 19);
    expect(r.count).toBe(9);
    expect(r.numbers).toEqual([]);
    expect(r.first).toBe(10);
    expect(r.last).toBe(18);
  });

  it("a gap of 1 materialises the single skipped serial", () => {
    const r = skippedBookletSerials!(10, 11);
    expect(r.count).toBe(1);
    expect(r.numbers).toEqual([10]);
    expect(r.first).toBe(10);
    expect(r.last).toBe(10);
  });

  it("no gap: typed == next, typed < next, or either side null", () => {
    for (const [next, typed] of [
      [10, 10],
      [10, 9],
      [null, 10],
      [10, null],
      [null, null],
    ] as const) {
      const r = skippedBookletSerials!(next, typed);
      expect(r.count).toBe(0);
      expect(r.numbers).toEqual([]);
      expect(r.first).toBeNull();
      expect(r.last).toBeNull();
    }
  });
});
