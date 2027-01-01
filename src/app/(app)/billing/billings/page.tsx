import Link from "next/link";
import { formatBookletNumber } from "@/lib/billing/booklet";
import { requirePagePermission } from "@/lib/auth/current-user";
import { can } from "@/lib/permissions";
import { formatDate, formatPeso } from "@/lib/format";
import { listBillingsPage, BILLING_STATUSES, BILLING_STATUS_LABELS } from "@/lib/billing/views";
import { parsePageParam } from "@/lib/paging";
import { ListPager } from "@/components/ListPager";
import type { BillingStatus } from "@prisma/client";
import { BillingNav } from "@/components/billing/BillingNav";
import { BillingListFilters } from "@/components/billing/BillingListFilters";
import { billingListHref, billingListIsFiltered, billingNoMatchesLine, type BillingListSearch } from "@/lib/billing/list-href";
import { BillingStatusChip, OverdueBadge } from "@/components/billing/BillingParts";
import { EmptyState, PageHeader } from "@/components/ui";
import { PlusIcon, CoinIcon } from "@/components/Icons";
import { ListScrollRestore } from "@/components/ListScrollRestore";

const day = (ymd: string) => formatDate(new Date(`${ymd}T00:00:00.000Z`));

export default async function BillingsListPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; q?: string; customerId?: string; from?: string; to?: string; page?: string; pageSize?: string }>;
}) {
  const user = await requirePagePermission("view");
  const sp = await searchParams;
  const statusRaw = sp.status ?? "ALL";
  const status =
    statusRaw === "ALL" || statusRaw === "OVERDUE" || (BILLING_STATUSES as string[]).includes(statusRaw)
      ? (statusRaw as BillingStatus | "ALL" | "OVERDUE")
      : "ALL";
  const fromYmd = sp.from && /^\d{4}-\d{2}-\d{2}$/.test(sp.from) ? sp.from : undefined;
  const toYmd = sp.to && /^\d{4}-\d{2}-\d{2}$/.test(sp.to) ? sp.to : undefined;
  const pageParam = parsePageParam(sp.page);
  const pageSizeParam = sp.pageSize ? Number.parseInt(sp.pageSize, 10) : undefined;
  const {
    rows,
    total,
    page: currentPage,
    pageSize: currentPageSize,
    totalPages,
  } = await listBillingsPage({
    status,
    q: sp.q,
    customerId: sp.customerId,
    fromYmd,
    toYmd,
    page: pageParam,
    pageSize: pageSizeParam,
  });
  const pageHref = (target: number) => {
    const params = new URLSearchParams();
    if (status !== "ALL") params.set("status", status);
    if (sp.q) params.set("q", sp.q);
    if (sp.customerId) params.set("customerId", sp.customerId);
    if (fromYmd) params.set("from", fromYmd);
    if (toYmd) params.set("to", toYmd);
    params.set("pageSize", String(currentPageSize));
    params.set("page", String(target));
    return `/billing/billings?${params.toString()}`;
  };
  // Current list params in the shared patch shape: chips and the search /
  // date controls merge over this object, so customerId (threaded from the
  // customer page) and pageSize survive every filter change, and any change
  // that does not name the page restarts at page 1.
  const search: BillingListSearch = {
    q: sp.q,
    status: status !== "ALL" ? status : undefined,
    customerId: sp.customerId,
    from: fromYmd,
    to: toYmd,
    pageSize: sp.pageSize,
  };
  const canRecord = can(user, "record_billing");
  const filtered = billingListIsFiltered(search);

  return (
    <>
      <ListScrollRestore />
      <PageHeader
        title="Billings"
        subtitle="Records of hand-written booklet invoices (not official invoices)."
        actions={
          canRecord && (
            <Link className="btn" href="/billing/billings/new">
              <PlusIcon /> Record billing
            </Link>
          )
        }
      />
      <BillingNav active="billings" />

      <div className="toolbar txn-filters" style={{ marginBottom: 16 }}>
        <BillingListFilters
          basePath="/billing/billings"
          searchPlaceholder="Search number, customer, booklet no."
          fromAriaLabel="From invoice date"
          toAriaLabel="To invoice date"
          current={search}
        />
        <Link
          className={`filter-chip${status === "ALL" ? " active" : ""}`}
          href={billingListHref("/billing/billings", search, { status: undefined })}
        >
          All
        </Link>
        <Link
          className={`filter-chip${status === "OVERDUE" ? " active" : ""}`}
          href={billingListHref("/billing/billings", search, { status: "OVERDUE" })}
        >
          Overdue
        </Link>
        {BILLING_STATUSES.map((t) => (
          <Link
            key={t}
            className={`filter-chip${status === t ? " active" : ""}`}
            href={billingListHref("/billing/billings", search, { status: t })}
          >
            {BILLING_STATUS_LABELS[t]}
          </Link>
        ))}
      </div>

      {rows.length === 0 ? (
        <div className="card">
          {filtered ? (
            <EmptyState icon={<CoinIcon size={20} />} title="No matches" line={billingNoMatchesLine(sp.q)} />
          ) : (
            <EmptyState icon={<CoinIcon size={20} />}
              title="All clear here"
              line="No billings yet. Bill a sales order to start."
              action={
                <Link className="btn btn-secondary" href="/sales-orders">
                  Open sales orders
                </Link>
              }
            />
          )}
        </div>
      ) : (
        <div className="card">
          <div className="table-wrap phone-cards">
            <table className="list billing-list-table" aria-label="Billings">
              <thead>
                <tr>
                  <th>Booklet no.</th>
                  <th className="col-tab-cap">Customer</th>
                  <th className="col-phone-hide col-tab-hide">SO</th>
                  <th className="col-phone-hide col-tab-hide">Buyer PO / RFQ</th>
                  <th className="col-phone-hide col-tab-hide">Invoice date</th>
                  <th className="col-phone-hide col-tab-hide">Due</th>
                  <th className="num col-phone-hide">Amount</th>
                  <th className="num">Balance</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="clickable row-has-link">
                    <td data-col="number" data-label="Booklet no.">
                      <a href={`/billing/billings/${r.id}`} className="row-stretched-link" tabIndex={-1} aria-hidden />
                      <Link href={`/billing/billings/${r.id}`}>{formatBookletNumber(r.invoiceNo)}</Link>
                      <div className="small faint">{r.number}</div>
                    </td>
                    <td className="col-tab-cap" data-label="Customer">
                      <Link href={`/customers/${r.customer.id}`}>{r.customer.name}</Link>
                    </td>
                    <td data-col="number" className="col-phone-hide col-tab-hide" data-label="SO">
                      <Link href={`/sales-orders/${r.salesOrder.id}`}>{r.salesOrder.number}</Link>
                    </td>
                    <td className="col-phone-hide col-tab-hide" data-label="Buyer PO / RFQ">
                      {r.salesOrder.buyerPoNo ? r.salesOrder.buyerPoNo : <span className="faint">—</span>}
                      {r.salesOrder.quote?.buyerPoNo?.trim() &&
                        r.salesOrder.quote.buyerPoNo.trim() !== r.salesOrder.buyerPoNo && (
                          <div className="small faint">RFQ {r.salesOrder.quote.buyerPoNo.trim()}</div>
                        )}
                    </td>
                    <td data-col="date" className="col-phone-hide col-tab-hide" data-label="Invoice date">{day(r.invoiceDate)}</td>
                    {/* The "Expected by … (estimate)" label is prose and may wrap;
                        a plain due date gets the no-wrap date treatment. */}
                    {r.expectedPaymentLabel ? (
                      <td className="col-phone-hide col-tab-hide" data-label="Due">{r.expectedPaymentLabel}</td>
                    ) : (
                      <td data-col="date" className="col-phone-hide col-tab-hide" data-label="Due">{day(r.dueDate)}</td>
                    )}
                    <td className="num col-phone-hide" data-label="Amount">{formatPeso(r.amount)}</td>
                    <td className="num strong" data-label="Balance">{formatPeso(r.balance)}</td>
                    <td data-col="status" data-label="Status">
                      <BillingStatusChip status={r.status} /> {!r.isGovernment && <OverdueBadge label={r.overdue.label} />}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <ListPager
        page={currentPage}
        totalPages={totalPages}
        total={total}
        noun="billings"
        hrefFor={pageHref}
        jumpAction="/billing/billings"
        jumpParams={{
          status: status !== "ALL" ? status : undefined,
          q: sp.q,
          customerId: sp.customerId,
          from: fromYmd,
          to: toYmd,
          pageSize: String(currentPageSize),
        }}
      />
    </>
  );
}
