// Pricelist plan slice P2 — identity composition (plan §4.1/§4.1.1/§4.2).
//
// Pins the pure identity machinery: code/config keys per layout
// profile, the folded-code rule (a part code serving several models
// scopes the model into the FINAL identity for unit-class rows
// only), compatibility-class rows never splitting by the model of
// the unit they attach to, code-less rows keying on model + name,
// and §4.2's Item SKU/name composition (verbatim bare code, slug
// composition, 60-char truncation with the deterministic hash tail).

import { describe, expect, it } from "vitest";
import {
  codeKeyFor,
  composeItemName,
  composeItemSku,
  computeFinalIdentities,
  computeFoldedCodes,
  finalKeyOf,
  identityComponentsFor,
  modelKeyScopedIn,
  provisionalKeyOf,
  type IdentityRowInput,
} from "@/lib/pricelist/import/identity";
import { normalizeMpn } from "@/lib/pricelist/import/match";

const CANON = { supplierCode: "CANON-PH", brand: "Canon" } as const;

function comp(row: Partial<IdentityRowInput> & { distributorPartCode: string | null }, profile?: string) {
  return identityComponentsFor(
    { model: null, configuration: null, name: null, section: null, ...row },
    { ...CANON, profile: (profile ?? null) as never },
  );
}

describe("code keys (§4.1)", () => {
  it("normalises the part code (case, spaces, hyphens, dots)", () => {
    expect(codeKeyFor({ distributorPartCode: "7188 c003-aa", model: null, name: null })).toBe("7188C003AA");
  });

  it("keys a code-less row on its model + name text", () => {
    const key = codeKeyFor({
      distributorPartCode: null,
      model: "DellEMC PowerEdge® R360 | 8C | 32GB | H355",
      name: "DellEMC PowerEdge® R360 | 8C | 32GB | H355",
    });
    expect(key.startsWith("name:")).toBe(true);
    expect(key).toContain("r360");
  });

  it("keys a code-less row on the MODEL when it carries one — the basis a cost record can reproduce", () => {
    const key = codeKeyFor({
      distributorPartCode: null,
      model: "DellEMC PowerEdge® R360 | 8C | 32GB | H355",
      name: "A much longer marketing description of the same server",
    });
    expect(key).toBe("name:dellemc poweredge® r360 | 8c | 32gb | h355");
  });

  it("falls back to the name for a code-less row with no model (the WAP continuation shape)", () => {
    const key = codeKeyFor({ distributorPartCode: null, model: null, name: "imagePROGRAF PRO-6600" });
    expect(key).toBe("name:imageprograf pro-6600");
  });
});

describe("configuration keys and row classes (§4.1)", () => {
  it("takes the captured configuration field when the sheet carries one (WSI shape)", () => {
    const c = comp(
      { distributorPartCode: "1288V8", model: "1288 V8", configuration: "2P 1U 16core", name: "H3C UniServer" },
      "wsi-summary",
    );
    expect(c.configKey).toBe("2p 1u 16core");
    const sibling = comp(
      { distributorPartCode: "1288V8", model: "1288 V8", configuration: "1P 1U 16core", name: "H3C UniServer" },
      "wsi-summary",
    );
    expect(provisionalKeyOf(c)).not.toBe(provisionalKeyOf(sibling));
  });

  it("derives a configurator unit row's configuration from its section label", () => {
    const c = comp(
      { distributorPartCode: "7188C003AA", model: "imageFORCE 1440", section: "Single Tray Configuration", name: "imageFORCE 1440" },
      "configurator",
    );
    expect(c.rowClass).toBe("unit");
    expect(c.configKey).toBe("single tray configuration");
  });

  it("classes configurator option sections as compatibility and never derives their configuration from the section", () => {
    const c = comp(
      { distributorPartCode: "5143B002AA", model: "imageFORCE 1440", section: "Print Option", name: "Barcode Printing Kit-E1E" },
      "configurator",
    );
    expect(c.rowClass).toBe("compatibility");
    expect(c.configKey).toBe("");
  });

  it("classes server-block CAL sections as compatibility (the CAL is one product across server models)", () => {
    const c = comp(
      { distributorPartCode: "25381", model: "Windows Server 2022 Device CAL", section: "MS WINDOWS R2 ROK", name: "Device CAL" },
      "server-block",
    );
    expect(c.rowClass).toBe("compatibility");
    expect(c.configKey).toBe("");
  });
});

describe("folded codes and the final identity (§4.1.1)", () => {
  const unit4125 = comp(
    { distributorPartCode: "7230C008AA", model: "iF 4125", section: "Standard Configuration", name: "imageFORCE 4100 series" },
    "configurator",
  );
  const unit4145 = comp(
    { distributorPartCode: "7230C008AA", model: "iF 4135,4145", section: "Standard Configuration", name: "imageFORCE 4100 series" },
    "configurator",
  );

  it("computes the folded set from the universe: one code, two models", () => {
    const folded = computeFoldedCodes([unit4125, unit4145]);
    expect(folded.has("CANON-PH|Canon|7230C008AA")).toBe(true);
  });

  it("keeps the provisional key shared and splits only the final key", () => {
    const folded = computeFoldedCodes([unit4125, unit4145]);
    expect(provisionalKeyOf(unit4125)).toBe(provisionalKeyOf(unit4145));
    expect(finalKeyOf(unit4125, folded)).not.toBe(finalKeyOf(unit4145, folded));
  });

  it("does not scope the model in when the code serves one model only", () => {
    const folded = computeFoldedCodes([unit4125]);
    expect(finalKeyOf(unit4125, folded)).toBe(provisionalKeyOf(unit4125));
  });

  it("never splits a compatibility row by model, even for a folded code", () => {
    const laserOccurrence = comp(
      { distributorPartCode: "5143B002AA", model: "Barcode Printing Kit-E1E", section: "RAM / ROM / HARD DISK / OTHER MEMORY MODULES", name: "Barcode Printing Kit-E1E" },
      "laser",
    );
    const ifOccurrence = comp(
      { distributorPartCode: "5143B002AA", model: "imageFORCE 1440", section: "Print Option", name: "Barcode Printing Kit-E1E" },
      "configurator",
    );
    const folded = computeFoldedCodes([laserOccurrence, ifOccurrence]);
    expect(finalKeyOf(laserOccurrence, folded)).toBe(finalKeyOf(ifOccurrence, folded));
  });

  it("does not fold a code on compatibility rows' models — an accessory's model is context", () => {
    const a = comp(
      { distributorPartCode: "5143B002AA", model: "Barcode Printing Kit-E1E", section: "RAM / ROM / HARD DISK / OTHER MEMORY MODULES", name: "Barcode Printing Kit-E1E" },
      "laser",
    );
    const b = comp(
      { distributorPartCode: "5143B002AA", model: "imageFORCE 1440", section: "Print Option", name: "Barcode Printing Kit-E1E" },
      "configurator",
    );
    expect(a.rowClass).toBe("compatibility");
    expect(b.rowClass).toBe("compatibility");
    expect(computeFoldedCodes([a, b]).size).toBe(0);
  });

  it("computeFinalIdentities composes the two folded sheets' unit rows apart in one pass", () => {
    const rows: IdentityRowInput[] = [
      { distributorPartCode: "7230C008AA", model: "iF 4125", configuration: null, name: "imageFORCE 4100 series", section: "Standard Configuration" },
      { distributorPartCode: "7230C008AA", model: "iF 4135,4145", configuration: null, name: "imageFORCE 4100 series", section: "Standard Configuration" },
    ];
    const { foldedCodes, finalKeys } = computeFinalIdentities(rows, { ...CANON, profile: "configurator" });
    expect(foldedCodes.has("CANON-PH|Canon|7230C008AA")).toBe(true);
    expect(finalKeys[0]).not.toBe(finalKeys[1]);
  });
});

describe("Item SKU composition (§4.2)", () => {
  const NO_FOLDED = new Set<string>();

  it("keeps the part code itself, verbatim, for a bare identity", () => {
    const c = comp({ distributorPartCode: "ABC-123 X", model: null, name: "Widget" });
    expect(composeItemSku(c, NO_FOLDED, new Set())).toBe("ABC-123 X");
  });

  it("returns null for a bare code that cannot fit the 60-char column", () => {
    const long = "X".repeat(61);
    const c = comp({ distributorPartCode: long, model: null, name: "Widget" });
    expect(composeItemSku(c, NO_FOLDED, new Set())).toBeNull();
  });

  it("composes code + configuration into a slug for a configured variant", () => {
    const c = comp(
      { distributorPartCode: "7188C003AA", model: "imageFORCE 1440", section: "Single Tray Configuration", name: "imageFORCE 1440" },
      "configurator",
    );
    expect(composeItemSku(c, NO_FOLDED, new Set())).toBe("7188C003AA-SINGLE-TRAY-CONFIGURATION");
  });

  it("composes the scoped model into the slug for a folded unit variant", () => {
    const a = comp(
      { distributorPartCode: "7230C008AA", model: "iF 4125", section: "Standard Configuration", name: "imageFORCE 4100 series" },
      "configurator",
    );
    const b = comp(
      { distributorPartCode: "7230C008AA", model: "iF 4135,4145", section: "Standard Configuration", name: "imageFORCE 4100 series" },
      "configurator",
    );
    const folded = computeFoldedCodes([a, b]);
    const skuA = composeItemSku(a, folded, new Set());
    const skuB = composeItemSku(b, folded, new Set());
    expect(skuA).toContain("4125");
    expect(skuB).toContain("4135");
    expect(skuA).not.toBe(skuB);
  });

  it("truncates to 60 chars and resolves a within-brand collision with the deterministic hash tail", () => {
    const c = comp({
      distributorPartCode: "7188C003AA",
      model: "imageFORCE 1440",
      configuration: "A very long configuration description that runs well past the sixty character column limit",
      name: "imageFORCE 1440",
    });
    const plain = composeItemSku(c, NO_FOLDED, new Set())!;
    expect(plain.length).toBeLessThanOrEqual(60);
    const collided = composeItemSku(c, NO_FOLDED, new Set([normalizeMpn(plain)]))!;
    expect(collided.length).toBeLessThanOrEqual(60);
    expect(collided).not.toBe(plain);
    expect(/-[0-9a-f]{8}$/.test(collided)).toBe(true);
    // Deterministic: the same identity + collision domain composes the same SKU.
    expect(composeItemSku(c, NO_FOLDED, new Set([normalizeMpn(plain)]))).toBe(collided);
  });

  it("extends the deterministic tail when the hash-tailed SKU is itself taken", () => {
    const c = comp({
      distributorPartCode: "7188C003AA",
      model: "imageFORCE 1440",
      configuration: "A very long configuration description that runs well past the sixty character column limit",
      name: "imageFORCE 1440",
    });
    const plain = composeItemSku(c, NO_FOLDED, new Set())!;
    const tailed = composeItemSku(c, NO_FOLDED, new Set([normalizeMpn(plain)]))!;
    const extended = composeItemSku(c, NO_FOLDED, new Set([normalizeMpn(plain), normalizeMpn(tailed)]))!;
    expect(extended).not.toBe(tailed);
    expect(extended.length).toBeLessThanOrEqual(60);
    expect(/-[0-9a-f]{16}$/.test(extended)).toBe(true);
    expect(composeItemSku(c, NO_FOLDED, new Set([normalizeMpn(plain), normalizeMpn(tailed)]))).toBe(extended);
  });

  it("slugs a code-less product from its model + name basis", () => {
    const c = comp({
      distributorPartCode: null,
      model: "DellEMC PowerEdge® R360 | 8C | 32GB | H355",
      name: "DellEMC PowerEdge® R360 | 8C | 32GB | H355",
    });
    const sku = composeItemSku(c, NO_FOLDED, new Set())!;
    expect(sku).toContain("R360");
    expect(sku.length).toBeLessThanOrEqual(60);
  });
});

describe("Item name composition (§4.1.1 identity convention)", () => {
  const NO_FOLDED = new Set<string>();

  it("appends the configuration discriminator to a defaulted name", () => {
    const c = comp(
      { distributorPartCode: "7188C003AA", model: "imageFORCE 1440", section: "Single Tray Configuration", name: "imageFORCE 1440" },
      "configurator",
    );
    expect(composeItemName(c, NO_FOLDED, "imageFORCE 1440", "Single Tray Configuration")).toBe(
      "imageFORCE 1440 — Single Tray Configuration",
    );
  });

  it("does not repeat a discriminator the name already carries", () => {
    const c = comp(
      { distributorPartCode: "7188C003AA", model: "imageFORCE 1440", configuration: "Single Tray", name: "imageFORCE 1440 Single Tray" },
      "configurator",
    );
    expect(composeItemName(c, NO_FOLDED, "imageFORCE 1440 Single Tray", "Single Tray")).toBe("imageFORCE 1440 Single Tray");
  });

  it("appends the scoped model for a folded unit variant", () => {
    const a = comp(
      { distributorPartCode: "7230C008AA", model: "iF 4125", section: "Standard Configuration", name: "imageFORCE 4100 series (4145/4135/4125) 230V" },
      "configurator",
    );
    const b = comp(
      { distributorPartCode: "7230C008AA", model: "iF 4135,4145", section: "Standard Configuration", name: "imageFORCE 4100 series (4145/4135/4125) 230V" },
      "configurator",
    );
    const folded = computeFoldedCodes([a, b]);
    const nameA = composeItemName(a, folded, "imageFORCE 4100 series (4145/4135/4125) 230V", "Standard Configuration");
    const nameB = composeItemName(b, folded, "imageFORCE 4100 series (4145/4135/4125) 230V", "Standard Configuration");
    expect(nameA).not.toBe(nameB);
    expect(nameA).toContain("iF 4125");
    expect(nameB).toContain("iF 4135,4145");
  });

  it("caps the composed name at 191 chars with the discriminator preserved", () => {
    const c = comp(
      { distributorPartCode: "7188C003AA", model: "imageFORCE 1440", configuration: "Single Tray Configuration", name: "x" },
      "configurator",
    );
    const name = composeItemName(c, NO_FOLDED, "N".repeat(300), "Single Tray Configuration");
    expect(name.length).toBeLessThanOrEqual(191);
    expect(name.endsWith("Single Tray Configuration")).toBe(true);
  });

  it("caps the name even when the discriminator suffix alone exceeds the column", () => {
    const longConfig = "C".repeat(300);
    const c = comp(
      { distributorPartCode: "7188C003AA", model: "imageFORCE 1440", configuration: longConfig, name: "imageFORCE 1440" },
      "configurator",
    );
    const name = composeItemName(c, NO_FOLDED, "imageFORCE 1440", longConfig);
    expect(name.length).toBeLessThanOrEqual(191);
  });
});

describe("P2 fix round 3 — scoped folding + SKU collision domain", () => {
  it("the folded set is scoped per supplier + brand: a code folded in one scope never folds another", () => {
    const opts = (supplierCode: string) => ({ supplierCode, brand: "Canon", profile: null });
    const a1 = identityComponentsFor({ distributorPartCode: "X-1", model: "M1", configuration: null, name: null, section: null }, opts("SUP-A"));
    const a2 = identityComponentsFor({ distributorPartCode: "X-1", model: "M2", configuration: null, name: null, section: null }, opts("SUP-A"));
    const b1 = identityComponentsFor({ distributorPartCode: "X-1", model: "M1", configuration: null, name: null, section: null }, opts("SUP-B"));
    const folded = computeFoldedCodes([a1, a2, b1]);
    expect(modelKeyScopedIn(a1, folded)).toBe(true);
    expect(modelKeyScopedIn(b1, folded)).toBe(false);
  });

  it("a bare SKU already carried in the brand falls through to the composed slug", () => {
    const c = comp({ distributorPartCode: "7230C008AA" });
    const taken = new Set([normalizeMpn("7230C008AA")]);
    const sku = composeItemSku(c, new Set<string>(), taken);
    expect(sku).not.toBe("7230C008AA");
    expect(sku).not.toBeNull();
    expect(taken.has(normalizeMpn(sku!))).toBe(false);
  });

  it("every hash tail is checked: successive collisions extend the tail until one is free", () => {
    const c = comp({ distributorPartCode: "P2CODE-5", configuration: "Std" });
    const taken = new Set<string>();
    const seen: string[] = [];
    for (let i = 0; i < 4; i++) {
      const sku = composeItemSku(c, new Set<string>(), taken);
      expect(sku).not.toBeNull();
      expect(taken.has(normalizeMpn(sku!))).toBe(false);
      seen.push(sku!);
      taken.add(normalizeMpn(sku!));
    }
    expect(new Set(seen).size).toBe(4);
  });
});
