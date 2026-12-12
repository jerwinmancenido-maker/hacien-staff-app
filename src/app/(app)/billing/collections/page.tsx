import Link from "next/link";
import { formatSerialDisplay } from "@/lib/billing/booklet";
import { requirePagePermission } from "@/lib/auth/current-user";
import { can } from "@/lib/permissions";
import { formatDate, formatPeso } from "@/lib/format";
import { listCollections } from "@/lib/billing/views";
import { BillingNav } from "@/components/billing/BillingNav";
import { BillingListFilters } from "@/components/billing/BillingListFilters";
import { billingListHref, billingListIsFiltered, billingNoMatchesLine, type BillingListSearch } from "@/lib/billing/list-href";
import { CollectionStatusChip, MethodLabel } from "@/components/billing/BillingParts";
import { EmptyState, Chip, PageHeader } from "@/components/ui";
import { PlusIcon, CoinIcon } from "@/components/Icons";
import type { CollectionStatus } from "@prisma/client";
import { ListScrollRestore } from "@/components/ListScrollRestore";

const day = (ymd: string) => formatDate(new Date(`${ymd}T00:00:00.000Z`));

export default async function CollectionsListPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; q?: string; from?: string; to?: string }>;
}) {
  const user = await requirePagePermission("view");
  const sp = await searchParams;
  const status = (sp.status === "POSTED" || sp.status === "VOID" ? sp.status : "ALL") as CollectionStatus | "ALL";
  const fromYmd = sp.from && /^\d{4}-\d{2}-\d{2}$/.test(sp.from) ? sp.from : undefined;
  const toYmd = sp.to && /^\d{4}-\d{2}-\d{2}$/.test(sp.to) ? sp.to : undefined;
  const rows = await listCollections({ status, q: sp.q, fromYmd, toYmd });
  // Current list params in the shared patch shape, as on the Billings list:
  // chips and the search / date controls merge over this object.
  const search: BillingListSearch = {
    q: sp.q,
    status: status !== "ALL" ? status : undefined,
    from: fromYmd,
    to: toYmd,
  };
  const canRecord = can(user, "record_billing");
  const filtered = billingListIsFiltered(search);

  return (
    <>
      <ListScrollRestore />
      <PageHeader
        title="Collections"
        subtitle="Payments and advances. Unapplied cash is customer credit."
        actions={
          canRecord && (
            <Link className="btn" href="/billing/collections/new">
              <PlusIcon /> Record collection
            </Link>
          )
        }
      />
      <BillingNav active="collections" />
      <div className="toolbar txn-filters" style={{ marginBottom: 16 }}>
        <BillingListFilters
          basePath="/billing/collections"
          searchPlaceholder="Search number, receipt, customer"
          fromAriaLabel="From collection date"
          toAriaLabel="To collection date"
          current={search}
        />
        <Link
          className={`filter-chip${status === "ALL" ? " active" : ""}`}
          href={billingListHref("/billing/collections", search, { status: undefined })}
        >
          All
        </Link>
        <Link
          className={`filter-chip${status === "POSTED" ? " active" : ""}`}
          href={billingListHref("/billing/collections", search, { status: "POSTED" })}
        >
          Posted
        </Link>
        <Link
          className={`filter-chip${status === "VOID" ? " active" : ""}`}
          href={billingListHref("/billing/collections", search, { status: "VOID" })}
        >
          Void
        </Link>
      </div>
      {rows.length === 0 ? (
        <div className="card">
          {filtered ? (
            <EmptyState icon={<CoinIcon size={20} />} title="No matches" line={billingNoMatchesLine(sp.q)} />
          ) : (
            <EmptyState icon={<CoinIcon size={20} />}
              title="All clear here"
              line="No collections yet. Record a collection when a customer pays."
              action={
                canRecord ? (
                  <Link className="btn btn-secondary" href="/billing/collections/new">
                    Record collection
                  </Link>
                ) : (
                  <Link className="btn btn-secondary" href="/billing/billings">
                    Open billings
                  </Link>
                )
              }
            />
          )}
        </div>
      ) : (
        <div className="card">
          <div className="table-wrap phone-cards">
            <table className="list collections-table" aria-label="Collections">
              <thead>
                <tr>
                  <th>Number</th>
                  <th className="col-phone-hide col-tab-hide">Date</th>
                  <th className="col-phone-cap col-tab-cap">Customer</th>
                  <th className="col-phone-hide col-tab-hide">Method</th>
                  <th className="col-phone-hide col-tab-hide">Receipt</th>
                  <th className="num">Received</th>
                  <th className="num">Applied</th>
                  <th className="num">Credit</th>
                  <th className="col-phone-hide">Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="clickable row-has-link">
                    <td data-col="number" data-label="Number">
                      <a href={`/billing/collections/${r.id}`} className="row-stretched-link" tabIndex={-1} aria-hidden />
                      <Link href={`/billing/collections/${r.id}`}>{r.number}</Link>
                    </td>
                    <td data-col="date" className="col-phone-hide col-tab-hide" data-label="Date">{day(r.date)}</td>
                    <td className="col-phone-cap col-tab-cap" data-label="Customer">
                      <Link href={`/customers/${r.customer.id}`}>{r.customer.name}</Link>
                    </td>
                    <td data-col="method" className="col-phone-hide col-tab-hide" data-label="Method">
                      <MethodLabel method={r.method} />
                    </td>
                    <td data-col="number" className="col-phone-hide col-tab-hide" data-label="Receipt">{formatSerialDisplay(r.receiptNo) ?? "—"}</td>
                    <td className="num" data-label="Received">{formatPeso(r.amountReceived)}</td>
                    <td className="num" data-label="Applied">{formatPeso(r.cashApplied)}</td>
                    <td className="num" data-label="Credit">{formatPeso(r.unappliedCredit)}</td>
                    <td data-col="status" className="col-phone-hide" data-label="Status">
                      <CollectionStatusChip status={r.status} />
                      {r.isDeposit && (
                        <div>
                          <Chip tone="blue">Deposit</Chip>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}
