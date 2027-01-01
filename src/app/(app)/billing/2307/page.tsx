import Link from "next/link";
import { formatBookletNumber } from "@/lib/billing/booklet";
import { requirePagePermission } from "@/lib/auth/current-user";
import { can } from "@/lib/permissions";
import { formatDate, formatPeso } from "@/lib/format";
import { ratePctLabel } from "@/lib/quotes/calc";
import { countPending2307Certificates, list2307 } from "@/lib/billing/views";
import { BillingNav } from "@/components/billing/BillingNav";
import { Mark2307Form } from "@/components/billing/Mark2307Form";
import { Chip, PageHeader } from "@/components/ui";
import type { Withholding2307Status } from "@prisma/client";

const day = (ymd: string | null) => (ymd ? formatDate(new Date(`${ymd}T00:00:00.000Z`)) : "—");

export default async function Withholding2307Page({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; customerId?: string }>;
}) {
  const user = await requirePagePermission("view");
  const sp = await searchParams;
  const status = (sp.status === "PENDING" || sp.status === "RECEIVED" ? sp.status : "ALL") as Withholding2307Status | "ALL";
  const [rows, pendingCount] = await Promise.all([list2307({ status, customerId: sp.customerId }), countPending2307Certificates()]);
  const canManage = can(user, "manage_billing");
  const filtered = status !== "ALL" || !!sp.customerId;

  return (
    <>
      <PageHeader
        title="BIR 2307"
        subtitle={`Creditable tax withheld. Pending until the certificate is received. ${pendingCount} certificate${pendingCount === 1 ? "" : "s"} awaiting receipt.`}
      />
      <BillingNav active="2307" />
      <p className="faint small" style={{ marginBottom: 12 }}>
        2307 pending: <strong>{pendingCount}</strong>
      </p>
      <form className="toolbar txn-filters" method="get" action="/billing/2307" style={{ marginBottom: 16 }}>
        <select className="input" name="status" defaultValue={status}>
          <option value="ALL">All</option>
          <option value="PENDING">Pending</option>
          <option value="RECEIVED">Received</option>
        </select>
        <button className="btn btn-secondary" type="submit">
          Filter
        </button>
      </form>
      <div className="card">
        <div className="table-wrap">
          <table className="list" aria-label="2307s">
            <thead>
              <tr>
                <th className="col-phone-cap col-tab-cap">Customer</th>
                <th>Billing</th>
                <th className="col-phone-hide">Collection</th>
                <th className="col-phone-hide">ATC (Alphanumeric Tax Code)</th>
                <th className="num col-phone-hide">Rate</th>
                <th className="num">Amount</th>
                <th>Status</th>
                <th className="col-phone-hide">Received</th>
                <th className="col-phone-hide col-tab-hide">Period</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={10} className="faint">
                    {filtered ? "No matches. Try another status, or clear the filter." : "No 2307 records."}
                  </td>
                </tr>
              ) : (
                rows.map((r) => (
                  <tr key={`${r.parentId}-${r.id}`}>
                    <td className="col-phone-cap col-tab-cap">
                      <Link href={`/customers/${r.customer.id}`}>{r.customer.name}</Link>
                    </td>
                    <td>
                      {r.billing ? (
                        <Link href={`/billing/billings/${r.billing.id}`}>
                          #{formatBookletNumber(r.billing.invoiceNo)} · {r.billing.number}
                        </Link>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td data-col="number" className="col-phone-hide">
                      {r.collection ? <Link href={`/billing/collections/${r.collection.id}`}>{r.collection.number}</Link> : "—"}
                    </td>
                    <td data-col="atc" className="col-phone-hide">{r.atcCode ?? "—"}</td>
                    <td className="num col-phone-hide">{ratePctLabel(Number(r.rate).toFixed(4))}</td>
                    <td className="num">{formatPeso(r.amount)}</td>
                    <td data-col="status">
                      <Chip tone={r.status === "RECEIVED" ? "green" : "blue"}>{r.status === "RECEIVED" ? "Received" : "Pending"}</Chip>
                    </td>
                    <td data-col="date" className="col-phone-hide">{day(r.receivedAt)}</td>
                    <td className="col-phone-hide col-tab-hide small">
                      {r.periodFrom && r.periodTo ? `${r.periodFrom} to ${r.periodTo}` : "—"}
                    </td>
                    <td data-col="action">
                      {r.status === "PENDING" && canManage && r.markId && <Mark2307Form id={r.markId} />}
                      {r.markId &&
                        r.attachments.map((a) => (
                          <div key={a.id}>
                            <a className="btn-link small" href={a.href}>
                              {a.fileName}
                            </a>
                          </div>
                        ))}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
