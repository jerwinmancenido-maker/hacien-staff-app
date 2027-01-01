// Tolerant money input helpers for Record Collection.
//
// The collection form keeps the raw text the user is typing and used to
// feed it straight into the strict money parser during render. Half-typed
// text like "90364." (or a pasted peso sign / comma decimal) threw
// `Not a decimal number: "90364."` and crashed the page. These helpers let
// the form stay tolerant while typing, show a clear inline message instead
// of crashing, and leave the strict 2-decimal rule to submit validation
// (collectionInputSchema's moneyStr).

/** Complete, submit-safe amount — the exact shape the server schema accepts. */
const COMPLETE_MONEY = /^\d{1,13}(\.\d{1,2})?$/;

/** Inline hint shown when the typed text can never be a valid 2dp amount. */
export const MONEY_INPUT_HINT = "Enter an amount with up to 2 decimals, like 90364.80 — no peso sign or commas.";

/** True when raw is a complete amount the strict parser accepts (1 or 2 decimals). */
export function isCompleteMoneyInput(raw: string): boolean {
  return COMPLETE_MONEY.test(raw.trim());
}

/**
 * Inline validation message for a money field, or null when acceptable.
 * Empty text is not flagged here (required checks handle it on submit).
 * A trailing dot, a peso sign, comma decimal, >2 decimals, letters or zero
 * get a clear inline message — never a thrown parser error.
 */
export function moneyInputError(raw: string, opts?: { allowZero?: boolean }): string | null {
  const t = raw.trim();
  if (t === "") return null;
  if (!COMPLETE_MONEY.test(t)) return MONEY_INPUT_HINT;
  if (!opts?.allowZero && /^0+(\.0+)?$/.test(t)) return "Enter an amount greater than 0.";
  return null;
}

/**
 * A strict-parser-safe rendering of whatever the user has typed so far:
 * complete text as-is, a trailing-dot prefix ("90364.") as "90364",
 * anything else as "0". Live previews and helper math call this so render
 * never throws; the raw text still travels in the form field and is
 * validated strictly on submit.
 */
export function safeMoneyInput(raw: string): string {
  const t = raw.trim();
  if (COMPLETE_MONEY.test(t)) return t;
  if (/^\d{1,13}\.$/.test(t)) return t.slice(0, -1);
  return "0";
}
