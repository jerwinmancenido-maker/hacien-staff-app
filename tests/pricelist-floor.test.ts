// Pricelist plan S4 (build item B4) — the §4.7 store floor, unit leg.
//
// The floor is ONE rule (§4.7): floor DP = the highest DP among the
// Item's governing cost records (§5.1 governing set: ACTIVE records,
// latest list per vendor/brand — enforced structurally by B3's
// supersede — passing the record-level date screen), and a public
// price clears the floor iff price × divisor ≥ floor DP. The divisor
// is a single ERP setting; the interim value is 0.95 (2% withholding
// buffer + 3% percentage tax) until the accountant/RDO answer lands.
//
// These tests pin the pure mechanism: the divisor parse (with its
// fail-safe to the interim value), the §5.1 record screen boundaries,
// the highest-DP pick, and the exact floor arithmetic at the centavo
// boundary. The DB leg (tests/db/pricelist-b4.db.test.ts) pins the
// enforcement points AT-F1…AT-F8.

import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import {
  INTERIM_FLOOR_DIVISOR,
  floorPriceFor,
  highestGoverningDp,
  parseFloorDivisor,
  priceClearsFloor,
  type GoverningCostRecord,
} from "@/lib/pricelist/floor";
import { DEFAULT_SETTINGS } from "@/lib/settings/defaults";
import { settingsSchema } from "@/lib/settings/schema";

const TODAY = new Date("2027-01-10T00:00:00Z");
const d = (iso: string) => new Date(`${iso}T00:00:00Z`);

function rec(overrides: Partial<GoverningCostRecord> = {}): GoverningCostRecord {
  return {
    status: "ACTIVE",
    dp: new Prisma.Decimal("1600.00"),
    quoteDate: d("2027-01-05"),
    validUntil: d("2027-01-31"),
    ...overrides,
  };
}

describe("B4 floor — divisor parse (single ERP setting, interim 0.95)", () => {
  it("the interim divisor is 0.95 (§4.7, AT-F6)", () => {
    expect(INTERIM_FLOOR_DIVISOR).toBe("0.95");
    expect(parseFloorDivisor("0.95").toFixed(2)).toBe("0.95");
    expect(parseFloorDivisor("0.98").toFixed(2)).toBe("0.98");
    expect(parseFloorDivisor("1").toFixed(2)).toBe("1.00");
  });

  it("an unreadable or out-of-range stored value falls back to the interim 0.95 — never to no floor", () => {
    for (const raw of [undefined, null, "", "abc", "0", "-0.5", "1.5", "0.95x", Number.NaN]) {
      expect(parseFloorDivisor(raw as never).toFixed(2), String(raw)).toBe("0.95");
    }
  });

  it("the setting lives in the storeCatalogue section, defaulting to the interim value on old snapshots", () => {
    expect(DEFAULT_SETTINGS.storeCatalogue.floorDivisor).toBe("0.95");
    const raw = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as Record<string, never>;
    delete (raw.storeCatalogue as Record<string, unknown>).floorDivisor;
    const parsed = settingsSchema.parse(raw);
    expect(parsed.storeCatalogue.floorDivisor).toBe("0.95");
    const raw98 = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as Record<string, never>;
    (raw98.storeCatalogue as Record<string, unknown>).floorDivisor = "0.98";
    expect(settingsSchema.parse(raw98).storeCatalogue.floorDivisor).toBe("0.98");
    const rawBad = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as Record<string, never>;
    (rawBad.storeCatalogue as Record<string, unknown>).floorDivisor = "1.5";
    expect(() => settingsSchema.parse(rawBad)).toThrow();
  });
});

describe("B4 floor — the §5.1 governing screen", () => {
  it("a fresh ACTIVE record governs; stale, dateless, future-quoted and non-ACTIVE records do not", () => {
    expect(highestGoverningDp([rec()], TODAY)?.toFixed(2)).toBe("1600.00");
    // Rule 2: past the supplier valid_until → Stale.
    expect(highestGoverningDp([rec({ validUntil: d("2027-01-09") })], TODAY)).toBeNull();
    // valid_until exactly today is not past → still governs.
    expect(highestGoverningDp([rec({ validUntil: d("2027-01-10") })], TODAY)?.toFixed(2)).toBe("1600.00");
    // Rule 3: quote_date older than 45 days → Stale. 45 days exactly still governs.
    expect(highestGoverningDp([rec({ quoteDate: d("2026-11-26") })], TODAY)?.toFixed(2)).toBe("1600.00");
    expect(highestGoverningDp([rec({ quoteDate: d("2026-11-25") })], TODAY)).toBeNull();
    // A quote dated in the future is not a governing record.
    expect(highestGoverningDp([rec({ quoteDate: d("2027-01-11") })], TODAY)).toBeNull();
    // Rule 1: either date missing → the record cannot govern a price.
    expect(highestGoverningDp([rec({ quoteDate: null })], TODAY)).toBeNull();
    expect(highestGoverningDp([rec({ validUntil: null })], TODAY)).toBeNull();
    // Only ACTIVE records are in the set at all.
    expect(highestGoverningDp([rec({ status: "SUPERSEDED" })], TODAY)).toBeNull();
    expect(highestGoverningDp([rec({ status: "RETIRED" })], TODAY)).toBeNull();
    expect(highestGoverningDp([], TODAY)).toBeNull();
  });

  it("AT-F5: the floor DP is the HIGHEST governing DP — a stale higher DP never raises it", () => {
    const records = [
      rec({ dp: new Prisma.Decimal("1600.00") }),
      rec({ dp: new Prisma.Decimal("2000.00") }),
      rec({ dp: new Prisma.Decimal("9000.00"), validUntil: d("2027-01-09") }),
    ];
    expect(highestGoverningDp(records, TODAY)?.toFixed(2)).toBe("2000.00");
  });
});

describe("B4 floor — the arithmetic (price × divisor ≥ floor DP, exactly)", () => {
  const dp1600 = new Prisma.Decimal("1600.00");
  const dp207k = new Prisma.Decimal("207000.00");
  const interim = parseFloorDivisor("0.95");
  const noTax = parseFloorDivisor("0.98");

  it("interim ÷0.95: the display floor is the exact quotient rounded UP to the centavo", () => {
    expect(floorPriceFor(dp1600, interim).toFixed(2)).toBe("1684.22");
    expect(floorPriceFor(dp207k, interim).toFixed(2)).toBe("217894.74");
    expect(floorPriceFor(new Prisma.Decimal("2000.00"), interim).toFixed(2)).toBe("2105.27");
  });

  it("the boundary is exact: one centavo under the floor does not clear it", () => {
    expect(priceClearsFloor(new Prisma.Decimal("1684.21"), dp1600, interim)).toBe(false);
    expect(priceClearsFloor(new Prisma.Decimal("1684.22"), dp1600, interim)).toBe(true);
    expect(priceClearsFloor(new Prisma.Decimal("2060.00"), dp1600, interim)).toBe(true);
    expect(priceClearsFloor(new Prisma.Decimal("2105.26"), new Prisma.Decimal("2000.00"), interim)).toBe(false);
    expect(priceClearsFloor(new Prisma.Decimal("2105.27"), new Prisma.Decimal("2000.00"), interim)).toBe(true);
  });

  it("the ÷0.98 hard floor (2% only) is lower, and the same price can clear one and not the other", () => {
    expect(floorPriceFor(dp1600, noTax).toFixed(2)).toBe("1632.66");
    expect(priceClearsFloor(new Prisma.Decimal("1632.65"), dp1600, noTax)).toBe(false);
    expect(priceClearsFloor(new Prisma.Decimal("1632.66"), dp1600, noTax)).toBe(true);
    expect(priceClearsFloor(new Prisma.Decimal("1650.00"), dp1600, noTax)).toBe(true);
    expect(priceClearsFloor(new Prisma.Decimal("1650.00"), dp1600, interim)).toBe(false);
  });
});
