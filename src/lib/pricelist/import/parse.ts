/**
 * Pricelist file parsing — plan §3.1 + §3.1.1(d), build item B2.
 *
 * Turns an uploaded CSV or XLSX pricelist into validated rows. This is
 * the sandbox boundary: file-level violations (wrong type, over the
 * byte/row/column/cell limits, an unmappable header, a hostile zip)
 * REFUSE the whole import with a plain-words error and write nothing;
 * row-level violations (§3.1.1(d) date and DP rules) mark the row
 * rejected with its reason, so the staging report shows the full
 * picture instead of silently dropping rows. A third class sits
 * between the two: a single-cell row too long to be a section header
 * is a NOTE row (a disclaimer / footnote block) — skipped, counted,
 * and surfaced in the report, never a refusal.
 *
 * Imported text is untrusted data. It is stored verbatim at staging;
 * neutralisation (formula-leading characters, HTML) happens in the
 * report formatter, the one output surface B2 owns (AT-I2).
 */
import Papa from "papaparse";
import { Prisma } from "@prisma/client";
import { resolveImportLimits, type PricelistImportLimits } from "../import-limits";
import { PricelistRuleError } from "../errors";
import { readSheet, type SheetSelection } from "./xlsx";

export type PricelistField =
  | "partCode"
  | "name"
  | "model"
  | "dp"
  | "quoteDate"
  | "validUntil"
  | "stockRemark"
  | "vat"
  | "leadTime";

/** Caller-supplied header mapping: field → the header text in the file. */
export type ColumnMapping = Partial<Record<PricelistField, string>>;

export interface ParsedRow {
  /** The row's number. Under the default header row (and for every
   * CSV) this is a data-row ordinal counted from the header: the
   * first data row is headerRow + 1, and blank separator rows are
   * filtered before numbering, so it can sit a few rows off the
   * sheet's own row number. When the operator names a header row
   * below the first on an XLSX, the reader aligns the grid to sheet
   * rows and this IS the sheet's own row number, blanks included. */
  rowNumber: number;
  section: string | null;
  name: string | null;
  distributorPartCode: string | null;
  dp: Prisma.Decimal | null;
  dpRaw: string | null;
  checkPrice: boolean;
  vatIncluded: boolean;
  vatUnsure: boolean;
  stockRemark: string | null;
  orderBasis: boolean;
  leadTimeDays: number | null;
  /** Effective dates: the row's own, else the batch fallbacks. */
  quoteDate: Date | null;
  validUntil: Date | null;
  /** §3.1.1(d) rejection reason, or null when the row is usable. */
  rejected: string | null;
  flags: string[];
  /** §5.1 rule 1: rejected, check_price, VAT-unsure, or missing a date. */
  unpriced: boolean;
}

export interface NoteRow {
  /** The row's number, on the same numbering as ParsedRow.rowNumber. */
  rowNumber: number;
  /** The note text's length in characters. */
  chars: number;
}

export interface ParsedPricelist {
  rows: ParsedRow[];
  /** Single-cell rows too long to be section headers — disclaimer /
   * footnote blocks, skipped at parse and surfaced in the report.
   * Never staged; never move the current section. */
  noteRows: NoteRow[];
  /** XLSX: the name of the sheet that was read. CSV: null. */
  sheetName: string | null;
  /** The header row the parse used (1-based). */
  headerRow: number;
}

const HEADER_ALIASES: Record<PricelistField, readonly string[]> = {
  partCode: [
    "mpn",
    "partnumber",
    "partno",
    "manufacturerpartnumber",
    "partcode",
    "itemcode",
    "productcode",
    "code",
    "sku",
    "part",
  ],
  name: ["description", "productname", "itemdescription", "name", "itemname", "product", "particulars"],
  model: ["model", "modelno", "modelnumber", "modelname"],
  dp: ["dp", "dealerprice", "dealerunitprice", "unitprice", "netprice", "price", "unitcost", "cost"],
  quoteDate: ["quotedate", "listdate", "pricedate", "effectivedate", "date"],
  validUntil: ["validuntil", "validity", "expirydate", "expirationdate", "validto"],
  stockRemark: ["stock", "stockremark", "stockstatus", "availability", "remarks", "remark", "status"],
  vat: ["vat", "vatstatus", "vattreatment"],
  leadTime: ["leadtime", "lead", "deliveryleadtime"],
};

const REQUIRED_FIELDS: readonly PricelistField[] = ["partCode", "name", "dp"];

function normalizeHeader(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function resolveColumns(headers: string[], mapping?: ColumnMapping): Map<PricelistField, number> {
  const normalized = headers.map(normalizeHeader);
  const out = new Map<PricelistField, number>();
  (Object.keys(HEADER_ALIASES) as PricelistField[]).forEach((field) => {
    const wanted = mapping?.[field] ? normalizeHeader(mapping[field]!) : null;
    if (wanted) {
      const at = normalized.indexOf(wanted);
      if (at >= 0) out.set(field, at);
      return;
    }
    for (const alias of HEADER_ALIASES[field]) {
      const at = normalized.indexOf(alias);
      if (at >= 0) {
        out.set(field, at);
        return;
      }
    }
  });
  const missing = REQUIRED_FIELDS.filter((f) => !out.has(f));
  if (missing.length) {
    throw new PricelistRuleError(
      `That file's columns cannot be read as a pricelist — no column found for: ${missing.join(", ")}. ` +
        `Name the columns for part number, description and DP (or pass a column mapping).`,
    );
  }
  return out;
}

const MONTHS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

function utcDate(year: number, month: number, day: number): Date | null {
  if (month < 0 || month > 11 || day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(year, month, day));
  return d.getUTCDate() === day && d.getUTCMonth() === month ? d : null;
}

/** Parse a date cell: ISO, M/D/YYYY, "5 Jan 2027", "Jan 5, 2027". Null = unreadable. */
export function parseDateCell(text: string): Date | null {
  const t = text.trim();
  let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(t);
  if (m) return utcDate(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  m = /^(\d{1,2})[/](\d{1,2})[/](\d{4})$/.exec(t);
  if (m) return utcDate(Number(m[3]), Number(m[1]) - 1, Number(m[2]));
  m = /^(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})$/.exec(t);
  if (m) {
    const month = MONTHS[m[2]!.slice(0, 3).toLowerCase()];
    return month === undefined ? null : utcDate(Number(m[3]), month, Number(m[1]));
  }
  m = /^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})$/.exec(t);
  if (m) {
    const month = MONTHS[m[1]!.slice(0, 3).toLowerCase()];
    return month === undefined ? null : utcDate(Number(m[3]), month, Number(m[2]));
  }
  return null;
}

const CHECK_PRICE = /^(check[\s_-]*price|tba|upon request|price on request|por)$/i;

interface DpOutcome {
  dp: Prisma.Decimal | null;
  checkPrice: boolean;
  problem: string | null;
  /** The DP as written carried more than two decimals and was rounded
   * to centavos for staging — flagged, never silent (hunt Minor 3). */
  rounded: boolean;
}

function parseDp(text: string | null): DpOutcome {
  if (text === null || text.trim() === "") {
    return { dp: null, checkPrice: false, problem: "the row has no DP", rounded: false };
  }
  const trimmed = text.trim();
  if (CHECK_PRICE.test(trimmed)) return { dp: null, checkPrice: true, problem: null, rounded: false };
  const cleaned = trimmed.replace(/^(php|₱)\s*/i, "").replace(/[₱,\s]/g, "");
  if (!/^\d+(\.\d+)?$/.test(cleaned)) {
    return { dp: null, checkPrice: false, problem: "the DP is not a number", rounded: false };
  }
  const value = new Prisma.Decimal(cleaned);
  if (value.lessThanOrEqualTo(0)) {
    return { dp: null, checkPrice: false, problem: "the DP must be more than zero", rounded: false };
  }
  const rounded = value.decimalPlaces() > 2;
  return { dp: value.toDecimalPlaces(2), checkPrice: false, problem: null, rounded };
}

function parseLeadTimeDays(text: string | null): number | null {
  if (!text) return null;
  const range = /(\d+)\s*(?:-|–|to)\s*(\d+)\s*(days?|weeks?)/i.exec(text);
  if (range) {
    const hi = Math.max(Number(range[1]), Number(range[2]));
    return /week/i.test(range[3]!) ? hi * 7 : hi;
  }
  const single = /(\d+)\s*(days?|weeks?)/i.exec(text);
  if (single) {
    const n = Number(single[1]);
    return /week/i.test(single[2]!) ? n * 7 : n;
  }
  return null;
}

function dayMs(d: Date): number {
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

export interface ParseInput {
  fileName: string;
  bytes: Uint8Array;
  limits?: Partial<PricelistImportLimits>;
  mapping?: ColumnMapping;
  /** XLSX only: which sheet to read — its exact name or its 1-based
   * position in the workbook. Default: the first sheet. Real
   * distributor workbooks open with cover sheets; the priced list is
   * usually a later sheet. A CSV has one sheet, so a sheet choice on a
   * CSV is refused. */
  sheet?: SheetSelection;
  /** The 1-based row number of the header row. Default 1. Real lists
   * carry title/letterhead rows above the header (a header at row 2,
   * 6 or 9 is normal); the rows above the header are skipped, never
   * parsed as data. For a CSV this counts the rows Papa reads (empty
   * lines are already skipped by the CSV reader). */
  headerRow?: number;
  /** The batch's list date — the row quote_date fallback (§3.1 batch record). */
  fallbackQuoteDate: Date;
  /** The batch's valid_until — the row fallback. */
  fallbackValidUntil: Date | null;
  today: Date;
}

export function parsePricelistFile(input: ParseInput): ParsedPricelist {
  const limits = resolveImportLimits(input.limits);
  if (input.bytes.length > limits.maxFileBytes) {
    throw new PricelistRuleError(
      `That file is ${input.bytes.length} bytes — over the import limit of ${limits.maxFileBytes} bytes.`,
    );
  }
  // The header-row choice is the operator's, but it is still a number
  // the reader's row bound grows by — validate it here, before it can
  // widen anything: a whole number from 1 to the row limit.
  const headerRow = input.headerRow ?? 1;
  if (!Number.isInteger(headerRow) || headerRow < 1 || headerRow > limits.maxRows) {
    throw new PricelistRuleError(
      `The header row must be a whole number from 1 to ${limits.maxRows} (got ${String(input.headerRow)}).`,
    );
  }
  const lower = input.fileName.toLowerCase();
  let grid: string[][];
  let sheetName: string | null = null;
  // True only for an XLSX read with an explicit header row below the
  // first: the reader then aligns the grid to sheet rows, and row
  // numbers below are the sheet's own. Every other read keeps the
  // original ordinal numbering.
  let aligned = false;
  if (lower.endsWith(".csv")) {
    if (input.sheet !== undefined) {
      throw new PricelistRuleError("That file is a CSV — it has a single sheet, so a sheet choice does not apply.");
    }
    const text = new TextDecoder("utf-8").decode(input.bytes);
    const parsed = Papa.parse<string[]>(text, { header: false, skipEmptyLines: "greedy" });
    grid = parsed.data.map((r) => r.map((c) => (c ?? "").toString()));
  } else if (lower.endsWith(".xlsx")) {
    aligned = headerRow > 1;
    const sheet = readSheet(Buffer.from(input.bytes), limits, {
      sheet: input.sheet,
      alignToSheetRows: aligned,
      extraRowSlack: headerRow - 1,
    });
    grid = sheet.rows;
    sheetName = sheet.sheetName;
  } else {
    throw new PricelistRuleError("Only CSV or XLSX pricelist files can be imported.");
  }
  if (!grid.length) throw new PricelistRuleError("That file is empty.");
  if (headerRow > grid.length) {
    throw new PricelistRuleError(
      `That file has no row ${headerRow} to use as the header — its rows end at ${grid.length}.`,
    );
  }
  // The rows above the header (titles, letterhead, cover lines) are
  // skipped entirely: the structural checks below run on the header +
  // data only, because the skipped rows are never read as data and
  // never stored. Their cells are not content-checked either (a title
  // line with an over-long cell parses fine) — the XLSX reader's own
  // address guards have already bounded the whole sheet before this
  // point, so a skipped row can neither materialise nor store
  // anything.
  const working = grid.slice(headerRow - 1);

  const headers = working[0]!;
  if (headers.length > limits.maxColumns) {
    throw new PricelistRuleError(`That file has ${headers.length} columns — over the import limit of ${limits.maxColumns}.`);
  }
  // Structural limits first (columns, rows), then cell sizes — a file
  // that breaks several limits is refused for its shape before content.
  for (const row of working) {
    if (row.length > limits.maxColumns) {
      throw new PricelistRuleError(`That file has a row with ${row.length} columns — over the import limit of ${limits.maxColumns}.`);
    }
  }
  // Each data row keeps its position in the working grid: on an
  // aligned read that position IS the sheet row (headerRow + w), so
  // staged rows carry the sheet's own numbers; on any other read the
  // ordinal below is used instead.
  const dataEntries = working
    .slice(1)
    .map((raw, w) => ({ raw, sheetRow: headerRow + 1 + w }))
    .filter((e) => e.raw.some((c) => c.trim() !== ""));
  if (dataEntries.length > limits.maxRows) {
    throw new PricelistRuleError(`That file has ${dataEntries.length} rows — over the import limit of ${limits.maxRows} rows.`);
  }
  for (const row of working) {
    for (const cell of row) {
      if (cell.length > limits.maxCellChars) {
        throw new PricelistRuleError(
          `That file has a cell of ${cell.length} characters — over the import limit of ${limits.maxCellChars} per cell.`,
        );
      }
    }
  }
  if (!dataEntries.length) throw new PricelistRuleError("That file has no data rows under its header.");

  const columns = resolveColumns(headers, input.mapping);
  const cell = (row: string[], field: PricelistField): string | null => {
    const at = columns.get(field);
    if (at === undefined) return null;
    const value = (row[at] ?? "").trim();
    return value === "" ? null : value;
  };

  const rows: ParsedRow[] = [];
  const noteRows: NoteRow[] = [];
  let section: string | null = null;
  dataEntries.forEach(({ raw, sheetRow }, i) => {
    const rowNumber = aligned ? sheetRow : i + headerRow + 1;
    // A row carrying exactly one text cell is a section header
    // (Canon-style section splits inside one sheet), not a product row.
    const filled = raw.filter((c) => c.trim() !== "");
    if (filled.length === 1) {
      const text = filled[0]!.trim();
      // The staged row stores the section in a VarChar(191) column, so
      // a lone cell longer than that cannot be a section header. It is
      // not a product either: real lists carry disclaimer / footnote
      // blocks as one long single-cell row (the Canon laser list ends
      // with a 280-character one), and refusing the whole file for it
      // blocked the §7A.1 rehearsal. Such a row is a NOTE row —
      // skipped, counted, surfaced in the report — and it does not
      // move the current section. (The file was refused here before
      // this round, in plain words, instead of letting the staging
      // write die on a raw database error — hunt Minor 2; every other
      // over-limit shape keeps its refusal.)
      if (text.length > 191) {
        noteRows.push({ rowNumber, chars: text.length });
        return;
      }
      section = text;
      return;
    }
    const model = cell(raw, "model");
    let name = cell(raw, "name");
    // Some distributors carry the model in its own column beside
    // the description (the Canon laser sheet: MODEL | PRODUCT
    // CODE | DESCRIPTION) — the name column then holds spec text
    // alone and the model itself would exist nowhere in the
    // staged data, so the staged name leads with the model:
    // "LBP6030 — 18ppm (A4), UFR II LT". The combination fires
    // only when the model column is a different column from the
    // name column (an operator mapping that names the model
    // column AS the name column keeps the old behaviour exactly),
    // the model cell is non-empty, and the name does not already
    // start with the model.
    if (model !== null && columns.get("model") !== columns.get("name")) {
      if (name === null) {
        name = model;
      } else if (!name.toLowerCase().startsWith(model.toLowerCase())) {
        name = `${model} — ${name}`;
      }
    }
    const partCode = cell(raw, "partCode");
    const dpText = cell(raw, "dp");

    const flags: string[] = [];
    let rejected: string | null = null;

    // A row with more values than the header (an unquoted comma inside
    // a value, classically a thousands-separated price) would shift
    // every later column — refuse the row loudly instead of misreading
    // it. Trailing empty cells from a trailing comma do not count.
    let effective = raw.length;
    while (effective > 0 && (raw[effective - 1] ?? "").trim() === "") effective -= 1;
    if (effective > headers.length) {
      rejected = "the row has more values than the file's columns (a value with a comma in it must be quoted)";
    }

    const quoteText = cell(raw, "quoteDate");
    const validText = cell(raw, "validUntil");
    let quoteDate: Date | null = input.fallbackQuoteDate;
    let validUntil: Date | null = input.fallbackValidUntil;
    if (quoteText !== null) {
      quoteDate = parseDateCell(quoteText);
      if (quoteDate === null && rejected === null) rejected = "the quote date cannot be read";
    }
    if (validText !== null) {
      validUntil = parseDateCell(validText);
      if (validUntil === null && rejected === null) rejected = "the valid until date cannot be read";
    }

    const dpOutcome = parseDp(dpText);
    if (dpOutcome.rounded) flags.push("dp-rounded");
    if (rejected === null && !dpOutcome.checkPrice && dpOutcome.problem) rejected = dpOutcome.problem;
    if (rejected === null && name === null) rejected = "the row has no product name";
    if (name !== null && name.length > 2000) {
      // The staged row stores the name in a VarChar(2000) column,
      // and staging persists EVERY parsed row verbatim — rejected
      // rows included — so a rejection here would not keep an
      // over-long name out of the write; the createMany would
      // still die on a raw database error. The name itself is
      // capped at parse time instead (the model prefix survives;
      // the description tail is cut), and the cut is flagged on
      // the row so it is loud in the staged data, never silent.
      name = name.slice(0, 2000);
      flags.push("name-truncated");
    }
    if (rejected === null && partCode !== null && partCode.length > 120) {
      rejected = "the part number is too long to store (over 120 characters)";
    }

    if (rejected === null && quoteDate !== null && dayMs(quoteDate) > dayMs(input.today)) {
      rejected = "the quote date is in the future";
    }
    if (rejected === null && quoteDate !== null && validUntil !== null && dayMs(validUntil) < dayMs(quoteDate)) {
      rejected = "the valid until date is earlier than the quote date";
    }
    if (
      quoteDate !== null &&
      validUntil !== null &&
      dayMs(validUntil) - dayMs(quoteDate) > limits.farFutureValidDays * 86_400_000
    ) {
      flags.push("valid-until-far-future");
    }
    const missingDates = quoteDate === null || validUntil === null;
    if (missingDates) flags.push("missing-dates");

    const stockRemark = cell(raw, "stockRemark");
    const vatText = cell(raw, "vat");
    let vatIncluded = true;
    let vatUnsure = false;
    if (vatText !== null) {
      if (/unsure|unknown|tbc/i.test(vatText)) vatUnsure = true;
      else if (/excl/i.test(vatText)) vatIncluded = false;
    }
    if (stockRemark !== null && /vat[\s-]*unsure/i.test(stockRemark)) vatUnsure = true;

    const leadText = cell(raw, "leadTime") ?? stockRemark;
    const orderBasis = /order[\s-]*basis/i.test(stockRemark ?? "") || /order[\s-]*basis/i.test(leadText ?? "");

    rows.push({
      rowNumber,
      section,
      name,
      distributorPartCode: partCode,
      dp: dpOutcome.checkPrice ? null : dpOutcome.dp,
      dpRaw: dpText !== null && dpText.length <= 100 ? dpText : null,
      checkPrice: dpOutcome.checkPrice,
      vatIncluded,
      vatUnsure,
      stockRemark: stockRemark !== null ? stockRemark.slice(0, 300) : null,
      orderBasis,
      leadTimeDays: parseLeadTimeDays(leadText),
      quoteDate,
      validUntil,
      rejected,
      flags,
      unpriced: rejected !== null || dpOutcome.checkPrice || vatUnsure || missingDates,
    });
  });
  // A file whose only content under the header is note rows has no
  // data rows. Before note rows existed that file was refused (the
  // lone over-long cell tripped the section-header refusal); staging
  // it would create an empty batch, burn the file hash against any
  // re-stage of the same workbook (e.g. picking the priced sheet on
  // the second attempt), and classify every previously applied row
  // for the supplier + brand as REMOVED. A file carrying section
  // headers but no products staged empty before this round too, so
  // the refusal fires only when nothing but note rows was found.
  if (rows.length === 0 && section === null && noteRows.length > 0) {
    throw new PricelistRuleError("That file has no data rows under its header.");
  }
  return { rows, noteRows, sheetName, headerRow };
}
