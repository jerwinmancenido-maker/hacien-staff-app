import { formatBookletNumber, formatSerialDisplay } from "@/lib/billing/booklet";
import { canSeeTin, type PermissionUser } from "@/lib/permissions";
import { listBillings, listCollections, BILLING_STATUS_LABELS, COLLECTION_STATUS_LABELS } from "@/lib/billing/views";
import { listPurchaseOrdersView, listReceivingView } from "@/lib/purchasing/views";
import { PO_STATUS_LABELS } from "@/lib/purchasing/status";
import { listQuotesView, listSalesOrdersView } from "@/lib/quotes/views";
import { listCustomers, listSuppliers, suggestCustomersByName, suggestSuppliersByName } from "@/lib/services/companies";
import { listItems } from "@/lib/services/items";
import { searchDeliveries } from "@/lib/services/deliveries";
import { QUOTE_STATUS_LABELS, SO_STATUS_LABELS } from "@/components/docs/DocParts";
import {
  TOP_SEARCH_GROUP_LIMIT,
  mergeReceivingSearchRows,
  receivingSeeAllHref,
  takeTopSearchHits,
  topSearchListHref,
  type TopSearchHit,
} from "@/lib/search/top-search";
import { formatDate, formatPeso } from "@/lib/format";
import { maskTin } from "@/lib/tin-mask";

/** YMD string -> settled date style, the lists' day() wrapper pattern. */
const day = (ymdStr: string) => formatDate(new Date(`${ymdStr}T00:00:00.000Z`));

export type TopSearchGroup = {
  key: string;
  title: string;
  seeAllLabel: string;
  seeAllHref: string;
  hits: TopSearchHit[];
};

export type TopSearchSuggestion = { id: string; name: string };

export type TopSearchResults = {
  groups: TopSearchGroup[];
  customerSuggestions: TopSearchSuggestion[];
  supplierSuggestions: TopSearchSuggestion[];
};

/**
 * Phase 3 P3-F (#61): THE top-search core — the one implementation behind
 * both the /search page and the Finder palette's /api/search route, so the
 * two surfaces can never drift apart. The cost fence lives here exactly as
 * it lived in the page: the PO list view nulls the subtotal for viewers
 * who cannot see costs, and the hit carries an amount only when the view
 * hands one back. Extracted verbatim from the /search page (P2-G #40 era);
 * the page renders from this and the palette reads the same groups.
 */
export async function getTopSearchResults(q: string, user: PermissionUser): Promise<TopSearchResults> {
  const showTin = canSeeTin(user);
  const [quotes, salesOrders, customers, suppliers, items, purchaseOrders, receivingOpen, receivingHistory, billings, collections, deliveries] =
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
      listCollections({ q }),
      searchDeliveries(q),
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

  const groups: TopSearchGroup[] = [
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
                ? maskTin(r.tin)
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
        secondary: showTin && r.tin ? maskTin(r.tin) : "—",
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
    {
      // Finding 200 (Step 5 task 6.1): collections join global search — a
      // CR number found nothing before this group. Amount treatment mirrors
      // Billings exactly: amountReceived is customer money (what the
      // customer paid), not supplier cost, so it is shown the same way the
      // billing amount is; no cost field exists on a collection row.
      key: "collections",
      title: "Collections",
      seeAllLabel: "See all in Collections \u2192",
      seeAllHref: topSearchListHref("/billing/collections", q),
      hits: takeTopSearchHits(collections, (r) => ({
        id: r.id,
        href: `/billing/collections/${r.id}`,
        primary: r.number,
        secondary: r.customer.name,
        status: COLLECTION_STATUS_LABELS[r.status] ?? r.status,
        amount: formatPeso(r.amountReceived),
        date: day(r.date),
      })),
    },
    {
      // Finding 200 (Step 5 task 6.1): deliveries join global search — a
      // DR booklet number found nothing before this group. Cost fence:
      // delivery rows carry no prices by design (the Receiving group's
      // treatment), so the hit carries a date only, never an amount.
      // Deliveries have no standalone list page; the hit lands on the
      // sales order's Deliveries tab and See-all lands on the DR booklet,
      // the register of DR serials.
      key: "deliveries",
      title: "Deliveries",
      seeAllLabel: "See all in DR booklet \u2192",
      seeAllHref: "/billing/booklet?type=DR",
      hits: takeTopSearchHits(deliveries, (r) => ({
        id: r.id,
        href: `/sales-orders/${r.salesOrderId}?tab=deliveries`,
        primary: formatSerialDisplay(r.drNumber) ?? r.drNumber,
        secondary: `${r.salesOrderNumber} \u00b7 ${r.customerName}`,
        status: r.status,
        date: day(r.deliveryDate),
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

  return {
    groups,
    customerSuggestions: customerSuggestions.map((s) => ({ id: s.id, name: s.name })),
    supplierSuggestions: supplierSuggestions.map((s) => ({ id: s.id, name: s.name })),
  };
}
