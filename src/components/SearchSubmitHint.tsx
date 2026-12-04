/**
 * The "press Enter" hint for list searches that run on the server and only
 * apply when the form is submitted (Step 5 task 6.2, finding 204). Lists
 * that filter as you type (Billings / Collections, via BillingListFilters)
 * do NOT carry this hint — the hint is the visible difference between the
 * two behaviours, so it must never appear on a live-filter list.
 */
export const SEARCH_SUBMIT_HINT_TEXT = "Press Enter to search";

export function SearchSubmitHint() {
  return <span className="search-submit-hint">{SEARCH_SUBMIT_HINT_TEXT}</span>;
}
