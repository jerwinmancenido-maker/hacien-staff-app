// Audit display values — the pure half of the audit module.
//
// Moved out of src/lib/audit.ts (PR 1): audit.ts is server-only (it
// writes through Prisma), but this one display rule is needed by
// client-rendered surfaces too — DiffView and the settings catalog's
// DiffRow. audit.ts re-exports it, so existing imports are unchanged.

import { maskBankAccountNumber } from "./bank-mask";

/**
 * The display form of one audited value: a bank account number is
 * always masked (last 4 only); every other value displays as stored.
 */
export function auditDisplayValue(key: string, value: unknown): unknown {
  if (key === "bankAccountNumber" && typeof value === "string") return maskBankAccountNumber(value);
  return value;
}
