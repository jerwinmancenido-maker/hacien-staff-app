"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { SearchIcon } from "@/components/Icons";
import { ModalPortal } from "@/components/ModalPortal";
import { useFocusReturn } from "@/components/useFocusReturn";
import { FINDER_OPEN_EVENT, isModalDialogOpen } from "@/lib/keyboard";
import { createLatestSearch } from "@/lib/search/latest-search";
import { GLOBAL_SEARCH_PLACEHOLDER, normalizeTopSearchQuery, topSearchListHref } from "@/lib/search/top-search";

type PaletteHit = { id: string; href: string; line: string };
type PaletteGroup = {
  key: string;
  title: string;
  seeAllLabel: string;
  seeAllHref: string;
  hits: PaletteHit[];
};
type PaletteResults = {
  groups: PaletteGroup[];
  customerSuggestions: { id: string; name: string }[];
  supplierSuggestions: { id: string; name: string }[];
};

const EMPTY_RESULTS: PaletteResults = { groups: [], customerSuggestions: [], supplierSuggestions: [] };

type SearchApiPayload = {
  ok?: unknown;
  groups?: PaletteGroup[];
  customerSuggestions?: { id: string; name: string }[];
  supplierSuggestions?: { id: string; name: string }[];
};

/** One palette fetch against /api/search; null when the route does not answer ok. */
async function fetchPaletteResults(q: string, signal: AbortSignal): Promise<SearchApiPayload | null> {
  const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`, { signal });
  if (!res.ok) return null;
  return (await res.json()) as SearchApiPayload;
}

/**
 * Phase 3 P3-F (#61): the Finder palette. Ctrl/Cmd+K (or clicking the
 * top-bar search box) opens it from anywhere in the app; typing filters
 * through /api/search, which runs the SAME getTopSearchResults core the
 * /search page renders from — same groups, same one-line hits, same PO
 * cost fence. Picking a hit opens the record (on the phone the P3-C
 * record slide-in applies, as it does for /search arrivals).
 *
 * Keyboard scope is the settled safe set: type to filter, Tab through
 * the real links, Enter in the box goes to the full /search page, Esc
 * closes. There is deliberately NO arrow-key row navigation and no
 * Enter-opens-selection model — row navigation is held out by the
 * plan's Final decision, not silently added here.
 */
export function FinderPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PaletteResults>(EMPTY_RESULTS);
  const [loading, setLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // Fix round (F1): fetches run through the latest-search runner — a
  // newer search aborts the previous one at once and a superseded
  // response can never set state.
  const [search] = useState(() => createLatestSearch(fetchPaletteResults));
  const router = useRouter();

  const close = useCallback(() => setOpen(false), []);

  // Every open starts from a fresh box; the reset happens here in the
  // trigger, not in an effect. The opener stays quiet while a modal
  // dialog is open (fix round F5): opening the palette under a dialog
  // would bury it — and its Esc handling — beneath the visible layer.
  const openPalette = useCallback(() => {
    if (isModalDialogOpen(document)) return;
    setQuery("");
    setResults(EMPTY_RESULTS);
    setLoading(false);
    setOpen(true);
  }, []);

  // Open triggers: the ⌘K / Ctrl+K hotkey (moved here from TopbarSearch,
  // which owned it when it only focused the box) and the open event the
  // top-bar search box dispatches on click.
  useEffect(() => {
    const onHotkey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "k") return;
      e.preventDefault();
      openPalette();
    };
    const onOpenEvent = () => openPalette();
    window.addEventListener("keydown", onHotkey);
    window.addEventListener(FINDER_OPEN_EVENT, onOpenEvent);
    return () => {
      window.removeEventListener("keydown", onHotkey);
      window.removeEventListener(FINDER_OPEN_EVENT, onOpenEvent);
    };
  }, [openPalette]);

  // Finding 1648: return focus to the trigger on close (any path). The
  // hook is declared before the focus-the-input effect below on purpose:
  // its layout-effect capture runs before that passive focus effect.
  useFocusReturn(open);

  // Focus lands in the input when the palette opens.
  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open ]);

  // Esc closes — the palette's own overlay handler, the same pattern the
  // Modal and the bell use (each overlay closes itself).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open ]);

  // Debounced fetch through the shared search core. Below the 2-char
  // minimum (the same TOP_SEARCH rule the page uses) nothing is fetched
  // and the render shows the hint instead of any stale results. The
  // effect cleanup cancels the runner on EVERY keystroke, so an
  // in-flight fetch dies at the keystroke — not at the next timer —
  // and the runner's currency guard drops any response that still
  // lands late (fix round F1).
  useEffect(() => {
    if (!open) return;
    const q = normalizeTopSearchQuery(query);
    if (!q) {
      search.cancel();
      return;
    }
    const timer = setTimeout(() => {
      setLoading(true);
      void search.search(q).then((result) => {
        if (result.status === "stale") return;
        if (result.status === "error") {
          // A failed fetch keeps the results already on screen; only
          // the spinner stops (the pre-fix behaviour).
          setLoading(false);
          return;
        }
        const data = result.value;
        if (data?.ok) {
          setResults({
            groups: data.groups ?? [],
            customerSuggestions: data.customerSuggestions ?? [],
            supplierSuggestions: data.supplierSuggestions ?? [],
          });
        } else {
          setResults(EMPTY_RESULTS);
        }
        setLoading(false);
      });
    }, 200);
    return () => {
      clearTimeout(timer);
      search.cancel();
    };
  }, [open, query, search]);

  if (!open) return null;

  const q = normalizeTopSearchQuery(query);
  const hasSuggestions = results.customerSuggestions.length > 0 || results.supplierSuggestions.length > 0;

  return (
    <ModalPortal>
      <div className="modal-backdrop finder" onClick={close}>
        <div
          className="modal finder-palette"
          role="dialog"
          aria-modal="true"
          aria-label="Finder"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="finder-input-row">
            <SearchIcon size={16} />
            <input
              ref={inputRef}
              className="finder-input"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && q) {
                  e.preventDefault();
                  setOpen(false);
                  router.push(topSearchListHref("/search", q));
                }
              }}
              placeholder={GLOBAL_SEARCH_PLACEHOLDER}
              aria-label="Finder search"
              autoComplete="off"
              enterKeyHint="search"
            />
          </div>

          <div className="finder-results">
            {!q ? (
              <p className="finder-note">Type at least 2 characters — a number, a name, or a serial.</p>
            ) : loading && results.groups.length === 0 ? (
              <p className="finder-note">Searching…</p>
            ) : results.groups.length === 0 ? (
              <>
                <p className="finder-note">No matches. Try a number, a name, or a serial.</p>
                {hasSuggestions ? (
                  <p className="finder-note">
                    {results.customerSuggestions.length > 0 ? (
                      <span>
                        Did you mean:{" "}
                        {results.customerSuggestions.map((s, i) => (
                          <span key={s.id}>
                            {i > 0 ? ", " : ""}
                            <Link href={`/customers/${s.id}`} className="link" onClick={close}>
                              {s.name}
                            </Link>
                          </span>
                        ))}
                        ?
                      </span>
                    ) : null}
                    {results.supplierSuggestions.length > 0 ? (
                      <span>
                        {results.customerSuggestions.length > 0 ? " " : null}
                        Supplier — did you mean:{" "}
                        {results.supplierSuggestions.map((s, i) => (
                          <span key={s.id}>
                            {i > 0 ? ", " : ""}
                            <Link href={`/suppliers/${s.id}`} className="link" onClick={close}>
                              {s.name}
                            </Link>
                          </span>
                        ))}
                        ?
                      </span>
                    ) : null}
                  </p>
                ) : null}
              </>
            ) : (
              results.groups.map((group) => (
                <section key={group.key} className="finder-group">
                  <h3 className="top-search-group-title">{group.title}</h3>
                  <ul className="plain-list top-search-hits">
                    {group.hits.map((hit) => (
                      <li key={hit.id}>
                        <Link href={hit.href} className="top-search-hit" onClick={close}>
                          {hit.line}
                        </Link>
                      </li>
                    ))}
                  </ul>
                  <Link href={group.seeAllHref} className="top-search-see-all" onClick={close}>
                    {group.seeAllLabel}
                  </Link>
                </section>
              ))
            )}
          </div>

          <p className="finder-footer">Enter — see all results on the Search page · Esc — close</p>
        </div>
      </div>
    </ModalPortal>
  );
}
