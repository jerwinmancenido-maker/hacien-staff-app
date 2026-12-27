// Pricelist plan slice P3-F — the two conformance fixes the P3
// classification run found (classification report 2026-12-15,
// divergences F1 and F2), pinned against the REAL distributor
// workbooks (Jerwin's make-sure: per-row identity — model +
// configuration + part code — verifiable against the source
// sheet).
//
// Same fixture discipline as tests/pricelist-import-real-files.test.ts:
// the corpus is distributor-confidential, never committed; the
// suite runs only where the workbook directory is present and
// skips cleanly everywhere else, including CI.
//
// F1 (+124 phantom listings): on the six Canon copier ACC sheets
// the first block's title sits in the first band's super-header
// row ("Hardware Accessories" beside the tier labels), so no
// lone-cell section row ever opened that block and its rows
// defaulted to UNIT class with the sheet title as model — one
// accessory product composed as one identity per ACC sheet.
// The "Replaceable / Spare Items" blocks matched no section
// label and defaulted the same way. Pins: every priced row on
// the three ACC sheets below classes compatibility; the first
// block's rows carry the super-header title as their section;
// spare-block rows class compatibility on the series sheets
// too; an accessory code shared by an ACC sheet and a series
// sheet composes ONE identity.
//
// F2 (14 multi-model (SL) identities at 2–4 prices): on the
// multi-model (SL) sheets each block's unit row repeated one
// Mercury code at the block's own price, but the block's model
// was captured nowhere — it is named only by the block's
// speed-licence row. Pins: each block's unit rows carry the
// block's model; the folded code composes apart per model; a
// block with no speed-licence row keeps the sheet-title model
// (the verifiable fallback — nothing is guessed); a
// licence-named row in a non-unit section captures nothing.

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
const FIXTURE_DIR = CANDIDATE_DIRS.find((d) => existsSync(join(d, "canon-copiers-and-consumables-dec2026.xlsx")));

const COPIERS = "canon-copiers-and-consumables-dec2026.xlsx";
const CANON = { supplierCode: "CANON", brand: "Canon", profile: "configurator" } as const;

function parse(sheet: string, headerRow: number) {
  return parsePricelistFile({
    fileName: COPIERS,
    bytes: readFileSync(join(FIXTURE_DIR!, COPIERS)),
    limits: resolveImportLimits(),
    fallbackQuoteDate: new Date("2026-12-01T00:00:00Z"),
    fallbackValidUntil: new Date("2026-12-31T00:00:00Z"),
    today: new Date("2026-12-15T00:00:00Z"),
    sheet,
    headerRow,
    profile: "configurator",
  } as ParseInput);
}

const priced = (rows: ParsedRow[]) => rows.filter((r) => r.rejected === null && (r.dp !== null || r.checkPrice));
const cls = (r: ParsedRow) => identityComponentsFor(r, CANON).rowClass;

describe.skipIf(!FIXTURE_DIR)("P3-F — ACC-sheet classing and (SL) block models on the real workbooks", () => {
  it("F1: every priced row on the ACC sheets classes compatibility, first block included", () => {
    for (const [sheet, headerRow, count] of [
      ["iF 4000 ACC", 9, 33],
      ["iF C3100 ACC", 9, 52],
      ["C5100 ACC", 10, 45],
    ] as const) {
      const rows = priced(parse(sheet, headerRow).rows);
      expect(rows.length, `${sheet} priced rows`).toBe(count);
      expect(rows.every((r) => cls(r) === "compatibility"), `${sheet} all compatibility`).toBe(true);
      // The first block's rows carry the title its super-header
      // row prints — the section a reader of the sheet sees.
      const firstBlock = rows.filter((r) => r.section === "Hardware Accessories");
      expect(firstBlock.length, `${sheet} first block`).toBeGreaterThan(10);
    }
  });

  it("F1: the Replaceable / Spare Items blocks class compatibility on the series sheets", () => {
    for (const sheet of ["iF C3026", "iF C3150"] as const) {
      const rows = priced(parse(sheet, 10).rows);
      const spare = rows.filter((r) => r.section === "Replaceable / Spare Items");
      expect(spare.length, `${sheet} spare rows`).toBeGreaterThan(0);
      expect(spare.every((r) => cls(r) === "compatibility"), `${sheet} spare compatibility`).toBe(true);
      // The sheet's own unit rows still class unit.
      expect(rows.some((r) => cls(r) === "unit"), `${sheet} keeps its units`).toBe(true);
    }
  });

  it("F1: an accessory shared by the ACC sheet and the series sheet is ONE identity", () => {
    const acc = priced(parse("iF C3100 ACC", 9).rows);
    const series = priced(parse("iF C3150", 10).rows);
    const accRow = acc.find((r) => r.distributorPartCode === "7202C001AA")!;
    const seriesRow = series.find((r) => r.distributorPartCode === "7202C001AA")!;
    expect(accRow, "SP DADF-E1 on the ACC sheet").toBeDefined();
    expect(seriesRow, "SP DADF-E1 on the series sheet").toBeDefined();
    expect(accRow.section).toBe("Hardware Accessories");
    expect(cls(accRow)).toBe("compatibility");
    expect(cls(seriesRow)).toBe("compatibility");
    expect(provisionalKeyOf(identityComponentsFor(accRow, CANON))).toBe(
      provisionalKeyOf(identityComponentsFor(seriesRow, CANON)),
    );
    const { finalKeys, components } = computeFinalIdentities([...acc, ...series], CANON);
    const keys = new Set(
      components.flatMap((c, i) => (c.codeKey === "7202C001AA" ? [finalKeys[i]!] : [])),
    );
    expect(keys.size).toBe(1);
  });

  it("F2: each (SL) block's unit rows carry the block's model from its speed-licence row", () => {
    const rows = priced(parse("iF C5150,C5160,C5170 (SL)", 10).rows);
    const units = rows.filter((r) => r.distributorPartCode === "6378C011AA");
    expect(units.map((r) => [r.model, identityComponentsFor(r, CANON).configKey])).toEqual([
      ["C5150", "standard configuration"],
      ["C5150", "4 cassette configuration"],
      ["C5160", "standard configuration"],
      ["C5160", "4 cassette configuration"],
      ["C5170", "standard configuration"],
      ["C5170", "4 cassette configuration"],
    ]);
    const { finalKeys, components } = computeFinalIdentities(rows, CANON);
    const keys = new Set(
      components.flatMap((c, i) => (c.codeKey === "6378C011AA" ? [finalKeys[i]!] : [])),
    );
    expect(keys.size).toBe(6);
  });

  it("F2: the four-model sheet splits its shared code four ways", () => {
    const rows = priced(parse("iF C611,C521,C431,C331 (SL)", 10).rows);
    const units = rows.filter((r) => r.distributorPartCode === "6989C006AA");
    expect(units.map((r) => r.model)).toEqual(["C611", "C521", "C431", "C331"]);
    expect(new Set(units.map((r) => r.dp)).size).toBe(4);
  });

  it("F2: a block with no speed-licence row keeps the sheet-title model — nothing is guessed", () => {
    const rows = priced(parse("iF 1440", 10).rows);
    const unit = rows.find((r) => r.distributorPartCode === "7188C003AA")!;
    expect(unit).toBeDefined();
    expect(unit.model).toBe("iF 1440");
    expect(cls(unit)).toBe("unit");
  });

  it("F2: a licence-named row in a non-unit section captures no model", () => {
    const rows = priced(parse("iF 710,610,520 (SL)", 10).rows);
    const option = rows.find((r) => r.distributorPartCode === "6608C001AA")!;
    expect(option).toBeDefined();
    expect(option.name).toContain("License");
    expect(option.model).toBe("iF 710,610,520");
    // …while the sheet's three blocks still split by model.
    const units = rows.filter((r) => r.distributorPartCode === "7054C007AA");
    expect(units.map((r) => r.model)).toEqual(["710", "610", "520"]);
  });
});
