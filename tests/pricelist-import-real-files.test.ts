// Parser v2 — AT-P1 + AT-P3 against the REAL distributor workbooks.
//
// Jerwin's make-sure (2026-12-15): per-row product identity — model
// + configuration + part code — must be carried by the parser output
// in a form verifiable against the source sheet. This suite pins,
// for each of the seven layout families, real rows whose
// model/configuration/part code/DP/SRP were read off the actual
// sheets (cell-level, from the workbooks in the rehearsal corpus).
//
// The corpus is distributor-confidential and is NEVER committed to
// this (public) repository: the suite runs only when the workbook
// directory is present (the server gate, the VM) and skips cleanly
// everywhere else, including CI.
//
// AT-P3 (v1 regression): the 8 rehearsal selections parse to the
// same staged-row totals as parser v1 staged (265), with exactly
// two deliberate differences, both from plan §3: (1) the two
// repeated header bands (Dell T160 row 24, LFP TC row 14) are
// counted as header bands instead of staged as rejected rows —
// 263 parsed rows + 2 header bands = 265; (2) the scanners Current
// sheet's DP now comes from the Suggested Dealer Price tier
// (§3.2), not the Distributor tier v1's rehearsal mapping used.
// The rehearsal's operator mappings for CS HW / WSI / SS HW were
// not recorded exactly; the mappings used here are stated in the
// pins below.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parsePricelistFile, type ParseInput } from "@/lib/pricelist/import/parse";
import { resolveImportLimits } from "@/lib/pricelist/import-limits";

const CANDIDATE_DIRS = [
  process.env.PRICELIST_FIXTURE_DIR,
  "/srv/muse/hacien/audit-srv/rehearsal-lists",
  join(homedir(), "workspace/hacien/rehearsal-lists-2026-12-13"),
].filter((d): d is string => typeof d === "string" && d.length > 0);
const FIXTURE_DIR = CANDIDATE_DIRS.find((d) => existsSync(join(d, "canon-laser-printers-oct-dec2026.xlsx")));

const LASER = "canon-laser-printers-oct-dec2026.xlsx";
const COPIERS = "canon-copiers-and-consumables-dec2026.xlsx";
const LFP = "canon-large-format-plotters-oct-dec2026.xlsx";
const SCANNERS = "canon-scanners-ims-oct-dec2026.xlsx";
const DELL = "Bridge-Distribution-Dell-Servers-Nov2026.xlsx";
const LENOVO = "VST-ECS-Lenovo-ThinkSystem-Servers-Nov2026.xlsx";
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

function rowAt(out: ReturnType<typeof parse>, rowNumber: number) {
  const row = out.rows.find((r) => r.rowNumber === rowNumber);
  expect(row, `expected a staged row at sheet row ${rowNumber}`).toBeDefined();
  return row!;
}

describe.skipIf(!FIXTURE_DIR)("AT-P1 — identity pins from the real workbooks, per layout family", () => {
  it("laser (SS HW): model + part code + DP + SRP from the sheet's own columns", () => {
    const out = parse(LASER, { sheet: "SS HW", headerRow: 3 });
    const r5 = rowAt(out, 5);
    expect(r5.model).toBe("LBP6030");
    expect(r5.distributorPartCode).toBe("8468B008AA");
    expect(r5.name).toBe("18ppm (A4), UFR II LT");
    expect(r5.dp?.toFixed(2)).toBe("6868.00");
    expect(r5.srp?.toFixed(2)).toBe("7658.00");
    expect(r5.section).toBe("MONOCHROME SFP (A4)");
  });

  it("laser consumables (SS CONS, EX-1): the operator pin names MODEL as the name column; the model field captures the same column", () => {
    const out = parse(LASER, { sheet: "SS CONS", headerRow: 3, mapping: { name: "MODEL" } });
    const r5 = rowAt(out, 5);
    expect(r5.name).toBe("EP-22");
    expect(r5.model).toBe("EP-22");
    expect(r5.distributorPartCode).toBe("1550A001AA");
    expect(r5.dp?.toFixed(2)).toBe("3740.00");
    expect(r5.srp?.toFixed(2)).toBe("4070.00");
    // Without the pin the sheet refuses — MACHINE MODELS is
    // compatibility text and is never guessed as a name (§4.1.1).
    expect(() => parse(LASER, { sheet: "SS CONS", headerRow: 3 })).toThrow(/no column found for: name/);
  });

  it("laser accessories (SS ACCESSORIES): the MODEL column holds the product's own name; DESCRIPTION is spec text", () => {
    const out = parse(LASER, { sheet: "SS ACCESSORIES", headerRow: 3 });
    const r5 = rowAt(out, 5);
    expect(r5.model).toBe("Barcode Printing Kit-E1E");
    expect(r5.distributorPartCode).toBe("5143B002AA");
    expect(r5.dp?.toFixed(2)).toBe("26100.00");
    expect(r5.srp?.toFixed(2)).toBe("28700.00");
  });

  it("copier consumables (CS CONS, EX-2): Item Name is the name; DP/SRP split by the super-header; no model is invented", () => {
    const out = parse(COPIERS, { sheet: "CS CONS_JUL 2026", headerRow: 7 });
    const r8 = rowAt(out, 8);
    expect(r8.name).toBe("TD-14 TONER");
    expect(r8.model).toBeNull();
    expect(r8.distributorPartCode).toBe("0279B004AA");
    expect(r8.dp?.toFixed(2)).toBe("4700.00");
    expect(r8.srp?.toFixed(2)).toBe("9800.00");
  });

  it("configurator (iF 1440): the sheet title is the model; unit and accessory rows both carry it as context", () => {
    const out = parse(COPIERS, { sheet: "iF 1440", headerRow: 10, profile: "configurator" });
    const unit = rowAt(out, 12);
    expect(unit.model).toBe("iF 1440");
    expect(unit.name).toBe("imageFORCE 1440");
    expect(unit.distributorPartCode).toBe("7188C003AA");
    expect(unit.dp?.toFixed(2)).toBe("37000.00");
    expect(unit.srp?.toFixed(2)).toBe("47800.00");
    expect(unit.section).toBe("Single Tray Configuration");
    const accessory = rowAt(out, 20);
    expect(accessory.model).toBe("iF 1440");
    expect(accessory.distributorPartCode).toBe("5146B002AA");
    expect(accessory.dp?.toFixed(2)).toBe("2900.00");
    // The sheet's three sub-tables open with repeated header bands.
    expect(out.headerBandRows).toEqual([17, 23, 27]);
  });

  it("LFP (TC): the model designation is the Description text itself; the second sub-table parses under its repeated band", () => {
    const out = parse(LFP, { sheet: "TC (HW & Cons)", headerRow: 7 });
    const r8 = rowAt(out, 8);
    expect(r8.name).toBe("TC-21");
    expect(r8.model).toBeNull();
    expect(r8.distributorPartCode).toBe("7055C006AB");
    expect(r8.dp?.toFixed(2)).toBe("57500.00");
    expect(r8.srp?.toFixed(2)).toBe("64900.00");
    expect(out.headerBandRows).toEqual([14]);
    const ink = rowAt(out, 15);
    expect(ink.name).toBe("PFI-050 BK");
    expect(ink.distributorPartCode).toBe("5698C001AA");
    expect(ink.dp?.toFixed(2)).toBe("1780.00");
  });

  it("LFP (WAP): configuration discriminates the code-less continuation rows; the merged name continues, flagged", () => {
    const out = parse(LFP, { sheet: "WAP", headerRow: 9 });
    const coded = rowAt(out, 10);
    expect(coded.distributorPartCode).toBe("815ZZ721");
    expect(coded.configuration).toBe("TX-5420/5330/5430");
    expect(coded.dp?.toFixed(2)).toBe("38700.00");
    expect(coded.srp?.toFixed(2)).toBe("46900.00");
    const cont = rowAt(out, 12);
    expect(cont.distributorPartCode).toBeNull();
    expect(cont.configuration).toBe("TZ-5320");
    expect(cont.name).toBe("Standard Warranty + one (1) year Additional Warranty");
    expect(cont.flags).toContain("name-from-merge");
    expect(cont.dp?.toFixed(2)).toBe("42500.00");
    // §4.1's eight priced rows: 4 coded + 4 code-less continuations.
    expect(out.rows.filter((r) => r.rejected === null)).toHaveLength(8);
    expect(out.headerBandRows).toEqual([16, 24, 29]);
  });

  it("scanners (IMS): Description carries the model designation; part code + tier prices verify", () => {
    const out = parse(SCANNERS, { sheet: "IMS Price List", headerRow: 7 });
    const r8 = rowAt(out, 8);
    expect(r8.name).toBe("DR-G2140");
    expect(r8.distributorPartCode).toBe("3149C003AF");
    expect(r8.dp?.toFixed(2)).toBe("461200.00");
    expect(r8.srp?.toFixed(2)).toBe("530400.00");
  });

  it("scanners (Current, hidden): refuses unconfirmed; under confirmation DP is the dealer tier and the hidden row is flagged", () => {
    expect(() => parse(SCANNERS, { sheet: "Current Price List", headerRow: 7 })).toThrow(/hidden/);
    const out = parse(SCANNERS, { sheet: "Current Price List", headerRow: 7, includeHidden: true });
    expect(out.sheetState).toBe("hidden");
    const r8 = rowAt(out, 8);
    // §3.2: Suggested Dealer Price (461,200), NOT the Distributor
    // Price (401,000) the v1 rehearsal mapping read.
    expect(r8.dp?.toFixed(2)).toBe("461200.00");
    expect(r8.srp?.toFixed(2)).toBe("530400.00");
    const r54 = rowAt(out, 54);
    expect(r54.hiddenRow).toBe(true);
    expect(r54.flags).toContain("row-hidden");
    expect(out.hiddenRowCount).toBe(1);
  });

  it("server-block (Dell T160): the model is the description's embedded first line; the product code is the row's own cell", () => {
    const out = parse(DELL, { sheet: "T160", headerRow: 6, profile: "server-block" });
    const r7 = rowAt(out, 7);
    expect(r7.model).toBe("210-BLHN");
    expect(r7.distributorPartCode).toBe("26368");
    expect(r7.dp?.toFixed(2)).toBe("207000.00");
    expect(r7.srp?.toFixed(2)).toBe("232000.00");
    expect(out.headerBandRows).toEqual([24]);
  });

  it("server-block (Dell R360): the code-less lead unit's model is its leading description line", () => {
    const out = parse(DELL, { sheet: "R360", headerRow: 6, profile: "server-block" });
    const r7 = rowAt(out, 7);
    expect(r7.distributorPartCode).toBeNull();
    expect(r7.model).toBe("DellEMC PowerEdge® R360 | 8C | 32GB | H355");
    expect(r7.dp?.toFixed(2)).toBe("325000.00");
  });

  it("server-block (Lenovo ST45): identity is the part number; no model is invented for this family", () => {
    const out = parse(LENOVO, { sheet: "ST45 V3", headerRow: 9 });
    const r15 = rowAt(out, 15);
    expect(r15.distributorPartCode).toBe("7DH5A02RAP");
    expect(r15.model).toBeNull();
    expect(r15.dp?.toFixed(2)).toBe("230000.00");
    expect(r15.srp).toBeNull();
  });

  it("server-block (Lenovo SR635): 'price upon request' rows read as check-price, part codes intact (the §3.1 token fixture)", () => {
    const out = parse(LENOVO, { sheet: "SR635 V3", headerRow: 9 });
    const r27 = rowAt(out, 27);
    expect(r27.distributorPartCode).toBe("4X77B09750");
    expect(r27.checkPrice).toBe(true);
    expect(r27.dp).toBeNull();
    const r28 = rowAt(out, 28);
    expect(r28.distributorPartCode).toBe("4X77B07420");
    expect(r28.checkPrice).toBe(true);
  });

  it("WSI summary: the two 1288 V8 rows compose apart on Config Name alone (the §3.1 identity case)", () => {
    const out = parse(WSI, {
      sheet: "SUMMARY",
      headerRow: 2,
      mapping: { name: "Part Number", model: "Part Number", configuration: "col:D" },
    });
    expect(out.rows).toHaveLength(6);
    const r4 = rowAt(out, 4);
    expect(r4.name).toBe("2288 V8");
    expect(r4.configuration).toBe("2P 2U 16core");
    expect(r4.dp?.toFixed(2)).toBe("852000.00");
    const configs = out.rows.filter((r) => r.name === "1288 V8").map((r) => r.configuration);
    expect(configs).toEqual(["2P 1U 16core", "1P 1U 16core"]);
  });
});

describe.skipIf(!FIXTURE_DIR)("AT-P3 — v1 regression: the 8 rehearsal selections", () => {
  // v1 staged counts (rehearsal record): SS HW 31, CS HW 57,
  // Current 64, T160 44, ST45 26, WSI 6, TC 12, R260 25 = 265.
  const selections: { file: string; opts: Partial<ParseInput>; v1Staged: number; bands: number[] }[] = [
    { file: LASER, opts: { sheet: "SS HW", headerRow: 3 }, v1Staged: 31, bands: [] },
    {
      file: COPIERS,
      opts: { sheet: "CS HW Price _JUL 2026", headerRow: 7, mapping: { partCode: "Model", name: "Configuration" } },
      v1Staged: 57,
      bands: [],
    },
    { file: SCANNERS, opts: { sheet: "Current Price List", headerRow: 7, includeHidden: true }, v1Staged: 64, bands: [] },
    { file: DELL, opts: { sheet: "T160", headerRow: 6, profile: "server-block" }, v1Staged: 44, bands: [24] },
    { file: LENOVO, opts: { sheet: "ST45 V3", headerRow: 9 }, v1Staged: 26, bands: [] },
    {
      file: WSI,
      opts: { sheet: "SUMMARY", headerRow: 2, mapping: { name: "Part Number", model: "Part Number", configuration: "col:D" } },
      v1Staged: 6,
      bands: [],
    },
    { file: LFP, opts: { sheet: "TC (HW & Cons)", headerRow: 7 }, v1Staged: 12, bands: [14] },
    { file: DELL, opts: { sheet: "R260", headerRow: 6, profile: "server-block" }, v1Staged: 25, bands: [] },
  ];

  it("each selection's parsed rows + header bands foot to its v1 staged count", () => {
    let parsedTotal = 0;
    let bandTotal = 0;
    for (const sel of selections) {
      const out = parse(sel.file, sel.opts);
      expect(out.headerBandRows, `${sel.opts.sheet} header bands`).toEqual(sel.bands);
      expect(out.rows.length + out.headerBandRows.length, `${sel.opts.sheet} rows + bands`).toBe(sel.v1Staged);
      parsedTotal += out.rows.length;
      bandTotal += out.headerBandRows.length;
    }
    expect(parsedTotal).toBe(263);
    expect(bandTotal).toBe(2);
    expect(parsedTotal + bandTotal).toBe(265);
  });
});
