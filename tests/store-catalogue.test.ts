// Store Catalogue PR 1 — unit tests: the SellingPrice value object, the
// pure SKU-divergence detection (the quote action gate's comparison), slug
// helpers, and source-scan pins for the PR's wiring (the quote editor's
// confirm inputs, the delete allowance's exact scope, the audit labels).

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { auditChangedFields } from "@/lib/audit-log";
import type { PermissionUser } from "@/lib/permissions";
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
  it("refuses magnitudes beyond the Decimal(15,2) column even when priceConfirmed (review round 1, minor 9a)", () => {
    // Decimal(15,2) tops out at 9,999,999,999,999.99 — at the cap is fine.
    expect(SellingPrice.parse("9999999999999.99", { priceConfirmed: true }).pesos).toBe("9999999999999.99");
    expect(() => SellingPrice.parse("10000000000000.00", { priceConfirmed: true })).toThrow(/too large/);
    expect(() => SellingPrice.parse("99999999999999999999.99", { priceConfirmed: true })).toThrow(/too large/);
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
    expect(isDivergenceConfirmed(d!, [{ sku: "abc-3", fields: ["brand"] }])).toBe(true);
    expect(isDivergenceConfirmed(d!, [{ sku: "ABC-3", fields: ["brand"] }])).toBe(true);
    expect(isDivergenceConfirmed(d!, [{ sku: "OTHER-9", fields: ["brand"] }])).toBe(false);
    expect(isDivergenceConfirmed(d!, [])).toBe(false);
  });

  it("the confirmation is bound to the DISPLAYED field set: a new differing field is not covered (review round 1, fix 7)", () => {
    const [brandOnly] = computeSkuDivergences([line("ABC-4"), line("ABC-4", { brand: "Other" })]);
    const [brandAndCategory] = computeSkuDivergences([
      line("ABC-4"),
      line("ABC-4", { brand: "Other", category: "Garden" }),
    ]);
    const echo = [{ sku: "ABC-4", fields: ["brand"] }];
    expect(isDivergenceConfirmed(brandOnly!, echo)).toBe(true);
    // Same SKU, but it now diverges on category too — the old echo must
    // NOT cover it; the warning is displayed again.
    expect(isDivergenceConfirmed(brandAndCategory!, echo)).toBe(false);
    // Field-set comparison is order-insensitive.
    expect(isDivergenceConfirmed(brandAndCategory!, [{ sku: "abc-4", fields: ["category", "brand"] }])).toBe(true);
  });
});

describe("specSource redaction in the shared audit layer (review round 1, fix 3)", () => {
  const flags = { active: true, canSeeCosts: false, isAdmin: false, isApprover: false, isStaff: false, isViewer: false };
  const viewerOnly: PermissionUser = { ...flags, isViewer: true };
  const staff: PermissionUser = { ...flags, isStaff: true };
  const row = {
    entityType: "StoreCatalogueItem",
    entityId: "rec-1",
    action: "update" as const,
    before: { specSource: "supplier list A", publicShortDescription: "One." },
    after: { specSource: "supplier list B", publicShortDescription: "Two." },
  };

  it("a view-only rendering never carries specSource", () => {
    expect(auditChangedFields(row, viewerOnly)).not.toContain("spec source");
    expect(auditChangedFields(row, viewerOnly)).toContain("public short description");
  });

  it("the strip applies even when NO viewer is passed", () => {
    expect(auditChangedFields(row, null)).not.toContain("spec source");
  });

  it("an edit_data rendering does carry specSource", () => {
    expect(auditChangedFields(row, staff)).toContain("spec source");
  });

  it("the Activity component applies the same strip (source pin)", () => {
    const src = readFileSync(path.join(path.resolve(__dirname, ".."), "src/components/Activity.tsx"), "utf8");
    expect(src).toContain("stripSpecSource");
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
