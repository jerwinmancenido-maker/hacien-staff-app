# P2-G census — list & search consistency (Phase 2, slice 7)

Taken at branch `look-feel-2` head 4727340, before any P2-G change.
Class-first: every item enumerates its surfaces first; the build then
converges only what the census marks as an outlier.

## #42 — filter bars

The shared pattern (majority + MASTER v1.5 shape): a `.toolbar` row whose
first control is a `form.search-pill` (SearchIcon + sr-only label + input,
active filters threaded as hidden inputs, Enter submits — no Search
button), followed by `filter-chip` links or a `PillTabs` filter, with
toggle chips grouped in `.toolbar .right` and the primary action in the
PageHeader. A second established family exists for transaction lists:
`.toolbar.txn-filters` with the shared `BillingListFilters` component
(search + date range, instant navigation, no Filter button) or a GET form
of `.input` controls + explicit submit, for date/select filters a pill
cannot express.

| List | Bar today | Verdict |
| --- | --- | --- |
| Customers | search-pill + PillTabs + `.right` chips | already conforming |
| Suppliers | search-pill + PillTabs + `.right` chips | already conforming |
| Quotes | search-pill + filter-chips (+ business row) | already conforming |
| Sales orders | search-pill + filter-chips (+ business row) | already conforming |
| Purchase orders | search-pill + filter-chips (+ business row) | already conforming |
| Receiving | search-pill + filter-chips (3 variants) | already conforming |
| SO aging / dispatch | back-link + search-pill | already conforming |
| Store orders | filter-chips only (no search field exists) | already conforming |
| Billings | txn-filters + BillingListFilters + chips | conforming — txn family |
| Collections | txn-filters + BillingListFilters + chips | conforming — txn family |
| Billing 2307 / Payables 2307 | txn-filters GET form (period + selects) | deliberately different — date/select filters need explicit submit |
| Payables payments | txn-filters GET form (search + status select) | deliberately different — same txn family |
| Books operations / profit | toolbar GET form (month picker + Export) | deliberately different — month picker, not a list search |
| Books reconciliation | toolbar GET form (business select) | deliberately different — single select filter |
| Contacts | `form.toolbar` + `search-box` + Search button + checkbox | **OUTLIER → converge to search-pill + chip toggle** |
| Items (catalog + history tabs) | `form.toolbar` + `search-box` + Search button + checkbox | **OUTLIER → converge to search-pill + chip toggle** |
| Items history (standalone) / compare | `search-box` + labelled submit ("Show history" / "Compare") | deliberately different — exact-description lookup forms, not list filters; the button is the action |
| Audit log tab | own tab filter inside Settings | deliberately different — settings tab, not a list page |

## #40 — global search rows (/search)

Rows today render `primary · secondary · status` only. `.top-search-hit`
is `display:block` with no truncation/ellipsis — long names already wrap.

| Group | Amount available | Date available | Build |
| --- | --- | --- | --- |
| Quotes | `contractPrice` | `date` | add both |
| Sales orders | `contractPrice` | `date` | add both |
| Purchase orders | `subtotal` — **cost-gated: null for non-cost users** | `date` | add date; amount only when subtotal present |
| Receiving | none — receiving rows carry NO prices by design ("no prices — for staff and viewers too", stripCosts) | `date` | date only |
| Billings | `amount` | `invoiceDate` | add both |
| Customers / Suppliers / Items | none on the record | none | neither (no placeholders) |
| Collections | — | — | **no group exists; adding one would change which records match — fenced out** |

## #41 — contacts

- Phone: there is NO display formatter anywhere — contact phones render
  raw on the contacts list and on ContactCards. The app's one canonical
  phone form is `normalizePhMobile` (+639xxxxxxxxx, src/lib/messaging/phone.ts).
  Build: a display formatter beside it, grouping the national number
  (+63 917 123 4567); non-mobile values pass through unchanged. Stored
  values untouched.
- Status column mixes TWO meanings: `isMain` ("Main" chip) vs
  active/inactive. Build: Status shows active/inactive only; the Main
  chip moves to the Name cell.

## #45 — instant second visit

Evidence: `src/app/(app)/layout.tsx` sets `dynamic = "force-dynamic"`;
next.config.ts sets no `experimental.staleTimes`, so the Next router
cache does not reuse dynamic page payloads; the app has no client-side
list cache anywhere (mutations call `router.refresh()` — the standing
pattern is deliberate re-fetch). Master lists are server-rendered per
request, so a repeat visit is a fresh server render. Making them instant
would require caching list/RSC data client-side — new machinery the
brief forbids improvising. **Named exception: not built** (see the
handover). Money lists were never in scope.

## #46 — filters / scroll / tabs remembered

- Filters: ALREADY remembered. `ListQueryRecorder` (mounted in the app
  layout) records each list path's full query string in sessionStorage;
  sidebar items, breadcrumbs and `ListQueryLink` re-attach it on return.
- Tabs: tabs are URL state (`?tab=`, PillTabs hrefs), so the same query
  memory restores the active tab on return. RecordList view mode also
  persists (localStorage).
- Scroll: NOT remembered anywhere — **build**: a small client component
  saving scroll position per exact path+query in guarded sessionStorage
  and restoring it once on mount, mounted on the main list pages
  (customers, suppliers, quotes, sales orders, purchase orders,
  receiving, items, contacts, billings, collections, store orders).
- Guarded storage: the Release-13 pattern is try/catch around storage
  (sound.ts readSoundEnabled/writeSoundEnabled). Sidebar.tsx and
  RecordList.tsx already wrap their touches in try/catch, but each
  hand-rolls it. Build: one shared `src/lib/guarded-storage.ts` helper;
  Sidebar + RecordList + the new scroll component all ride it.
