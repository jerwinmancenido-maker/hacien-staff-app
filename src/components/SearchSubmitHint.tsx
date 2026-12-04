/**
 * The "press Enter" hint for list searches that run on the server and only
 * apply when the form is submitted (Step 5 task 6.2, finding 204). It sits
 * in the toolbar BESIDE the search pill, never inside it: inside the pill
 * it steals input width and clips the placeholder mid-word (the D30
 * clipping family). Lists that filter as you type (Billings / Collections,
 * via BillingListFilters) do NOT carry this hint — the hint is the visible
 * difference between the two behaviours, so it must never appear on a
 * live-filter list.
 */
export const SEARCH_SUBMIT_HINT_TEXT = "Press Enter to search";

export function SearchSubmitHint() {
  return <span className="search-submit-hint">{SEARCH_SUBMIT_HINT_TEXT}</span>;
}
