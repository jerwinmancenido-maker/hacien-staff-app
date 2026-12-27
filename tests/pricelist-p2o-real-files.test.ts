import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { classifyRows, type ClassifiedRow } from "../src/lib/pricelist/import/match";
import { identityComponentsFor, provisionalKeyOf } from "../src/lib/pricelist/import/identity";
import { resolveImportLimits } from "../src/lib/pricelist/import-limits";
import { parsePricelistFile, type ParsedRow } from "../src/lib/pricelist/import/parse";
import { listSheets } from "../src/lib/pricelist/import/xlsx";

// Slice P2-O acceptance (plan §12, AT-P4b's census half): the option
// rows of the two server workbooks, read with the SHIPPED parser and
// the server-block profile, foot to the plan's committed counts —
// 161 option rows programme-wide (Dell 97 + Lenovo 64) deduping to
// 73 distinct option products (Dell 42 + Lenovo 31), against 25 unit
// rows on the model sheets (Dell 11 + Lenovo 10) plus Lenovo's 3 ROK
// and 1 iSUPPORT standalone listings. Option-to-unit attachment is
// provable from the sheet structure: every option row sits under a
// compatibility section of a sheet that also carries its unit rows.
//
// The corpus is distributor-confidential and is NEVER committed: the
// suite runs only when the rehearsal workbooks are on disk (the
// server rehearsal folder, or the local mirror) and skips cleanly
// everywhere else, including CI.

const CANDIDATE_DIRS = [
  process.env.PRICELIST_FIXTURE_DIR,
  "/srv/muse/hacien/audit-srv/rehearsal-lists",
  path.join(homedir(), "workspace/hacien/rehearsal-lists-2026-12-13"),
].filter((d): d is string => Boolean(d));

const FIXTURE_DIR = CANDIDATE_DIRS.find((d) => existsSync(d) && readdirSync(d).some((f) => f.endsWith(".xlsx")));

const LIMITS = resolveImportLimits();
const QUOTE_DATE = new Date("2026-11-15T00:00:00Z");
const VALID_UNTIL = new Date("2026-12-31T00:00:00Z");
const TODAY = new Date("2026-12-15T00:00:00Z");

function workbook(fileName: string) {
  const bytes = new Uint8Array(readFileSync(path.join(FIXTURE_DIR!, fileName)));
  return { bytes, sheets: listSheets(Buffer.from(bytes), LIMITS).map((s) => s.name) };
}

function classifySheet(bytes: Uint8Array, sheet: string, headerRow: number, brand: string, supplierCode: string) {
  const parsed = parsePricelistFile({
    fileName: "workbook.xlsx",
    bytes,
    sheet,
    headerRow,
    profile: "server-block",
    fallbackQuoteDate: QUOTE_DATE,
    fallbackValidUntil: VALID_UNTIL,
    today: TODAY,
    limits: LIMITS,
  });
  const rows = classifyRows({
    rows: parsed.rows,
    items: [],
    brand,
    supplierCode,
    previousRecords: [],
    otherRecords: [],
    profile: "server-block",
  });
  return rows.filter((r) => !r.rejected);
}

function optionKey(row: ClassifiedRow | ParsedRow, supplierCode: string, brand: string): string {
  return provisionalKeyOf(identityComponentsFor(row, { supplierCode, brand, profile: "server-block" }));
}

describe.skipIf(!FIXTURE_DIR)("P2-O real files — the server workbooks' option census (AT-P4b)", () => {
  it("Dell: 7 sheets, 108 priced rows = 11 units + 97 options, deduping to 42 option products", () => {
    const { bytes, sheets } = workbook("Bridge-Distribution-Dell-Servers-Nov2026.xlsx");
    expect(sheets).toHaveLength(7);
    const all: ClassifiedRow[] = [];
    for (const sheet of sheets) all.push(...classifySheet(bytes, sheet, 6, "Dell", "BRIDGE"));
    const priced = all.filter((r) => r.dp !== null || r.checkPrice);
    expect(priced).toHaveLength(108);
    const options = priced.filter((r) => r.optionAttach);
    const units = priced.filter((r) => !r.optionAttach);
    expect(options).toHaveLength(97);
    expect(units).toHaveLength(11);
    expect(new Set(options.map((r) => optionKey(r, "BRIDGE", "Dell"))).size).toBe(42);
    // Attachment is provable from the sheet structure: every option
    // row carries the compatibility section it was read under.
    expect(options.every((r) => r.section !== null && r.section !== "")).toBe(true);
  });

  it("Dell: the Device CAL 25381 occurs 7 times — five at ₱13,000, two at ₱12,500 (majority governs, §4.3)", () => {
    const { bytes, sheets } = workbook("Bridge-Distribution-Dell-Servers-Nov2026.xlsx");
    const all: ClassifiedRow[] = [];
    for (const sheet of sheets) all.push(...classifySheet(bytes, sheet, 6, "Dell", "BRIDGE"));
    const cals = all.filter((r) => r.optionAttach && r.distributorPartCode === "25381");
    expect(cals).toHaveLength(7);
    expect(cals.filter((r) => Number(r.dp) === 13000)).toHaveLength(5);
    expect(cals.filter((r) => Number(r.dp) === 12500)).toHaveLength(2);
  });

  it("Lenovo: 78 priced rows = 14 listings (10 units + 3 ROK + 1 iSUPPORT) + 64 options, deduping to 31 option products", () => {
    const { bytes, sheets } = workbook("VST-ECS-Lenovo-ThinkSystem-Servers-Nov2026.xlsx");
    // The workbook carries 9 sheets: a "Summary" cover plus the 8
    // product sheets (6 models + ROK + iSUPPORT). The cover is not a
    // priced list — the parser refuses it outright (no part-code /
    // description / DP columns) — and the census runs over the
    // product sheets.
    expect(sheets).toHaveLength(9);
    expect(sheets).toContain("Summary");
    expect(() => classifySheet(bytes, "Summary", 9, "Lenovo", "VST-ECS")).toThrow(/columns cannot be read/);
    const productSheets = sheets.filter((s) => s !== "Summary");
    expect(productSheets).toHaveLength(8);
    const all: ClassifiedRow[] = [];
    for (const sheet of productSheets) all.push(...classifySheet(bytes, sheet, 9, "Lenovo", "VST-ECS"));
    const priced = all.filter((r) => r.dp !== null || r.checkPrice);
    expect(priced).toHaveLength(78);
    const options = priced.filter((r) => r.optionAttach);
    const units = priced.filter((r) => !r.optionAttach);
    expect(options).toHaveLength(64);
    expect(units).toHaveLength(14);
    expect(new Set(options.map((r) => optionKey(r, "VST-ECS", "Lenovo"))).size).toBe(31);
    expect(options.every((r) => r.section !== null && r.section !== "")).toBe(true);
  });

  it("Lenovo SR635: the two text-priced rows are check-price OPTION rows (no DP, no cost record at apply)", () => {
    const { bytes, sheets } = workbook("VST-ECS-Lenovo-ThinkSystem-Servers-Nov2026.xlsx");
    const sr635 = sheets.find((s) => s.includes("SR635"));
    expect(sr635).toBeTruthy();
    const rows = classifySheet(bytes, sr635!, 9, "Lenovo", "VST-ECS");
    const checkPriced = rows.filter((r) => r.checkPrice);
    expect(checkPriced).toHaveLength(2);
    for (const r of checkPriced) {
      expect(r.optionAttach).toBe(true);
      expect(r.dp).toBeNull();
      expect(["4X77B09750", "4X77B07420"]).toContain(r.distributorPartCode);
    }
  });
});
