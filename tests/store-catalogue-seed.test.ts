import { describe, expect, it } from "vitest";
import {
  filePrice,
  isFileLive,
  mapSpecs,
  parseSeedEntry,
  planPriceLanding,
  type StoreSeedEntry,
} from "../src/lib/store-catalogue/seed";

// Store Catalogue PR 5 (seed) — pure planning rules: the file entry
// shape, the price landing (catalogue plan §3.4 rule (3) + §6 PR 5),
// the spec mapping. The behaviour against a database (T12 attempts,
// the completion leg, ownership) is proven in
// tests/db/store-catalogue-seed.db.test.ts.

function entry(over: Partial<StoreSeedEntry> = {}): StoreSeedEntry {
  return {
    slug: "widget-pro",
    name: "Widget Pro",
    shelf: "products",
    priceState: "on-quotation",
    availability: "orderable",
    ...over,
  };
}

describe("parseSeedEntry", () => {
  it("accepts a complete products entry", () => {
    const r = parseSeedEntry({ slug: "a", name: "A", shelf: "products", priceState: "firm", availability: "orderable", sku: "SKU-1" });
    expect("entry" in r && r.entry.sku).toBe("SKU-1");
  });

  it("names a legacy entry (no shelf) instead of seeding it", () => {
    const r = parseSeedEntry({ slug: "a", name: "A" });
    expect("problem" in r && r.problem).toMatch(/not a store entry/);
  });

  it("requires the companions the website's own completeness rule requires", () => {
    expect("problem" in parseSeedEntry({ slug: "a", name: "A", shelf: "products", availability: "orderable" })).toBe(true);
    expect("problem" in parseSeedEntry({ slug: "a", name: "A", shelf: "products", priceState: "firm" })).toBe(true);
    expect("problem" in parseSeedEntry({ slug: "a", name: "A", shelf: "subscriptions", priceState: "firm", availability: "orderable" })).toBe(true);
    expect("problem" in parseSeedEntry({ slug: "a", name: "A", shelf: "subscriptions", priceState: "firm", availability: "orderable", billingShape: "fixed" })).toBe(false);
  });

  it("names an over-cap field while the file can still be corrected", () => {
    const r = parseSeedEntry({ slug: "a", name: "A", shelf: "products", priceState: "firm", availability: "orderable", specSource: "x".repeat(121) });
    expect("problem" in r && r.problem).toMatch(/specSource/);
  });

  it("rejects a non-object entry", () => {
    expect("problem" in parseSeedEntry("nope")).toBe(true);
    expect("problem" in parseSeedEntry(null)).toBe(true);
  });
});

describe("isFileLive", () => {
  it("hidden is never live; orderable and quote-only are", () => {
    expect(isFileLive(entry({ availability: "hidden" }))).toBe(false);
    expect(isFileLive(entry({ availability: "orderable" }))).toBe(true);
    expect(isFileLive(entry({ availability: "quote-only" }))).toBe(true);
  });
});

describe("filePrice", () => {
  it("prefers integer centavos and renders canonical pesos", () => {
    expect(filePrice(entry({ priceCents: 1245000 }))).toEqual({ priceText: "12450.00", scaled: 1245000n });
    expect(filePrice(entry({ priceCents: 5 }))).toEqual({ priceText: "0.05", scaled: 5n });
    expect(filePrice(entry({ priceCents: 100, price: "9.99" }))).toEqual({ priceText: "1.00", scaled: 100n });
  });

  it("parses the template's peso string", () => {
    expect(filePrice(entry({ price: "12,450.00" }))).toEqual({ priceText: "12450.00", scaled: 1245000n });
  });

  it("refuses unusable prices by name", () => {
    expect("problem" in (filePrice(entry({ priceCents: -1 })) ?? {})).toBe(true);
    expect("problem" in (filePrice(entry({ priceCents: 1.5 })) ?? {})).toBe(true);
    expect("problem" in (filePrice(entry({ price: "-5" })) ?? {})).toBe(true);
    expect("problem" in (filePrice(entry({ price: "abc" })) ?? {})).toBe(true);
  });

  it("returns null when the entry carries no price", () => {
    expect(filePrice(entry())).toBeNull();
  });
});

describe("planPriceLanding — the §3.4 landing rules at the seed boundary", () => {
  const price = (pesos: string, scaled: bigint) => ({ priceText: pesos, scaled });

  it("firm + price + committed source lands FIRM", () => {
    const l = planPriceLanding(entry({ priceState: "firm", specSource: "Supplier price list, 2026-11" }), price("100.00", 10000n));
    expect(l).toMatchObject({ priceState: "FIRM", priceText: "100.00" });
    expect(l.firmDowngraded).toBeUndefined();
  });

  it("firm + price WITHOUT a source lands INDICATIVE, never firm (clause (c))", () => {
    const l = planPriceLanding(entry({ priceState: "firm" }), price("100.00", 10000n));
    expect(l).toMatchObject({ priceState: "INDICATIVE", priceText: "100.00", firmDowngraded: true });
  });

  it("firm with NO price lands an ON_QUOTATION draft under write-rule-coerced", () => {
    const l = planPriceLanding(entry({ priceState: "firm", specSource: "Supplier price list" }), null);
    expect(l.priceState).toBe("ON_QUOTATION");
    expect(l.priceText).toBeNull();
    expect(l.writeRuleCoerced).toMatch(/firm requires a price/);
  });

  it("indicative with NO price lands an ON_QUOTATION draft under write-rule-coerced", () => {
    const l = planPriceLanding(entry({ priceState: "indicative" }), null);
    expect(l.priceState).toBe("ON_QUOTATION");
    expect(l.writeRuleCoerced).toMatch(/indicative requires a price/);
  });

  it("indicative + price lands INDICATIVE", () => {
    const l = planPriceLanding(entry({ priceState: "indicative" }), price("50.00", 5000n));
    expect(l).toMatchObject({ priceState: "INDICATIVE", priceText: "50.00" });
  });

  it("a price over the ₱1,000,000 outlier bound is price-refused — ON_QUOTATION draft, file price named", () => {
    const l = planPriceLanding(entry({ priceState: "firm", specSource: "Supplier price list" }), price("1500000.00", 150000000n));
    expect(l.priceState).toBe("ON_QUOTATION");
    expect(l.priceText).toBeNull();
    expect(l.priceRefused).toBe("1500000.00");
    // Exactly at the bound is not over it.
    const at = planPriceLanding(entry({ priceState: "firm", specSource: "Supplier price list" }), price("1000000.00", 100000000n));
    expect(at.priceState).toBe("FIRM");
  });

  it("price + on-quotation is price-cleared by the matrix on landing (a reported fact, not a refusal)", () => {
    const l = planPriceLanding(entry({ priceState: "on-quotation" }), price("75.00", 7500n));
    expect(l).toMatchObject({ priceState: "ON_QUOTATION", priceText: null, priceCleared: true });
  });

  it("consumption + on-quotation + price stores the reference price under INDICATIVE (§3.3)", () => {
    const l = planPriceLanding(
      entry({ shelf: "subscriptions", priceState: "on-quotation", billingShape: "consumption" }),
      price("2.50", 250n),
    );
    expect(l).toMatchObject({ priceState: "INDICATIVE", priceText: "2.50", consumptionReference: true });
    expect(l.priceCleared).toBeUndefined();
  });

  it("on-quotation with no price is a plain on-quotation landing", () => {
    const l = planPriceLanding(entry({ priceState: "on-quotation" }), null);
    expect(l).toMatchObject({ priceState: "ON_QUOTATION", priceText: null });
    expect(l.priceCleared).toBeUndefined();
    expect(l.writeRuleCoerced).toBeUndefined();
  });
});

describe("mapSpecs", () => {
  it("prefers the structured technicalSpecs", () => {
    const specs = mapSpecs(entry({ technicalSpecs: [{ label: " Size ", value: " 10 mm " }], specs: ["Colour: red"] }));
    expect(specs).toEqual([{ label: "Size", value: "10 mm" }]);
  });

  it("splits bullets on the first colon and keeps label-only bullets", () => {
    const specs = mapSpecs(entry({ specs: ["Voltage: 220 V", "Indoor use"] }));
    expect(specs).toEqual([
      { label: "Voltage", value: "220 V" },
      { label: "Indoor use", value: "" },
    ]);
  });

  it("returns no rows when the entry carries no specs", () => {
    expect(mapSpecs(entry())).toEqual([]);
  });
});
