/**
 * Pricelist file parsing — plan §3.1 + §3.1.1(d), build item B2;
 * parser v2 per the full-scope staging plan §3 (slice P1).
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
 * Parser v2 (full-scope plan §3) designs once against all seven
 * layout profiles in the census (profiles.ts): model + configuration
 * + SRP are captured as their own staged fields (§3.1); a super-header
 * row disambiguates the price tiers so a column headed "Price" under
 * an "SRP" super-header is never read as the dealer price (§3.2);
 * column mapping re-resolves per header band, so a sheet's second
 * sub-table is read under its own mapping and a repeated header band
 * is counted, never staged as a rejected row (§3.3); total rows are
 * counted footers, never fake products (§3.4); a hidden sheet stages
 * only under an explicit confirmation and hidden rows are flagged on
 * the staged row (§3.5); merged cells propagate across the header and
 * super-header rows, and a data row whose name cell is covered by a
 * merge with the row above continues that row's name, flagged (§3.6).
 *
 * Slice P3-F (classification report divergences F1/F2): where the
 * profile declares it, a band's super-header first cell carries the
 * block's title as the block's section (the ACC sheets' first
 * block), and a configurator unit block's speed-licence row
 * supplies the block's model to the block's unit row (the (SL)
 * multi-model sheets) — both captures are the plan §4.1.1 identity
 * design, pinned against the real workbooks in
 * tests/pricelist-import-p3f-real-files.test.ts.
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
import { getLayoutProfile, modelFromSheetTitle, sectionMatchesLabels, type LayoutProfileId, type RowClass } from "./profiles";

export type PricelistField =
  | "partCode"
  | "name"
  | "model"
  | "configuration"
  | "dp"
  | "srp"
  | "quoteDate"
  | "validUntil"
  | "stockRemark"
  | "vat"
  | "leadTime";

/** Caller-supplied header mapping: field → the header text in the
 * file, or "col:<letters>" to pin the field to a column by its
 * spreadsheet letters (the override of last resort, §3.2 — a column
 * whose header text cannot be named exactly, like WSI's long
 * "Config Name / Please click…" header). A letter pin is positional
 * to the first header band's layout; later bands re-resolve by
 * header text and aliases only. */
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
  /** The row's product model, as its own captured field (§3.1):
   * a MODEL column's value, the profile's sheet-title model
   * (configurator sheets), or the description's embedded first
   * line (Dell server sheets) — never baked into the name. */
  model: string | null;
  /** The configuration text that discriminates variants of one
   * model/code (§3.1): a Configuration column, WSI's Config Name,
   * WAP's "For Item Model". */
  configuration: string | null;
  distributorPartCode: string | null;
  dp: Prisma.Decimal | null;
  dpRaw: string | null;
  /** The sheet's SRP for the row, where it carries one (§3.1).
   * Evidence for Step B and conflict checks — never a price the
   * ERP sells at. A non-numeric SRP cell reads as null and is
   * flagged, never a rejection: SRP is not a selling price. */
  srp: Prisma.Decimal | null;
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
  /** A row class derived earlier and carried through (the lineage
   * re-classification rebuilds ParsedRows from STORED rows, whose
   * class was derived and stored by their own staging — identity.ts
   * prefers it over a fresh profile derivation). The parser itself
   * never sets this. */
  rowClass?: RowClass | null;
  /** A configuration key derived earlier and carried through, with
   * the row class (identity.ts prefers it over a fresh derivation —
   * a configurator row's configuration lives in its section label,
   * which the re-classification cannot re-derive without the
   * sheet's profile). The parser itself never sets this. */
  configKey?: string | null;
  /** The option-row fact derived earlier and carried through, with
   * the row class (slice P2-O): the lineage re-classification
   * rebuilds ParsedRows from STORED rows, whose option fact was
   * derived and stored by their own staging (classifyRows prefers
   * it over a fresh profile derivation, which the re-classification
   * cannot make — it runs without the sheet's profile). The parser
   * itself never sets this. */
  optionAttach?: boolean | null;
  /** §5.1 rule 1: rejected, check_price, VAT-unsure, or missing a date. */
  unpriced: boolean;
  /** The source row was hidden in the sheet (§3.5). Hidden rows
   * are staged — but flagged, never silently. */
  hiddenRow: boolean;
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
  /** Repeated header bands met mid-sheet (§3.3): counted and
   * surfaced in the report, never staged as rows. */
  headerBandRows: number[];
  /** Total / subtotal footer rows (§3.4): counted, never staged. */
  totalRows: number[];
  /** How many staged rows came from rows hidden in the sheet (§3.5). */
  hiddenRowCount: number;
  /** XLSX: the name of the sheet that was read. CSV: null. */
  sheetName: string | null;
  /** XLSX: the sheet's declared visibility. CSV: null. */
  sheetState: string | null;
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
    "mercurycode",
    "code",
    "sku",
    "part",
  ],
  // "itemname" outranks "description" (parser v2, census EX-2): on
  // the sheets that carry both (CS CONS, the configurator sheets)
  // Item Name is the product's name and Description is compatibility
  // or spec text — v1's order silently staged the compatibility
  // text as the product name. Sheets with only a Description column
  // are unaffected.
  name: ["itemname", "productname", "productdescription", "itemdescription", "name", "description", "product", "particulars"],
  model: ["model", "models", "modelno", "modelnumber", "modelname", "modelcode"],
  configuration: ["configuration", "configname", "config", "foritemmodel", "itemmodel"],
  dp: [
    "dp",
    "dealerprice",
    "dealerunitprice",
    "dealerpricevatinc",
    "suggesteddealerpricevatinc",
    "suggestedresellerpricevatinc",
    "resellerprice",
    "unitprice",
    "netprice",
    "price",
    "unitcost",
    "cost",
  ],
  srp: ["srp", "srpvatinc", "suggestedretailpricevatinc", "suggestedretailprice", "retailprice", "msrp"],
  quoteDate: ["quotedate", "listdate", "pricedate", "effectivedate", "date"],
  validUntil: ["validuntil", "validity", "expirydate", "expirationdate", "validto"],
  stockRemark: ["stock", "stockremark", "stockstatus", "availability", "remarks", "remark", "status"],
  vat: ["vat", "vatstatus", "vattreatment"],
  leadTime: ["leadtime", "lead", "deliveryleadtime"],
};

const REQUIRED_FIELDS: readonly PricelistField[] = ["partCode", "name", "dp"];
const PRICE_FIELDS: readonly PricelistField[] = ["dp", "srp"];

function normalizeHeader(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/** "col:D" → 3 (0-based). Null when the value is not a letter pin. */
function letterPinIndex(value: string): number | null {
  const m = /^col:([A-Za-z]{1,3})$/.exec(value.trim());
  if (!m) return null;
  let n = 0;
  for (const ch of m[1]!.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** A column whose header reads as a price column (used both for
 * tier picks and for recognising super-header rows). "Net" counts:
 * a dealer column headed bare "Net" is a price column. */
function isPriceLikeHeader(normalizedHeader: string): boolean {
  return /(price|cost|vatinc|amount)/.test(normalizedHeader) || /^(dp|srp|net|netprice)$/.test(normalizedHeader);
}

/** Super-header text that is a header continuation, not a tier
 * label: a merged two-row header's top half repeats price words
 * ("DP", "Price (VAT-Inc)") over its own columns. Anything else
 * written over a price column is a tier label of some kind. */
function isGenericPriceText(normalizedSuper: string): boolean {
  return /^(dp|srp|price|unitprice|cost|net|netprice|amount|vatinc|pricevatinc|srpvatinc|dpvatinc|prices)$/.test(normalizedSuper);
}

/** LABEL FORM for a super-header cell: every alphabetic token is
 * label vocabulary (tier names, price words, label adjectives)
 * and the cell carries no digit at all. An effectivity note
 * always breaks label form — a function word, a month, a year —
 * whatever wording it uses, so it never names a tier. */
const LABEL_WORDS = new Set([
  "suggested", "dealer", "reseller", "distributor", "wholesale", "retail", "corporate", "trade",
  "partner", "channel", "special", "promo", "promotional", "standard", "regular", "list", "srp",
  "price", "prices", "vat", "inc", "vatinc", "inclusive", "unit", "net", "gross", "cost", "amount",
  "dealerprice", "retailprice",
]);
function isLabelFormText(rawText: string): boolean {
  if (/\d/.test(rawText)) return false;
  const tokens = rawText.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  return tokens.length > 0 && tokens.every((t) => LABEL_WORDS.has(t)) && normalizeHeader(rawText).length <= 48;
}

/**
 * Resolve one header band's columns (§3.2 + §3.3).
 *
 * Pins first (they are the operator's explicit word; two fields may
 * deliberately share one pinned column). Non-price fields then
 * resolve by alias, never onto a column an earlier alias resolution
 * claimed. Price fields resolve LAST and super-header-first: when
 * the band's super-header row names price tiers anywhere, a column
 * is a DP candidate only if its super-header names the dealer tier
 * and an SRP candidate only if it names SRP — so on the scanners
 * Current sheet the "Distributor Price" column can never be taken
 * as DP, and a "Price" column under an "SRP" super-header can never
 * be taken as DP either. Without super-header tiers, price fields
 * fall back to the alias lists, still never onto a column whose
 * super-header names the OTHER tier.
 *
 * Returns `{ columns: null, missing }` (instead of throwing) when
 * `soft` is set and a required field cannot resolve — the per-band
 * probe (§3.3) reads a null map as "not an adoptable band".
 */
function resolveBandColumns(
  headers: string[],
  superHeaders: string[] | null,
  mapping: ColumnMapping | undefined,
  opts: { soft: boolean; allowLetterPins: boolean },
): { columns: Map<PricelistField, number> | null; missing: PricelistField[]; unknownLabel: boolean } {
  const normalized = headers.map(normalizeHeader);
  const superNorm = (superHeaders ?? []).map(normalizeHeader);
  const out = new Map<PricelistField, number>();
  const aliasClaimed = new Set<number>();

  const fields = Object.keys(HEADER_ALIASES) as PricelistField[];
  // 1. Operator pins.
  for (const field of fields) {
    const wanted = mapping?.[field];
    if (!wanted) continue;
    const letterAt = letterPinIndex(wanted);
    if (letterAt !== null) {
      if (opts.allowLetterPins) {
        if (letterAt < headers.length) {
          out.set(field, letterAt);
        } else if (!opts.soft) {
          // A letter pin is the operator's explicit word — pointing
          // it past the sheet's last column is an operator error,
          // refused loudly, never silently dropped into a fallback
          // that maps the field somewhere else.
          throw new PricelistRuleError(
            `The column mapping pins ${field} to column ${wanted.slice(4).toUpperCase()}, but the sheet's header has only ${headers.length} columns. Fix the mapping.`,
          );
        }
      }
      continue;
    }
    const at = normalized.indexOf(normalizeHeader(wanted));
    if (at >= 0) out.set(field, at);
  }
  const aliasResolve = (field: PricelistField, banned?: (col: number) => boolean) => {
    if (out.has(field)) return;
    for (const alias of HEADER_ALIASES[field]) {
      const at = normalized.indexOf(alias);
      if (at >= 0 && !aliasClaimed.has(at) && !(banned && banned(at))) {
        out.set(field, at);
        aliasClaimed.add(at);
        return;
      }
    }
  };
  // 2. Non-price fields by alias.
  for (const field of fields) {
    if (!PRICE_FIELDS.includes(field)) aliasResolve(field);
  }
  // 3. Price fields: super-header tiers first (§3.2).
  const superAt = (i: number): string => superNorm[i] ?? "";
  // A super cell names a tier only when it is in LABEL FORM
  // (see isLabelFormText): an effectivity note parked over a
  // price column ("Dealer prices as of Dec 2026", "Dealer Price
  // 2026") never is, whatever wording it uses; it is an unknown
  // label, and step 4 treats it as one.
  const superRaw = superHeaders ?? [];
  const isLabelForm = (i: number): boolean => isLabelFormText(superRaw[i] ?? "");
  const namesDealer = (i: number): boolean => isLabelForm(i) && superAt(i).includes("dealer");
  const namesSrp = (i: number): boolean => {
    const s = superAt(i);
    return s === "srp" || s === "srpvatinc" || (isLabelForm(i) && s.includes("retail"));
  };
  const anyTier = normalized.some((_, i) => namesDealer(i) || namesSrp(i));
  // A tier pick may only land on a PRICE column: a super-header
  // merged across a Yield + Price pair must not make the Yield
  // column the DP column.
  const isPriceColumn = (i: number): boolean => isPriceLikeHeader(normalized[i] ?? "");
  // A column whose own header names a price field outright
  // ("Dealer Price", "SRP") is self-declaring: its header is
  // stronger evidence than any super-header label, so a tier pick
  // for one field never takes the OTHER field's self-declaring
  // column (a crossed super-header — labels shifted one column by
  // a merge — must not swap DP and SRP against both headers), and
  // the step-4 bans never apply to a field's own column.
  const selfDeclaresDp = (i: number): boolean => (normalized[i] ?? "").includes("dealerprice");
  const selfDeclaresSrp = (i: number): boolean =>
    /^(srp|srpvatinc)$/.test(normalized[i] ?? "") || (normalized[i] ?? "").includes("retailprice");
  const claimed = (): Set<number> => new Set([...out.values(), ...aliasClaimed]);
  if (anyTier) {
    if (!out.has("dp")) {
      const taken = claimed();
      const at = normalized.findIndex((_, i) => namesDealer(i) && isPriceColumn(i) && !selfDeclaresSrp(i) && !taken.has(i));
      if (at >= 0) {
        out.set("dp", at);
        aliasClaimed.add(at);
      }
    }
    if (!out.has("srp")) {
      const taken = claimed();
      const at = normalized.findIndex((_, i) => namesSrp(i) && isPriceColumn(i) && !selfDeclaresDp(i) && !taken.has(i));
      if (at >= 0) {
        out.set("srp", at);
        aliasClaimed.add(at);
      }
    }
  }
  // 4. Price fields by alias — under tier discipline. A super cell
  // holding a LABEL (any non-generic text: a Distributor tier, a
  // Wholesale tier, any words this parser does not deal in) marks
  // its column as some tier's; a price field may fall back only
  // onto its OWN tier's column or a column with no label. And when
  // the dealer tier is named over any price column yet the tier
  // pick could not take it, DP does not fall back at all — the
  // sheet HAS a dealer price and guessing a different column for
  // it is the silent error §3.2 exists to prevent; the field stays
  // unresolved and the file refuses. (The rehearsal's original
  // scanners error is the same shape.)
  const isTierLabel = (i: number): boolean => superAt(i) !== "" && !isGenericPriceText(superAt(i));
  const dealerNamed = normalized.some((_, i) => namesDealer(i) && isPriceColumn(i));
  const srpNamed = normalized.some((_, i) => namesSrp(i) && isPriceColumn(i));
  // A label naming a tier this parser does not deal in (Wholesale,
  // Distributor, a promo note mistaken for a label) poisons the
  // fallback entirely: with an unknown tier in play, a price field
  // resolves ONLY by its own tier pick or an operator pin — never
  // by falling back to whichever price column happens to be
  // unlabelled, which is how a labelled note silently repriced a
  // sheet in panel round 3.
  const unknownLabel = normalized.some(
    (_, i) => isPriceColumn(i) && isTierLabel(i) && !namesDealer(i) && !namesSrp(i),
  );
  aliasResolve(
    "dp",
    (i) => !selfDeclaresDp(i) && (unknownLabel || (isTierLabel(i) && !namesDealer(i)) || (dealerNamed && !namesDealer(i))),
  );
  aliasResolve(
    "srp",
    (i) => !selfDeclaresSrp(i) && (unknownLabel || (isTierLabel(i) && !namesSrp(i)) || (srpNamed && !namesSrp(i))),
  );

  const missing = REQUIRED_FIELDS.filter((f) => !out.has(f));
  if (missing.length) {
    if (opts.soft) return { columns: null, missing, unknownLabel };
    throw new PricelistRuleError(
      `That file's columns cannot be read as a pricelist — no column found for: ${missing.join(", ")}. ` +
        `Name the columns for part number, description and DP (or pass a column mapping).`,
    );
  }
  return { columns: out, missing: [], unknownLabel };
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

const CHECK_PRICE = /^(check[\s_-]*price|tba|upon request|price on request|price upon request|por)$/i;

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
  // DECIMAL(15,2) overflow bound, checked AFTER rounding (a value a
  // hair under the bound can round up across it) — the same bound
  // parseSrp already applies; an oversized DP must read as a row
  // problem, never as a staging write that dies at the column.
  const rounded2 = value.toDecimalPlaces(2);
  if (rounded2.greaterThanOrEqualTo(1e13)) {
    return { dp: null, checkPrice: false, problem: "the DP is too large", rounded: false };
  }
  const rounded = value.decimalPlaces() > 2;
  return { dp: rounded2, checkPrice: false, problem: null, rounded };
}

/** SRP is evidence, not a price (§3.1): a blank or non-numeric cell
 * (Dell sheets park availability text — "no incoming" — in the SRP
 * column) reads as no SRP, flagged when text was present. A value
 * too large for the DECIMAL(15,2) column reads as unreadable too —
 * checked AFTER rounding (a value a hair under the bound can round
 * up across it) — an SRP cell must never be the reason a staging
 * write dies. */
function parseSrp(text: string | null): { srp: Prisma.Decimal | null; unreadable: boolean; rounded: boolean } {
  if (text === null || text.trim() === "") return { srp: null, unreadable: false, rounded: false };
  const cleaned = text.trim().replace(/^(php|₱)\s*/i, "").replace(/[₱,\s]/g, "");
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return { srp: null, unreadable: true, rounded: false };
  const value = new Prisma.Decimal(cleaned);
  const rounded2 = value.toDecimalPlaces(2);
  if (value.lessThanOrEqualTo(0) || rounded2.greaterThanOrEqualTo(1e13)) {
    return { srp: null, unreadable: true, rounded: false };
  }
  return { srp: rounded2, unreadable: false, rounded: value.decimalPlaces() > 2 };
}

/** §3.4's total-row label: a total word standing alone in the name
 * column, optionally followed by punctuation and/or amount text
 * ("Total", "Grand Total:", "Total Amount", "Total (VAT-Inc)") —
 * never the start of a longer product name ("Total Care Plan" is a
 * product, and stages). */
const TOTAL_LABEL =
  /^(grand\s+total|sub[\s-]?total|total|amount\s+due)(?:\s*(?:[:.\-–—]|amount|due|payable|invoice|net|sales|vat[-\s]?inc(?:\.|lusive)?|inclusive|\([^)]*\)|[\d,₱.]+))*\s*$/i;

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
  /** The sheet's layout profile (full-scope plan §3.8), where the
   * staging programme's manifest declares one. The profile supplies
   * the model source for sheets whose model is not a column
   * (configurator sheet titles, Dell's embedded first line). Without
   * a profile, model comes from a MODEL column only. */
  profile?: LayoutProfileId;
  /** §3.5: staging a HIDDEN sheet is an explicit, confirmed act.
   * Without this, a hidden sheet refuses. */
  includeHidden?: boolean;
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
  let sheetState: string | null = null;
  let rowHidden: boolean[] = [];
  let merges: { top: number; left: number; bottom: number; right: number }[] = [];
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
    sheetState = sheet.sheetState;
    rowHidden = sheet.rowHidden;
    merges = sheet.merges;
    // §3.5: a hidden sheet is never staged unknowingly — the
    // scanners accident (a hidden, expired sheet staged as the
    // current list) is the failure this rule exists to prevent.
    if (sheetState !== "visible" && input.includeHidden !== true) {
      throw new PricelistRuleError(
        `That sheet ("${sheetName}") is hidden in the workbook. Staging a hidden sheet needs the explicit ` +
          `confirmation (the --include-hidden flag) — a hidden sheet is never staged by default.`,
      );
    }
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
    .map((raw, w) => ({ raw, sheetRow: headerRow + 1 + w, gridIndex: headerRow + w }))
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

  // §3.6: merged cells propagate the anchor's value across the range
  // for the header band and super-header rows — the places where a
  // merge carries mapping meaning (WSI's two-row merged header, CS
  // CONS's merged super-header). Data rows keep anchor-only reads,
  // with the one continuation exception in the row loop below.
  const propagatedRow = (gridIndex: number, verticalOnly = false): string[] => {
    const source = grid[gridIndex];
    if (!source) return [];
    const out = [...source];
    for (const merge of merges) {
      if (verticalOnly && merge.left !== merge.right) continue;
      if (gridIndex < merge.top || gridIndex > merge.bottom) continue;
      const anchor = (grid[merge.top]?.[merge.left] ?? "").toString();
      for (let c = merge.left; c <= merge.right; c++) {
        if ((out[c] ?? "") === "") out[c] = anchor;
      }
    }
    return out;
  };

  // §3.2's super-header row: found by walking up from the header
  // band. Blank rows are skipped (WAP parks its tier labels three
  // rows above its header, over blanks), and so are note rows —
  // rows whose only content sits in a price column of the band
  // below (a "(all prices in PHP)" line over the price columns is
  // a note, not a boundary). A lone-cell row (a section label, a
  // title, a note in any column) is crossed, but the walk gives up
  // at the first multi-cell non-tier row beyond one: anything
  // higher belongs to another block. A multi-cell row that labels
  // the band's price columns is a super-header even when its tiers
  // are words this parser does not deal in.
  // The row is read with VERTICAL merges only: a banner title
  // merged across the whole width ("Suggested Dealer Price List —
  // December 2026") must not smear its text over every price
  // column and poison the tiers.
  const TIER_WORD = /(dealer|srp|retail|distributor)/;
  const superHeadersFor = (headerGridIndex: number, floorExclusive: number, bandHeaderCells: string[]): string[] | null => {
    const bandNorm = bandHeaderCells.map(normalizeHeader);
    // Positions of the band's identity columns (by alias). A
    // super-header labels PRICE columns and leaves the code and
    // name columns empty. It MAY carry text in the model /
    // configuration columns (a distributor printing the model
    // family in the super row) — that alone does not disqualify
    // it. What disqualifies a row is the letterhead signature:
    // model/configuration text AND nothing over the price columns
    // but a dated sentence (SS ACCESSORIES' effectivity row:
    // "ALL ORDER BASIS" in the MODEL column, the effectivity
    // sentence over the SRP column).
    const identityAt = (["partCode", "name"] as PricelistField[])
      .map((f) => HEADER_ALIASES[f].map((a) => bandNorm.indexOf(a)).find((i) => i >= 0))
      .filter((i): i is number => i !== undefined);
    const modelConfigAt = (["model", "configuration"] as PricelistField[])
      .map((f) => HEADER_ALIASES[f].map((a) => bandNorm.indexOf(a)).find((i) => i >= 0))
      .filter((i): i is number => i !== undefined);
    const codeAt = (["partCode"] as PricelistField[])
      .map((f) => HEADER_ALIASES[f].map((a) => bandNorm.indexOf(a)).find((i) => i >= 0))
      .filter((i): i is number => i !== undefined);
    let crossedSingle = false;
    for (let r = headerGridIndex - 1; r > floorExclusive; r--) {
      const row = propagatedRow(r, true);
      const filledAt = row.map((c, i) => (c.trim() === "" ? -1 : i)).filter((i) => i >= 0);
      if (!filledAt.length) continue;
      if (row.some((c) => TIER_WORD.test(normalizeHeader(c)))) return row;
      if (filledAt.length === 1) {
        // A lone cell in one of the band's price columns that is
        // itself in LABEL FORM ("Wholesale Price", "Promo Price"
        // printed over a single price column) is that column's
        // super label, not a note: the row is a super-header.
        // (A lone price-column cell in any other form — "(all
        // prices in PHP)" — stays a note and is crossed.)
        const at = filledAt[0]!;
        if (
          isPriceLikeHeader(bandNorm[at] ?? "") &&
          isLabelFormText(row[at] ?? "") &&
          !isGenericPriceText(normalizeHeader(row[at] ?? ""))
        ) {
          return row;
        }
      }
      if (filledAt.length === 1) {
        // A lone cell — a note in a price column, a section label,
        // a title — never stops the walk on its own: the tier row
        // may sit directly above it. It does mark a crossing: a
        // multi-cell non-tier row beyond it belongs to another
        // block, and the walk gives up there.
        crossedSingle = true;
        continue;
      }
      // A multi-cell row with no tier words can still BE the
      // super-header: one that names tiers this parser does not
      // deal in (Wholesale, List) labels price columns with
      // non-generic text and leaves the code/name columns empty —
      // unless the row carries the letterhead signature (model /
      // configuration text, and only a dated sentence over the
      // price columns).
      const priceLabelAt = filledAt.filter((i) => {
        const cell = normalizeHeader(row[i] ?? "");
        return isPriceLikeHeader(bandNorm[i] ?? "") && /[a-z]/.test(cell) && !isGenericPriceText(cell);
      });
      const sentenceLike = (text: string): boolean => normalizeHeader(text).length > 32 && /\d/.test(text);
      // A price label that NAMES a tier — in any vocabulary,
      // even inside a sentence ("Wholesale prices valid from 01
      // December 2026") — is a tier label, never letterhead text.
      const namesAnyTierWord = (text: string): boolean =>
        /(wholesale|dealer|retail|reseller|distributor|srp)/.test(normalizeHeader(text)) ||
        /(^|[^a-z])list([^a-z]|$)/.test(text.toLowerCase());
      const letterhead =
        modelConfigAt.some((i) => (row[i] ?? "").trim() !== "") &&
        priceLabelAt.length > 0 &&
        priceLabelAt.every((i) => sentenceLike(row[i] ?? "") && !namesAnyTierWord(row[i] ?? ""));
      const labelsPrice = identityAt.every((i) => (row[i] ?? "").trim() === "") && priceLabelAt.length > 0 && !letterhead;
      if (labelsPrice) return row;
      // A DATA row of another block stops the walk: it carries a
      // part code, or numbers in the price columns. A letterhead
      // row — text in the name position but no code and no price
      // numbers — is preamble, and the walk crosses it.
      const dataRowLike =
        codeAt.some((i) => (row[i] ?? "").trim() !== "") ||
        filledAt.some((i) => isPriceLikeHeader(bandNorm[i] ?? "") && /^\d[\d,]*(\.\d+)?$/.test((row[i] ?? "").trim()));
      if (dataRowLike) return null;
      if (crossedSingle) return null;
    }
    return null;
  };

  const profile = input.profile ? getLayoutProfile(input.profile) : null;
  const sheetTitleModel =
    profile?.modelSource === "sheetTitle" && sheetName ? modelFromSheetTitle(sheetName) || null : null;

  const firstBandSuper = superHeadersFor(headerRow - 1, -1, grid[headerRow - 1] ?? []);
  let columns = resolveBandColumns(propagatedRow(headerRow - 1), firstBandSuper, input.mapping, {
    soft: false,
    allowLetterPins: true,
  }).columns!;
  let bandWidth = headers.length;
  /** The first band's header shape (normalised raw cells, trailing
   * empties trimmed — the reader's rows end at the last present
   * cell, so a repeated band may carry one more trailing blank):
   * a later band with the IDENTICAL shape inherits the first
   * band's super-header when it has no local one (the corpus's
   * repeated bands are copies of the first); a band with a
   * DIFFERENT shape gets no inherited tiers — its tiers are
   * unknowable from the file, and unknowable is never guessed
   * (§3.2). */
  const bandKeyOf = (row: string[]): string => {
    const norm = row.map(normalizeHeader);
    while (norm.length && norm[norm.length - 1] === "") norm.pop();
    return JSON.stringify(norm);
  };
  const firstBandKey = bandKeyOf(grid[headerRow - 1] ?? []);
  let prevBandHeaderIndex = headerRow - 1;
  const cellWith = (cols: Map<PricelistField, number>, row: string[], field: PricelistField): string | null => {
    const at = cols.get(field);
    if (at === undefined) return null;
    const value = (row[at] ?? "").trim();
    return value === "" ? null : value;
  };
  const cell = (row: string[], field: PricelistField): string | null => cellWith(columns, row, field);

  const rows: ParsedRow[] = [];
  const noteRows: NoteRow[] = [];
  const headerBandRows: number[] = [];
  const totalRowNumbers: number[] = [];
  let hiddenRowCount = 0;
  let section: string | null = null;
  /** Whether a section row was seen after the last staged data
   * row — decides, on a band change, whether the current section
   * belongs to the new band's block (set in the gap just before
   * the band) or was the previous band's (does not carry over). */
  let sectionSetInGap = false;
  /** Slice P3-F (classification report divergence F1): the block
   * title a band's LOCAL super-header carries in its first cell,
   * where the profile declares that layout (profiles.ts —
   * superHeaderCarriesBlockTitle). On the Canon ACC sheets the
   * first block's title row doubles as the band's tier row
   * ("Hardware Accessories" beside the tier labels), so no
   * lone-cell section row ever opens that block; without this
   * capture the block's rows staged section-less and defaulted
   * to unit class. The title must be a title, not header
   * vocabulary: a cell that normalises to a field header (a
   * merged "Model" super-header cell), carries a tier word, is
   * price-label text, or is a bare number/date is not a block
   * title and captures nothing. */
  const superHeaderTitleOf = (superRow: string[] | null): string | null => {
    if (!profile?.superHeaderCarriesBlockTitle || !superRow) return null;
    const text = (superRow[0] ?? "").trim();
    if (text === "" || text.length > 191) return null;
    const norm = normalizeHeader(text);
    if (norm === "") return null;
    if (Object.values(HEADER_ALIASES).some((aliases) => aliases.includes(norm))) return null;
    if (TIER_WORD.test(norm)) return null;
    if (isPriceLikeHeader(norm) || isGenericPriceText(norm)) return null;
    if (/^[\d\s,./-]+$/.test(text)) return null;
    return text;
  };
  // The first band's own super-header title opens the first
  // block, exactly as a lone-cell title in the gap would.
  section = superHeaderTitleOf(firstBandSuper);
  /** Slice P3-F (classification report divergence F2): the
   * per-block model of a configurator unit block. On the
   * multi-model (SL) sheets one Mercury code covers several
   * speed models; the sheet separates the models by block, and
   * the block's speed-licence row names the block's model
   * ("imageFORCE C611 License/E AS") — text the parser did not
   * capture, so every block's unit row carried the shared
   * sheet-title model and the models composed as ONE identity
   * at several prices (§4.1.1: they compose apart on model +
   * configuration). The block state below tracks one unit block
   * (opened by a lone-cell row matching the profile's unit
   * section labels, closed by any other section row, a total
   * row, or a band adoption): the block's first data row is its
   * unit row (the Canon configurator block always opens with
   * the main unit), and when the block's speed-licence row is
   * read, its model is applied to that unit row. A block with
   * no speed-licence row declares no model — the unit row
   * keeps the sheet-title model, the verifiable fallback. */
  let blockOpen = false;
  let blockUnitRow: ParsedRow | null = null;
  let blockLicenceSeen = false;
  const closeBlock = () => {
    blockOpen = false;
    blockUnitRow = null;
    blockLicenceSeen = false;
  };
  /** The model a speed-licence row's name declares: the text
   * before the licence word, minus the leading brand token
   * ("imageFORCE 4025 LICENSE/E AS" → "4025"; "imageFORCE C611
   * License/E AS" → "C611"). A name whose pre-licence text is
   * the brand alone, or whose remainder carries no digit or is
   * over-long, declares nothing. */
  const licenceModelOf = (nameText: string | null): string | null => {
    if (nameText === null) return null;
    const match = /^(.*?)\b(?:license|licence)\b/i.exec(nameText);
    if (!match) return null;
    const tokens = match[1]!.trim().split(/\s+/).filter((t) => t !== "");
    if (tokens.length < 2) return null;
    const model = tokens.slice(1).join(" ");
    if (model.length > 30 || !/\d/.test(model)) return null;
    return model;
  };
  /** §3.3's adoption test for a candidate band. A band with the
   * SAME resolved mapping as the current one adopts on the first
   * following row that parses (name present — a §3.6 name-column
   * merge counts — and a DP that is a number or a check-price
   * token). A band with a DIFFERENT mapping must WIN the window:
   * over the next six data rows, its STRONG parses must outnumber
   * the current mapping's. A strong parse also needs both cells
   * in shape — a compact spaceless code and a name that reads
   * like a name — so a spec-block header followed by the original
   * table resuming parses weakly under the swapped mapping (its
   * "codes" are product names, its "names" are codes) but
   * strongly under the true one, and the false band never wins;
   * a genuine reordered band wins on the same shapes. The scan
   * runs past unpriced lead rows (§3.7's bundled pattern). */
  const nameOf = (map: Map<PricelistField, number>, entry: (typeof dataEntries)[number]): string | null => {
    let name = cellWith(map, entry.raw, "name");
    const nameCol = map.get("name");
    if (name === null && nameCol !== undefined) {
      const merge = merges.find(
        (m) => m.left === nameCol && m.right >= nameCol && m.top < entry.gridIndex && entry.gridIndex <= m.bottom,
      );
      if (merge) name = grid[merge.top]?.[nameCol]?.trim() ? grid[merge.top]![nameCol]! : null;
    }
    return name;
  };
  const parses = (map: Map<PricelistField, number>, entry: (typeof dataEntries)[number]): boolean => {
    if (nameOf(map, entry) === null) return false;
    const dp = parseDp(cellWith(map, entry.raw, "dp"));
    return dp.problem === null || dp.checkPrice;
  };
  const strongParses = (map: Map<PricelistField, number>, entry: (typeof dataEntries)[number]): boolean => {
    if (!parses(map, entry)) return false;
    // Shape test, both cells: the code cell must look like a
    // code (empty, or a compact spaceless token) and the name
    // cell must look like a name (carries a space, or is a word
    // of five-plus characters). Digits alone decided nothing —
    // digit-less codes (ABC) and digit-bearing names (Toner T13)
    // both exist, and round 3's digit-only test failed in both
    // directions. Under a swapped mapping at least one cell of
    // every resumed row fails its shape.
    const codeCol = map.get("partCode");
    const code = codeCol === undefined ? null : (entry.raw[codeCol]?.trim() ?? null);
    const codeLike = code === null || code === "" || (!/\s/.test(code) && code.length <= 20);
    const name = nameOf(map, entry)?.trim() ?? "";
    const nameLike = /\s/.test(name) || name.length >= 5;
    return codeLike && nameLike;
  };
  const bandParsesNextRow = (band: Map<PricelistField, number>, fromIndex: number, bandRowNumber: number): boolean => {
    const sameMapping =
      band.size === columns.size && [...band.entries()].every(([f, at]) => columns.get(f) === at);
    // A name cell that itself looks like a code (compact,
    // spaceless, digit-bearing or all-caps) is evidence AGAINST
    // the mapping that reads it as a name: under the true mapping
    // of a resumed table, the candidate's "names" are the real
    // part codes. Scores count parses whose name is not
    // code-shaped.
    const nameSuspicious = (map: Map<PricelistField, number>, entry: (typeof dataEntries)[number]): boolean => {
      const name = nameOf(map, entry)?.trim() ?? "";
      if (name === "" || /\s/.test(name)) return false;
      return /\d/.test(name) || name === name.toUpperCase();
    };
    let scanned = 0;
    let candidateStrong = 0;
    let currentStrong = 0;
    let candidateScore = 0;
    let currentScore = 0;
    let candidateWeak = 0;
    const candidateGridIndex = dataEntries[fromIndex]!.gridIndex;
    for (let j = fromIndex + 1; j < dataEntries.length && scanned < 6; j++) {
      const next = dataEntries[j]!;
      if (next.raw.filter((c) => c.trim() !== "").length < 2) continue;
      // The window ends at the next header band: a row that itself
      // resolves as a band opens a new block, and its rows are not
      // evidence about this candidate (a short genuine sub-band
      // must not be judged by the next table's rows).
      if (
        resolveBandColumns(next.raw, superHeadersFor(next.gridIndex, candidateGridIndex, next.raw), input.mapping, {
          soft: true,
          allowLetterPins: false,
        }).columns !== null
      ) {
        break;
      }
      scanned++;
      if (parses(band, next)) candidateWeak++;
      if (sameMapping) {
        if (parses(band, next)) return true;
        continue;
      }
      if (parses(band, next) && !nameSuspicious(band, next)) candidateScore++;
      if (parses(columns, next) && !nameSuspicious(columns, next)) currentScore++;
      if (strongParses(band, next)) candidateStrong++;
      if (strongParses(columns, next)) currentStrong++;
    }
    if (sameMapping) return false;
    // Both mappings convincingly read DIFFERENT rows in the
    // window: the stretch mixes two column orders with no header
    // repeat between them. Adopting either mapping misreads the
    // other block's rows silently — the sheet refuses.
    if (candidateStrong > 0 && currentStrong > 0) {
      throw new PricelistRuleError(
        `Row ${bandRowNumber} looks like a second header band, but the rows under it mix two column orders ` +
          `with no header of their own. Split the sub-tables with their own header rows, or stage them as ` +
          `separate sheets. Nothing was staged.`,
      );
    }
    if (candidateStrong > currentStrong && candidateStrong > 0) return true;
    // The candidate never wins the strong vote, yet the rows read
    // as products under it with names that do not look like codes
    // — at least as convincingly as under the current mapping:
    // the band is genuinely ambiguous (short product names, codes
    // with spaces, over-long codes — shapes the vote cannot
    // score). Staging them under either mapping would swap codes
    // and names silently, so the sheet refuses in plain words. A
    // candidate whose parses all carry code-shaped "names" (a
    // spec block, the original table resuming) scores zero and
    // simply falls through.
    if (candidateStrong === 0 && candidateScore > 0 && (candidateScore > currentScore || currentStrong === 0)) {
      throw new PricelistRuleError(
        `Row ${bandRowNumber} looks like a second header band, and the rows under it read as products, ` +
          `but the parser cannot tell which column order they use. Fix the sheet so the repeated header's ` +
          `products carry their part codes in the code column, or stage the sub-table as its own sheet. Nothing was staged.`,
      );
    }
    // The deeper ambiguity: the rows read as products under the
    // candidate, but EVERY name is code-shaped under BOTH readings
    // (short all-caps or digit-bearing product names — PEN, T13):
    // neither mapping scores anything, and staging under either
    // would be a coin flip. Refuse, as above. (When the current
    // mapping scores or strong-parses the rows, they are the
    // original table resuming and this does not fire.)
    if (candidateStrong === 0 && currentStrong === 0 && candidateScore === 0 && currentScore === 0 && candidateWeak > 0) {
      throw new PricelistRuleError(
        `Row ${bandRowNumber} looks like a second header band, and the rows under it read as products, ` +
          `but the parser cannot tell which column order they use. Fix the sheet so the repeated header's ` +
          `products carry their part codes in the code column, or stage the sub-table as its own sheet. Nothing was staged.`,
      );
    }
    return false;
  };
  /** Post-adoption guard: after a DIFFERENT-mapping band is
   * adopted, every later row is checked against the order it
   * replaced. A row that reads convincingly under the previous
   * order means the stretch mixed two column orders beyond the
   * adoption window (the resumed original table) — the sheet
   * refuses rather than stage that row swapped. */
  let orderGuard: { prev: Map<PricelistField, number>; bandRowNumber: number } | null = null;
  dataEntries.forEach(({ raw, sheetRow, gridIndex }, i) => {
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
      // A lone total label is a footer (§3.4), not a section: it
      // must be counted as a total row, and it must never become
      // the section every following row inherits.
      if (TOTAL_LABEL.test(text)) {
        totalRowNumbers.push(rowNumber);
        closeBlock();
        return;
      }
      // P3-F: a lone-cell row matching the profile's unit section
      // labels opens a unit block (the (SL) block-model capture);
      // any other lone-cell row closes the open block — its rows
      // are not the block's and must not take the block's model.
      if (profile !== null && sectionMatchesLabels(text, profile.unitSectionLabels)) {
        closeBlock();
        blockOpen = true;
      } else {
        closeBlock();
      }
      section = text;
      sectionSetInGap = true;
      return;
    }
    if (filled.length >= 2) {
      // §3.3: a repeated header band opens a new band — the mapping
      // re-resolves from THIS row, and the band row itself is
      // counted, never staged as a rejected row. The band's
      // super-header is its own nearest non-empty row above (never
      // reaching past the previous band's header); a band with no
      // local super-header inherits the first band's ONLY when its
      // header shape is identical to the first band's. And a band
      // is adopted only when the next data row actually parses
      // under it (a name and a readable DP) — a header-shaped row
      // that heads a non-pricelist table (a spec / box-contents
      // block) fails that test and falls through to the data path,
      // where it stages visibly instead of silently remapping
      // everything below it. A band whose mapping cannot resolve
      // the required fields is likewise not a band.
      const localSuper = superHeadersFor(gridIndex, prevBandHeaderIndex, raw);
      const bandSuper = localSuper ?? (bandKeyOf(raw) === firstBandKey ? firstBandSuper : null);
      const probe = resolveBandColumns(raw, bandSuper, input.mapping, {
        soft: true,
        allowLetterPins: false,
      });
      const band = probe.columns;
      // A band whose DP is blocked by an unknown tier label in
      // its own super-header is not "not a band": it is a band
      // this parser cannot price, and letting its rows fall
      // through to the PREVIOUS band's mapping would stage them
      // under the wrong column order (panel rounds 11–13). The
      // first band refuses on the same evidence; a later band
      // refuses too — whether the other missing field is the
      // name or the part code, because with an unknown tier in
      // play no price read under any mapping can be trusted.
      // At least one identity field must RESOLVE, though: that
      // is what makes the row a header at all — a row resolving
      // neither code nor name is a data row or a footer reaching
      // this probe, and it keeps the fall-through below. (A band
      // with no label evidence, or whose DP resolves, likewise
      // falls through.)
      if (
        band === null &&
        bandSuper !== null &&
        probe.unknownLabel &&
        probe.missing.includes("dp") &&
        !(probe.missing.includes("partCode") && probe.missing.includes("name"))
      ) {
        throw new PricelistRuleError(
          `Row ${rowNumber} looks like a repeated header, but its price columns are labelled with a price tier this parser does not deal in, so its DP cannot be read. ` +
            `Fix that label in the file (or pin the columns) — nothing was staged.`,
        );
      }
      // A row that resolves only SOME required fields is not
      // adopted as a band: it falls through to the data path and
      // stages VISIBLY (as a rejected row) under the current
      // mapping. §3.3's refusal sentence cannot be applied on
      // resolution count alone — the real configurator sheet
      // carries a non-band row that resolves two of three fields
      // (iF 1440 row 31), and refusing would break the sheet the
      // plan's own AT-P1 pins. Unresolvable header-shaped rows
      // stay loud in the staged output instead.
      if (band !== null && bandParsesNextRow(band, i, rowNumber)) {
        const mapsDiffer = band.size !== columns.size || [...band.entries()].some(([f, at]) => columns.get(f) !== at);
        if (mapsDiffer) orderGuard = { prev: columns, bandRowNumber: rowNumber };
        columns = band;
        bandWidth = Math.max(bandWidth, raw.length);
        prevBandHeaderIndex = gridIndex;
        headerBandRows.push(rowNumber);
        // A section set in the gap immediately before this band
        // belongs to the new band's block and carries over; an
        // older section was the previous band's and does not.
        if (!sectionSetInGap) {
          section = null;
          // P3-F: no section row opened this band's block, so a
          // block title in the band's LOCAL super-header does —
          // the ACC sheets' first block is exactly this shape
          // (its title row doubles as the band's tier row). A
          // band that inherits the first band's super-header
          // (localSuper null) never takes a title from it: that
          // title belongs to the first band's block, already
          // open or already closed above it.
          section = localSuper === null ? null : superHeaderTitleOf(localSuper);
        }
        sectionSetInGap = false;
        // A band adoption ends any open unit block: the block's
        // rows all sit above its band's adoption.
        closeBlock();
        return;
      }
      // §3.4: a total row — the total label alone in the name column
      // and no part code — is a footer, counted and never staged.
      // A CODED row with a total-like name is not caught (the code
      // wins) and stages as data for a person to see.
      const nameProbe = cell(raw, "name");
      if (nameProbe !== null && TOTAL_LABEL.test(nameProbe) && cell(raw, "partCode") === null) {
        totalRowNumbers.push(rowNumber);
        closeBlock();
        return;
      }
    }

    if (orderGuard !== null) {
      const entry = dataEntries[i]!;
      // Any convincing read under the PREVIOUS order — even one
      // that also reads under the adopted order — means the
      // stretch mixes orders (the adoption vote refuses the same
      // both-strong shape inside its window; the guard must not
      // accept it beyond the window).
      if (parses(orderGuard.prev, entry) && strongParses(orderGuard.prev, entry)) {
        throw new PricelistRuleError(
          `Row ${orderGuard.bandRowNumber} looks like a second header band, but the rows under it mix two column orders ` +
            `with no header of their own. Split the sub-tables with their own header rows, or stage them as ` +
            `separate sheets. Nothing was staged.`,
        );
      }
    }

    const flags: string[] = [];
    let rejected: string | null = null;

    let name = cell(raw, "name");
    // §3.6's named exception: a data row whose name cell is empty
    // BECAUSE a merge with an earlier row covers it continues that
    // row's name (the WAP continuation rows, whose warranty name
    // sits in the block's merged anchor cell). The continuation is
    // flagged on the row — loud in the staged data, never silent.
    if (name === null) {
      const nameCol = columns.get("name");
      if (nameCol !== undefined) {
        // Only the name column's OWN merge continues a name: a merge
        // anchored in a different column that merely covers the
        // name cell carries that other column's text, not a name.
        const merge = merges.find(
          (m) => gridIndex > m.top && gridIndex <= m.bottom && m.left === nameCol && nameCol <= m.right,
        );
        if (merge) {
          const anchorText = (grid[merge.top]?.[nameCol] ?? "").trim();
          if (anchorText !== "") {
            name = anchorText;
            flags.push("name-from-merge");
          }
        }
      }
    }
    let model = cell(raw, "model");
    if (model === null && profile?.modelSource === "sheetTitle") {
      model = sheetTitleModel;
    } else if (model === null && profile?.modelSource === "firstLineOfName" && name !== null) {
      const line = name
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find((s) => s !== "");
      if (line !== undefined && line.length <= 120) model = line;
    }
    let configuration = cell(raw, "configuration");
    let partCode = cell(raw, "partCode");
    const dpText = cell(raw, "dp");
    const srpOutcome = parseSrp(cell(raw, "srp"));
    if (srpOutcome.unreadable) flags.push("srp-unreadable");
    if (srpOutcome.rounded) flags.push("srp-rounded");

    // Storage caps, applied at parse time to EVERY row — staging
    // persists every parsed row verbatim, rejected rows included,
    // so a rejection would not keep an over-long value out of the
    // write; the createMany would still die on a raw database
    // error. Each cap slices to its column's width and flags the
    // cut, loud in the staged data, never silent. (The name cap is
    // the model-capture run's M1 treatment, carried into v2; the
    // part-code cap closes the same hole on the VarChar(120) code
    // column, which v1 guarded only on the non-rejected path.)
    if (name !== null && name.length > 2000) {
      name = name.slice(0, 2000);
      flags.push("name-truncated");
    }
    if (model !== null && model.length > 1000) {
      model = model.slice(0, 1000);
      flags.push("model-truncated");
    }
    if (configuration !== null && configuration.length > 1000) {
      configuration = configuration.slice(0, 1000);
      flags.push("configuration-truncated");
    }
    if (partCode !== null && partCode.length > 120) {
      partCode = partCode.slice(0, 120);
      flags.push("partcode-truncated");
    }

    const isHidden = rowHidden[gridIndex] === true;
    if (isHidden) flags.push("row-hidden");

    // A row with more values than the header (an unquoted comma inside
    // a value, classically a thousands-separated price) would shift
    // every later column — refuse the row loudly instead of misreading
    // it. Trailing empty cells from a trailing comma do not count.
    let effective = raw.length;
    while (effective > 0 && (raw[effective - 1] ?? "").trim() === "") effective -= 1;
    if (effective > bandWidth) {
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

    if (isHidden) hiddenRowCount += 1;
    sectionSetInGap = false;
    const stagedRow: ParsedRow = {
      rowNumber,
      section,
      name,
      model,
      configuration,
      distributorPartCode: partCode,
      dp: dpOutcome.checkPrice ? null : dpOutcome.dp,
      dpRaw: dpText !== null && dpText.length <= 100 ? dpText : null,
      srp: srpOutcome.srp,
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
      hiddenRow: isHidden,
    };
    rows.push(stagedRow);
    // P3-F block-model capture (divergence F2): inside an open
    // unit block, the first data row is the block's unit row;
    // the block's speed-licence row — the row after it, naming
    // the block's model — applies that model to the unit row.
    // Only the unit row takes the model: the block's remaining
    // rows (shared toners, options) keep the sheet-title model,
    // exactly as §4.1.1's capture is scoped. A licence-shaped
    // row outside a unit block, or a second one inside it,
    // changes nothing.
    if (profile?.id === "configurator" && blockOpen) {
      if (blockUnitRow === null) {
        blockUnitRow = stagedRow;
      } else if (!blockLicenceSeen) {
        const licenceModel = licenceModelOf(name);
        if (licenceModel !== null) {
          blockUnitRow.model = licenceModel;
          blockLicenceSeen = true;
        }
      }
    }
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
  return { rows, noteRows, headerBandRows, totalRows: totalRowNumbers, hiddenRowCount, sheetName, sheetState, headerRow };
}
