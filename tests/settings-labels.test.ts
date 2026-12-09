/**
 * Settings leaf label registry (Settings plan §4).
 *
 * Two proofs: (1) the registry COVERS the settings schema — every leaf
 * of every section in settingsSections has a registered label, so a new
 * schema field without a label fails here instead of reaching the
 * change log unlabelled (PR 9 re-checks against the log's own paths);
 * (2) the composition rules — group + " — " + leaf, bare-section and
 * fail-visible raw fallback for anything unregistered.
 *
 * The walker reads the Zod schemas' own structure (object = group,
 * everything else = leaf; wrappers and the taxYear pipe unwrap to the
 * object they carry) — no JSON-Schema conversion, which the refined /
 * transformed sections refuse.
 */
import { describe, expect, it } from "vitest";
import { SETTINGS_LEAF_LABELS, settingsLeafLabel } from "@/lib/settings/labels";
import { settingsSections } from "@/lib/settings/schema";

type ZodLike = {
  def?: {
    type?: string;
    shape?: Record<string, ZodLike>;
    innerType?: ZodLike;
    in?: ZodLike;
    out?: ZodLike;
  };
};

function unwrap(node: ZodLike): ZodLike {
  let current = node;
  for (let i = 0; i < 8; i += 1) {
    const def = current.def;
    if (!def) return current;
    if (
      (def.type === "optional" || def.type === "default" || def.type === "nullable" || def.type === "catch") &&
      def.innerType
    ) {
      current = def.innerType;
      continue;
    }
    if (def.type === "pipe" && def.in) {
      current = def.in;
      continue;
    }
    return current;
  }
  return current;
}

function walkSchema(node: ZodLike, prefix: string, groups: string[], leaves: string[]): void {
  const unwrapped = unwrap(node);
  const shape = unwrapped.def?.shape;
  if (unwrapped.def?.type === "object" && shape) {
    if (prefix) groups.push(prefix);
    for (const [key, child] of Object.entries(shape)) {
      walkSchema(child, prefix ? `${prefix}.${key}` : key, groups, leaves);
    }
    return;
  }
  leaves.push(prefix);
}

function schemaPaths(): { groups: string[]; leaves: string[] } {
  const groups: string[] = [];
  const leaves: string[] = [];
  for (const [section, schema] of Object.entries(settingsSections)) {
    walkSchema(schema as ZodLike, section, groups, leaves);
  }
  // The section roots themselves are SETTINGS_LABELS' business, not the
  // leaf registry's — only sub-section groups belong to this map.
  return { groups: groups.filter((g) => g.includes(".")), leaves };
}

describe("settings leaf label registry — schema coverage", () => {
  it("every schema leaf (and group) has a registered label", () => {
    const { groups, leaves } = schemaPaths();
    expect(leaves.length).toBeGreaterThan(150);
    const missing = [...groups, ...leaves].filter(
      (path) => SETTINGS_LEAF_LABELS[path] === undefined,
    );
    expect(missing).toEqual([]);
  });

  it("the registry holds no path the schema does not have", () => {
    const { groups, leaves } = schemaPaths();
    const known = new Set([...groups, ...leaves]);
    const stale = Object.keys(SETTINGS_LEAF_LABELS).filter((path) => !known.has(path));
    expect(stale).toEqual([]);
  });
});

describe("settingsLeafLabel — composition", () => {
  it("composes group + leaf with an em dash (the plan §4 example)", () => {
    expect(settingsLeafLabel("invoiceBooklet.salesInvoice.atpNo")).toBe("Sales Invoice — ATP no.");
    expect(settingsLeafLabel("invoiceBooklet.deliveryReceipt.seriesFrom")).toBe(
      "Delivery Receipt — Series from",
    );
    expect(settingsLeafLabel("taxCalendar.obligations.1701q.dueDay")).toBe("Form 1701Q — Due day");
    expect(settingsLeafLabel("numbering.quote.prefix")).toBe("Quote — Prefix");
    expect(settingsLeafLabel("alerts.goodsReceived.enabled")).toBe("Goods received — Send this alert");
  });

  it("a two-segment leaf stands alone; a group path returns the group label", () => {
    expect(settingsLeafLabel("approval.marginBelowPct")).toBe(
      "Needs approval if margin is below (%)",
    );
    expect(settingsLeafLabel("print.quoteTerms")).toBe("Quote terms");
    expect(settingsLeafLabel("invoiceBooklet.salesInvoice")).toBe("Sales Invoice");
    // A nested group (parent is itself a group) also stands alone —
    // never "Obligations — Form 1701Q".
    expect(settingsLeafLabel("taxCalendar.obligations.1701q")).toBe("Form 1701Q");
  });

  it("a bare section key returns the section label", () => {
    expect(settingsLeafLabel("invoiceBooklet")).toBe("invoice booklet");
    expect(settingsLeafLabel("taxYear")).toBe("tax year");
  });

  it("withholding versions compose code — field (the change log's non-schema family, PR 9)", () => {
    expect(settingsLeafLabel("withholding.GOV_GOODS_1.rate")).toBe("GOV_GOODS_1 — Rate %");
    expect(settingsLeafLabel("withholding.GOODS_1.appliesTo")).toBe("GOODS_1 — Applies to");
    expect(settingsLeafLabel("withholding.GOV_VAT_5.active")).toBe("GOV_VAT_5 — Active");
    // Unregistered field or a malformed shape: raw fallback, fail-visible.
    expect(settingsLeafLabel("withholding.GOV_GOODS_1.futureField")).toBe(
      "withholding.GOV_GOODS_1.futureField",
    );
    expect(settingsLeafLabel("withholding.GOV_GOODS_1")).toBe("withholding.GOV_GOODS_1");
  });

  it("the year-keyed income-tax-method record composes group — year (PR 9)", () => {
    expect(settingsLeafLabel("taxYear.incomeTaxMethodsByYear.2026")).toBe(
      "Income tax method by year — 2026",
    );
    // A non-year key is not this family: raw fallback, fail-visible.
    expect(settingsLeafLabel("taxYear.incomeTaxMethodsByYear.future")).toBe(
      "taxYear.incomeTaxMethodsByYear.future",
    );
  });

  it("unregistered paths fall back to the raw path, unchanged", () => {
    expect(settingsLeafLabel("invoiceBooklet.salesInvoice.futureField")).toBe(
      "invoiceBooklet.salesInvoice.futureField",
    );
    expect(settingsLeafLabel("nope.nope")).toBe("nope.nope");
    expect(settingsLeafLabel("salesInvoice.atpNo")).toBe("salesInvoice.atpNo");
  });
});
