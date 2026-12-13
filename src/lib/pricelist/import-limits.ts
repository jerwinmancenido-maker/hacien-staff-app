/**
 * Pricelist import limits — plan §3.1.1(d).
 *
 * The plan's parse limits are a Proposal whose numbers the ERP lane may
 * tune, with the discipline that "every limit is a setting". This module
 * is that setting's one home: the defaults below are §3.1.1(d)'s numbers
 * verbatim, and every consumer (parser, zip reader, staging service)
 * takes a resolved limits object — no limit is ever a literal buried in
 * parser code. Callers may override per import (tests do, to keep
 * fixtures tiny); wiring these into the versioned Settings screen is a
 * later admin-UI slice, not a change to where the numbers live.
 */
export interface PricelistImportLimits {
  /** Source file size ceiling (bytes). §3.1.1(d): 10 MB. */
  maxFileBytes: number;
  /** Total uncompressed XLSX payload ceiling (bytes). §3.1.1(d): 50 MB. */
  maxUncompressedBytes: number;
  /** Data rows per file. §3.1.1(d): 5,000. */
  maxRows: number;
  /** Columns per row. §3.1.1(d): 60. */
  maxColumns: number;
  /** Characters per cell. §3.1.1(d): 2,000. */
  maxCellChars: number;
  /** Zip entries per XLSX container (a real workbook has ~a dozen). */
  maxZipEntries: number;
  /** Uncompressed:compressed ratio above which a zip entry is a bomb shape. */
  maxCompressionRatio: number;
  /** valid_until further than this past quote_date is flagged for a human. §3.1.1(d): 180 days. */
  farFutureValidDays: number;
}

export const PRICELIST_IMPORT_LIMITS: PricelistImportLimits = {
  maxFileBytes: 10 * 1024 * 1024,
  maxUncompressedBytes: 50 * 1024 * 1024,
  maxRows: 5_000,
  maxColumns: 60,
  maxCellChars: 2_000,
  maxZipEntries: 256,
  maxCompressionRatio: 100,
  farFutureValidDays: 180,
};

export function resolveImportLimits(overrides?: Partial<PricelistImportLimits>): PricelistImportLimits {
  return { ...PRICELIST_IMPORT_LIMITS, ...(overrides ?? {}) };
}
