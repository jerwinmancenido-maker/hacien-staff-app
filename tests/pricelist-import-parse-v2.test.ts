// Parser v2 (full-scope staging plan §3, slice P1) — the mechanics
// pins. The real-workbook identity pins live in the sibling suite
// (pricelist-import-real-files.test.ts, AT-P1); this file pins each
// §3 mechanic on synthetic fixtures shaped exactly like the real
// sheets they were designed against.

import { describe, expect, it } from "vitest";
import { deflateSync, crc32 } from "node:zlib";
import { parsePricelistFile } from "@/lib/pricelist/import/parse";
import { LAYOUT_PROFILES, modelFromSheetTitle } from "@/lib/pricelist/import/profiles";
import { resolveImportLimits } from "@/lib/pricelist/import-limits";

const TODAY = new Date("2026-12-15T00:00:00Z");
const LIST_DATE = new Date("2026-12-01T00:00:00Z");

function parseCsv(text: string, overrides = {}) {
  return parsePricelistFile({
    fileName: "list.csv",
    bytes: new TextEncoder().encode(text),
    limits: resolveImportLimits(),
    fallbackQuoteDate: LIST_DATE,
    fallbackValidUntil: new Date("2026-12-31T00:00:00Z"),
    today: TODAY,
    ...overrides,
  });
}

function parseXlsx(bytes: Buffer, overrides = {}) {
  return parsePricelistFile({
    fileName: "list.xlsx",
    bytes,
    limits: resolveImportLimits(),
    fallbackQuoteDate: LIST_DATE,
    fallbackValidUntil: new Date("2026-12-31T00:00:00Z"),
    today: TODAY,
    ...overrides,
  });
}

// --- Minimal XLSX builder (same pattern as the sibling suite),
// parameterised on sheet name/state, with mergeCells support. ---
interface ZipEntry {
  name: string;
  data: Buffer;
  deflate?: boolean;
}

function buildZip(entries: ZipEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, "utf8");
    const stored = e.deflate ? deflateSync(e.data) : e.data;
    const method = e.deflate ? 8 : 0;
    const crc = crc32(e.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, stored);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(stored.length, 20);
    central.writeUInt32LE(e.data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + stored.length;
  }
  const centralStart = offset;
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(centralStart, 16);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

const RELS = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;

function workbookXml(sheetName: string, state?: string): string {
  const stateAttr = state ? ` state="${state}"` : "";
  return `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${sheetName}" sheetId="1"${stateAttr} r:id="rId1"/></sheets></workbook>`;
}

function xlsxBytes(sheetXml: string, shared: string[], sheetName = "List", state?: string): Buffer {
  const sst =
    `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${shared.length}" uniqueCount="${shared.length}">` +
    shared.map((s) => `<si><t>${s}</t></si>`).join("") +
    `</sst>`;
  return buildZip([
    { name: "xl/workbook.xml", data: Buffer.from(workbookXml(sheetName, state)) },
    { name: "xl/_rels/workbook.xml.rels", data: Buffer.from(RELS) },
    { name: "xl/sharedStrings.xml", data: Buffer.from(sst) },
    { name: "xl/worksheets/sheet1.xml", data: Buffer.from(sheetXml) },
  ]);
}

const SHEET_OPEN = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>`;
const SHEET_CLOSE = `</sheetData></worksheet>`;

describe("§3.2 — super-header disambiguation", () => {
  it("scanners Current shape: DP comes from the Suggested Dealer Price column, never the Distributor column", () => {
    // Super row names four tiers; every price header cell reads
    // "(VAT-Inc)". v1 read the FIRST price-ish column it could —
    // the rehearsal priced this sheet off the wrong tier.
    const out = parseCsv(
      ",,,,,,Distributor Price,,Suggested Dealer Price,,SRP\n" +
        "Category,Item Code,Description,,,,(VAT-Inc),,(VAT-Inc),,(VAT-Inc)\n" +
        ",3149C003AE,DR-G2140,,,,401000,,461200,,530400\n",
      { headerRow: 2 },
    );
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.dp?.toFixed(2)).toBe("461200.00");
    expect(out.rows[0]!.srp?.toFixed(2)).toBe("530400.00");
  });

  it("a Price column under an SRP super-header is never read as DP — the file refuses rather than guess a tier", () => {
    expect(() =>
      parseCsv(",,SRP\n" + "Item Code,Description,Price (VAT-Inc)\n" + "X-1,Widget,5000\n", { headerRow: 2 }),
    ).toThrow(/no column found for: dp/);
  });

  it("CS CONS shape: two (VAT-Inc) columns split into DP and SRP by their super-headers", () => {
    const out = parseCsv(
      ",,,,,Suggested Dealer Price,Suggested Retail Price\n" +
        "No.,Item Code,Item Name,Description,Yield,Price (VAT-Inc),SRP (VAT-Inc)\n" +
        "1,0279B004AA,TD-14 TONER,iR 5000,43000,4700,9800\n",
      { headerRow: 2 },
    );
    expect(out.rows[0]!.name).toBe("TD-14 TONER");
    expect(out.rows[0]!.dp?.toFixed(2)).toBe("4700.00");
    expect(out.rows[0]!.srp?.toFixed(2)).toBe("9800.00");
  });

  it("the tier labels may sit rows above the header (WAP shape: super row, blank rows, header)", () => {
    // CSV header rows count the rows the CSV reader returns (blank
    // lines are skipped by the reader), so the super row is row 1
    // and the header is row 2 here; the XLSX original carries two
    // blank sheet rows between them, which the tier scan walks past
    // the same way.
    const out = parseCsv(
      ",,,,Suggested Dealer Price,SRP\n" +
        ",Item Code,Item Description,For Item Model,(VAT-Inc),(VAT-Inc)\n" +
        ",815ZZ721,Standard Warranty,TX-5420,38700,46900\n",
      { headerRow: 2 },
    );
    expect(out.rows[0]!.dp?.toFixed(2)).toBe("38700.00");
    expect(out.rows[0]!.srp?.toFixed(2)).toBe("46900.00");
    expect(out.rows[0]!.configuration).toBe("TX-5420");
  });
});

describe("§3.3 — per-band mapping", () => {
  it("a repeated header band re-resolves the mapping — a second sub-table with reordered columns parses under its own layout", () => {
    const out = parseCsv(
      "Part Number,Description,DP\n" +
        "A-1,Widget One,100\n" +
        "DP,Description,Part Number\n" +
        "200,Widget Two,B-2\n",
    );
    expect(out.headerBandRows).toEqual([3]);
    expect(out.rows).toHaveLength(2);
    expect(out.rows[0]!.distributorPartCode).toBe("A-1");
    expect(out.rows[1]!.distributorPartCode).toBe("B-2");
    expect(out.rows[1]!.name).toBe("Widget Two");
    expect(out.rows[1]!.dp?.toFixed(2)).toBe("200.00");
  });

  it("a letter pin applies to the first band only; a later band re-resolves by header text", () => {
    const out = parseCsv(
      "Part Number,Description,Notes,DP\n" +
        "A-1,Widget One,conf-A,100\n" +
        "Part Number,Description,Configuration,DP\n" +
        "B-2,Widget Two,conf-B,200\n",
      { mapping: { configuration: "col:C" } },
    );
    expect(out.headerBandRows).toEqual([3]);
    expect(out.rows[0]!.configuration).toBe("conf-A");
    expect(out.rows[1]!.configuration).toBe("conf-B");
  });
});

describe("§3.4 — total rows", () => {
  it("a code-less total row is counted, never staged; a coded total-like product stages", () => {
    const out = parseCsv(
      "Part Number,Description,DP\n" +
        "A-1,Widget One,100\n" +
        ",Total,,5000\n" +
        ",Grand Total:,,9000\n" +
        "T-9,Total Care Plan,300\n",
    );
    expect(out.totalRows).toEqual([3, 4]);
    expect(out.rows.map((r) => r.distributorPartCode)).toEqual(["A-1", "T-9"]);
  });
});

describe("§3.1 — capture fields, tokens and caps", () => {
  it("the 'price upon request' token reads as check-price (the SR635 correction)", () => {
    const out = parseCsv(
      "Part Number,Description,DP,Remarks\n" +
        "4X77B09750,ThinkSystem RDIMM,price upon request,On Hand\n" +
        "4X77B07420,ThinkSystem RDIMM 64,Price on request,On Hand\n",
    );
    expect(out.rows[0]!.checkPrice).toBe(true);
    expect(out.rows[0]!.dp).toBeNull();
    expect(out.rows[0]!.rejected).toBeNull();
    expect(out.rows[1]!.checkPrice).toBe(true);
  });

  it("SRP captures numerically; a text SRP cell reads as no SRP, flagged, never a rejection", () => {
    const out = parseCsv(
      "Part Number,Description,DP,SRP\n" + "A-1,Widget,100,150\n" + "B-2,Gadget,200,no incoming\n",
    );
    expect(out.rows[0]!.srp?.toFixed(2)).toBe("150.00");
    expect(out.rows[1]!.srp).toBeNull();
    expect(out.rows[1]!.flags).toContain("srp-unreadable");
    expect(out.rows[1]!.rejected).toBeNull();
  });

  it("carried item (a): a part code over 120 characters is capped + flagged at parse — never persisted verbatim to kill a staging batch", () => {
    const longCode = "X".repeat(121);
    const out = parseCsv("Part Number,Description,DP\n" + `${longCode},Widget,100\n`);
    expect(out.rows[0]!.rejected).toBeNull();
    expect(out.rows[0]!.distributorPartCode).toBe("X".repeat(120));
    expect(out.rows[0]!.flags).toContain("partcode-truncated");
  });

  it("carried item (a): the cap applies to REJECTED rows too — staging persists every parsed row verbatim", () => {
    const longCode = "Y".repeat(150);
    const out = parseCsv("Part Number,Description,DP\n" + `${longCode},Widget,not-a-price\n`);
    expect(out.rows[0]!.rejected).toBe("the DP is not a number");
    expect(out.rows[0]!.distributorPartCode).toBe("Y".repeat(120));
    expect(out.rows[0]!.flags).toContain("partcode-truncated");
  });

  it("model and configuration cap at 1000 with flags, like-for-like with the name cap", () => {
    const out = parseCsv(
      "Model,Configuration,Part Number,Description,DP\n" +
        `${"M".repeat(1001)},${"C".repeat(1001)},A-1,Widget,100\n`,
      { limits: resolveImportLimits({ maxCellChars: 3000 }) },
    );
    expect(out.rows[0]!.model).toBe("M".repeat(1000));
    expect(out.rows[0]!.configuration).toBe("C".repeat(1000));
    expect(out.rows[0]!.flags).toContain("model-truncated");
    expect(out.rows[0]!.flags).toContain("configuration-truncated");
    expect(out.rows[0]!.rejected).toBeNull();
  });

  it("carried item (c): the 'Models' and 'Model Code' headers resolve as the model column", () => {
    const a = parseCsv("Models,Part Number,Description,DP\n" + "LBP6030,A-1,Widget,100\n");
    expect(a.rows[0]!.model).toBe("LBP6030");
    const b = parseCsv("Model Code,Part Number,Description,DP\n" + "MF275dw,A-1,Widget,100\n");
    expect(b.rows[0]!.model).toBe("MF275dw");
  });

  it("a letter pin names a column whose header text cannot be typed exactly (WSI's Config Name)", () => {
    const out = parseCsv(
      "Type,Part Number,Model,Config Name / Please click the sheet of the corresponding model for the bill of materials,DP\n" +
        "Server#1,2288 V8,,2P 2U 16core,852000\n",
      { mapping: { name: "Part Number", configuration: "col:D" } },
    );
    expect(out.rows[0]!.name).toBe("2288 V8");
    expect(out.rows[0]!.configuration).toBe("2P 2U 16core");
  });
});

describe("§3.5 + §3.6 — XLSX shapes: hidden sheets/rows, merged cells", () => {
  const SHARED = ["Part Number", "Description", "DP", "A-1", "Widget", "B-2", "Gadget"];
  const body =
    `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>` +
    `<row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2" t="s"><v>4</v></c><c r="C2"><v>100</v></c></row>` +
    `<row r="3" hidden="1"><c r="A3" t="s"><v>5</v></c><c r="B3" t="s"><v>6</v></c><c r="C3"><v>200</v></c></row>`;

  it("a hidden sheet refuses without the explicit confirmation, and stages under it — named in the parse result", () => {
    const bytes = xlsxBytes(SHEET_OPEN + body + SHEET_CLOSE, SHARED, "List", "hidden");
    expect(() => parseXlsx(bytes)).toThrow(/hidden/);
    const out = parseXlsx(bytes, { includeHidden: true });
    expect(out.sheetState).toBe("hidden");
    expect(out.rows).toHaveLength(2);
  });

  it("a hidden ROW stages, flagged — and counted", () => {
    const bytes = xlsxBytes(SHEET_OPEN + body + SHEET_CLOSE, SHARED);
    const out = parseXlsx(bytes);
    expect(out.rows[1]!.hiddenRow).toBe(true);
    expect(out.rows[1]!.flags).toContain("row-hidden");
    expect(out.rows[0]!.hiddenRow).toBe(false);
    expect(out.hiddenRowCount).toBe(1);
  });

  it("§3.6: a merged two-row header (WSI shape) — the covered second header row is not a data row and the mapping reads through the merge", () => {
    const shared = ["Type", "Part Number", "Model", "DP", "Server#1", "2288 V8", "852000"];
    const sheet =
      SHEET_OPEN +
      `<row r="2"><c r="A2" t="s"><v>0</v></c><c r="B2" t="s"><v>1</v></c><c r="C2" t="s"><v>2</v></c><c r="D2" t="s"><v>3</v></c></row>` +
      `<row r="3"></row>` +
      `<row r="4"><c r="A4" t="s"><v>4</v></c><c r="B4" t="s"><v>5</v></c><c r="D4"><v>852000</v></c></row>` +
      `</sheetData><mergeCells count="4"><mergeCell ref="A2:A3"/><mergeCell ref="B2:B3"/><mergeCell ref="C2:C3"/><mergeCell ref="D2:D3"/></mergeCells></worksheet>`;
    const out = parseXlsx(xlsxBytes(sheet, shared), {
      headerRow: 2,
      mapping: { name: "Part Number", model: "Part Number" },
    });
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.distributorPartCode).toBe("2288 V8");
    expect(out.rows[0]!.model).toBe("2288 V8");
    expect(out.rows[0]!.dp?.toFixed(2)).toBe("852000.00");
  });

  it("§3.6: a data row whose name cell is covered by a merge with the row above continues that name, flagged", () => {
    const shared = ["Item Code", "Item Description", "For Item Model", "DP", "815ZZ721", "Standard Warranty", "TX-5420", "TZ-5320"];
    const sheet =
      SHEET_OPEN +
      `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c></row>` +
      `<row r="2"><c r="A2" t="s"><v>4</v></c><c r="B2" t="s"><v>5</v></c><c r="C2" t="s"><v>6</v></c><c r="D2"><v>38700</v></c></row>` +
      `<row r="3"><c r="C3" t="s"><v>7</v></c><c r="D3"><v>42500</v></c></row>` +
      `</sheetData><mergeCells count="1"><mergeCell ref="B2:B3"/></mergeCells></worksheet>`;
    const out = parseXlsx(xlsxBytes(sheet, shared));
    expect(out.rows).toHaveLength(2);
    expect(out.rows[1]!.name).toBe("Standard Warranty");
    expect(out.rows[1]!.flags).toContain("name-from-merge");
    expect(out.rows[1]!.configuration).toBe("TZ-5320");
    expect(out.rows[1]!.distributorPartCode).toBeNull();
  });
});

describe("panel fix round — scenario-hunt findings on the §3 machinery", () => {
  it("M1: a merged banner title naming a tier does not poison the price mapping", () => {
    const shared = ["Suggested Dealer Price List — December 2026", "Part Code", "Description", "Qty", "Price", "A-1", "Widget"];
    const sheet =
      SHEET_OPEN +
      `<row r="1"><c r="A1" t="s"><v>0</v></c></row>` +
      `<row r="3"><c r="A3" t="s"><v>1</v></c><c r="B3" t="s"><v>2</v></c><c r="C3" t="s"><v>3</v></c><c r="D3" t="s"><v>4</v></c></row>` +
      `<row r="4"><c r="A4" t="s"><v>5</v></c><c r="B4" t="s"><v>6</v></c><c r="C4"><v>5</v></c><c r="D4"><v>100</v></c></row>` +
      `</sheetData><mergeCells count="1"><mergeCell ref="A1:D1"/></mergeCells></worksheet>`;
    const out = parseXlsx(xlsxBytes(sheet, shared), { headerRow: 3 });
    expect(out.rows[0]!.dp?.toFixed(2)).toBe("100.00");
    expect(out.rows[0]!.distributorPartCode).toBe("A-1");
  });

  it("M3: with tiers named but no dealer tier, DP never falls back onto the Distributor column — the file refuses", () => {
    expect(() =>
      parseCsv(",,,Distributor Price,SRP\n" + "Item Code,Description,Notes,Unit Price,Unit Price\n" + "X-1,Widget,x,300,500\n", {
        headerRow: 2,
      }),
    ).toThrow(/no column found for: dp/);
  });

  it("M2: a later band with a DIFFERENT header shape inherits no tiers — its header row stages visibly instead of silently remapping", () => {
    const out = parseCsv(
      ",,,Suggested Dealer Price,SRP\n" +
        "Item Code,Description,Notes,(VAT-Inc),(VAT-Inc)\n" +
        "A-1,Widget One,x,100,150\n" +
        "Description,Item Code,(VAT-Inc),(VAT-Inc),Notes\n" +
        "Widget Two,B-2,200,250,y\n",
      { headerRow: 2 },
    );
    expect(out.headerBandRows).toEqual([]);
    const bandShaped = out.rows.find((r) => r.name === "Item Code");
    expect(bandShaped).toBeDefined();
    expect(bandShaped!.rejected).not.toBeNull();
  });

  it("M2: a later band with the IDENTICAL header shape inherits the first band's tiers", () => {
    const out = parseCsv(
      ",,,Suggested Dealer Price,SRP\n" +
        "Item Code,Description,Notes,(VAT-Inc),(VAT-Inc)\n" +
        "A-1,Widget One,x,100,150\n" +
        "Second Table\n" +
        "Item Code,Description,Notes,(VAT-Inc),(VAT-Inc)\n" +
        "B-2,Widget Two,y,200,250\n",
      { headerRow: 2 },
    );
    expect(out.headerBandRows).toEqual([5]);
    expect(out.rows).toHaveLength(2);
    expect(out.rows[1]!.dp?.toFixed(2)).toBe("200.00");
    expect(out.rows[1]!.srp?.toFixed(2)).toBe("250.00");
    expect(out.rows[1]!.section).toBe("Second Table");
  });

  it("M4: a header-shaped row heading a non-pricelist table is not adopted as a band", () => {
    const out = parseCsv(
      "Part Number,Description,DP\n" +
        "A-1,Widget,100\n" +
        "Part,Description,Cost\n" +
        "GEN-1,Generator spec,not-a-price\n",
    );
    expect(out.headerBandRows).toEqual([]);
    expect(out.rows).toHaveLength(3);
    expect(out.rows[1]!.name).toBe("Description");
    expect(out.rows[1]!.rejected).not.toBeNull();
  });

  it("M6 + m1: 'Total Amount', 'Total (VAT-Inc)' and a lone 'Grand Total' cell are counted as totals, never staged or made a section", () => {
    const out = parseCsv(
      "Part Number,Description,DP\n" +
        "A-1,Widget,100\n" +
        ",Total Amount,,5000\n" +
        ",Total (VAT-Inc),,6000\n" +
        "Grand Total\n" +
        "B-2,Gadget,200\n",
    );
    expect(out.totalRows).toEqual([3, 4, 5]);
    expect(out.rows.map((r) => r.distributorPartCode)).toEqual(["A-1", "B-2"]);
    expect(out.rows[1]!.section).toBeNull();
  });

  it("m2: an SRP too large for the column reads as unreadable, and an over-precise SRP is rounded with a flag", () => {
    const out = parseCsv(
      "Part Number,Description,DP,SRP\n" + "A-1,Widget,100,99999999999999999999\n" + "B-2,Gadget,200,100.007\n",
    );
    expect(out.rows[0]!.srp).toBeNull();
    expect(out.rows[0]!.flags).toContain("srp-unreadable");
    expect(out.rows[0]!.rejected).toBeNull();
    expect(out.rows[1]!.srp?.toFixed(2)).toBe("100.01");
    expect(out.rows[1]!.flags).toContain("srp-rounded");
  });

  it("m2: a DP too large for the column is a row problem, checked after rounding", () => {
    const out = parseCsv(
      "Part Number,Description,DP\n" +
        "A-1,Widget,9999999999999.99\n" +
        "B-2,Gadget,10000000000000\n" +
        "C-3,Gizmo,9999999999999.995\n",
    );
    expect(out.rows[0]!.dp?.toFixed(2)).toBe("9999999999999.99");
    expect(out.rows[0]!.rejected).toBeNull();
    expect(out.rows[1]!.dp).toBeNull();
    expect(out.rows[1]!.rejected).toBe("the DP is too large");
    expect(out.rows[2]!.dp).toBeNull();
    expect(out.rows[2]!.rejected).toBe("the DP is too large");
  });

  it("m5: a letter pin past the sheet's last column refuses loudly on the first band", () => {
    expect(() => parseCsv("Part Number,Description,DP\nA-1,Widget,100\n", { mapping: { dp: "col:Z" } })).toThrow(
      /pins dp to column Z/,
    );
  });
});

describe("§3.8 — layout profiles as data", () => {
  it("the seven profiles of the census are declared, each with its §3.1 model source", () => {
    expect(Object.keys(LAYOUT_PROFILES).sort()).toEqual(
      ["configurator", "copier-consumables", "laser", "lfp", "scanners", "server-block", "wsi-summary"].sort(),
    );
    expect(LAYOUT_PROFILES["configurator"].modelSource).toBe("sheetTitle");
    expect(LAYOUT_PROFILES["server-block"].modelSource).toBe("firstLineOfName");
    expect(LAYOUT_PROFILES["laser"].modelSource).toBe("column");
    expect(LAYOUT_PROFILES["configurator"].compatibilitySectionLabels).toContain("Consumables");
  });

  it("modelFromSheetTitle strips only the speed-licence qualifier", () => {
    expect(modelFromSheetTitle("iF 1440")).toBe("iF 1440");
    expect(modelFromSheetTitle("iF 6155,6160,6170 SL")).toBe("iF 6155,6160,6170");
    expect(modelFromSheetTitle("iF C5150,C5160,C5170 (SL)")).toBe("iF C5150,C5160,C5170");
    expect(modelFromSheetTitle("iF 4000 ACC")).toBe("iF 4000 ACC");
  });

  it("configurator profile: the sheet's own title is every row's model (unit and accessory alike — §4.1.1 context)", () => {
    const shared = ["Mercury Code", "Item Name", "Price", "7188C003AA", "imageFORCE 1440", "5146B002AA", "MiCARD Kit"];
    const sheet =
      SHEET_OPEN +
      `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>` +
      `<row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2" t="s"><v>4</v></c><c r="C2"><v>37000</v></c></row>` +
      `<row r="3"><c r="A3" t="s"><v>5</v></c><c r="B3" t="s"><v>6</v></c><c r="C3"><v>2900</v></c></row>` +
      SHEET_CLOSE;
    const out = parseXlsx(xlsxBytes(sheet, shared, "iF 1440"), { profile: "configurator" });
    expect(out.rows.map((r) => r.model)).toEqual(["iF 1440", "iF 1440"]);
    expect(out.rows.map((r) => r.name)).toEqual(["imageFORCE 1440", "MiCARD Kit"]);
  });

  it("server-block profile: the model is the description's first line; a first line over 120 chars is not a model", () => {
    const out = parseCsv(
      "PRODUCT CODE,DESCRIPTION,Dealer Price\n" +
        `"26368","210-BLHN\nDellEMC PowerEdge T160 | 16GB",207000\n` +
        `,"${"Z".repeat(130)}\nsecond line",5000\n`,
      { profile: "server-block" },
    );
    expect(out.rows[0]!.model).toBe("210-BLHN");
    expect(out.rows[1]!.model).toBeNull();
  });
});

describe("panel round 2 — delta-hunt + cold-review residuals", () => {
  it("a tier named outside the known vocabulary (Wholesale) is still another tier: DP refuses, never lands on it", () => {
    expect(() =>
      parseCsv(
        ",,,Wholesale Price,SRP\n" +
          "Item Code,Description,Notes,Unit Price,Unit Price\n" +
          "X-1,Widget,x,300,500\n",
        { headerRow: 2 },
      ),
    ).toThrow(/no column found for: dp/);
  });

  it("a note row between the super-header and the header does not lose the tiers", () => {
    const out = parseCsv(
      ",,,SRP,Suggested Dealer Price\n" +
        ",,,,(all prices in PHP)\n" +
        "Item Code,Description,Notes,Price,Price\n" +
        "X-1,Widget,x,500,300\n",
      { headerRow: 3 },
    );
    expect(out.rows[0]!.dp?.toNumber()).toBe(300);
    expect(out.rows[0]!.srp?.toNumber()).toBe(500);
  });

  it("a genuine band whose first product is unpriced still adopts; the sub-table reads under the new mapping", () => {
    const out = parseCsv(
      "Part Number,Description,DP\n" +
        "A-1,Widget,100\n" +
        "Description,Part Number,DP\n" +
        "Bundled Stand,STAND-1,\n" +
        "Gadget,B-2,200\n",
    );
    expect(out.headerBandRows).toEqual([3]);
    const last = out.rows[out.rows.length - 1]!;
    expect(last.distributorPartCode).toBe("B-2");
    expect(last.name).toBe("Gadget");
    expect(last.dp?.toNumber()).toBe(200);
  });

  it("the widened total labels (Sub-Total:, Total Amount Due, Total Payable) count as totals, never candidates", () => {
    const out = parseCsv(
      "Part Number,Description,DP\n" + "A-1,Widget,100\n" + ",Sub-Total:,500\n" + ",Total Amount Due,500\n" + ",Total Payable,500\n",
    );
    expect(out.totalRows).toEqual([3, 4, 5]);
    expect(out.rows).toHaveLength(1);
  });

  it("a tier pick never lands on a non-price column (a super-header merged over Yield + Price)", () => {
    const out = parseCsv(
      ",,Suggested Dealer Price,Suggested Dealer Price\n" + "Item Code,Description,Yield,Price\n" + "X-1,Widget,43000,4700\n",
      { headerRow: 2 },
    );
    expect(out.rows[0]!.dp?.toNumber()).toBe(4700);
  });

  it("a header-shaped row resolving only two of three required fields is not a band: it stages visibly, never silently remaps", () => {
    const out = parseCsv("Part Number,Description,DP\n" + "A-1,Widget,100\n" + "Item Code,Product Name,Dealer Cost\n" + "X-9,New Widget,250\n");
    expect(out.headerBandRows).toEqual([]);
    const bandShaped = out.rows.find((r) => r.name === "Product Name");
    expect(bandShaped).toBeDefined();
    expect(bandShaped!.rejected).not.toBeNull();
  });

  it("a band headed 'Product Description' adopts under the new name alias", () => {
    const out = parseCsv(
      "Part Number,Description,DP\n" + "A-1,Widget,100\n" + "Item Code,Product Description,Dealer Price\n" + "X-9,New Widget,250\n",
    );
    expect(out.headerBandRows).toEqual([3]);
    const last = out.rows[out.rows.length - 1]!;
    expect(last.distributorPartCode).toBe("X-9");
    expect(last.name).toBe("New Widget");
    expect(last.dp?.toNumber()).toBe(250);
  });

  it("an SRP that rounds UP across the DECIMAL(15,2) bound reads as unreadable, never a staging killer", () => {
    const out = parseCsv("Part Number,Description,DP,SRP\n" + "X-1,Widget,100,9999999999999.999\n");
    expect(out.rows[0]!.srp).toBeNull();
    expect(out.rows[0]!.flags).toContain("srp-unreadable");
  });

  it("a section from the previous band does not leak into the next band's rows", () => {
    const out = parseCsv(
      "Part Number,Description,DP\n" + "Hardware\n" + "A-1,Widget,100\n" + "Part Number,Description,DP\n" + "B-2,Gadget,200\n",
    );
    expect(out.headerBandRows).toEqual([4]);
    expect(out.rows[1]!.section).toBeNull();
  });
});

describe("panel round 3 — delta-hunt round-2 residuals", () => {
  it("a super-header naming ONLY unknown tiers (Wholesale / List) is still a super-header: DP refuses, never lands on them", () => {
    expect(() =>
      parseCsv(",,,Wholesale Price,List Price\n" + "Item Code,Description,Notes,Unit Price,Unit Price\n" + "X-1,Widget,x,300,500\n", {
        headerRow: 2,
      }),
    ).toThrow(/no column found for: dp/);
    expect(() =>
      parseCsv(",,,Wholesale Price,Reseller Price\n" + "Item Code,Description,Notes,Unit Price,Unit Price\n" + "X-1,Widget,x,300,500\n", {
        headerRow: 2,
      }),
    ).toThrow(/no column found for: dp/);
  });

  it("a lone note or section row in a non-price column between the super-header and the header does not lose the tiers", () => {
    const withNote = parseCsv(
      ",,,SRP,Suggested Dealer Price\n" + ",Prices subject to change,,,\n" + "Item Code,Description,Notes,Price,Price\n" + "X-1,Widget,x,500,300\n",
      { headerRow: 3 },
    );
    expect(withNote.rows[0]!.dp?.toNumber()).toBe(300);
    expect(withNote.rows[0]!.srp?.toNumber()).toBe(500);
    const withSection = parseCsv(
      ",,,SRP,Suggested Dealer Price\n" + "Hardware Accessories,,,,\n" + "Item Code,Description,Notes,Price,Price\n" + "X-1,Widget,x,500,300\n",
      { headerRow: 3 },
    );
    expect(withSection.rows[0]!.dp?.toNumber()).toBe(300);
    expect(withSection.rows[0]!.srp?.toNumber()).toBe(500);
  });

  it("a dealer tier over a column headed bare 'Net' is the DP column", () => {
    const out = parseCsv(
      ",,,,Suggested Dealer Price,\n" + "Item Code,Description,Notes,Unit Price,Net,Other\n" + "X-1,Widget,x,500,300,z\n",
      { headerRow: 2 },
    );
    expect(out.rows[0]!.dp?.toNumber()).toBe(300);
  });

  it("a spec-block header followed by the original table resuming is NOT adopted: the resumed rows keep the true mapping", () => {
    const out = parseCsv(
      "Part Number,Description,DP\n" +
        "A-1,Widget,100\n" +
        "Description,Part Number,DP\n" +
        "Colour,Black,\n" +
        "Weight,2kg,\n" +
        "B-2,Gadget,200\n" +
        "C-3,Gizmo,300\n",
    );
    expect(out.headerBandRows).toEqual([]);
    const resumed = out.rows.find((r) => r.distributorPartCode === "B-2");
    expect(resumed).toBeDefined();
    expect(resumed!.name).toBe("Gadget");
    expect(resumed!.dp?.toNumber()).toBe(200);
  });

  it("a genuine reordered band with three unpriced lead rows still adopts (the strong-parse vote)", () => {
    const out = parseCsv(
      "Part Number,Description,DP\n" +
        "A-1,Widget,100\n" +
        "Description,Part Number,DP\n" +
        "Lead One,L-1,\n" +
        "Lead Two,L-2,\n" +
        "Lead Three,L-3,\n" +
        "Gadget,B-2,200\n",
    );
    expect(out.headerBandRows).toEqual([3]);
    const last = out.rows[out.rows.length - 1]!;
    expect(last.name).toBe("Gadget");
    expect(last.distributorPartCode).toBe("B-2");
    expect(last.dp?.toNumber()).toBe(200);
  });

  it("the further total labels (Total Invoice Amount, Total Net Amount, Amount Due, Total Sales) count as totals", () => {
    const out = parseCsv(
      "Part Number,Description,DP\n" + "A-1,Widget,100\n" + ",Total Invoice Amount,500\n" + ",Total Net Amount,500\n" + ",Amount Due,500\n" + ",Total Sales,500\n",
    );
    expect(out.totalRows).toEqual([3, 4, 5, 6]);
    expect(out.rows).toHaveLength(1);
  });
});

describe("panel round 4 — delta-hunt round-3 residuals", () => {
  it("the band vote reads shapes, not digits: digit-less codes with digit-bearing names do not adopt a false band", () => {
    const out = parseCsv(
      "Part Number,Description,DP\n" +
        "A-1,Widget,100\n" +
        "Description,Part Number,DP\n" +
        "Colour,Black,\n" +
        "Weight,2kg,\n" +
        "ABC,Toner T13,200\n" +
        "DEF,Ink Cartridge 88,300\n" +
        "GHI,Paper A4,400\n",
    );
    expect(out.headerBandRows).toEqual([]);
    const resumed = out.rows.find((r) => r.distributorPartCode === "ABC");
    expect(resumed).toBeDefined();
    expect(resumed!.name).toBe("Toner T13");
    expect(resumed!.dp?.toNumber()).toBe(200);
  });

  it("the band vote reads shapes, not digits: a genuine reordered band with digit-less codes adopts", () => {
    const out = parseCsv(
      "Part Number,Description,DP\n" + "A-1,Widget,100\n" + "Description,Part Number,DP\n" + "Gadget,ABC,200\n" + "Gizmo,DEF,300\n",
    );
    expect(out.headerBandRows).toEqual([3]);
    const gadget = out.rows.find((r) => r.name === "Gadget");
    expect(gadget).toBeDefined();
    expect(gadget!.distributorPartCode).toBe("ABC");
    expect(gadget!.dp?.toNumber()).toBe(200);
  });

  it("long unknown-tier labels (past the old 32-char bound) are still labels: DP refuses, never lands on them", () => {
    expect(() =>
      parseCsv(
        ",,,Wholesale Pricing For Reseller Partners,List Pricing For All End User Customers Nationwide\n" +
          "Item Code,Description,Notes,Unit Price,Unit Price\n" +
          "X-1,Widget,x,300,500\n",
        { headerRow: 2 },
      ),
    ).toThrow(/no column found for: dp/);
  });

  it("a short promo note over the DP column is an unknown label: the sheet refuses loudly instead of repricing onto the next column", () => {
    expect(() =>
      parseCsv(",,Internal,Now On Sale,\n" + "Item Code,Description,Notes,Unit Price,Price\n" + "X-1,Widget,x,300,500\n", {
        headerRow: 2,
      }),
    ).toThrow(/no column found for: dp/);
  });

  it("the super walk never crosses a data row into a previous table's tier row", () => {
    const out = parseCsv(
      ",,,SRP,Suggested Dealer Price\n" + "P-9,Old Widget,x,111,222\n" + "Item Code,Description,Notes,Price,Price\n" + "X-1,Widget,x,500,300\n",
      { headerRow: 3 },
    );
    expect(out.rows[0]!.dp?.toNumber()).toBe(500);
    expect(out.rows[0]!.srp).toBeNull();
  });
});

describe("panel round 5 — delta-hunt round-4 residuals", () => {
  it("a genuine band whose rows the vote cannot score (short names) refuses loudly, never stages swapped", () => {
    expect(() =>
      parseCsv("Part Number,Description,DP\n" + "A-1,Widget,100\n" + "Description,Part Number,DP\n" + "Pen,ABC,200\n" + "Mug,DEF,300\n" + "Cup,GHI,400\n"),
    ).toThrow(/cannot tell which column order/);
  });

  it("a genuine band whose codes carry spaces refuses loudly, never stages swapped", () => {
    expect(() =>
      parseCsv(
        "Part Number,Description,DP\n" + "A-1,Widget,100\n" + "Description,Part Number,DP\n" + "Blue Widget,AB 123,200\n" + "Red Gadget,CD 456,300\n",
      ),
    ).toThrow(/cannot tell which column order/);
  });

  it("dated unknown-tier labels are labels all the same: DP refuses, never lands on the Wholesale column", () => {
    expect(() =>
      parseCsv(",,,Wholesale Pricing 2026,List Pricing 2026\n" + "Item Code,Description,Notes,Unit Price,Unit Price\n" + "X-1,Widget,x,300,500\n", {
        headerRow: 2,
      }),
    ).toThrow(/no column found for: dp/);
  });

  it("wordy unknown-tier labels (over ten words) are labels all the same: DP refuses", () => {
    expect(() =>
      parseCsv(
        ",,,Wholesale Pricing For All Authorized Reseller Partners Across The Entire Country This Year,List Pricing For All Authorized Reseller Partners Across The Entire Country This Year\n" +
          "Item Code,Description,Notes,Unit Price,Unit Price\n" +
          "X-1,Widget,x,300,500\n",
        { headerRow: 2 },
      ),
    ).toThrow(/no column found for: dp/);
  });

  it("a letterhead row (name text, no code, no price numbers) does not hide the tier row above it", () => {
    const out = parseCsv(
      ",,,SRP,Suggested Dealer Price\n" +
        ",Hacien Solutions Incorporated,Cambridge Village Cainta Rizal,,\n" +
        "Item Code,Description,Notes,Price,Price\n" +
        "X-1,Widget,x,500,300\n",
      { headerRow: 3 },
    );
    expect(out.rows[0]!.dp?.toNumber()).toBe(300);
    expect(out.rows[0]!.srp?.toNumber()).toBe(500);
  });

  it("an unknown label does not ban a self-declaring Dealer Price column (the B1 shape)", () => {
    const out = parseCsv(
      ",,,Wholesale,SRP,\n" + "Item Code,Description,Notes,Unit Price,Unit Price,Dealer Price\n" + "X-1,Widget,x,300,500,250\n",
      { headerRow: 2 },
    );
    expect(out.rows[0]!.dp?.toNumber()).toBe(250);
    expect(out.rows[0]!.srp?.toNumber()).toBe(500);
  });
});

describe("panel round 6 — delta-hunt round-5 residuals", () => {
  it("a super row carrying the model family still counts as a super-header: unknown tiers refuse, never price", () => {
    expect(() =>
      parseCsv(",,ThinkPad X1 Family,,Wholesale,List\n" + "Item Code,Description,Model,Notes,Unit Price,Unit Price\n" + "X-1,Widget,M1,x,300,500\n", {
        headerRow: 2,
      }),
    ).toThrow(/no column found for: dp/);
  });

  it("a crossed super-header never swaps DP and SRP against self-declaring headers", () => {
    const out = parseCsv(",,,SRP,Dealer Price\n" + "Item Code,Description,Notes,Dealer Price,SRP\n" + "X-1,Widget,x,250,500\n", {
      headerRow: 2,
    });
    expect(out.rows[0]!.dp?.toNumber()).toBe(250);
    expect(out.rows[0]!.srp?.toNumber()).toBe(500);
  });

  it("a spec block followed by short-named products does NOT trip the ambiguity refusal: the rows stage under the true mapping", () => {
    const out = parseCsv(
      "Part Number,Description,DP\n" +
        "A-1,Long Widget Name,100\n" +
        "Description,Part Number,DP\n" +
        "Colour,Black,\n" +
        "Weight,2kg,\n" +
        "ABC,Pen,200\n" +
        "DEF,Mug,300\n" +
        "GHI,Cup,400\n",
    );
    expect(out.headerBandRows).toEqual([]);
    const resumed = out.rows.find((r) => r.distributorPartCode === "ABC");
    expect(resumed).toBeDefined();
    expect(resumed!.name).toBe("Pen");
    expect(resumed!.dp?.toNumber()).toBe(200);
  });
});

describe("panel round 7 — delta-hunt round-6 residuals", () => {
  it("dated tier SENTENCES over a model-family super row are still tier labels: the sheet refuses, never prices off Wholesale", () => {
    expect(() =>
      parseCsv(
        ",,ThinkPad X1 Family,,Wholesale prices valid from 01 December 2026,List prices valid from 01 December 2026 onwards\n" +
          "Item Code,Description,Model,Notes,Unit Price,Unit Price\n" +
          "X-1,Widget,M1,x,300,500\n",
        { headerRow: 2 },
      ),
    ).toThrow(/no column found for: dp/);
  });

  it("a genuine unscorable band whose first product is unpriced refuses loudly, never stages swapped", () => {
    expect(() =>
      parseCsv(
        "Part Number,Description,DP\n" + "A-1,Long Widget Name,100\n" + "Description,Part Number,DP\n" + "Pen,ABC,\n" + "Mug,DEF,300\n" + "Cup,GHI,400\n",
      ),
    ).toThrow(/cannot tell which column order/);
  });

  it("one space in one part code does not flip a genuine band silent: the ambiguity refusal fires", () => {
    expect(() =>
      parseCsv(
        "Part Number,Description,DP\n" + "A-1,Long Widget Name,100\n" + "Description,Part Number,DP\n" + "Pen,AB C,200\n" + "Mug,DEF,300\n" + "Cup,GHI,400\n",
      ),
    ).toThrow(/cannot tell which column order/);
  });
});

describe("panel round 8 — delta-hunt round-7 residuals", () => {
  it("short code-shaped product names (PEN, T13) under a genuine band refuse loudly, never stage swapped", () => {
    expect(() =>
      parseCsv(
        "Part Number,Description,DP\n" + "A-1,Long Widget Name,100\n" + "Description,Part Number,DP\n" + "PEN,ABC,200\n" + "MUG,DEF,300\n" + "CUP,GHI,400\n",
      ),
    ).toThrow(/cannot tell which column order/);
    expect(() =>
      parseCsv(
        "Part Number,Description,DP\n" + "A-1,Long Widget Name,100\n" + "Description,Part Number,DP\n" + "T13,ABC,200\n" + "T14,DEF,300\n" + "T15,GHI,400\n",
      ),
    ).toThrow(/cannot tell which column order/);
  });

  it("an effectivity SENTENCE naming the dealer tier over the SRP column is not a tier label: the sheet refuses, never prices DP off it", () => {
    expect(() =>
      parseCsv(
        ",,ALL ORDER BASIS,,,Dealer rates effective from 01 December 2026 until further notice\n" +
          "Item Code,Description,Model,Notes,Unit Price,Unit Price\n" +
          "X-1,Widget,M1,x,250,500\n",
        { headerRow: 2 },
      ),
    ).toThrow(/no column found for: dp/);
  });

  it("a short genuine sub-band is judged on its own rows, not the next table's: it refuses loudly instead of staging swapped", () => {
    expect(() =>
      parseCsv(
        "Part Number,Description,DP\n" +
          "A-1,Long Widget Name,100\n" +
          "Description,Part Number,DP\n" +
          "Pen,ABC,200\n" +
          "Mug,DEF,300\n" +
          "Part Number,Description,DP\n" +
          "XYZ,Long Product Name,500\n" +
          "XYZ2,Another Long Name,600\n" +
          "XYZ3,Third Long Name,700\n",
      ),
    ).toThrow(/cannot tell which column order/);
  });
});

describe("panel round 9 — delta-hunt round-8 residuals", () => {
  it("a mixed-order stretch with no header repeat refuses: both mappings strong-read different rows", () => {
    expect(() =>
      parseCsv(
        "Part Number,Description,DP\n" +
          "A-1,Long Widget Name,100\n" +
          "Description,Part Number,DP\n" +
          "Long Pen Name,ABC,200\n" +
          "Long Mug Name,DEF,300\n" +
          "B-2,Another Long Name,600\n" +
          "B-3,Yet Another Name,700\n" +
          "B-4,Third Long Name,800\n",
      ),
    ).toThrow(/mix two column orders/);
  });

  it("a clause-shaped dealer note over the SRP column ('Dealer rates from Dec 2026') is not a tier label: the sheet refuses", () => {
    expect(() =>
      parseCsv(
        ",,,,,Dealer rates from Dec 2026\n" + "Item Code,Description,Model,Notes,Unit Price,Unit Price\n" + "X-1,Widget,M1,x,250,500\n",
        { headerRow: 2 },
      ),
    ).toThrow(/no column found for: dp/);
  });

  it("a genuine 32-char dealer label still picks its tier (the boundary, locked)", () => {
    const out = parseCsv(",,,Suggested Dealer Price VAT Inclusive,SRP\n" + "Item Code,Description,Notes,Unit Price,Unit Price\n" + "X-1,Widget,x,250,500\n", {
      headerRow: 2,
    });
    expect(out.rows[0]!.dp?.toNumber()).toBe(250);
    expect(out.rows[0]!.srp?.toNumber()).toBe(500);
  });
});

describe("panel round 10 — delta-hunt round-9 residuals", () => {
  it("a swapped sub-band that fills the whole adoption window is still guarded: resumed original-order rows refuse the sheet", () => {
    expect(() =>
      parseCsv(
        "Part Number,Description,DP\n" +
          "A-1,Long Widget Name,100\n" +
          "Description,Part Number,DP\n" +
          "Long Pen Name,ABC,200\n" +
          "Long Mug Name,DEF,300\n" +
          "Long Cup Name,GHI,400\n" +
          "Long Saucer Name,JKL,500\n" +
          "Long Plate Name,MNO,600\n" +
          "Long Bowl Name,PQR,700\n" +
          "B-2,Another Long Name,800\n" +
          "B-3,Yet Another Name,900\n",
      ),
    ).toThrow(/mix two column orders/);
  });

  it("effectivity wording outside any marker list ('as of', 'beginning', a bare month) never names a tier: the sheet refuses", () => {
    for (const note of ["Dealer prices as of Dec 2026", "Dealer prices beginning Dec 2026", "Dealer prices Dec 2026"]) {
      expect(() =>
        parseCsv(`,,,,,${note}\n` + "Item Code,Description,Model,Notes,Unit Price,Unit Price\n" + "X-1,Widget,M1,x,250,500\n", {
          headerRow: 2,
        }),
      ).toThrow(/no column found for: dp/);
    }
  });
});

describe("panel round 11 — delta-hunt round-10 residuals", () => {
  it("both-strong resumed rows trip the order guard just like the window vote: the sheet refuses", () => {
    expect(() =>
      parseCsv(
        "Part Number,Description,DP\n" +
          "A-1,Long Widget Name,100\n" +
          "Description,Part Number,DP\n" +
          "Long Pen Name,ABC,200\n" +
          "Long Mug Name,DEF,300\n" +
          "Long Cup Name,GHI,400\n" +
          "Long Saucer Name,JKL,500\n" +
          "Long Plate Name,MNO,600\n" +
          "Long Bowl Name,PQR,700\n" +
          "TS12345,ScanSnap,800\n" +
          "XF54321,PrintPro,900\n",
      ),
    ).toThrow(/mix two column orders/);
  });

  it("a bare numeric year in a dealer note breaks label form ('Dealer Price 2026'): the sheet refuses", () => {
    expect(() =>
      parseCsv(
        ",,,,,Dealer Price 2026\n" + "Item Code,Description,Model,Notes,Unit Price,Unit Price\n" + "X-1,Widget,M1,x,250,500\n",
        { headerRow: 2 },
      ),
    ).toThrow(/no column found for: dp/);
  });

  it("a lone label-form super label over the first price column is recognised as a super-header: the sheet refuses, never takes its price as DP", () => {
    expect(() =>
      parseCsv(",,,Wholesale Price,\n" + "Item Code,Description,Notes,Unit Price,Unit Price\n" + "X-1,Widget,x,300,500\n", {
        headerRow: 2,
      }),
    ).toThrow(/no column found for: dp/);
  });
});

describe("panel round 12 — delta-hunt round-11 residual", () => {
  it("a lone unknown-tier label above a SWAPPED later band refuses the sheet — the band's rows never stage under the previous band's mapping", () => {
    expect(() =>
      parseCsv(
        "Item Code,Description,Unit Price,Unit Price\n" +
          "X-1,Widget,300,500\n" +
          ",,Wholesale Price,\n" +
          "Description,Item Code,Unit Price,Unit Price\n" +
          "Long Gadget Name,Y-2,400,450\n" +
          "Long Widget Name,Z-3,450,500\n",
      ),
    ).toThrow(/price tier this parser does not deal in/);
  });

  it("the same band without the label adopts cleanly (control)", () => {
    const out = parseCsv(
      "Item Code,Description,Unit Price,Unit Price\n" +
        "X-1,Widget,300,500\n" +
        "Description,Item Code,Unit Price,Unit Price\n" +
        "Long Gadget Name,Y-2,400,450\n",
    );
    const row = out.rows.find((r) => r.distributorPartCode === "Y-2");
    expect(row?.name).toBe("Long Gadget Name");
    expect(row?.dp?.toString()).toBe("400");
    expect(row?.rejected).toBeNull();
  });
});

describe("panel round 13 — delta-hunt round-12 residual", () => {
  it("a poisoned band missing the name field too still refuses — its rows never stage under the previous mapping", () => {
    expect(() =>
      parseCsv(
        "Item Code,Description,Unit Price,Unit Price\n" +
          "X-1,Widget,300,500\n" +
          ",,Wholesale Price,\n" +
          "Item Code,Unit Price,Unit Price\n" +
          "Y-2,400,450\n",
      ),
    ).toThrow(/price tier this parser does not deal in/);
  });

  it("a poisoned band whose name slot is a Model column refuses the same way", () => {
    expect(() =>
      parseCsv(
        "Item Code,Description,Unit Price,Unit Price\n" +
          "X-1,Widget,300,500\n" +
          ",,Wholesale Price,\n" +
          "Item Code,Model,Unit Price,Unit Price\n" +
          "Y-2,M9,400,450\n",
      ),
    ).toThrow(/price tier this parser does not deal in/);
  });

  it("the identical band WITHOUT the label keeps the visible fall-through (no refusal): the band header stages rejected", () => {
    const out = parseCsv(
      "Item Code,Description,Unit Price,Unit Price\n" +
        "X-1,Widget,300,500\n" +
        "Item Code,Unit Price,Unit Price\n" +
        "Y-2,400,450\n",
    );
    const headerRow = out.rows.find((r) => r.distributorPartCode === "Item Code");
    expect(headerRow?.rejected).not.toBeNull();
  });
});

describe("panel round 14 — delta-hunt round-13 residual", () => {
  it("a poisoned band with NO code column (name resolves) refuses too — its rows never stage name-as-code under the previous mapping", () => {
    expect(() =>
      parseCsv(
        "Item Code,Description,Unit Price,Unit Price\n" +
          "X-1,Widget,300,500\n" +
          ",,Wholesale Price,\n" +
          "Description,Unit Price,Unit Price\n" +
          "Long Gadget Name,400,450\n",
      ),
    ).toThrow(/price tier this parser does not deal in/);
  });

  it("the identical no-code band WITHOUT the label keeps the visible fall-through (no refusal)", () => {
    const out = parseCsv(
      "Item Code,Description,Unit Price,Unit Price\n" +
        "X-1,Widget,300,500\n" +
        "Description,Unit Price,Unit Price\n" +
        "Long Gadget Name,400,450\n",
    );
    const headerRow = out.rows.find((r) => r.distributorPartCode === "Description");
    expect(headerRow?.rejected).not.toBeNull();
  });
});
