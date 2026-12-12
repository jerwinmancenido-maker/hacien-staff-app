import Link from "next/link";
import { ListQueryLink } from "@/components/Sidebar";
import { requirePagePermission } from "@/lib/auth/current-user";
import { formatDate, formatPeso } from "@/lib/format";
import {
  filterSoAging,
  listSalesOrderAging,
  pageSoAging,
  sortSoAging,
  SO_AGING_SORT_KEYS,
  type SoAgingSortKey,
} from "@/lib/sales-orders/aging";
import { parsePageParam } from "@/lib/paging";
import { ListPager } from "@/components/ListPager";
import { AGING_BUCKETS, AGING_BUCKET_LABELS, type AgingBucket } from "@/lib/billing/aging";
import { SearchIcon, CartIcon } from "@/components/Icons";
import { EmptyState, PageHeader } from "@/components/ui";

type Search = { q?: string; band?: string; page?: string; sort?: string; dir?: string };

function href(s: Search, patch: Partial<Search>) {
  const merged: Search = { ...s, ...patch };
  // Only a patch that names the page keeps one.
  if (!("page" in patch)) delete merged.page;
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(merged)) if (v) p.set(k, v);
  const qs = p.toString();
  return `/sales-orders/aging${qs ? `?${qs}` : ""}`;
}

/**
 * Sortable column header (finding 604): the main lists' sort treatment —
 * the label is the toggle, the active column carries aria-sort and the
 * .sort arrow (↑ ascending / ↓ descending), and the first click sorts
 * ascending, matching DataTable. Server-rendered as a link because this
 * page sorts on the server (the ?sort=/?dir= params ride href()).
 */
function SortTh({
  s,
  sortKey,
  sortDir,
  colKey,
  label,
  className,
}: {
  s: Search;
  sortKey?: SoAgingSortKey;
  sortDir: "asc" | "desc";
  colKey: SoAgingSortKey;
  label: string;
  className?: string;
}) {
  const active = sortKey === colKey;
  const nextDir = active && sortDir === "asc" ? "desc" : "asc";
  return (
    <th className={className} aria-sort={active ? (sortDir === "asc" ? "ascending" : "descending") : undefined}>
      <Link href={href(s, { sort: colKey, dir: nextDir })}>
        {label}{" "}
        <span className="sort" aria-hidden>
          {active ? (sortDir === "asc" ? "↑" : "↓") : ""}
        </span>
      </Link>
    </th>
  );
}

export default async function SoAgingPage({ searchParams }: { searchParams: Promise<Search> }) {
  await requirePagePermission("view");
  const s = await searchParams;
  const summary = await listSalesOrderAging();
  const bandFilter = AGING_BUCKETS.includes(s.band as AgingBucket) ? (s.band as AgingBucket) : undefined;
  const view = filterSoAging(summary, s.q, bandFilter);
  const sortKey = SO_AGING_SORT_KEYS.includes(s.sort as SoAgingSortKey) ? (s.sort as SoAgingSortKey) : undefined;
  const sortDir = s.dir === "desc" ? "desc" : "asc";
  const sortedView = sortKey ? sortSoAging(view, sortKey, sortDir) : view;
  const agingPage = pageSoAging(sortedView, parsePageParam(s.page));
  const oldestBand = view.bands.find((b) => b.bucket === "d90_plus");

  return (
    <>
      {/* Finding 604, phone width: globals.css makes the first cell of every
          scrolling list table sticky at <=640px (.table-wrap table.list
          td:first-child { position: sticky }). A sticky cell is positioned,
          so it becomes the containing block for the row's absolutely
          positioned .row-stretched-link (inset: 0) and the link shrinks to
          the first cell only — tapping the customer, date or amounts cells
          did nothing. The main lists escape this because their phone-cards
          layout resets the first cell to position: static at phone width,
          so their link resolves against the row again. This page keeps its
          scrolling table, so it applies the same reset, scoped to the
          aging tables only (header cell included, so the header column
          cannot stay stuck while its body column scrolls). Page-local on
          purpose: no globals.css change, desktop untouched. */}
      <style>
        {
          "@media (max-width: 640px) { .table-wrap table.list.aging-table th:first-child, .table-wrap table.list.aging-table td:first-child { position: static; } }"
        }
      </style>
      <PageHeader
        title="Sales order aging"
        subtitle="Open sales orders by days since the order date, using Manila dates. Own-company orders only — fully billed orders sit in accounts receivable aging."
      />
      <div className="toolbar">
        <ListQueryLink className="btn secondary" href="/sales-orders">
          ← All sales orders
        </ListQueryLink>
        <form className="search-pill" action="/sales-orders/aging" role="search">
          <SearchIcon />
          <label htmlFor="q" className="sr-only">
            Search by SO number or customer
          </label>
          <input id="q" name="q" defaultValue={s.q} placeholder="Search SO no. or customer" />
          {bandFilter && <input type="hidden" name="band" value={bandFilter} />}
          {sortKey && <input type="hidden" name="sort" value={sortKey} />}
          {sortKey && <input type="hidden" name="dir" value={sortDir} />}
        </form>
        <Link className={`filter-chip${!bandFilter ? " active" : ""}`} href={href(s, { band: undefined })}>
          All bands
        </Link>
        {AGING_BUCKETS.map((b) => (
          <Link key={b} className={`filter-chip${bandFilter === b ? " active" : ""}`} href={href(s, { band: b })}>
            {AGING_BUCKET_LABELS[b]}
          </Link>
        ))}
      </div>
      <div className="stat-grid" style={{ marginBottom: 20 }}>
        <div className="card stat">
          <div className="label">Total left to bill</div>
          <div className="value num">{formatPeso(view.totalLeftToBill)}</div>
          <div className="foot">
            {view.orderCount} open order{view.orderCount === 1 ? "" : "s"}
          </div>
        </div>
        <div className="card stat">
          <div className="label">Orders left to bill</div>
          <div className="value num">{view.orderCount}</div>
          <div className="foot">Fully billed orders sit in accounts receivable aging</div>
        </div>
        <div className={`card stat${oldestBand ? " stat-red" : ""}`}>
          <div className="label">Left to bill — 90+ days</div>
          <div className="value num">{formatPeso(oldestBand?.leftToBill ?? "0.00")}</div>
          <div className="foot">
            {oldestBand ? `${oldestBand.rowCount} order${oldestBand.rowCount === 1 ? "" : "s"} in this band` : "No orders in this band"}
          </div>
        </div>
      </div>
      {summary.orderCount === 0 ? (
        <div className="card">
          <EmptyState icon={<CartIcon size={20} />} title="Nothing aging." line="Every open sales order is fully billed." />
        </div>
      ) : view.orderCount === 0 ? (
        <div className="card">
          <EmptyState icon={<CartIcon size={20} />} title="No matches" line="Try another number or customer, or clear the filter." />
        </div>
      ) : (
        agingPage.bands.map((band) => (
          <div className="card band-card" key={band.bucket} style={{ marginBottom: 20 }}>
            <h2 style={{ marginTop: 0 }}>
              {band.bucket === "current" ? "Current — opened today" : `${AGING_BUCKET_LABELS[band.bucket]} days open`}
            </h2>
            <div className="table-wrap">
              <table className="list aging-table" aria-label={`Sales orders open ${AGING_BUCKET_LABELS[band.bucket]} days`}>
                <thead>
                  <tr>
                    <SortTh s={s} sortKey={sortKey} sortDir={sortDir} colKey="number" label="SO no." />
                    <SortTh s={s} sortKey={sortKey} sortDir={sortDir} colKey="customer" label="Customer" className="col-phone-cap" />
                    <SortTh s={s} sortKey={sortKey} sortDir={sortDir} colKey="date" label="Order date" />
                    <th className="num">Days open</th>
                    <SortTh s={s} sortKey={sortKey} sortDir={sortDir} colKey="total" label="Total" className="num col-phone-hide col-tab-hide" />
                    <th className="num col-phone-hide col-tab-hide">Billed</th>
                    <th className="num">Left to bill</th>
                  </tr>
                </thead>
                <tbody>
                  {band.rows.map((r) => (
                    <tr key={r.id} className="clickable row-has-link">
                      <td data-col="number">
                        <a href={`/sales-orders/${r.id}`} className="row-stretched-link" tabIndex={-1} aria-hidden />
                        <Link className="link" href={`/sales-orders/${r.id}`}>{r.number}</Link>
                      </td>
                      <td className="cell-cap col-phone-cap" title={r.customerName}>{r.customerName}</td>
                      <td data-col="date">{formatDate(new Date(`${r.date}T00:00:00.000Z`))}</td>
                      <td className="num">{r.daysOpen}</td>
                      <td className="num col-phone-hide col-tab-hide">{formatPeso(r.contractPrice)}</td>
                      <td className="num col-phone-hide col-tab-hide">{formatPeso(r.billed)}</td>
                      <td className="num strong">{formatPeso(r.leftToBill)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={4} className="strong">
                      Band total — {band.rowCount} order{band.rowCount === 1 ? "" : "s"}
                    </td>
                    <td className="num strong col-phone-hide col-tab-hide">{formatPeso(band.contractPrice)}</td>
                    <td className="num strong col-phone-hide col-tab-hide">{formatPeso(band.billed)}</td>
                    <td className="num strong">{formatPeso(band.leftToBill)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        ))
      )}
      {view.orderCount > 0 && agingPage.bands.length > 1 && (
        <div className="card band-card">
          <div className="table-wrap">
            <table className="list" aria-label="SO aging grand total">
              <thead>
                <tr>
                  <th></th>
                  <th className="num col-phone-hide">Total</th>
                  <th className="num col-phone-hide col-tab-hide">Billed</th>
                  <th className="num">Left to bill</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="strong">Grand total — {view.orderCount} open order{view.orderCount === 1 ? "" : "s"}</td>
                  <td className="num strong col-phone-hide">{formatPeso(view.totalContractPrice)}</td>
                  <td className="num strong col-phone-hide col-tab-hide">{formatPeso(view.totalBilled)}</td>
                  <td className="num strong">{formatPeso(view.totalLeftToBill)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}
      <ListPager
        page={agingPage.page}
        totalPages={agingPage.totalPages}
        total={agingPage.total}
        noun="sales orders"
        hrefFor={(target) => href(s, { page: target > 1 ? String(target) : undefined })}
        jumpAction="/sales-orders/aging"
      />
    </>
  );
}
