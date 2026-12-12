/**
 * A minimal, hardened XLSX sheet reader — plan §3.1 (sandboxed parse),
 * acceptance AT-I2 (XXE fixture).
 *
 * Reads exactly what a pricelist needs from a workbook — the first
 * sheet's cell grid as text — and nothing else: no macros, no external
 * links, no formula evaluation (a formula cell yields its cached value
 * as inert text). XXE is impossible by construction: any XML part
 * carrying a DOCTYPE is refused outright, and the scanner expands only
 * the five predefined XML entities plus numeric character references,
 * so an external entity can never be fetched or expanded.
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
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[body] ?? whole;
  });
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

function firstSheetPath(buf: Buffer, limits: PricelistImportLimits): string {
  const workbook = readPart(buf, limits, "xl/workbook.xml");
  if (!workbook) throw new PricelistRuleError("That XLSX file has no workbook part.");
  const sheetTag = workbook.match(/<sheet\b[^>]*>/);
  if (!sheetTag) throw new PricelistRuleError("That XLSX file's workbook names no sheet.");
  const rid = attrsOf(sheetTag[0]).get("r:id");
  const rels = readPart(buf, limits, "xl/_rels/workbook.xml.rels");
  if (!rid || !rels) throw new PricelistRuleError("That XLSX file's workbook relationships are unreadable.");
  for (const rel of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const attrs = attrsOf(rel[0]);
    if (attrs.get("Id") === rid) {
      const target = (attrs.get("Target") ?? "").replace(/^\//, "");
      return target.startsWith("xl/") ? target : `xl/${target}`;
    }
  }
  throw new PricelistRuleError("That XLSX file's first sheet cannot be located.");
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

/**
 * The first worksheet as a grid of cell text. Numbers keep their raw
 * text; date-formatted numbers become ISO dates; shared/inline strings
 * are unescaped text; a formula cell yields its cached value as text.
 */
export function readFirstSheet(buf: Buffer, limits: PricelistImportLimits): string[][] {
  const names = listZipEntries(buf, limits);
  if (!names.some((n) => n === "[Content_Types].xml") && !names.some((n) => n.startsWith("xl/"))) {
    throw new PricelistRuleError("That file is named .xlsx but is not a spreadsheet container.");
  }
  const shared = parseSharedStrings(readPart(buf, limits, "xl/sharedStrings.xml"));
  const dateStyles = parseDateStyleIndexes(readPart(buf, limits, "xl/styles.xml"));
  const sheetPath = firstSheetPath(buf, limits);
  const sheet = readPart(buf, limits, sheetPath);
  if (sheet === null) throw new PricelistRuleError("That XLSX file's first sheet cannot be read.");

  const rows: string[][] = [];
  for (const rowMatch of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>|<row\b[^>]*\/>/g)) {
    const inner = rowMatch[1] ?? "";
    const cells: string[] = [];
    let nextCol = 0;
    for (const cellMatch of inner.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = attrsOf(cellMatch[1]!);
      const body = cellMatch[2] ?? "";
      const ref = attrs.get("r");
      const col = ref ? columnIndex(ref) : nextCol;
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
    rows.push(cells);
  }
  return rows;
}
