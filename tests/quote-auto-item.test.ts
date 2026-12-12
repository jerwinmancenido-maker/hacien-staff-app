// Auto-Item plan (SETTLED 2026-12-12, rev 5) — unit pins:
// - §1: the 191 validation refine is gone (a long drawer line no longer
//   rejects the save; the resolver keeps it as text instead).
// - §1/G-1: the match-key normalisation is trim + collapse whitespace +
//   case-insensitive, for name and unit alike.
// - §3/§4: the editor copy changes and the component typing change.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { quoteInputSchema } from "@/lib/validation/quotes";
import { catalogMatchKey, componentMatchKey, normalizeCatalogText } from "@/lib/quotes/catalog-resolution";

const baseQuote = {
  customerId: "cust-1",
  date: "2026-03-15",
  terms: "Net 30",
  notes: "",
  items: [
    {
      id: null,
      description: "Widget",
      kind: "GOODS",
      qty: "1",
      unit: "pc",
      supplierId: null,
      supplierUnitCost: "0",
      unitPrice: "1000",
    },
  ],
};

describe("§1 validation: the drawer-only 191 refine no longer rejects a save", () => {
  it("a drawer-armed line with a description over 191 characters now parses", () => {
    const long = `Product ${"x".repeat(200)}`;
    const parsed = quoteInputSchema.safeParse({
      ...baseQuote,
      items: [
        {
          ...baseQuote.items[0],
          description: long,
          newCatalog: { brand: "", model: "", category: "", sku: "", details: "" },
        },
      ],
    });
    expect(parsed.success).toBe(true);
  });
});

describe("§1/G-1 match-key normalisation", () => {
  it("trims, collapses internal whitespace and folds case", () => {
    expect(normalizeCatalogText("  Copper   Tube  ")).toBe("copper tube");
    expect(normalizeCatalogText("COPPER TUBE")).toBe("copper tube");
  });

  it("the line key is name + kind + unit; the component key is name + GOODS + unit", () => {
    expect(catalogMatchKey("Copper Tube", "GOODS", "PC")).toBe(catalogMatchKey(" copper  tube ", "GOODS", "pc"));
    expect(catalogMatchKey("Copper Tube", "GOODS", "pc")).not.toBe(catalogMatchKey("Copper Tube", "SERVICES", "pc"));
    expect(catalogMatchKey("Copper Tube", "GOODS", "pc")).not.toBe(catalogMatchKey("Copper Tube", "GOODS", "box"));
    expect(componentMatchKey("Copper Tube", "PC")).toBe(catalogMatchKey("Copper Tube", "GOODS", "pc"));
  });
});

describe("§3/§4 editor copy + component typing (source pins)", () => {
  const editor = readFileSync(path.join(process.cwd(), "src/components/docs/QuoteEditor.tsx"), "utf8");

  it("the picker empty state no longer promises a free-text line", () => {
    expect(editor).toContain("Not in the catalog yet — it will be added to Items when the quote saves.");
    expect(editor).not.toContain("this saves as a free-text line");
  });

  it("the armed-line caption is the enrichment caption", () => {
    expect(editor).toContain("New product — the details you added will be saved with it.");
    expect(editor).not.toContain("+ New item — will be added to Items when saved");
  });

  it("typing a component description no longer clears its Item link", () => {
    expect(editor).not.toContain("description: v, itemId: null");
  });
});
