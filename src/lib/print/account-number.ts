// How receiving account numbers appear on quotes, SOs and billings.
// Default: last 4 only. Full number only when the per-account toggle is ON
// and staff entered a full number. Never log the full value.

export type PaymentAccountForPrint = {
  accountLast4: string;
  printFullAccountNumber?: boolean;
  accountNumberFull?: string | null;
};

/** Masked last-4 form used when the full-number toggle is OFF (or no full number). */
export function maskAccountLast4(last4: string): string {
  return `****${last4}`;
}

/**
 * Value printed on customer-facing payment instructions.
 * Full number is returned only when both the toggle is on and a non-empty full number exists.
 */
export function accountNumberForPrint(account: PaymentAccountForPrint): string {
  const last4 = (account.accountLast4 ?? "").trim();
  const full = (account.accountNumberFull ?? "").trim();
  if (account.printFullAccountNumber && full) return full;
  return maskAccountLast4(last4);
}

/**
 * One receiving account's client-bound mask state (Settings PR 7):
 * what the settings page may show for the full number — the masked
 * last-4 form and whether a stored number exists to reveal. The full
 * number itself is never part of this shape.
 */
export type AccountMask = { maskedValue: string; revealable: true };

type AccountRowForForm = { accountLast4: string; accountNumberFull?: string | null };

function maskForRow(row: AccountRowForForm): AccountMask | null {
  if (!(row.accountNumberFull ?? "").trim()) return null;
  return { maskedValue: maskAccountLast4((row.accountLast4 ?? "").trim()), revealable: true };
}

/**
 * The Print & company form's client-bound view of the print section
 * (PR 7, plan §4): every row's full account number is blanked, and in
 * its place the form receives the row's mask (null when no number is
 * stored). The page payload therefore never carries a full number;
 * Reveal fetches it through the audited reveal action at click time,
 * and a save that posts nothing for a number preserves the stored one
 * (see printSectionValueFromForm).
 */
export function redactPrintForForm<P extends { banks: AccountRowForForm[]; eWallets: AccountRowForForm[] }>(
  print: P,
): { print: P; masks: { banks: (AccountMask | null)[]; eWallets: (AccountMask | null)[] } } {
  const blank = <R extends AccountRowForForm>(row: R): R => ({ ...row, accountNumberFull: "" });
  return {
    print: { ...print, banks: print.banks.map(blank), eWallets: print.eWallets.map(blank) },
    masks: { banks: print.banks.map(maskForRow), eWallets: print.eWallets.map(maskForRow) },
  };
}

/** Redact full account numbers from a print-settings value before logging / changelog. */
export function redactPrintAccountNumbers<T>(value: T): T {
  if (!value || typeof value !== "object") return value;
  const v = value as { banks?: unknown; eWallets?: unknown };
  if (!Array.isArray(v.banks) && !Array.isArray(v.eWallets)) return value;
  const redactRow = (row: unknown) => {
    if (!row || typeof row !== "object") return row;
    const r = row as Record<string, unknown>;
    if (!r.accountNumberFull) return row;
    return { ...r, accountNumberFull: "[redacted]" };
  };
  return {
    ...(value as object),
    banks: Array.isArray(v.banks) ? v.banks.map(redactRow) : v.banks,
    eWallets: Array.isArray(v.eWallets) ? v.eWallets.map(redactRow) : v.eWallets,
  } as T;
}
