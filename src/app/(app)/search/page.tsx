import Link from "next/link";
import { requirePagePermission } from "@/lib/auth/current-user";
import { EmptyState, PageHeader } from "@/components/ui";
import { SearchIcon } from "@/components/Icons";
import { normalizeTopSearchQuery, topSearchHitLine, type TopSearchHit } from "@/lib/search/top-search";
import { getTopSearchResults } from "./groups";

function rowLine(hit: TopSearchHit) {
  return topSearchHitLine(hit);
}

type SearchParams = { q?: string | string[] };

export default async function TopSearchPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const user = await requirePagePermission("view");
  const sp = await searchParams;
  const q = normalizeTopSearchQuery(sp.q);

  if (!q) {
    return (
      <>
        <PageHeader title="Search" subtitle="Type at least 2 characters in the header search box." />
        <div className="card">
          <EmptyState icon={<SearchIcon size={20} />} title="Nothing to search" line="Try a number, a name, or a serial." />
        </div>
      </>
    );
  }

  // P3-F (#61): the group building lives in ./groups (getTopSearchResults),
  // shared verbatim with the Finder palette's /api/search route — one
  // search implementation, one cost fence, two surfaces.
  const { groups, customerSuggestions, supplierSuggestions } = await getTopSearchResults(q, user);

  return (
    <>
      <PageHeader title={`Results for “${q}”`} subtitle="Matches from lists you can already open." />
      {groups.length === 0 ? (
        <div className="card">
          <EmptyState icon={<SearchIcon size={20} />}
            title="No matches"
            line="Try a number, a name, or a serial."
            action={
              customerSuggestions.length > 0 || supplierSuggestions.length > 0 ? (
                <>
                  {customerSuggestions.length > 0 ? (
                    <span>
                      Did you mean:{" "}
                      {customerSuggestions.map((s, i) => (
                        <span key={s.id}>
                          {i > 0 ? ", " : ""}
                          <Link href={`/customers/${s.id}`} className="link">
                            {s.name}
                          </Link>
                        </span>
                      ))}
                      ?
                    </span>
                  ) : null}
                  {customerSuggestions.length > 0 && supplierSuggestions.length > 0 ? <br /> : null}
                  {supplierSuggestions.length > 0 ? (
                    <span>
                      Supplier — did you mean:{" "}
                      {supplierSuggestions.map((s, i) => (
                        <span key={s.id}>
                          {i > 0 ? ", " : ""}
                          <Link href={`/suppliers/${s.id}`} className="link">
                            {s.name}
                          </Link>
                        </span>
                      ))}
                      ?
                    </span>
                  ) : null}
                </>
              ) : undefined
            }
          />
        </div>
      ) : (
        <div className="top-search-results">
          {groups.map((group) => (
            <section key={group.key} className="top-search-group" aria-labelledby={`top-search-${group.key}`}>
              <h2 id={`top-search-${group.key}`} className="top-search-group-title">
                {group.title}
              </h2>
              <ul className="plain-list top-search-hits">
                {group.hits.map((hit) => (
                  <li key={hit.id}>
                    <Link href={hit.href} className="top-search-hit">
                      {rowLine(hit)}
                    </Link>
                  </li>
                ))}
              </ul>
              <Link href={group.seeAllHref} className="top-search-see-all">
                {group.seeAllLabel}
              </Link>
            </section>
          ))}
        </div>
      )}
    </>
  );
}
