// Catalogue rows carry a BigInt syncSeq and Decimal prices, which the audit
// diff cannot JSON-compare directly. Every audit write for a catalogue
// record goes through this conversion: BigInt and Decimal become strings
// (prices are stored in audit rows as decimal strings, never floats —
// catalogue plan §3.7), Dates become ISO strings.

import { Prisma } from "@prisma/client";

const RELATION_KEYS = new Set(["item", "specs", "photos", "faqs", "slugHistory", "changeLogs"]);

export function toAuditPlain(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (RELATION_KEYS.has(key)) continue;
    if (typeof value === "bigint") out[key] = value.toString();
    else if (value instanceof Date) out[key] = value.toISOString();
    else if (Prisma.Decimal.isDecimal(value)) out[key] = value.toFixed(2);
    else out[key] = value;
  }
  return out;
}
