import { getCurrentUser } from "@/lib/auth/current-user";
import { can } from "@/lib/permissions";
import { normalizeTopSearchQuery, topSearchHitLine } from "@/lib/search/top-search";
import { getTopSearchResults } from "@/app/(app)/search/groups";

export const dynamic = "force-dynamic";

/**
 * GET /api/search?q=… — the Finder palette's data route (Phase 3 P3-F #61).
 *
 * This is NOT a second search: it runs the same getTopSearchResults core
 * the /search page renders from, for the signed-in user, so the palette
 * inherits the page's permissions and its PO cost fence exactly (the PO
 * view nulls subtotals for non-cost viewers; a hit's line simply has no
 * amount then). Hits are flattened to the one-line form the /search page
 * prints (topSearchHitLine) — same words, smaller surface.
 */
export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ ok: false, message: "Sign in required." }, { status: 401 });
  if (!can(user, "view")) return Response.json({ ok: false, message: "No access." }, { status: 403 });

  const q = normalizeTopSearchQuery(new URL(request.url).searchParams.get("q"));
  if (!q) {
    return Response.json({ ok: true, q: null, groups: [], customerSuggestions: [], supplierSuggestions: [] });
  }

  const results = await getTopSearchResults(q, user);
  return Response.json({
    ok: true,
    q,
    groups: results.groups.map((g) => ({
      key: g.key,
      title: g.title,
      seeAllLabel: g.seeAllLabel,
      seeAllHref: g.seeAllHref,
      hits: g.hits.map((h) => ({ id: h.id, href: h.href, line: topSearchHitLine(h) })),
    })),
    customerSuggestions: results.customerSuggestions,
    supplierSuggestions: results.supplierSuggestions,
  });
}
