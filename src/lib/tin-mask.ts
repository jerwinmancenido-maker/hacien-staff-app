// Masking for customer TINs on list / index surfaces (finding 162, task 7.16).
//
// A TIN is a sensitive tax identifier. Detail, edit and legally-carrying
// print surfaces keep the full value (they are gated by canSeeTin and staff
// work the single record there), but a list that renders every customer's
// TIN in full exposes all of them at a glance — and, because RecordList is
// a client component, ships them in the page payload.
//
// The treatment is NOT a new style: it reuses the app's existing masking
// for sensitive numbers, maskBankAccountNumber in "@/lib/bank-mask"
// ("•••• 1234" — bullet prefix + last 4 only, "" for empty,
// already-masked values unchanged). maskTin is a named TIN entry point over
// that helper so list surfaces read clearly and the shape can never drift
// from the bank treatment.

import { maskBankAccountNumber } from "./bank-mask";

/**
 * Mask a customer TIN for a list/index surface, showing only the last 4
 * characters: "010-123-456-00001" -> "•••• 0001".
 * Null, undefined, or empty/whitespace returns "" (callers keep their
 * existing empty rendering, e.g. "—" or the address fallback).
 * Already-masked values are returned unchanged.
 */
export function maskTin(value?: string | null): string {
  return maskBankAccountNumber(value);
}
