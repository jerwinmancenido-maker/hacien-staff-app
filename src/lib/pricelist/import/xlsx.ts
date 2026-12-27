/**
 * A minimal, hardened XLSX sheet reader — plan §3.1 (sandboxed parse),
 * acceptance AT-I2 (XXE fixture).
 *
 * Reads exactly what a pricelist needs from a workbook — one sheet's
 * cell grid as text — and nothing else: no macros, no external
 * links, no formula evaluation (a formula cell yields its cached value
 * as inert text). XXE is impossible by construction: any XML part
 * carrying a DOCTYPE is refused outright, and the scanner expands only
 * the five predefined XML entities plus numeric character references,
 * so an external entity can never be fetched or expanded.
 *
 * Sheet selection (rehearsal fix round): real distributor workbooks
 * open with cover/title sheets and keep the priced list on a later
 * sheet, so the caller may name the sheet to read — by its exact name
 * or by its 1-based position in the workbook. The default stays the
 * first sheet, exactly as before. Sheet names are compared in their
 * real (XML-unescaped) form — a sheet named "Fish & Chips" is stored
 * escaped in the workbook part and must still answer to its real name.
 * Only the CHOSEN sheet's part is resolved and read: a broken entry
 * for some other sheet never refuses an import that does not touch it
 * (the first-sheet reader this replaces resolved only the sheet it
 * read). Every guard below applies to the SELECTED sheet unchanged.
 *
 * Grid shape: by default the rows come back in document order, exactly
 * as the original reader returned them. When the caller asks for a
 * header row below the first (alignToSheetRows), the grid is aligned
 * to sheet row numbers instead (grid index = sheet row − 1; a row the
 * file skips comes back empty), so the header-row choice names a real
 * sheet row even on a sparse sheet; the row-address bound then grows
 * by the caller's header-row slack so a header sitting a few rows
 * down a long sheet is not refused for its address alone. The slack
 * is clamped here, in the reader, to the row limit itself — the
 * reader is the sandbox boundary and does not trust its callers.
 *
 * Fix round (S2): every address the file itself supplies is bounded
 * BEFORE it can materialise anything — a cell reference past the
 * column limit and a row reference past the row limit are refused in
 * the reader (a 1.7 KB sheet addressed at column ZZZZZZ padded a row
 * array to 321M cells and OOM-killed the worker), and numeric
 * character references are range-checked to U+10FFFF so a malformed
 * one stays literal text instead of throwing a raw RangeError. The
 * <dimension> element is never read — it can claim any size it likes.
 *
 * Dates: spreadsheet dates are serial numbers wearing a date number
 * format. The styles part is read for number formats only, and a
 * date-formatted numeric cell is converted to ISO date text
 * (YYYY-MM-DD) so the row parser sees one date shape for CSV and XLSX.
 */
import type { PricelistImportLimits } from "../import-limits";
import { PricelistRuleError } from "../errors";
import { listZipEntries, readZipEntry } from "./zip";

function refuseDoctype(xml: string, part: string): void {
  if (/<!doctype/i.test(xml)) {
    throw new PricelistRuleError(
      `That XLSX file's "${part}" declares a DOCTYPE — refused (external entities are never read).`,
    );
  }
}

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function unescapeXml(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      return codePointOrLiteral(Number.parseInt(body.slice(2), 16), whole);
    }
    if (body.startsWith("#")) {
      return codePointOrLiteral(Number.parseInt(body.slice(1), 10), whole);
    }
    return NAMED_ENTITIES[body] ?? whole;
  });
}

/** A numeric character reference names a Unicode code point, so its
 * range is U+0000–U+10FFFF. Anything outside it is malformed: keep the
 * reference as literal text rather than letting String.fromCodePoint
 * throw a raw RangeError out of the sandbox (hunt Minor 1). */
function codePointOrLiteral(code: number, literal: string): string {
  return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : literal;
}

function attrsOf(tag: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of tag.matchAll(/([A-Za-z_:][\w:.-]*)\s*=\s*"([^"]*)"/g)) {
    out.set(m[1]!, m[2]!);
  }
  return out;
}

function readPart(buf: Buffer, limits: PricelistImportLimits, name: string): string | null {
  const bytes = readZipEntry(buf, limits, name);
  if (!bytes) return null;
  const text = bytes.toString("utf8");
  refuseDoctype(text, name);
  return text;
}

function parseSharedStrings(xml: string | null): string[] {
  if (!xml) return [];
  const out: string[] = [];
  for (const si of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    let text = "";
    for (const t of si[1]!.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) {
      text += unescapeXml(t[1]!);
    }
    out.push(text);
  }
  return out;
}

const BUILTIN_DATE_FORMATS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 57,
]);

/** Style indexes (cellXfs positions) whose number format is a date. */
function parseDateStyleIndexes(stylesXml: string | null): Set<number> {
  const dateFormats = new Set<number>(BUILTIN_DATE_FORMATS);
  if (!stylesXml) return new Set();
  for (const fmt of stylesXml.matchAll(/<numFmt\b[^>]*>/g)) {
    const attrs = attrsOf(fmt[0]);
    const id = Number(attrs.get("numFmtId"));
    const code = (attrs.get("formatCode") ?? "").replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "");
    if (Number.isFinite(id) && /[yd]/i.test(code)) dateFormats.add(id);
  }
  const out = new Set<number>();
  const xfs = stylesXml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/);
  if (xfs) {
    let index = 0;
    for (const xf of xfs[1]!.matchAll(/<xf\b[^>]*>/g)) {
      const attrs = attrsOf(xf[0]);
      const fmtId = Number(attrs.get("numFmtId") ?? "0");
      if (dateFormats.has(fmtId)) out.add(index);
      index += 1;
    }
  }
  return out;
}

export interface SheetInfo {
  /** The sheet's name as the workbook declares it, in its real
   * (XML-unescaped) form — the form an operator types. */
  name: string;
  /** The zip part the sheet's grid lives in, or null when the sheet's
   * relationship cannot be resolved. Only the CHOSEN sheet must
   * resolve; a broken entry elsewhere in the workbook is not this
   * import's problem (panel fix round). */
  path: string | null;
  /** The sheet's visibility as the workbook declares it ("visible",
   * "hidden" or "veryHidden"; parser v2 §3.5). A hidden sheet is
   * real data a person chose to conceal in the file — staging one
   * is an explicit, confirmed act, never a default. */
  state: string;
}

/** Every sheet the workbook declares, in workbook order, with the zip
 * part its relationship points at (null when unresolvable). Names are
 * unescaped here, once, so selection, reports and audit rows all carry
 * the name as a person reads it. */
export function listSheets(buf: Buffer, limits: PricelistImportLimits): SheetInfo[] {
  const workbook = readPart(buf, limits, "xl/workbook.xml");
  if (!workbook) throw new PricelistRuleError("That XLSX file has no workbook part.");
  const rels = readPart(buf, limits, "xl/_rels/workbook.xml.rels");
  if (!rels) throw new PricelistRuleError("That XLSX file's workbook relationships are unreadable.");
  const targetById = new Map<string, string>();
  for (const rel of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const attrs = attrsOf(rel[0]);
    const id = attrs.get("Id");
    const target = attrs.get("Target");
    if (id && target) targetById.set(id, target);
  }
  const sheets: SheetInfo[] = [];
  for (const tag of workbook.matchAll(/<sheet\b[^>]*>/g)) {
    const attrs = attrsOf(tag[0]);
    const rid = attrs.get("r:id");
    const target = rid ? targetById.get(rid) : undefined;
    const trimmed = target?.replace(/^\//, "");
    sheets.push({
      name: unescapeXml(attrs.get("name") ?? ""),
      path: trimmed ? (trimmed.startsWith("xl/") ? trimmed : `xl/${trimmed}`) : null,
      state: attrs.get("state") ?? "visible",
    });
  }
  if (!sheets.length) throw new PricelistRuleError("That XLSX file's workbook names no sheet.");
  return sheets;
}

/** Which sheet to read: its exact name, or its 1-based position in the
 * workbook. Undefined reads the first sheet (the original behaviour).
 * Name matching is exact and case-sensitive; a workbook that names two
 * sheets alike (a crafted shape — Excel forbids it) reads the first. */
export type SheetSelection = string | number;

function resolveSheet(sheets: SheetInfo[], selection: SheetSelection | undefined): SheetInfo & { path: string } {
  let chosen: SheetInfo;
  if (selection === undefined) {
    chosen = sheets[0]!;
  } else if (typeof selection === "number") {
    if (!Number.isInteger(selection) || selection < 1 || selection > sheets.length) {
      throw new PricelistRuleError(
        `That XLSX file has ${sheets.length} sheet(s) — there is no sheet number ${selection}. ` +
          `Its sheets are: ${sheets.map((s) => s.name).join(", ")}.`,
      );
    }
    chosen = sheets[selection - 1]!;
  } else {
    const found = sheets.find((s) => s.name === selection);
    if (!found) {
      throw new PricelistRuleError(
        `That XLSX file has no sheet named "${selection}". Its sheets are: ${sheets.map((s) => s.name).join(", ")}.`,
      );
    }
    chosen = found;
  }
  if (!chosen.path) {
    throw new PricelistRuleError(`That XLSX file's sheet "${chosen.name}" cannot be located.`);
  }
  return chosen as SheetInfo & { path: string };
}

/** Excel serial day → ISO date text. Serial 1 = 1900-01-01; the base
 * below (1899-12-30) absorbs Excel's fictitious 1900-02-29 for every
 * date after February 1900, which covers any real pricelist. */
export function excelSerialToIsoDate(serial: number): string {
  const ms = Date.UTC(1899, 11, 30) + Math.floor(serial) * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

function columnIndex(cellRef: string): number {
  const letters = /^[A-Z]+/.exec(cellRef)?.[0] ?? "";
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export interface ReadSheetOptions {
  /** The sheet to read (name or 1-based position). Default: the first. */
  sheet?: SheetSelection;
  /** Align the returned grid to sheet row numbers (index = sheet
   * row − 1, skipped rows empty) instead of document order. The
   * parser asks for this only when the operator named a header row
   * below the first, so default reads keep the original grid shape
   * exactly — a sheet whose first row element sits at r=2 still reads
   * its header as the first row under defaults, as it always did. */
  alignToSheetRows?: boolean;
  /** Extra row-address room for the caller, used only when aligning:
   * the parser passes its header-row offset, so a sheet whose header
   * sits N rows down may address up to maxRows + N rows. Clamped in
   * the reader to maxRows at most. The bound still refuses before
   * anything materialises — it grows by the caller's own small,
   * validated offset only, never by a file-supplied number. */
  extraRowSlack?: number;
}

/** One merged range, in GRID coordinates (0-based, inclusive): the
 * anchor cell is (top, left); every other cell in the range is
 * covered by it. Only ranges whose anchor row was emitted appear —
 * a merge over rows the reader never emitted can carry nothing the
 * parser could use. Capped in count like every other file-supplied
 * shape in this reader. */
export interface GridMerge {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

export interface SheetGrid {
  /** The name of the sheet that was read (real, unescaped form). */
  sheetName: string;
  /** The sheet's declared visibility ("visible" | "hidden" |
   * "veryHidden") — parser v2 §3.5. */
  sheetState: string;
  /** Cell text by row. In document order by default; aligned to
   * sheet row numbers (index = sheet row − 1, skipped rows empty)
   * when the caller asked for alignment. */
  rows: string[][];
  /** Per grid row: the source row was hidden in the sheet
   * (parser v2 §3.5 — hidden rows are staged, but flagged, never
   * silently). Parallel to `rows`. */
  rowHidden: boolean[];
  /** Merged ranges in grid coordinates (parser v2 §3.6). */
  merges: GridMerge[];
}

/** "B12:B13" / "B12" → sheet coordinates (row 1-based, col 0-based). */
function parseMergeRef(ref: string): { top: number; left: number; bottom: number; right: number } | null {
  const m = /^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/.exec(ref);
  if (!m) return null;
  const top = Number(m[2]);
  const left = columnIndex(m[1]!);
  const bottom = m[4] !== undefined ? Number(m[4]) : top;
  const right = m[3] !== undefined ? columnIndex(m[3]) : left;
  if (!Number.isInteger(top) || !Number.isInteger(bottom) || top < 1 || bottom < top) return null;
  return { top, left, bottom, right };
}

/**
 * One worksheet as a grid of cell text. Numbers keep their raw
 * text; date-formatted numbers become ISO dates; shared/inline strings
 * are unescaped text; a formula cell yields its cached value as text.
 */
export function readSheet(buf: Buffer, limits: PricelistImportLimits, options: ReadSheetOptions = {}): SheetGrid {
  const names = listZipEntries(buf, limits);
  if (!names.some((n) => n === "[Content_Types].xml") && !names.some((n) => n.startsWith("xl/"))) {
    throw new PricelistRuleError("That file is named .xlsx but is not a spreadsheet container.");
  }
  const shared = parseSharedStrings(readPart(buf, limits, "xl/sharedStrings.xml"));
  const dateStyles = parseDateStyleIndexes(readPart(buf, limits, "xl/styles.xml"));
  const chosen = resolveSheet(listSheets(buf, limits), options.sheet);
  const sheet = readPart(buf, limits, chosen.path);
  if (sheet === null) throw new PricelistRuleError(`That XLSX file's sheet "${chosen.name}" cannot be read.`);

  const align = options.alignToSheetRows === true;
  const slack = Math.min(limits.maxRows, Math.max(0, Math.floor(options.extraRowSlack ?? 0)));
  const maxAddress = limits.maxRows + 1 + (align ? slack : 0);
  const rows: string[][] = [];
  const rowHidden: boolean[] = [];
  /** The sheet row number each emitted grid row came from, in
   * emission order — the bridge that lets merged ranges (declared
   * in sheet coordinates) be re-expressed in grid coordinates in
   * both grid shapes. */
  const emittedSheetRows: number[] = [];
  let lastNumber = 0;
  for (const rowMatch of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>|<row\b[^>]*\/>/g)) {
    const inner = rowMatch[1] ?? "";
    const openTag = rowMatch[0].slice(0, rowMatch[0].indexOf(">") + 1);
    const rowAttrs = attrsOf(openTag);
    const rowRef = rowAttrs.get("r");
    const hiddenAttr = rowAttrs.get("hidden");
    const isHidden = hiddenAttr === "1" || hiddenAttr === "true";
    // The row's own address is file-supplied too: a sheet addressing a
    // row past the row limit is refused before anything is built from
    // it (the same bound-before-materialise rule as the cell guard).
    // In document order (the default) only an r attribute the file
    // actually carries is checked, exactly as the original reader did.
    // When aligning, the row's effective sheet number — its r when it
    // has a sane one, else the previous row's number + 1 — is checked
    // against the slack-widened bound and the row is placed at it.
    let rowNumber = 0;
    if (align) {
      rowNumber = lastNumber + 1;
      if (rowRef !== undefined) {
        const addressed = Number(rowRef);
        if (Number.isInteger(addressed) && addressed > lastNumber) rowNumber = addressed;
      }
      if (rowNumber > maxAddress) {
        throw new PricelistRuleError(
          `That XLSX file addresses row ${rowNumber} — over the import limit of ${limits.maxRows + slack} rows.`,
        );
      }
      while (rows.length < rowNumber - 1) {
        rows.push([]);
        rowHidden.push(false);
      }
      lastNumber = rowNumber;
    } else if (rowRef !== undefined) {
      const addressed = Number(rowRef);
      if (Number.isInteger(addressed) && addressed > maxAddress) {
        throw new PricelistRuleError(
          `That XLSX file addresses row ${addressed} — over the import limit of ${limits.maxRows} rows.`,
        );
      }
    }
    const cells: string[] = [];
    let nextCol = 0;
    for (const cellMatch of inner.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = attrsOf(cellMatch[1]!);
      const body = cellMatch[2] ?? "";
      const ref = attrs.get("r");
      const col = ref ? columnIndex(ref) : nextCol;
      // §3.1.1(d)'s column limit, enforced HERE — before the padding
      // below can materialise a row of that width. A cell addressed at
      // column ZZZZZZ (index 321,272,405) padded a row to 321M empty
      // strings and killed the importing worker (hunt Major 1); the
      // parser's own column check runs only after the grid exists, so
      // it could never protect the reader.
      if (col >= limits.maxColumns) {
        throw new PricelistRuleError(
          `That XLSX file addresses column ${col + 1} — over the import limit of ${limits.maxColumns} columns.`,
        );
      }
      nextCol = col + 1;
      while (cells.length < col) cells.push("");
      const type = attrs.get("t");
      let value = "";
      if (type === "s") {
        const idx = Number(/<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "");
        value = Number.isInteger(idx) ? (shared[idx] ?? "") : "";
      } else if (type === "inlineStr") {
        for (const t of body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) value += unescapeXml(t[1]!);
      } else {
        const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
        if (raw !== undefined) {
          const text = unescapeXml(raw);
          const styleIdx = Number(attrs.get("s") ?? "-1");
          const asNumber = Number(text);
          value =
            type !== "str" && dateStyles.has(styleIdx) && text.trim() !== "" && Number.isFinite(asNumber)
              ? excelSerialToIsoDate(asNumber)
              : text;
        }
      }
      cells[col] = value;
    }
    if (align) {
      rows[rowNumber - 1] = cells;
      rowHidden[rowNumber - 1] = isHidden;
      emittedSheetRows[rowNumber - 1] = rowNumber;
    } else {
      // Document order: track the sheet number this emitted row
      // came from (its r when sane, else the running sequence) so
      // merged ranges can be mapped onto the grid afterwards.
      let sheetRow = lastNumber + 1;
      if (rowRef !== undefined) {
        const addressed = Number(rowRef);
        if (Number.isInteger(addressed) && addressed > lastNumber) sheetRow = addressed;
      }
      lastNumber = sheetRow;
      rows.push(cells);
      rowHidden.push(isHidden);
      emittedSheetRows.push(sheetRow);
    }
  }
  // Merged ranges (parser v2 §3.6), re-expressed in grid
  // coordinates. A merge is recorded only when its anchor row was
  // emitted and its columns fall inside the reader's own column
  // bound — a merge can never materialise a cell, so an out-of-grid
  // range is simply not the parser's business. The count is capped
  // like every other file-supplied shape here.
  const merges: GridMerge[] = [];
  const gridIndexBySheetRow = new Map<number, number>();
  emittedSheetRows.forEach((sheetRow, gridIndex) => {
    if (!gridIndexBySheetRow.has(sheetRow)) gridIndexBySheetRow.set(sheetRow, gridIndex);
  });
  for (const mergeMatch of sheet.matchAll(/<mergeCell\b[^>]*>/g)) {
    if (merges.length >= 4096) break;
    const ref = attrsOf(mergeMatch[0]).get("ref");
    if (!ref) continue;
    const range = parseMergeRef(ref);
    if (!range) continue;
    if (range.left >= limits.maxColumns) continue;
    const top = gridIndexBySheetRow.get(range.top);
    if (top === undefined) continue;
    // The covered end of the range in grid terms: the last emitted
    // row whose sheet number falls inside the range (a covered row
    // the file never emitted carries nothing to continue).
    let bottom = top;
    for (const [sheetRow, gridIndex] of gridIndexBySheetRow) {
      if (sheetRow > range.top && sheetRow <= range.bottom && gridIndex > bottom) bottom = gridIndex;
    }
    merges.push({
      top,
      left: range.left,
      bottom,
      right: Math.min(range.right, limits.maxColumns - 1),
    });
  }
  return { sheetName: chosen.name, sheetState: chosen.state, rows, rowHidden, merges };
}

/** The first worksheet as a grid of cell text (the original reader
 * entry point, kept for its existing callers and tests). */
export function readFirstSheet(buf: Buffer, limits: PricelistImportLimits): string[][] {
  return readSheet(buf, limits).rows;
}
