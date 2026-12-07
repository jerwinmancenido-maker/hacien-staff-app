// Store Catalogue PR 1 — unit tests: the SellingPrice value object, the
// pure SKU-divergence detection (the quote action gate's comparison), slug
// helpers, and source-scan pins for the PR's wiring (the quote editor's
// confirm inputs, the delete allowance's exact scope, the audit labels).

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeSkuDivergences,
  divergenceWarningLine,
  isDivergenceConfirmed,
  skuLineFields,
} from "@/lib/store-catalogue/divergence";
import { SellingPrice } from "@/lib/store-catalogue/selling-price";
import { isWellFormedSlug, slugify } from "@/lib/store-catalogue/slug";

describe("SellingPrice", () => {
  it("parses exact peso strings through the scaled helpers", () => {
    expect(SellingPrice.parse("12,500.00").pesos).toBe("12500.00");
    expect(SellingPrice.parse("0.01").pesos).toBe("0.01");
    expect(SellingPrice.parse("1000000.00").pesos).toBe("1000000.00");
  });
  it("rejects negatives, more than 2 decimal places, and non-amounts", () => {
    expect(() => SellingPrice.parse("-1.00")).toThrow(/negative/);
    expect(() => SellingPrice.parse("1.005")).toThrow(/2 decimal places/);
    expect(() => SellingPrice.parse("abc")).toThrow(/peso amount/);
    expect(() => SellingPrice.parse("")).toThrow(/Enter a selling price/);
  });
  it("refuses values over ₱1,000,000.00 unless the write carries priceConfirmed", () => {
    expect(() => SellingPrice.parse("1000000.01")).toThrow(/price-confirmed/);
    expect(SellingPrice.parse("1000000.01", { priceConfirmed: true }).pesos).toBe("1000000.01");
  });
});

describe("slug helpers", () => {
  it("slugifies brand + model + name and validates form", () => {
    expect(slugify("Acme W-100 Super Widget!")).toBe("acme-w-100-super-widget");
    expect(isWellFormedSlug("acme-w-100")).toBe(true);
    expect(isWellFormedSlug("Acme")).toBe(false);
    expect(isWellFormedSlug("a--b")).toBe(false);
    expect(isWellFormedSlug("")).toBe(false);
  });
});

describe("SKU divergence detection (pure)", () => {
  const line = (sku: string | null, patch: Partial<Parameters<typeof skuLineFields>[0]> = {}) => ({
    sku,
    fields: skuLineFields({
      name: "Widget",
      brand: "Acme",
      model: "W1",
      category: "Tools",
      unit: "pc",
      kind: "GOODS",
      details: null,
      ...patch,
    }),
  });

  it("groups case-insensitively and reports only the differing Item-defining fields", () => {
    const divergences = computeSkuDivergences([line("ABC-1"), line("abc-1", { category: "Garden" })]);
    expect(divergences).toHaveLength(1);
    expect(divergences[0]!.fields).toEqual(["category"]);
    expect(divergenceWarningLine(divergences[0]!)).toContain("ABC-1");
  });

  it("the line price is not an Item-defining field and cannot diverge a group", () => {
    // skuLineFields has no price input at all — two lines differing only in
    // price produce identical field sets.
    const a = line("ABC-2");
    const b = line("ABC-2");
    expect(computeSkuDivergences([a, b])).toEqual([]);
  });

  it("SKU-less lines never group", () => {
    expect(computeSkuDivergences([line(null, { brand: "X" }), line(null, { brand: "Y" })])).toEqual([]);
    expect(computeSkuDivergences([line(""), line("")])).toEqual([]);
  });

  it("a group is confirmed only when its SKU is in the echoed list (case-insensitive echo matching)", () => {
    const [d] = computeSkuDivergences([line("ABC-3"), line("ABC-3", { brand: "Other" })]);
    expect(isDivergenceConfirmed(d!, ["abc-3"])).toBe(true);
    expect(isDivergenceConfirmed(d!, ["ABC-3"])).toBe(true);
    expect(isDivergenceConfirmed(d!, ["OTHER-9"])).toBe(false);
    expect(isDivergenceConfirmed(d!, [])).toBe(false);
  });
});

describe("PR 1 wiring pins (source scans)", () => {
  const root = path.resolve(__dirname, "..");
  const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");

  it("the quote editor carries the divergence confirm inputs beside confirmDuplicateName", () => {
    const src = read("src/components/docs/QuoteEditor.tsx");
    expect(src).toContain('name="confirmDuplicateName"');
    expect(src).toContain('name="confirmSkuDivergence"');
    expect(src).toContain('name="confirmSkuDivergenceSkus"');
  });

  it("the catalogue service's delete allowance is scoped to exactly the three child models, never the record", () => {
    const src = read("src/lib/store-catalogue/service.ts");
    expect(src).toContain('"StoreCatalogueSpec", "StoreCataloguePhoto", "StoreCatalogueFaq"');
    expect(src).not.toMatch(/withDeleteAllowance\(\[[^\]]*"StoreCatalogueItem"/);
    expect(src).not.toMatch(/\.storeCatalogueItem\.delete\s*\(/);
  });

  it("the new audit actions have labels", () => {
    const src = read("src/lib/audit-log.ts");
    expect(src).toContain("catalogue_auto_draft");
    expect(src).toContain("seed_create");
    expect(src).toContain("seed_publish_attempt");
  });

  it("CSV import carries no catalogue coupling (no stamps, no auto-draft)", () => {
    const src = read("src/lib/items/import-service.ts");
    expect(src).not.toContain("storeCatalogue");
    expect(src).not.toContain("stampCatalogueChange");
  });
});
