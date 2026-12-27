// Pricelist plan S2 (build item B2) — the sandboxed importer parse.
//
// The settled plan (pricelist-plan-FINAL-settled-2026-12-12.md §3.1,
// §3.1.1(d), §7A.2 B2) parses distributor CSV/XLSX files in a sandbox:
// hard limits, no macros, XXE / zip-bomb / formula / stored-XSS fixtures
// neutralised, and §3.1.1(d) date + DP validation per row. This suite
// pins AT-I1 (limits), AT-I2 (hostile fixtures) and AT-I3 (dates).
// Matching and staging persistence live in the sibling suites.

import { describe, expect, it } from "vitest";
import { deflateSync, crc32 } from "node:zlib";
import { parsePricelistFile } from "@/lib/pricelist/import/parse";
import { resolveImportLimits } from "@/lib/pricelist/import-limits";
import { PricelistRuleError } from "@/lib/pricelist/errors";

const TODAY = new Date("2027-01-10T00:00:00Z");
const LIST_DATE = new Date("2027-01-05T00:00:00Z");

function parseCsv(text: string, overrides = {}) {
  return parsePricelistFile({
    fileName: "list.csv",
    bytes: new TextEncoder().encode(text),
    limits: resolveImportLimits(),
    fallbackQuoteDate: LIST_DATE,
    fallbackValidUntil: new Date("2027-01-31T00:00:00Z"),
    today: TODAY,
    ...overrides,
  });
}

const HEADER = "Part Number,Description,DP,Quote Date,Valid Until,Stock\n";

describe("pricelist import parse — CSV happy path", () => {
  it("parses rows, normalises money and dates, and captures stock remarks", () => {
    const out = parseCsv(
      HEADER +
        "C-EXV-280,Canon Toner 070,\"₱1,600.00\",2027-01-05,2027-01-31,On stock\n" +
        "C-EXV-281,Canon Toner 071,207000,2027-01-05,2027-01-31,Order basis 45-60 days\n",
    );
    expect(out.rows).toHaveLength(2);
    const [a, b] = out.rows;
    expect(a!.rejected).toBeNull();
    expect(a!.distributorPartCode).toBe("C-EXV-280");
    expect(a!.name).toBe("Canon Toner 070");
    expect(a!.dp?.toFixed(2)).toBe("1600.00");
    expect(a!.quoteDate?.toISOString().slice(0, 10)).toBe("2027-01-05");
    expect(a!.validUntil?.toISOString().slice(0, 10)).toBe("2027-01-31");
    expect(b!.orderBasis).toBe(true);
    expect(b!.leadTimeDays).toBe(60);
    expect(b!.unpriced).toBe(false);
  });

  it("treats a single-cell row as a section header for the rows after it", () => {
    const out = parseCsv(
      HEADER +
        "Laser Consumables,,,,\n" +
        "C-EXV-280,Canon Toner 070,1600,2027-01-05,2027-01-31,\n",
    );
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.section).toBe("Laser Consumables");
  });

  it("marks check_price rows unpriced instead of rejecting them (§5.1 rule 1)", () => {
    const out = parseCsv(HEADER + "WSI-119A,HP 119A Toner,check_price,2026-12-11,2026-12-23,\n", {
      today: new Date("2026-12-12T00:00:00Z"),
      fallbackQuoteDate: new Date("2026-12-11T00:00:00Z"),
      fallbackValidUntil: new Date("2026-12-23T00:00:00Z"),
    });
    expect(out.rows[0]!.rejected).toBeNull();
    expect(out.rows[0]!.checkPrice).toBe(true);
    expect(out.rows[0]!.dp).toBeNull();
    expect(out.rows[0]!.unpriced).toBe(true);
  });
});

describe("AT-I3 — date and DP validation (§3.1.1(d))", () => {
  it("rejects a future quote_date", () => {
    const out = parseCsv(HEADER + "X-1,Widget,100,2027-02-01,2027-03-01,\n");
    expect(out.rows[0]!.rejected).toMatch(/future/i);
    expect(out.rows[0]!.unpriced).toBe(true);
  });

  it("rejects valid_until earlier than quote_date", () => {
    const out = parseCsv(HEADER + "X-1,Widget,100,2027-01-05,2027-01-01,\n");
    expect(out.rows[0]!.rejected).toMatch(/valid until/i);
  });

  it("rejects a date that cannot be read", () => {
    const out = parseCsv(HEADER + "X-1,Widget,100,not-a-date,2027-01-31,\n");
    expect(out.rows[0]!.rejected).toMatch(/date/i);
  });

  it("flags valid_until more than 180 days after quote_date for a human", () => {
    const out = parseCsv(HEADER + "X-1,Widget,100,2027-01-05,2027-12-31,\n");
    expect(out.rows[0]!.rejected).toBeNull();
    expect(out.rows[0]!.flags).toContain("valid-until-far-future");
  });

  it("a missing date lands the row Unpriced, not rejected (§5.1 rule 1)", () => {
    const out = parseCsv(HEADER + "X-1,Widget,100,,,\n", { fallbackValidUntil: null });
    expect(out.rows[0]!.rejected).toBeNull();
    expect(out.rows[0]!.unpriced).toBe(true);
    expect(out.rows[0]!.flags).toContain("missing-dates");
  });

  it("rejects a non-numeric or non-positive DP", () => {
    const out = parseCsv(
      HEADER + "X-1,Widget,abc,2027-01-05,2027-01-31,\n" + "X-2,Widget,0,2027-01-05,2027-01-31,\n",
    );
    expect(out.rows[0]!.rejected).toMatch(/DP/i);
    expect(out.rows[1]!.rejected).toMatch(/DP/i);
  });

  it("rejects a row with no product name", () => {
    const out = parseCsv(HEADER + "X-1,,100,2027-01-05,2027-01-31,\n");
    expect(out.rows[0]!.rejected).toMatch(/name/i);
  });
});

describe("AT-I1 — parse limits refuse over-size files, rows, columns, cells", () => {
  const small = resolveImportLimits({ maxRows: 2, maxColumns: 3, maxCellChars: 10, maxFileBytes: 64 });

  it("refuses a file over the byte limit before parsing", () => {
    expect(() => parseCsv("x".repeat(65), { limits: resolveImportLimits({ maxFileBytes: 64 }) })).toThrow(
      PricelistRuleError,
    );
  });

  it("refuses more rows than the limit", () => {
    const csv = "Part Number,Description,DP\nA-1,W1,1\nA-2,W2,2\nA-3,W3,3\n";
    expect(() => parseCsv(csv, { limits: small })).toThrow(/rows/i);
  });

  it("refuses more columns than the limit", () => {
    const csv = "Part Number,Description,DP,Extra\nA-1,W1,1,x\n";
    expect(() => parseCsv(csv, { limits: small })).toThrow(/columns/i);
  });

  it("refuses a cell longer than the limit", () => {
    const csv = "Part Number,Description,DP\nA-1,ThisNameIsTooLong,1\n";
    expect(() => parseCsv(csv, { limits: small })).toThrow(/cell/i);
  });

  it("refuses a file type that is not CSV or XLSX", () => {
    expect(() =>
      parsePricelistFile({
        fileName: "list.pdf",
        bytes: new Uint8Array([1, 2, 3]),
        limits: resolveImportLimits(),
        fallbackQuoteDate: LIST_DATE,
        fallbackValidUntil: null,
        today: TODAY,
      }),
    ).toThrow(/CSV or XLSX/i);
  });

  it("refuses a file whose headers cannot be mapped to part number, name and DP", () => {
    expect(() => parseCsv("Foo,Bar,Baz\n1,2,3\n")).toThrow(/column/i);
  });
});

// --- Minimal XLSX fixture builder (stored or deflated zip entries) ---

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

const WORKBOOK = `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="List" sheetId="1" r:id="rId1"/></sheets></workbook>`;
const RELS = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;
const STYLES = `<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs></styleSheet>`;

function xlsxBytes(sheetXml: string, shared: string[], extra: Partial<Record<string, string>> = {}): Buffer {
  const sst =
    `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${shared.length}" uniqueCount="${shared.length}">` +
    shared.map((s) => `<si><t>${s}</t></si>`).join("") +
    `</sst>`;
  const entries: ZipEntry[] = [
    { name: "xl/workbook.xml", data: Buffer.from(WORKBOOK) },
    { name: "xl/_rels/workbook.xml.rels", data: Buffer.from(RELS) },
    { name: "xl/sharedStrings.xml", data: Buffer.from(sst) },
    { name: "xl/styles.xml", data: Buffer.from(STYLES) },
    { name: "xl/worksheets/sheet1.xml", data: Buffer.from(sheetXml) },
  ];
  for (const [name, content] of Object.entries(extra)) {
    if (content === undefined) continue;
    entries.push({ name, data: Buffer.from(content) });
  }
  return buildZip(entries);
}

function parseXlsx(bytes: Buffer, overrides = {}) {
  return parsePricelistFile({
    fileName: "list.xlsx",
    bytes,
    limits: resolveImportLimits(),
    fallbackQuoteDate: LIST_DATE,
    fallbackValidUntil: new Date("2027-01-31T00:00:00Z"),
    today: TODAY,
    ...overrides,
  });
}

// Shared-string indices: 0 Part Number, 1 Description, 2 DP, 3 Quote Date,
// 4 Valid Until, 5 Stock, 6 C-EXV-280, 7 Canon Toner 070, 8 On stock
const SHARED = ["Part Number", "Description", "DP", "Quote Date", "Valid Until", "Stock", "C-EXV-280", "Canon Toner 070", "On stock"];
const HEADER_ROW = `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c><c r="E1" t="s"><v>4</v></c><c r="F1" t="s"><v>5</v></c></row>`;
const SHEET_OPEN = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>`;
const SHEET_CLOSE = `</sheetData></worksheet>`;

describe("pricelist import parse — XLSX happy path", () => {
  it("reads shared strings, numbers and Excel serial dates", () => {
    // 46392 = 2027-01-05, 46418 = 2027-01-31 as Excel serials, style 1 = date.
    const sheet =
      SHEET_OPEN +
      HEADER_ROW +
      `<row r="2"><c r="A2" t="s"><v>6</v></c><c r="B2" t="s"><v>7</v></c><c r="C2"><v>1600</v></c><c r="D2" s="1"><v>46392</v></c><c r="E2" s="1"><v>46418</v></c><c r="F2" t="s"><v>8</v></c></row>` +
      SHEET_CLOSE;
    const out = parseXlsx(xlsxBytes(sheet, SHARED));
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.distributorPartCode).toBe("C-EXV-280");
    expect(out.rows[0]!.dp?.toFixed(2)).toBe("1600.00");
    expect(out.rows[0]!.quoteDate?.toISOString().slice(0, 10)).toBe("2027-01-05");
    expect(out.rows[0]!.validUntil?.toISOString().slice(0, 10)).toBe("2027-01-31");
  });
});

describe("AT-I2 — hostile fixtures are neutralised", () => {
  it("refuses an XLSX whose XML carries a DOCTYPE (XXE shape)", () => {
    const evil =
      `<?xml version="1.0"?><!DOCTYPE worksheet [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
      HEADER_ROW +
      `</sheetData></worksheet>`;
    expect(() => parseXlsx(xlsxBytes(evil, SHARED))).toThrow(PricelistRuleError);
  });

  it("refuses a zip bomb: a small file that inflates past the uncompressed limit", () => {
    const zeros = Buffer.alloc(2_000_000, 0);
    const entries: ZipEntry[] = [
      { name: "xl/workbook.xml", data: Buffer.from(WORKBOOK) },
      { name: "xl/_rels/workbook.xml.rels", data: Buffer.from(RELS) },
      { name: "xl/worksheets/sheet1.xml", data: zeros, deflate: true },
    ];
    const bytes = buildZip(entries);
    expect(bytes.length).toBeLessThan(100_000);
    expect(() => parseXlsx(bytes, { limits: resolveImportLimits({ maxUncompressedBytes: 1_000_000 }) })).toThrow(
      /uncompressed|zip/i,
    );
  });

  it("treats a formula cell as inert text — the cached value is data, never a computation", () => {
    const sheet =
      SHEET_OPEN +
      HEADER_ROW +
      `<row r="2"><c r="A2" t="s"><v>6</v></c><c r="B2" t="s"><v>7</v></c><c r="C2" t="str"><f>1+1</f><v>999999</v></c><c r="D2" s="1"><v>46392</v></c><c r="E2" s="1"><v>46418</v></c><c r="F2" t="s"><v>8</v></c></row>` +
      SHEET_CLOSE;
    const out = parseXlsx(xlsxBytes(sheet, SHARED));
    // The formula's cached value is read as the literal cell text.
    expect(out.rows[0]!.dp?.toFixed(2)).toBe("999999.00");
  });

  it("carries an XSS payload cell as inert text (stored verbatim, escaped only at report time)", () => {
    const payload = "<script>alert(1)</script>";
    const out = parseCsv(HEADER + `X-9,"${payload}",100,2027-01-05,2027-01-31,\n`);
    expect(out.rows[0]!.name).toBe(payload);
    expect(out.rows[0]!.rejected).toBeNull();
  });
});

describe("row arity guard", () => {
  it("rejects a row whose unquoted thousands comma shifts the columns", () => {
    const out = parseCsv(HEADER + "C-EXV-280,Canon Toner 070,₱1,600.00,2027-01-05,2027-01-31,On stock\n");
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.rejected).toMatch(/more values/i);
  });
});

describe("fix round — XLSX reader bounds (hunt Major 1, Minor 1)", () => {
  it("refuses a cell addressed past the column limit instead of padding the row out to it", () => {
    // Column ZZZZZZ is index 321,272,405: pre-fix the reader padded the
    // row array out to that index and the worker died of memory
    // exhaustion on a 1.7 KB file (hunt probe, 512 MB heap cap).
    const sheet =
      SHEET_OPEN +
      HEADER_ROW +
      `<row r="2"><c r="ZZZZZZ2" t="s"><v>6</v></c></row>` +
      SHEET_CLOSE;
    expect(() => parseXlsx(xlsxBytes(sheet, SHARED))).toThrow(PricelistRuleError);
    expect(() => parseXlsx(xlsxBytes(sheet, SHARED))).toThrow(/column/i);
  });

  it("refuses a row addressed past the row limit", () => {
    const sheet =
      SHEET_OPEN +
      HEADER_ROW +
      `<row r="999999999"><c r="A999999999" t="s"><v>6</v></c><c r="B999999999" t="s"><v>7</v></c></row>` +
      SHEET_CLOSE;
    expect(() => parseXlsx(xlsxBytes(sheet, SHARED))).toThrow(PricelistRuleError);
    expect(() => parseXlsx(xlsxBytes(sheet, SHARED))).toThrow(/row/i);
  });

  it("keeps an out-of-range numeric character reference as literal text — never a raw RangeError", () => {
    const shared = [...SHARED];
    shared[7] = "Canon &#x110000; &#1114112; Toner";
    const sheet =
      SHEET_OPEN +
      HEADER_ROW +
      `<row r="2"><c r="A2" t="s"><v>6</v></c><c r="B2" t="s"><v>7</v></c><c r="C2"><v>1600</v></c><c r="D2" s="1"><v>46392</v></c><c r="E2" s="1"><v>46418</v></c><c r="F2" t="s"><v>8</v></c></row>` +
      SHEET_CLOSE;
    const out = parseXlsx(xlsxBytes(sheet, shared));
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.name).toBe("Canon &#x110000; &#1114112; Toner");
  });

  it("refuses a zip whose central directory points outside the file, as a rule error", () => {
    const good = xlsxBytes(SHEET_OPEN + HEADER_ROW + SHEET_CLOSE, SHARED);
    const bad = Buffer.from(good);
    // The fixture builder writes no zip comment, so the end-of-directory
    // record is the last 22 bytes; the directory offset sits at +16.
    bad.writeUInt32LE(0xfffffff0, bad.length - 22 + 16);
    expect(() => parseXlsx(bad)).toThrow(PricelistRuleError);
  });

  it("refuses a zip entry whose local header offset points outside the file, as a rule error", () => {
    const good = xlsxBytes(SHEET_OPEN + HEADER_ROW + SHEET_CLOSE, SHARED);
    const bad = Buffer.from(good);
    const centralAt = bad.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    expect(centralAt).toBeGreaterThan(0);
    bad.writeUInt32LE(0xfffffff0, centralAt + 42);
    expect(() => parseXlsx(bad)).toThrow(PricelistRuleError);
  });

  it("reads an out-of-range shared-string index as an empty cell, never a crash (pin)", () => {
    const sheet =
      SHEET_OPEN +
      HEADER_ROW +
      `<row r="2"><c r="A2" t="s"><v>9999</v></c><c r="B2" t="s"><v>7</v></c><c r="C2"><v>100</v></c><c r="D2" s="1"><v>46392</v></c><c r="E2" s="1"><v>46418</v></c></row>` +
      SHEET_CLOSE;
    const out = parseXlsx(xlsxBytes(sheet, SHARED));
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.distributorPartCode).toBeNull();
  });
});

describe("fix round — parse-level caps and flags (hunt Minors 2 + 3)", () => {
  it("flags a DP written with more than two decimals instead of rounding it silently", () => {
    const out = parseCsv(
      HEADER +
        "X-1,Widget,123.456,2027-01-05,2027-01-31,\n" +
        "X-2,Widget,123.454,2027-01-05,2027-01-31,\n" +
        "X-3,Widget,123.45,2027-01-05,2027-01-31,\n",
    );
    expect(out.rows[0]!.dp?.toFixed(2)).toBe("123.46");
    expect(out.rows[0]!.flags).toContain("dp-rounded");
    expect(out.rows[0]!.dpRaw).toBe("123.456");
    expect(out.rows[1]!.dp?.toFixed(2)).toBe("123.45");
    expect(out.rows[1]!.flags).toContain("dp-rounded");
    expect(out.rows[2]!.flags).not.toContain("dp-rounded");
  });

  it("a section header of exactly 191 characters still stages as a section header", () => {
    const exact = "S".repeat(191);
    const out = parseCsv(HEADER + `${exact},,,,\n` + "X-1,Widget,100,2027-01-05,2027-01-31,\n");
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.section).toBe(exact);
    expect(out.noteRows).toHaveLength(0);
  });
});

// --- Follow-up round: note rows ---------------------------------------
//
// The §7A.1 rehearsal re-run staged six of the seven real workbooks;
// the Canon laser list was refused outright because its last row is a
// 280-character single-cell DISCLAIMER tripping the 191-char section
// cap. A lone cell that long is not a section header — it is a note.
// These tests pin the note-row classification, the exact boundary, and
// that nothing else about single-cell / section behaviour moved.

describe("note rows — over-long single-cell rows (rehearsal follow-up)", () => {
  const DISCLAIMER = "D".repeat(280);

  it("stages the file and reports the disclaimer-shaped row as a note row, not a refusal", () => {
    const out = parseCsv(
      HEADER +
        "C-EXV-280,Canon Toner 070,1600,2027-01-05,2027-01-31,\n" +
        `${DISCLAIMER},,,,\n`,
    );
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.distributorPartCode).toBe("C-EXV-280");
    expect(out.noteRows).toEqual([{ rowNumber: 3, chars: 280 }]);
  });

  it("a note row does not set or move the current section", () => {
    const out = parseCsv(
      HEADER +
        "Laser Consumables,,,,\n" +
        "X-1,Widget,100,2027-01-05,2027-01-31,\n" +
        `${DISCLAIMER},,,,\n` +
        "X-2,Widget,200,2027-01-05,2027-01-31,\n",
    );
    expect(out.rows).toHaveLength(2);
    expect(out.rows[0]!.section).toBe("Laser Consumables");
    expect(out.rows[1]!.section).toBe("Laser Consumables");
    expect(out.noteRows).toHaveLength(1);
  });

  it("a single-cell row of 192 characters is a note row (the cap is 191)", () => {
    const out = parseCsv(
      HEADER + `${"S".repeat(192)},,,,\n` + "X-1,Widget,100,2027-01-05,2027-01-31,\n",
    );
    expect(out.noteRows).toEqual([{ rowNumber: 2, chars: 192 }]);
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.section).toBeNull();
  });

  it("a multi-cell row with an over-long cell is NOT a note row and draws no section refusal", () => {
    const longName = "N".repeat(250);
    const out = parseCsv(HEADER + `X-1,${longName},100,2027-01-05,2027-01-31,\n`);
    expect(out.noteRows).toHaveLength(0);
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.name).toBe(longName);
  });

  it("XLSX with a header-row offset: the disclaimer carries its sheet row number", () => {
    const shared = [...SHARED_PLUS, DISCLAIMER]; // index 10
    const sheet =
      SHEET_OPEN +
      `<row r="1"><c r="A1" t="s"><v>9</v></c></row>` +
      `<row r="2"><c r="A2" t="s"><v>9</v></c></row>` +
      `<row r="3"><c r="A3" t="s"><v>0</v></c><c r="B3" t="s"><v>1</v></c><c r="C3" t="s"><v>2</v></c><c r="D3" t="s"><v>3</v></c><c r="E3" t="s"><v>4</v></c><c r="F3" t="s"><v>5</v></c></row>` +
      `<row r="4"><c r="A4" t="s"><v>6</v></c><c r="B4" t="s"><v>7</v></c><c r="C4"><v>1600</v></c><c r="D4" s="1"><v>46392</v></c><c r="E4" s="1"><v>46418</v></c><c r="F4" t="s"><v>8</v></c></row>` +
      `<row r="6"><c r="A6" t="s"><v>10</v></c></row>` +
      SHEET_CLOSE;
    const out = parseXlsx(xlsxBytes(sheet, shared), { headerRow: 3 });
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.rowNumber).toBe(4);
    expect(out.noteRows).toEqual([{ rowNumber: 6, chars: 280 }]);
  });

  it("a file whose only content under the header is a note row is refused as having no data rows", () => {
    expect(() => parseCsv(HEADER + `${DISCLAIMER},,,,\n`)).toThrow(PricelistRuleError);
    expect(() => parseCsv(HEADER + `${DISCLAIMER},,,,\n`)).toThrow(/no data rows/);
  });

  it("section headers with no products still parse — the empty shape that predates note rows", () => {
    const out = parseCsv(HEADER + "Laser Consumables,,,,\n" + `${DISCLAIMER},,,,\n`);
    expect(out.rows).toHaveLength(0);
    expect(out.noteRows).toEqual([{ rowNumber: 3, chars: 280 }]);
  });
});

// --- Rehearsal fix round (§7A.1): sheet selection + header-row offset --
//
// The §7A.1 rehearsal found the shipped reader could not read ANY of
// the seven real distributor workbooks: it read only the first sheet
// with the header on row 1, and every real file opens with cover/title
// sheets and carries title rows above its header. These tests pin the
// operator inputs that fix that — and that the defaults refuse/match
// exactly as before.

const SHARED_PLUS = [...SHARED, "Distributor Price List — Q4"]; // index 9: a cover/title line

function xlsxBookBytes(sheets: { name: string; xml: string }[], shared: string[]): Buffer {
  const workbook =
    `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>` +
    sheets.map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("") +
    `</sheets></workbook>`;
  const rels =
    `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    sheets
      .map(
        (s, i) =>
          `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
      )
      .join("") +
    `</Relationships>`;
  const sst =
    `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${shared.length}" uniqueCount="${shared.length}">` +
    shared.map((s) => `<si><t>${s}</t></si>`).join("") +
    `</sst>`;
  const entries: ZipEntry[] = [
    { name: "xl/workbook.xml", data: Buffer.from(workbook) },
    { name: "xl/_rels/workbook.xml.rels", data: Buffer.from(rels) },
    { name: "xl/sharedStrings.xml", data: Buffer.from(sst) },
    { name: "xl/styles.xml", data: Buffer.from(STYLES) },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: Buffer.from(s.xml) })),
  ];
  return buildZip(entries);
}

const COVER_SHEET =
  SHEET_OPEN +
  `<row r="1"><c r="A1" t="s"><v>9</v></c></row>` +
  `<row r="2"><c r="A2" t="s"><v>9</v></c></row>` +
  SHEET_CLOSE;

const DATA_ROW_R2 =
  `<row r="2"><c r="A2" t="s"><v>6</v></c><c r="B2" t="s"><v>7</v></c><c r="C2"><v>1600</v></c><c r="D2" s="1"><v>46392</v></c><c r="E2" s="1"><v>46418</v></c><c r="F2" t="s"><v>8</v></c></row>`;

describe("rehearsal fix round — sheet selection", () => {
  const book = () =>
    xlsxBookBytes(
      [
        { name: "Cover", xml: COVER_SHEET },
        { name: "Pricelist", xml: SHEET_OPEN + HEADER_ROW + DATA_ROW_R2 + SHEET_CLOSE },
      ],
      SHARED_PLUS,
    );

  it("defaults to the first sheet — a cover-first workbook refuses exactly as before", () => {
    expect(() => parseXlsx(book())).toThrow(PricelistRuleError);
    expect(() => parseXlsx(book())).toThrow(/no column found/i);
  });

  it("reads the named sheet past a cover sheet", () => {
    const out = parseXlsx(book(), { sheet: "Pricelist" });
    expect(out.sheetName).toBe("Pricelist");
    expect(out.headerRow).toBe(1);
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.distributorPartCode).toBe("C-EXV-280");
    expect(out.rows[0]!.dp?.toFixed(2)).toBe("1600.00");
    expect(out.rows[0]!.rowNumber).toBe(2);
  });

  it("reads the sheet by its 1-based position", () => {
    const out = parseXlsx(book(), { sheet: 2 });
    expect(out.sheetName).toBe("Pricelist");
    expect(out.rows).toHaveLength(1);
  });

  it("refuses a sheet name the workbook does not have, naming its sheets", () => {
    expect(() => parseXlsx(book(), { sheet: "Prices" })).toThrow(/no sheet named "Prices"/i);
    expect(() => parseXlsx(book(), { sheet: "Prices" })).toThrow(/Cover, Pricelist/);
  });

  it("refuses a sheet position outside the workbook", () => {
    expect(() => parseXlsx(book(), { sheet: 3 })).toThrow(/no sheet number 3/i);
    expect(() => parseXlsx(book(), { sheet: 0 })).toThrow(/no sheet number 0/i);
  });

  it("applies the reader guards to the SELECTED sheet: a column bomb there still refuses", () => {
    const bombed = xlsxBookBytes(
      [
        { name: "Cover", xml: COVER_SHEET },
        {
          name: "Pricelist",
          xml: SHEET_OPEN + HEADER_ROW + `<row r="2"><c r="ZZZZZZ2"><v>1</v></c></row>` + SHEET_CLOSE,
        },
      ],
      SHARED_PLUS,
    );
    expect(() => parseXlsx(bombed, { sheet: "Pricelist" })).toThrow(/column/i);
  });

  it("applies the DOCTYPE refusal to the SELECTED sheet's part", () => {
    const evil =
      `<?xml version="1.0"?><!DOCTYPE worksheet [<!ENTITY x "y">]>` + SHEET_OPEN + HEADER_ROW + DATA_ROW_R2 + SHEET_CLOSE;
    const bookWithEvil = xlsxBookBytes(
      [
        { name: "Cover", xml: COVER_SHEET },
        { name: "Pricelist", xml: evil },
      ],
      SHARED_PLUS,
    );
    expect(() => parseXlsx(bookWithEvil, { sheet: 2 })).toThrow(PricelistRuleError);
    expect(() => parseXlsx(bookWithEvil, { sheet: 2 })).toThrow(/DOCTYPE/i);
  });
});

describe("rehearsal fix round — header-row offset", () => {
  // A sheet shaped like the real Lenovo lists: letterhead rows 1–2,
  // the header on row 3, data from row 4.
  const headerAt3 =
    SHEET_OPEN +
    `<row r="1"><c r="A1" t="s"><v>9</v></c></row>` +
    `<row r="2"><c r="A2" t="s"><v>9</v></c></row>` +
    `<row r="3"><c r="A3" t="s"><v>0</v></c><c r="B3" t="s"><v>1</v></c><c r="C3" t="s"><v>2</v></c><c r="D3" t="s"><v>3</v></c><c r="E3" t="s"><v>4</v></c><c r="F3" t="s"><v>5</v></c></row>` +
    `<row r="4"><c r="A4" t="s"><v>6</v></c><c r="B4" t="s"><v>7</v></c><c r="C4"><v>1600</v></c><c r="D4" s="1"><v>46392</v></c><c r="E4" s="1"><v>46418</v></c><c r="F4" t="s"><v>8</v></c></row>` +
    SHEET_CLOSE;

  it("with the default header row the title rows read as the header and the file refuses", () => {
    expect(() => parseXlsx(xlsxBytes(headerAt3, SHARED_PLUS))).toThrow(/no column found/i);
  });

  it("skips the title rows and parses from the named header row", () => {
    const out = parseXlsx(xlsxBytes(headerAt3, SHARED_PLUS), { headerRow: 3 });
    expect(out.headerRow).toBe(3);
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.distributorPartCode).toBe("C-EXV-280");
    expect(out.rows[0]!.rowNumber).toBe(4);
  });

  it("aligns a sparse sheet by row number: no row-2 element, header still found at row 3", () => {
    const sparse =
      SHEET_OPEN +
      `<row r="1"><c r="A1" t="s"><v>9</v></c></row>` +
      `<row r="3"><c r="A3" t="s"><v>0</v></c><c r="B3" t="s"><v>1</v></c><c r="C3" t="s"><v>2</v></c><c r="D3" t="s"><v>3</v></c><c r="E3" t="s"><v>4</v></c><c r="F3" t="s"><v>5</v></c></row>` +
      `<row r="4"><c r="A4" t="s"><v>6</v></c><c r="B4" t="s"><v>7</v></c><c r="C4"><v>1600</v></c><c r="D4" s="1"><v>46392</v></c><c r="E4" s="1"><v>46418</v></c><c r="F4" t="s"><v>8</v></c></row>` +
      SHEET_CLOSE;
    const out = parseXlsx(xlsxBytes(sparse, SHARED_PLUS), { headerRow: 3 });
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.dp?.toFixed(2)).toBe("1600.00");
  });

  it("refuses a header row the sheet does not reach", () => {
    expect(() => parseXlsx(xlsxBytes(headerAt3, SHARED_PLUS), { headerRow: 9 })).toThrow(/no row 9/i);
  });

  it("refuses a header row that is not a whole number from 1 up", () => {
    expect(() => parseXlsx(xlsxBytes(headerAt3, SHARED_PLUS), { headerRow: 0 })).toThrow(/header row/i);
    expect(() => parseXlsx(xlsxBytes(headerAt3, SHARED_PLUS), { headerRow: 2.5 })).toThrow(/header row/i);
  });

  it("a header over a totals block stages nothing as a product: the rows land rejected, never priced", () => {
    const totals =
      SHEET_OPEN +
      HEADER_ROW +
      `<row r="2"><c r="A2" t="s"><v>6</v></c><c r="B2" t="s"><v>7</v></c></row>` +
      SHEET_CLOSE;
    const out = parseXlsx(xlsxBytes(totals, SHARED_PLUS));
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.rejected).toMatch(/no DP/i);
    expect(out.rows[0]!.dp).toBeNull();
  });

  it("applies the header-row offset to a CSV with a title line", () => {
    const out = parseCsv("Distributor Price List — Q4\n" + HEADER + "C-EXV-280,Canon Toner 070,1600,2027-01-05,2027-01-31,On stock\n", {
      headerRow: 2,
    });
    expect(out.headerRow).toBe(2);
    expect(out.sheetName).toBeNull();
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.rowNumber).toBe(3);
  });

  it("refuses a sheet choice on a CSV", () => {
    expect(() => parseCsv(HEADER + "C-EXV-280,Canon Toner 070,1600,2027-01-05,2027-01-31,\n", { sheet: 1 })).toThrow(
      /single sheet/i,
    );
  });
});

describe("panel fix round — escaped names, lazy sheet resolution, defaults preserved, slack bounded", () => {
  it("selects a sheet by its real name when the workbook stores it XML-escaped", () => {
    const book = xlsxBookBytes(
      [
        { name: "Cover", xml: COVER_SHEET },
        { name: "Fish &amp; Chips", xml: SHEET_OPEN + HEADER_ROW + DATA_ROW_R2 + SHEET_CLOSE },
      ],
      SHARED_PLUS,
    );
    const out = parseXlsx(book, { sheet: "Fish & Chips" });
    expect(out.sheetName).toBe("Fish & Chips");
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.distributorPartCode).toBe("C-EXV-280");
    // The unknown-name refusal lists the sheets by their real names too.
    expect(() => parseXlsx(book, { sheet: "Nope" })).toThrow(/Fish & Chips/);
  });

  it("a broken relationship on an UNSELECTED sheet does not refuse the import; selecting it does", () => {
    const workbook =
      `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>` +
      `<sheet name="List" sheetId="1" r:id="rId1"/><sheet name="Broken" sheetId="2" r:id="rId99"/>` +
      `</sheets></workbook>`;
    const sst =
      `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${SHARED.length}" uniqueCount="${SHARED.length}">` +
      SHARED.map((s) => `<si><t>${s}</t></si>`).join("") +
      `</sst>`;
    const bytes = buildZip([
      { name: "xl/workbook.xml", data: Buffer.from(workbook) },
      { name: "xl/_rels/workbook.xml.rels", data: Buffer.from(RELS) },
      { name: "xl/sharedStrings.xml", data: Buffer.from(sst) },
      { name: "xl/styles.xml", data: Buffer.from(STYLES) },
      { name: "xl/worksheets/sheet1.xml", data: Buffer.from(SHEET_OPEN + HEADER_ROW + DATA_ROW_R2 + SHEET_CLOSE) },
    ]);
    const out = parseXlsx(bytes);
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.distributorPartCode).toBe("C-EXV-280");
    expect(() => parseXlsx(bytes, { sheet: "Broken" })).toThrow(/cannot be located/i);
    expect(() => parseXlsx(bytes, { sheet: 2 })).toThrow(/cannot be located/i);
  });

  it("a sheet whose first row element sits at r=2 parses under defaults exactly as before", () => {
    const sheet =
      SHEET_OPEN +
      `<row r="2"><c r="A2" t="s"><v>0</v></c><c r="B2" t="s"><v>1</v></c><c r="C2" t="s"><v>2</v></c><c r="D2" t="s"><v>3</v></c><c r="E2" t="s"><v>4</v></c><c r="F2" t="s"><v>5</v></c></row>` +
      `<row r="3"><c r="A3" t="s"><v>6</v></c><c r="B3" t="s"><v>7</v></c><c r="C3"><v>1600</v></c><c r="D3" s="1"><v>46392</v></c><c r="E3" s="1"><v>46418</v></c><c r="F3" t="s"><v>8</v></c></row>` +
      SHEET_CLOSE;
    // Defaults: document order, the first row element is the header —
    // the original reader's behaviour, unchanged by this round.
    const out = parseXlsx(xlsxBytes(sheet, SHARED));
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.rowNumber).toBe(2);
    // With the header row named, the same sheet reports true sheet rows.
    const aligned = parseXlsx(xlsxBytes(sheet, SHARED), { headerRow: 2 });
    expect(aligned.rows).toHaveLength(1);
    expect(aligned.rows[0]!.rowNumber).toBe(3);
  });

  it("row-address slack: a header deep in a sheet at the widened bound parses; one row past it refuses", () => {
    const limits = resolveImportLimits({ maxRows: 5 });
    const dataRow = (n: number) =>
      `<row r="${n}"><c r="A${n}" t="s"><v>6</v></c><c r="B${n}" t="s"><v>7</v></c><c r="C${n}"><v>1600</v></c><c r="D${n}" s="1"><v>46392</v></c><c r="E${n}" s="1"><v>46418</v></c><c r="F${n}" t="s"><v>8</v></c></row>`;
    const head =
      SHEET_OPEN +
      `<row r="1"><c r="A1" t="s"><v>9</v></c></row>` +
      `<row r="2"><c r="A2" t="s"><v>9</v></c></row>` +
      `<row r="3"><c r="A3" t="s"><v>0</v></c><c r="B3" t="s"><v>1</v></c><c r="C3" t="s"><v>2</v></c><c r="D3" t="s"><v>3</v></c><c r="E3" t="s"><v>4</v></c><c r="F3" t="s"><v>5</v></c></row>`;
    const body = [4, 5, 6, 7, 8].map(dataRow).join("");
    // Bound: maxRows 5 + header 1 + slack 2 = address 8 — the last data row sits exactly on it.
    const out = parseXlsx(xlsxBytes(head + body + SHEET_CLOSE, SHARED_PLUS), { headerRow: 3, limits });
    expect(out.rows).toHaveLength(5);
    expect(out.rows[4]!.rowNumber).toBe(8);
    const past = head + body + `<row r="9"></row>` + SHEET_CLOSE;
    expect(() => parseXlsx(xlsxBytes(past, SHARED_PLUS), { headerRow: 3, limits })).toThrow(/row/i);
  });

  it("aligned row numbers are the sheet's own: a skipped row keeps later data at its real row", () => {
    const sheet =
      SHEET_OPEN +
      `<row r="1"><c r="A1" t="s"><v>9</v></c></row>` +
      `<row r="2"><c r="A2" t="s"><v>9</v></c></row>` +
      `<row r="3"><c r="A3" t="s"><v>0</v></c><c r="B3" t="s"><v>1</v></c><c r="C3" t="s"><v>2</v></c><c r="D3" t="s"><v>3</v></c><c r="E3" t="s"><v>4</v></c><c r="F3" t="s"><v>5</v></c></row>` +
      `<row r="5"><c r="A5" t="s"><v>6</v></c><c r="B5" t="s"><v>7</v></c><c r="C5"><v>1600</v></c><c r="D5" s="1"><v>46392</v></c><c r="E5" s="1"><v>46418</v></c><c r="F5" t="s"><v>8</v></c></row>` +
      SHEET_CLOSE;
    const out = parseXlsx(xlsxBytes(sheet, SHARED_PLUS), { headerRow: 3 });
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.rowNumber).toBe(5);
  });
});

// --- Model column capture (Jerwin's catch, 2026-12-14) ---------------
// Sheets whose product name column is a DESCRIPTION column and that
// carry the model in its own column (the Canon laser sheet) staged
// rows named by spec text alone — the model existed nowhere in the
// staged data. The parser now captures a distinct model column and
// leads the staged name with it. Sheets without a separate model
// column must stage byte-identically to before.

describe("model capture (parser v2 §3.1) — the model is its own field; the name stays the sheet's text", () => {
  const LASER_HEADER = "Model,Product Code,Product Segment,Description,CRG,Suggested Reseller Price (Vat-Inc)\n";

  it("Canon laser shape (CSV): MODEL captures to the model field; DESCRIPTION stages as the name, verbatim", () => {
    const out = parseCsv(
      LASER_HEADER +
        "MONOCHROME SFP (A4),,,,,\n" +
        "LBP6030,8468B008AA,BW SFP MACHINE,\"18ppm (A4), UFR II LT\",325,6868\n" +
        "LBP6030w,8468B009AA,BW SFP MACHINE,\"18ppm (A4), UFR II LT, WiFi\",325,7810\n",
      { mapping: { dp: "Suggested Reseller Price (Vat-Inc)" } },
    );
    expect(out.rows).toHaveLength(2);
    expect(out.rows[0]!.rejected).toBeNull();
    expect(out.rows[0]!.model).toBe("LBP6030");
    expect(out.rows[0]!.name).toBe("18ppm (A4), UFR II LT");
    expect(out.rows[0]!.distributorPartCode).toBe("8468B008AA");
    expect(out.rows[0]!.dp?.toFixed(2)).toBe("6868.00");
    expect(out.rows[0]!.section).toBe("MONOCHROME SFP (A4)");
    expect(out.rows[1]!.model).toBe("LBP6030w");
    expect(out.rows[1]!.name).toBe("18ppm (A4), UFR II LT, WiFi");
  });

  it("Canon laser shape (XLSX, header on row 3): same capture, sheet row numbers kept", () => {
    const shared = [
      "Laser Printer Hardware Q4 December 2026 Pricelist",
      "MODEL",
      "PRODUCT CODE",
      "PRODUCT SEGMENT",
      "DESCRIPTION",
      "CRG",
      "Suggested Reseller Price (Vat-Inc)",
      "MONOCHROME SFP (A4)",
      "LBP6030",
      "8468B008AA",
      "BW SFP MACHINE",
      "18ppm (A4), UFR II LT",
      "325",
    ];
    const sheet =
      SHEET_OPEN +
      `<row r="1"><c r="A1" t="s"><v>0</v></c></row>` +
      `<row r="3"><c r="A3" t="s"><v>1</v></c><c r="B3" t="s"><v>2</v></c><c r="C3" t="s"><v>3</v></c><c r="D3" t="s"><v>4</v></c><c r="E3" t="s"><v>5</v></c><c r="F3" t="s"><v>6</v></c></row>` +
      `<row r="4"><c r="A4" t="s"><v>7</v></c></row>` +
      `<row r="5"><c r="A5" t="s"><v>8</v></c><c r="B5" t="s"><v>9</v></c><c r="C5" t="s"><v>10</v></c><c r="D5" t="s"><v>11</v></c><c r="E5" t="s"><v>12</v></c><c r="F5"><v>6868</v></c></row>` +
      SHEET_CLOSE;
    const out = parseXlsx(xlsxBytes(sheet, shared), {
      headerRow: 3,
      mapping: { dp: "Suggested Reseller Price (Vat-Inc)" },
    });
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.model).toBe("LBP6030");
    expect(out.rows[0]!.name).toBe("18ppm (A4), UFR II LT");
    expect(out.rows[0]!.rowNumber).toBe(5);
    expect(out.rows[0]!.section).toBe("MONOCHROME SFP (A4)");
    expect(out.rows[0]!.dp?.toFixed(2)).toBe("6868.00");
  });

  it("a blank description cell does NOT borrow the model as the name — rejected, model still captured", () => {
    // Parser v2 never guesses identity: the model is not the name.
    // The row rejects in plain words; the model capture still lands
    // on the staged row for a person to see.
    const out = parseCsv(LASER_HEADER + "LBP6030,8468B008AA,BW SFP MACHINE,,325,6868\n", {
      mapping: { dp: "Suggested Reseller Price (Vat-Inc)" },
    });
    expect(out.rows[0]!.rejected).toBe("the row has no product name");
    expect(out.rows[0]!.model).toBe("LBP6030");
    expect(out.rows[0]!.name).toBeNull();
  });

  it("a description that already starts with the model is stored verbatim — no combination, no duplication", () => {
    const out = parseCsv(
      "Model,Product Code,Description,DP\n" +
        "LBP6030,8468B008AA,LBP6030 wireless mono printer,6868\n" +
        "LBP6030w,8468B009AA,lbp6030w with WiFi,7810\n",
    );
    expect(out.rows[0]!.name).toBe("LBP6030 wireless mono printer");
    expect(out.rows[0]!.model).toBe("LBP6030");
    expect(out.rows[1]!.name).toBe("lbp6030w with WiFi");
    expect(out.rows[1]!.model).toBe("LBP6030w");
  });

  it("plotters shape (no model column; Description carries the model name): name unchanged, model null", () => {
    const out = parseCsv(
      "Category,Item Code,Description,DP\n" +
        "TC MKII Series,,,\n" +
        ",7058C006AA,TC-21M,67800\n" +
        "Optional Stand,3085C004AB,SD-24,14500\n",
    );
    expect(out.rows).toHaveLength(2);
    expect(out.rows[0]!.name).toBe("TC-21M");
    expect(out.rows[0]!.model).toBeNull();
    expect(out.rows[0]!.section).toBe("TC MKII Series");
    expect(out.rows[1]!.name).toBe("SD-24");
  });

  it("scanners shape (no model column; Description is the model name): name unchanged, model null", () => {
    const out = parseCsv("Category,Item Code,Description,DP\n" + ",3149C003AE,DR-G2140,461200\n");
    expect(out.rows[0]!.name).toBe("DR-G2140");
    expect(out.rows[0]!.model).toBeNull();
    expect(out.rows[0]!.distributorPartCode).toBe("3149C003AE");
  });

  it("copiers shape (operator maps the Model column AS the name column): name kept; model shares the pinned column; configuration captures", () => {
    const out = parseCsv(
      "Item,Type,Segment,Model,Configuration,DP\n" + "1,Mono,A4,iF 1440,Single Tray,37000\n",
      { mapping: { name: "Model", partCode: "Model" } },
    );
    expect(out.rows[0]!.rejected).toBeNull();
    expect(out.rows[0]!.name).toBe("iF 1440");
    expect(out.rows[0]!.model).toBe("iF 1440");
    expect(out.rows[0]!.configuration).toBe("Single Tray");
    expect(out.rows[0]!.distributorPartCode).toBe("iF 1440");
  });

  it("WSI shape under the old operator mapping: name kept; the Config Name also captures as configuration", () => {
    const out = parseCsv(
      "Type,Part Number,Model,Config Name,DP\n" + "Server#1,2288 V8,,2P 2U 16core,852000\n",
      { mapping: { name: "Config Name", partCode: "Part Number" } },
    );
    expect(out.rows[0]!.rejected).toBeNull();
    expect(out.rows[0]!.name).toBe("2P 2U 16core");
    expect(out.rows[0]!.configuration).toBe("2P 2U 16core");
    expect(out.rows[0]!.model).toBeNull();
    expect(out.rows[0]!.distributorPartCode).toBe("2288 V8");
  });

  it("a name past the storage limit caps at parse time and flags the cut (the M1 treatment, carried into v2)", () => {
    // Staging persists every parsed row verbatim (rejected rows
    // included), so an over-long name must be made storable at parse
    // time — rejecting the row would still write the name and die on
    // the database. The cap cuts the description tail and flags the
    // row so the cut is loud; the model field is untouched.
    const longDesc = "x".repeat(2005);
    const out = parseCsv("Model,Product Code,Description,DP\n" + `LBP6030,8468B008AA,${longDesc},6868\n`, {
      limits: resolveImportLimits({ maxCellChars: 5000 }),
    });
    expect(out.rows[0]!.rejected).toBeNull();
    expect(out.rows[0]!.name).toHaveLength(2000);
    expect(out.rows[0]!.model).toBe("LBP6030");
    expect(out.rows[0]!.flags).toContain("name-truncated");
    expect(out.rows[0]!.unpriced).toBe(false);
  });

  it("a name at exactly the storage limit is stored untouched, unflagged", () => {
    const desc = "y".repeat(2000);
    const out = parseCsv("Model,Product Code,Description,DP\n" + `LBP6030,8468B008AA,${desc},6868\n`);
    expect(out.rows[0]!.name).toBe(desc);
    expect(out.rows[0]!.flags).not.toContain("name-truncated");
  });
});

// --- Layout families across the 7 rehearsal workbooks ----------------
// Jerwin's bar (2026-12-14): the sheets do NOT share one table layout,
// so the model-capture design is pinned against every distinct layout
// family the census found. A layout the design cannot handle is a
// NAMED exception here with its handling stated — never silently
// forced or skipped.

describe("layout families — every distinct sheet layout in the 7 workbooks", () => {
  it("Dell family (PRODUCT CODE | DESCRIPTION config text | Dealer Price): unchanged, auto-resolved", () => {
    // No model column exists on this family — the model lives inside
    // the description text — so the description stages verbatim.
    // Both the part-code and DP headers auto-resolve on this family.
    const out = parseCsv(
      "PRODUCT CODE,DESCRIPTION,Availability,Dealer Price,SRP\n" +
        "210-BLHN,DellEMC PowerEdge T160 | 16GB | 1TB | no controller,On Stock,207000,232000\n",
    );
    expect(out.rows[0]!.rejected).toBeNull();
    expect(out.rows[0]!.name).toBe("DellEMC PowerEdge T160 | 16GB | 1TB | no controller");
    expect(out.rows[0]!.distributorPartCode).toBe("210-BLHN");
    expect(out.rows[0]!.dp?.toFixed(2)).toBe("207000.00");
  });

  it("Lenovo family (Part Number | Description | DP | Remarks): unchanged", () => {
    const out = parseCsv(
      "Part Number,Description,DP,Remarks\n" + "7DH5A001WW,ThinkSystem ST45 V3 Tower Server,85000,On stock\n",
    );
    expect(out.rows[0]!.rejected).toBeNull();
    expect(out.rows[0]!.name).toBe("ThinkSystem ST45 V3 Tower Server");
    expect(out.rows[0]!.distributorPartCode).toBe("7DH5A001WW");
  });

  it("EX-1 — Canon laser SS CONS family (MODEL column, no name column): refused without a mapping, stages on the model with one", () => {
    const text =
      "Model,Product Code,Product Segment,Machine Models,Page Yield,Suggested Reseller Price (Vat-Inc)\n" +
      "Cartridge 325,3484B003AA,BW CARTRIDGE,LBP6000 / LBP6030,1600 Pages,3850\n";
    // No header on this sheet resolves as the product name (Machine
    // Models is not a name alias and the model column is not one
    // either), so the file is refused in plain words — the refusal
    // itself names the remedy. Same behaviour as before this fix.
    expect(() => parseCsv(text, { mapping: { dp: "Suggested Reseller Price (Vat-Inc)" } })).toThrow(
      /no column found for: name/i,
    );
    // The handling: the operator maps the model column AS the name
    // column; the same-column guard then suppresses any combination.
    const out = parseCsv(text, {
      mapping: { dp: "Suggested Reseller Price (Vat-Inc)", name: "Model" },
    });
    expect(out.rows[0]!.rejected).toBeNull();
    expect(out.rows[0]!.name).toBe("Cartridge 325");
    expect(out.rows[0]!.distributorPartCode).toBe("3484B003AA");
  });

  it("EX-2 — Canon copiers CS CONS family: v2 alias priority takes Item Name, not the compatibility Description", () => {
    // The mined run preserved v1's behaviour here (Description won,
    // because "description" preceded "itemname" in the alias list)
    // and left handling to an operator name mapping. Parser v2
    // fixes the priority itself (plan §3.1 capture, census EX-2):
    // Item Name is the product's name; the Description column —
    // compatible-machine text — is not captured as any identity
    // field on this family.
    const text =
      "No.,Item Code,Item Name,Description,Yield,DP\n" +
      "1,0279B004AA,TD-14 TONER,iR 5000/6000/5570/6570,43000,4700\n";
    const auto = parseCsv(text);
    expect(auto.rows[0]!.name).toBe("TD-14 TONER");
    expect(auto.rows[0]!.model).toBeNull();
    const mapped = parseCsv(text, { mapping: { name: "Item Name" } });
    expect(mapped.rows[0]!.name).toBe("TD-14 TONER");
  });
});
