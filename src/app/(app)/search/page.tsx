import Link from "next/link";
import { formatBookletNumber } from "@/lib/billing/booklet";
import { requirePagePermission } from "@/lib/auth/current-user";
import { canSeeTin } from "@/lib/permissions";
import { listBillings, BILLING_STATUS_LABELS } from "@/lib/billing/views";
import { listPurchaseOrdersView, listReceivingView } from "@/lib/purchasing/views";
import { PO_STATUS_LABELS } from "@/lib/purchasing/status";
import { listQuotesView, listSalesOrdersView } from "@/lib/quotes/views";
import { listCustomers, listSuppliers, suggestCustomersByName, suggestSuppliersByName } from "@/lib/services/companies";
import { listItems } from "@/lib/services/items";
import { QUOTE_STATUS_LABELS, SO_STATUS_LABELS } from "@/components/docs/DocParts";
import { EmptyState, PageHeader } from "@/components/ui";
import {
  TOP_SEARCH_GROUP_LIMIT,
  mergeReceivingSearchRows,
  normalizeTopSearchQuery,
  receivingSeeAllHref,
  takeTopSearchHits,
  topSearchHitLine,
  topSearchListHref,
  type TopSearchHit,
} from "@/lib/search/top-search";
import { formatDate, formatPeso } from "@/lib/format";

/** YMD string -> settled date style, the lists' day() wrapper pattern. */
const day = (ymdStr: string) => formatDate(new Date(`${ymdStr}T00:00:00.000Z`));

type SearchParams = { q?: string | string[] };

type SearchGroup = {
  key: string;
  title: string;
  seeAllLabel: string;
  seeAllHref: string;
  hits: TopSearchHit[];
};

function rowLine(hit: TopSearchHit) {
  return topSearchHitLine(hit);
}

export default async function TopSearchPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const user = await requirePagePermission("view");
  const sp = await searchParams;
  const q = normalizeTopSearchQuery(sp.q);

  if (!q) {
    return (
      <>
        <PageHeader title="Search" subtitle="Type at least 2 characters in the header search box." />
        <div className="card">
          <EmptyState title="Nothing to search" line="Try a number, a name, or a serial." />
        </div>
      </>
    );
  }

  const showTin = canSeeTin(user);
  const [quotes, salesOrders, customers, suppliers, items, purchaseOrders, receivingOpen, receivingHistory, billings] =
    await Promise.all([
      listQuotesView({ q }, user),
      listSalesOrdersView({ q }),
      listCustomers({ q, matchTin: showTin, take: TOP_SEARCH_GROUP_LIMIT }),
      listSuppliers({ q, matchTin: showTin, take: TOP_SEARCH_GROUP_LIMIT }),
      listItems({ q, take: TOP_SEARCH_GROUP_LIMIT }),
      listPurchaseOrdersView({ q }, user),
      listReceivingView({ q }, user),
      listReceivingView({ q, history: true }, user),
      listBillings({ q }),
    ]);

  const receiving = mergeReceivingSearchRows(receivingOpen, receivingHistory);
  const receivingOpenIds = new Set(receivingOpen.map((r) => r.id));
  const receivingHits = takeTopSearchHits(receiving, (r) => ({
    id: r.id,
    href: `/receiving/${r.id}`,
    primary: r.number,
    secondary: r.supplier.name,
    status: PO_STATUS_LABELS[r.status] ?? r.status,
    // P2-G #40: receiving rows carry no prices by design — date only.
    date: day(r.date),
  }));

  const groups: SearchGroup[] = [
    {
      key: "quotes",
      title: "Quotes",
      seeAllLabel: "See all in Quotes →",
      seeAllHref: topSearchListHref("/quotes", q),
      hits: takeTopSearchHits(quotes, (r) => ({
        id: r.id,
        href: `/quotes/${r.id}`,
        primary: r.number,
        secondary: r.customerName,
        status: QUOTE_STATUS_LABELS[r.status] ?? r.status,
        amount: formatPeso(r.contractPrice),
        date: day(r.date),
      })),
    },
    {
      key: "sales-orders",
      title: "Sales orders",
      seeAllLabel: "See all in Sales orders →",
      seeAllHref: topSearchListHref("/sales-orders", q),
      hits: takeTopSearchHits(salesOrders, (r) => ({
        id: r.id,
        href: `/sales-orders/${r.id}`,
        primary: r.number,
        secondary: r.customerName,
        status: SO_STATUS_LABELS[r.status] ?? r.status,
        amount: formatPeso(r.contractPrice),
        date: day(r.date),
      })),
    },
    {
      key: "customers",
      title: "Customers",
      seeAllLabel: "See all in Customers →",
      seeAllHref: topSearchListHref("/customers", q),
      hits: takeTopSearchHits(customers, (r) => {
        // L25 Fix A: when the hit matched ONLY via a contact phone (not name
        // or TIN), say so — a bare TIN line would read as a false positive.
        const contact = "contacts" in r ? r.contacts[0] : undefined;
        const matchedName = r.name.toLowerCase().includes(q.toLowerCase());
        const matchedTin = !!r.tin && r.tin.includes(q.replace(/\s+/g, ""));
        return {
          id: r.id,
          href: `/customers/${r.id}`,
          primary: r.name,
          secondary:
            contact && !matchedName && !matchedTin
              ? `Contact: ${contact.name} · ${contact.phone ?? "—"}`
              : showTin && r.tin
                ? r.tin
                : "—",
          status: r.active ? "Active" : "Inactive",
        };
      }),
    },
    {
      key: "suppliers",
      title: "Suppliers",
      seeAllLabel: "See all in Suppliers →",
      seeAllHref: topSearchListHref("/suppliers", q),
      hits: takeTopSearchHits(suppliers, (r) => ({
        id: r.id,
        href: `/suppliers/${r.id}`,
        primary: r.name,
        secondary: showTin && r.tin ? r.tin : "—",
        status: r.active ? "Active" : "Inactive",
      })),
    },
    {
      // Finding 1365 (fix plan F-7): the item catalogue joins global search
      // (before this, an exact SKU found nothing here). The catalog list's
      // search box reads `cq`, not `q`, so the see-all link must use `cq`.
      key: "items",
      title: "Items",
      seeAllLabel: "See all in Items →",
      seeAllHref: `/items?cq=${encodeURIComponent(q)}`,
      hits: takeTopSearchHits(items, (r) => ({
        id: r.id,
        href: `/items/${r.id}`,
        primary: r.name,
        secondary: [r.sku, r.brand, r.model].filter(Boolean).join(" · ") || "—",
        status: r.active ? "Active" : "Inactive",
      })),
    },
    {
      key: "purchase-orders",
      title: "Purchase Orders",
      seeAllLabel: "See all in Purchase Orders →",
      seeAllHref: topSearchListHref("/purchase-orders", q),
      hits: takeTopSearchHits(purchaseOrders, (r) => ({
        id: r.id,
        href: `/purchase-orders/${r.id}`,
        primary: r.number,
        secondary: r.supplierName,
        status: PO_STATUS_LABELS[r.status] ?? r.status,
        // Cost fence: the PO list view nulls the subtotal for viewers who
        // cannot see costs — the amount appears only when it is present.
        amount: r.subtotal ? formatPeso(r.subtotal) : undefined,
        date: day(r.date),
      })),
    },
    {
      key: "receiving",
      title: "Receiving",
      seeAllLabel: "See all in Receiving →",
      seeAllHref: receivingSeeAllHref(
        q,
        receivingOpenIds,
        receivingHits.map((h) => h.id),
      ),
      hits: receivingHits,
    },
    {
      key: "billings",
      title: "Billings",
      seeAllLabel: "See all in Billings →",
      seeAllHref: topSearchListHref("/billing/billings", q),
      hits: takeTopSearchHits(billings, (r) => ({
        id: r.id,
        href: `/billing/billings/${r.id}`,
        primary: formatBookletNumber(r.invoiceNo),
        secondary: r.customer.name,
        status: BILLING_STATUS_LABELS[r.status] ?? r.status,
        amount: formatPeso(r.amount),
        date: day(r.invoiceDate),
      })),
    },
  ].filter((g) => g.hits.length > 0);

  // L25 Fix B: only when the whole search came back empty — offer "Did you
  // mean" customer-name suggestions as labelled links. Fallback only: exact
  // results are never joined by guesses, and document numbers never
  // fuzzy-match.
  const customerSuggestions = groups.length === 0 ? await suggestCustomersByName(q) : [];
  // Finding 1365 (fix plan F-7): supplier names get the same fallback.
  const supplierSuggestions = groups.length === 0 ? await suggestSuppliersByName(q) : [];

  return (
    <>
      <PageHeader title={`Results for “${q}”`} subtitle="Matches from lists you can already open." />
      {groups.length === 0 ? (
        <div className="card">
          <EmptyState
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
