/**
 * Phase 3 fix round (F1): the Finder palette's fetch discipline.
 *
 * The palette refetches as the user types (debounced). A slower
 * earlier response must never paint over a newer query's results, so
 * this runner owns the two rules that prevent it:
 * - starting a new search aborts the previous in-flight fetch at
 *   once — at the keystroke, not whenever the next debounce timer
 *   happens to fire;
 * - a response is delivered only while its search is still the
 *   latest one issued; a superseded search resolves as "stale" and
 *   its caller drops it without touching state.
 * cancel() is the same drop for "no search should be in flight at
 * all" (query cleared, palette closed, component gone). A failure
 * that arrives while its search is still the latest is an "error",
 * so the caller can stop its spinner without clearing good results.
 */
export type LatestSearchResult<T> =
  | { status: "ok"; value: T }
  | { status: "stale" }
  | { status: "error"; error: unknown };

export interface LatestSearch<T> {
  search: (query: string) => Promise<LatestSearchResult<T>>;
  cancel: () => void;
}

export function createLatestSearch<T>(
  fetcher: (query: string, signal: AbortSignal) => Promise<T>,
): LatestSearch<T> {
  let latest = 0;
  let inFlight: AbortController | null = null;
  return {
    async search(query: string): Promise<LatestSearchResult<T>> {
      const mine = ++latest;
      inFlight?.abort();
      const controller = new AbortController();
      inFlight = controller;
      try {
        const value = await fetcher(query, controller.signal);
        return mine === latest ? { status: "ok", value } : { status: "stale" };
      } catch (error) {
        return mine === latest ? { status: "error", error } : { status: "stale" };
      }
    },
    cancel(): void {
      latest += 1;
      inFlight?.abort();
      inFlight = null;
    },
  };
}
