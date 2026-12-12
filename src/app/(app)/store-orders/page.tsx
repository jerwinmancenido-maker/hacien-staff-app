import Link from "next/link";
import type { StoreOrderStatus } from "@prisma/client";
import { requirePagePermission } from "@/lib/auth/current-user";
import { formatDate, formatDateTime, formatPeso } from "@/lib/format";
import {
  getLastStoreOrderArrivalAt,
  listStoreOrders,
  STORE_ORDER_RENEWAL_WINDOW_DAYS,
  STORE_ORDER_STATUS_LABELS,
  storeOrderDisplayLabel,
  storeOrderEmptyStatusLine,
} from "@/lib/store-orders/views";
import { Chip, EmptyState, PageHeader } from "@/components/ui";
import { CartIcon } from "@/components/Icons";
import { ListPager } from "@/components/ListPager";
import { ListScrollRestore } from "@/components/ListScrollRestore";

export const dynamic = "force-dynamic";

const STATUSES = Object.keys(STORE_ORDER_STATUS_LABELS) as StoreOrderStatus[];

/**
 * Store Orders inbox (store intake Slice 1): paid web orders waiting for a
 * staff conversion click (Slice 2). Read-only here — the flags on each row
 * (unmapped lines, unmatched buyer) are what staff resolve at conversion.
 * The "Renewals due" filter (Slice 3) is the interim §7 renewal worklist:
 * orders with a subscription term ending inside the window, terminal
 * refund/chargeback orders excluded.
 */
export default async function StoreOrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; page?: string; renewals?: string }>;
}) {
  await requirePagePermission("view");
  const sp = await searchParams;
  const status = STATUSES.includes(sp.status as StoreOrderStatus) ? (sp.status as StoreOrderStatus) : null;
  const renewalsOnly = sp.renewals === "1";
  const page = Math.max(1, Number(sp.page ?? "1") || 1);
  const { rows, total, totalPages } = await listStoreOrders({ status, page, renewalsOnly });
  // PR-F: the empty state carries a truthful connection status line,
  // sourced only from the store-order record itself (global newest
  // createdAt). The renewals worklist never carries it.
  const statusLine =
    rows.length === 0
      ? storeOrderEmptyStatusLine({
          renewalsOnly,
          lastArrivalAt: renewalsOnly ? null : await getLastStoreOrderArrivalAt(),
        })
      : null;

  const hrefFor = (p: number) => {
    const q = new URLSearchParams();
    if (status) q.set("status", status);
    if (renewalsOnly) q.set("renewals", "1");
    if (p > 1) q.set("page", String(p));
    const s = q.toString();
    return s ? `/store-orders?${s}` : "/store-orders";
  };
  const chipHref = (s: StoreOrderStatus | null) => {
    const q = new URLSearchParams();
    if (s) q.set("status", s);
    if (renewalsOnly) q.set("renewals", "1");
    const str = q.toString();
    return str ? `/store-orders?${str}` : "/store-orders";
  };
  const renewalsHref = (() => {
    const q = new URLSearchParams();
    if (status) q.set("status", status);
    if (!renewalsOnly) q.set("renewals", "1");
    const s = q.toString();
    return s ? `/store-orders?${s}` : "/store-orders";
  })();

  return (
    <>
      <ListScrollRestore />
      <PageHeader title="Store Orders" subtitle="Paid web orders, waiting for conversion into sales orders." />
      <div className="toolbar" role="group" aria-label="Filter by status">
        <Link className={`filter-chip${!status ? " active" : ""}`} href={chipHref(null)}>
          All
        </Link>
        {STATUSES.map((s) => (
          <Link key={s} className={`filter-chip${status === s ? " active" : ""}`} href={chipHref(s)}>
            {STORE_ORDER_STATUS_LABELS[s]}
          </Link>
        ))}
        <Link className={`filter-chip${renewalsOnly ? " active" : ""}`} href={renewalsHref}>
          Renewals due · {STORE_ORDER_RENEWAL_WINDOW_DAYS} days
        </Link>
      </div>
      {rows.length === 0 ? (
        <EmptyState icon={<CartIcon size={20} />}
          title="No store orders"
          line={
            <>
              <div>
                {renewalsOnly
                  ? "No subscription terms end in the next 45 days."
                  : status
                    ? "No orders with this status yet."
                    : "Paid web orders will appear here as the website sends them."}
              </div>
              {statusLine ? <div className="small faint">{statusLine}</div> : null}
            </>
          }
        />
      ) : (
        <div className="table-wrap phone-cards">
          <table className="list" aria-label="Store orders">
            <thead>
              <tr>
                <th>Order</th>
                <th className="col-phone-cap">Buyer</th>
                <th className="col-phone-hide">Gateway</th>
                <th className="num col-phone-hide">Lines</th>
                <th className="num">Amount paid</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td data-col="number" data-label="Order">
                    <Link href={`/store-orders/${r.id}`}>{r.number}</Link>
                    <div className="small faint">Paid {formatDateTime(r.paidAt)}</div>
                    {renewalsOnly && r.nextTermEndDate ? (
                      <div className="small faint">Term ends {formatDate(r.nextTermEndDate)}</div>
                    ) : null}
                  </td>
                  <td className="col-phone-cap" data-label="Buyer">
                    {r.buyerName}
                    <div className="small faint">
                      {r.matchedCustomerName ? `Match proposed: ${r.matchedCustomerName}` : "No customer match proposed"}
                    </div>
                  </td>
                  <td className="col-phone-hide" data-label="Gateway">{r.gatewayName}</td>
                  <td className="num col-phone-hide" data-label="Lines">
                    {r.lineCount}
                    {r.unmappedCount > 0 ? (
                      <div>
                        <Chip tone="amber">{r.unmappedCount} unmapped</Chip>
                      </div>
                    ) : null}
                  </td>
                  <td className="num" data-label="Amount paid">{formatPeso(r.amountPaid)}</td>
                  <td data-col="status" data-label="Status">
                    <Chip tone={r.displayStatus === "PAID" ? "amber" : r.displayStatus === "DONE" ? "green" : "grey"}>
                      {storeOrderDisplayLabel(r.displayStatus)}
                    </Chip>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ListPager
        page={page}
        totalPages={totalPages}
        total={total}
        noun="store orders"
        hrefFor={hrefFor}
        jumpAction="/store-orders"
        jumpParams={{ status: status ?? "", renewals: renewalsOnly ? "1" : "" }}
      />
    </>
  );
}
