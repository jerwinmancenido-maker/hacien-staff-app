/**
 * Phase 3 #55 (P3-C): the record-route set for the phone slide-in.
 *
 * A "record route" is the page that shows ONE record — the page a list
 * row opens. AppFrame marks <main> with .record-enter while one of
 * these routes is shown, and globals.css turns that into a slide-in
 * from the right at phone width only.
 *
 * The set is explicit on purpose: the last segment is an id for every
 * pattern below, but several sections also keep static pages at the
 * same depth (/quotes/new, /items/compare, /sales-orders/aging …), so
 * the matcher rejects the reserved words instead of guessing from the
 * id's shape. tests/record-slide-in.test.ts walks the app router and
 * fails if a future [id] page is not covered here.
 */
const RECORD_ROUTE_PATTERNS: readonly RegExp[] = [
  /^\/quotes\/[^/]+$/,
  /^\/sales-orders\/[^/]+$/,
  /^\/purchase-orders\/[^/]+$/,
  /^\/receiving\/[^/]+$/,
  /^\/contacts\/[^/]+$/,
  /^\/customers\/[^/]+$/,
  /^\/suppliers\/[^/]+$/,
  /^\/items\/[^/]+$/,
  /^\/store-orders\/[^/]+$/,
  /^\/store-catalogue\/[^/]+$/,
  /^\/leads\/[^/]+$/,
  /^\/billing\/billings\/[^/]+$/,
  /^\/billing\/collections\/[^/]+$/,
  /^\/cash\/accounts\/[^/]+$/,
  /^\/cash\/expenses\/[^/]+$/,
  /^\/cash\/transfers\/[^/]+$/,
  /^\/payables\/payments\/[^/]+$/,
  /^\/settings\/users\/[^/]+$/,
];

/** Static pages that live at record depth in one of the sections above. */
const RESERVED_LAST_SEGMENTS: ReadonlySet<string> = new Set([
  "new",
  "compare",
  "history",
  "import",
  "aging",
  "dispatch",
  "settings",
  // The possible-duplicates review list (auto-Item plan §2) is a static
  // page at record depth under Items, not a record page.
  "duplicates",
]);

export function isRecordRoute(pathname: string): boolean {
  const last = pathname.split("/").pop() ?? "";
  if (RESERVED_LAST_SEGMENTS.has(last)) return false;
  return RECORD_ROUTE_PATTERNS.some((pattern) => pattern.test(pathname));
}
