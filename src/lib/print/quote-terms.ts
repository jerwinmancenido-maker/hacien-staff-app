// The default quote terms & conditions text has ONE home: the Quote
// terms section's `quotes.quoteTerms` (Settings plan §6.4, O4 — the
// field relocated there from Print & company by PR 7).
//
// Snapshots saved before the move hold the text at the legacy
// `print.quoteTerms` leaf. Those snapshots are pinned to issued
// documents and are never rewritten, so the read falls back to the
// legacy leaf when the home is blank; the home wins whenever it holds
// text. Every reader of the default terms goes through here, so the
// fallback lives in exactly one place.

import type { Settings } from "@/lib/settings/schema";

/** The default quote terms & conditions text for a settings snapshot ("" when unset). */
export function defaultQuoteTermsText(settings: Pick<Settings, "quotes" | "print">): string {
  const home = settings.quotes.quoteTerms ?? "";
  return home !== "" ? home : (settings.print.quoteTerms ?? "");
}
