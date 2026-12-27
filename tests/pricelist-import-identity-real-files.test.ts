// Pricelist plan slice P2 — identity composition against the REAL
// distributor workbooks (Jerwin's make-sure, 2026-12-15: per-row
// identity — model + configuration + part code — must be verifiable
// against the source sheet).
//
// Same fixture discipline as tests/pricelist-import-real-files.test.ts:
// the corpus is distributor-confidential, never committed; the suite
// runs only where the workbook directory is present and skips
// cleanly everywhere else, including CI.
//
// Pins:
// - the folded part code 7230C008AA: the iF 4125 (SL) and
//   iF 4135,4145 (SL) sheets' unit rows share the provisional
//   identity and compose APART in the final identity by modelKey
//   (§4.1.1) — AT-P4's two-sheets fixture. Slice P3-F: the model
//   each unit row carries is its BLOCK's model, captured from
//   the block's speed-licence row ("4125" / "4135" / "4145"),
//   not the shared sheet title — the title named the whole
//   family and folded the three models into one identity at
//   three prices (classification report divergence F2);
// - the WSI G25 pair: one code, two configurations, two identities;
// - the Dell R360 code-less lead unit keys on its model + name text;
// - the Barcode Kit 5143B002AA is ONE compatibility identity across
//   the laser accessories sheet and two configurator sheets.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parsePricelistFile, type ParseInput, type ParsedRow } from "@/lib/pricelist/import/parse";
import { resolveImportLimits } from "@/lib/pricelist/import-limits";
import {
  computeFinalIdentities,
  identityComponentsFor,
  provisionalKeyOf,
} from "@/lib/pricelist/import/identity";

const CANDIDATE_DIRS = [
  process.env.PRICELIST_FIXTURE_DIR,
  "/srv/muse/hacien/audit-srv/rehearsal-lists",
  join(homedir(), "workspace/hacien/rehearsal-lists-2026-12-13"),
].filter((d): d is string => typeof d === "string" && d.length > 0);
const FIXTURE_DIR = CANDIDATE_DIRS.find((d) => existsSync(join(d, "canon-laser-printers-oct-dec2026.xlsx")));

const LASER = "canon-laser-printers-oct-dec2026.xlsx";
const COPIERS = "canon-copiers-and-consumables-dec2026.xlsx";
const DELL = "Bridge-Distribution-Dell-Servers-Nov2026.xlsx";
const WSI = "wsi-pricelist-2026-12-11.xlsx";

function parse(file: string, opts: Partial<ParseInput>) {
  return parsePricelistFile({
    fileName: file,
    bytes: readFileSync(join(FIXTURE_DIR!, file)),
    limits: resolveImportLimits(),
    fallbackQuoteDate: new Date("2026-12-01T00:00:00Z"),
    fallbackValidUntil: new Date("2026-12-31T00:00:00Z"),
    today: new Date("2026-12-15T00:00:00Z"),
    ...opts,
  } as ParseInput);
}

const CANON = { supplierCode: "CANON-PH", brand: "Canon" } as const;
const byCode = (rows: ParsedRow[], code: string) => rows.filter((r) => r.distributorPartCode === code);

describe.skipIf(!FIXTURE_DIR)("AT-P4 — identity composition on the real workbooks", () => {
  it("the folded code 7230C008AA composes apart by model across its two sheets (§4.1.1)", () => {
    const a = parse(COPIERS, { sheet: "iF 4125 (SL)", headerRow: 10, profile: "configurator" });
    const b = parse(COPIERS, { sheet: "iF 4135,4145 (SL)", headerRow: 10, profile: "configurator" });
    const rowsA = byCode(a.rows, "7230C008AA");
    const rowsB = byCode(b.rows, "7230C008AA");
    expect(rowsA.length).toBeGreaterThan(0);
    expect(rowsB.length).toBeGreaterThan(0);
    // Provisional identity is shared (same code, same configuration)…
    const provA = provisionalKeyOf(identityComponentsFor(rowsA[0]!, { ...CANON, profile: "configurator" }));
    const provB = provisionalKeyOf(identityComponentsFor(rowsB[0]!, { ...CANON, profile: "configurator" }));
    expect(provA).toBe(provB);
    // …and the final identities compose apart by the scoped modelKey.
    const { foldedCodes, components, finalKeys } = computeFinalIdentities([...rowsA, ...rowsB], {
      ...CANON,
      profile: "configurator",
    });
    expect(foldedCodes.has("CANON-PH|Canon|7230C008AA")).toBe(true);
    // P3-F: each block's unit rows carry the block's own model —
    // the three speed models compose as three identities per
    // configuration, six final keys in all.
    const models = new Set(components.map((c) => c.model));
    expect(models).toEqual(new Set(["4125", "4135", "4145"]));
    const keyA = finalKeys[components.findIndex((c) => c.model === "4125")];
    const keyB = finalKeys[components.findIndex((c) => c.model === "4135")];
    expect(keyA).toBeDefined();
    expect(keyB).toBeDefined();
    expect(keyA).not.toBe(keyB);
    expect(new Set(finalKeys).size).toBe(6);
  });

  it("the WSI 1288 V8 pair is two identities on configuration alone", () => {
    const out = parse(WSI, {
      sheet: "SUMMARY",
      headerRow: 2,
      mapping: { name: "Part Number", model: "Part Number", configuration: "col:D" },
    });
    const pair = out.rows.filter((r) => r.name === "1288 V8");
    expect(pair).toHaveLength(2);
    const keys = pair.map((r) => provisionalKeyOf(identityComponentsFor(r, { supplierCode: "WSI", brand: "H3C", profile: "wsi-summary" })));
    expect(keys[0]).not.toBe(keys[1]);
  });

  it("the code-less Dell R360 lead unit keys on its model + name text", () => {
    const out = parse(DELL, { sheet: "R360", headerRow: 6, profile: "server-block" });
    const lead = out.rows.find((r) => r.rowNumber === 7)!;
    expect(lead.distributorPartCode).toBeNull();
    const c = identityComponentsFor(lead, { supplierCode: "DELL-PH", brand: "Dell", profile: "server-block" });
    expect(c.codeLess).toBe(true);
    expect(c.codeKey.startsWith("name:")).toBe(true);
    expect(c.codeKey).toContain("r360");
  });

  it("the Barcode Kit is ONE compatibility identity across three sheets", () => {
    const laser = parse(LASER, { sheet: "SS ACCESSORIES", headerRow: 3, profile: "laser" });
    const if1440 = parse(COPIERS, { sheet: "iF 1440", headerRow: 10, profile: "configurator" });
    const ifC1333 = parse(COPIERS, { sheet: "iF C1333", headerRow: 10, profile: "configurator" });
    const occurrences = [
      { row: byCode(laser.rows, "5143B002AA")[0]!, profile: "laser" as const },
      { row: byCode(if1440.rows, "5143B002AA")[0]!, profile: "configurator" as const },
      { row: byCode(ifC1333.rows, "5143B002AA")[0]!, profile: "configurator" as const },
    ];
    for (const o of occurrences) expect(o.row, "5143B002AA present on every sheet").toBeDefined();
    const keys = occurrences.map((o) =>
      provisionalKeyOf(identityComponentsFor(o.row, { ...CANON, profile: o.profile })),
    );
    expect(new Set(keys).size).toBe(1);
    const classes = occurrences.map((o) => identityComponentsFor(o.row, { ...CANON, profile: o.profile }).rowClass);
    expect(classes).toEqual(["compatibility", "compatibility", "compatibility"]);
  });

  it("the iF 1440 unit row's configuration comes from its section label", () => {
    const out = parse(COPIERS, { sheet: "iF 1440", headerRow: 10, profile: "configurator" });
    const unit = byCode(out.rows, "7188C003AA")[0]!;
    const c = identityComponentsFor(unit, { ...CANON, profile: "configurator" });
    expect(c.rowClass).toBe("unit");
    expect(c.configKey).toBe("single tray configuration");
    expect(c.codeKey).toBe("7188C003AA");
  });
});
