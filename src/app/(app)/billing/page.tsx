import Link from "next/link";
import { requirePagePermission } from "@/lib/auth/current-user";
import { can } from "@/lib/permissions";
import { formatPeso } from "@/lib/format";
import { arAgingSummary, listNeedsAdminCheck, taxYearBillingMeter } from "@/lib/billing/views";
import { pastDueGraceLabel } from "@/lib/billing/dates";
import { AGING_BUCKET_LABELS, AGING_BUCKETS } from "@/lib/billing/aging";
import { formatNonVatPctLabel } from "@/lib/services/non-vat";
import { BillingNav } from "@/components/billing/BillingNav";
import { BillingListFilters } from "@/components/billing/BillingListFilters";
import { Chip, EmptyState, PageHeader } from "@/components/ui";
import { PlusIcon, CoinIcon } from "@/components/Icons";

export default async function BillingHomePage() {
  const user = await requirePagePermission("view");
  const canRecord = can(user, "record_billing");
  const [summary, meter, unchecked] = await Promise.all([arAgingSummary(), taxYearBillingMeter(), listNeedsAdminCheck()]);
  const waiting = [...unchecked.billings, ...unchecked.collections];

  return (
    <>
      <PageHeader
        title="Billing & collections"
        subtitle="Record hand-written booklet invoices and collections. Nothing here is an official invoice or OR."
        actions={
          canRecord && (
            <>
              <Link className="btn btn-secondary" href="/billing/collections/new">
                <PlusIcon /> Record collection
              </Link>
              <Link className="btn" href="/billing/billings/new">
                <PlusIcon /> Record billing
              </Link>
            </>
          )
        }
      />
      <BillingNav active="home" />

      <div className="toolbar txn-filters" style={{ marginBottom: 16 }}>
        <BillingListFilters
          basePath="/billing/billings"
          searchPlaceholder="Search number, customer, booklet no."
          fromAriaLabel="From invoice date"
          toAriaLabel="To invoice date"
          current={{}}
        />
        <span className="small faint">Searching opens the Billings list with your search applied.</span>
      </div>

      <div className="card" style={{ marginBottom: 20 }}>
        <div className="card-head">
          <h2>Needs Admin review</h2>
        </div>
        {waiting.length === 0 ? (
          <p className="faint">None waiting for review.</p>
        ) : (
          <ul className="plain-list">
            {waiting.map((row) => (
              <li key={row.href}>
                <Link href={row.href}>
                  {row.number}
                </Link>
                <span className="muted"> · {row.label} · {row.customer} · {formatPeso(row.amount)}</span>{" "}
                <Chip tone="dark">Needs Admin review</Chip>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="stat-grid" style={{ marginBottom: 20 }}>
        <Link className="card stat stat-link" href="/billing/aging">
          <div className="label">Total receivable</div>
          <div className="value num">{formatPeso(summary.totalReceivable)}</div>
          <div className="foot">Open billing balances</div>
        </Link>
        <Link className={`card stat stat-link${Number(summary.overdue) > 0 ? " stat-red" : ""}`} href="/billing/billings?status=OVERDUE">
          <div className="label">Overdue</div>
          <div className="value num">{formatPeso(summary.overdue)}</div>
          <div className="foot">{pastDueGraceLabel(summary.graceDays)}</div>
        </Link>
        <Link className="card stat stat-link" href="/billing/2307">
          <div className="label">2307 pending</div>
          <div className="value num">{summary.pending2307Count}</div>
          <div className="foot">
            {summary.pending2307Count === 1 ? "1 certificate" : `${summary.pending2307Count} certificates`} awaiting receipt
            {Number(summary.pending2307) > 0 ? ` · ${formatPeso(summary.pending2307)} total` : ""}
          </div>
        </Link>
        <Link className="card stat stat-link" href="/billing/collections">
          <div className="label">Customer credit</div>
          <div className="value num">{formatPeso(summary.credit)}</div>
          <div className="foot">Unapplied payments</div>
        </Link>
      </div>

      {can(user, "manage_settings") && meter && (
        <div className="card" style={{ marginBottom: 20 }}>
          <div className="card-head">
            <h2>Tax year {meter.year} (gross billings)</h2>
            <div className="right small muted">
              {formatPeso(meter.gross)} of {formatPeso(meter.limit)} non-VAT limit ({formatNonVatPctLabel(meter.pct)})
            </div>
          </div>
          <div className="aging-bar-track" aria-hidden>
            <div
              className={`aging-bar-fill${meter.pct >= meter.warnSecondPct ? " red" : meter.pct >= meter.warnFirstPct ? " amber" : ""}`}
              style={{ width: `${Math.min(100, meter.pct)}%` }}
            />
          </div>
          <div className="faint small" style={{ marginTop: 8 }}>
            Warnings at {meter.warnFirstPct}% and {meter.warnSecondPct}% of the non-VAT sales limit.
          </div>
        </div>
      )}

      <div className="card">
        <div className="card-head">
          <h2>Accounts receivable by customer</h2>
          <div className="right">
            <Link className="btn-link small" href="/billing/aging">
              Full aging →
            </Link>
          </div>
        </div>
        {summary.byCustomer.length === 0 ? (
          <EmptyState icon={<CoinIcon size={20} />} line="No open receivables yet." />
        ) : (
          <div className="table-wrap">
            <table className="list" aria-label="Accounts receivable by customer">
              <thead>
                <tr>
                  <th>Customer</th>
                  {AGING_BUCKETS.map((b) => (
                    <th key={b} className="num col-phone-hide">
                      {AGING_BUCKET_LABELS[b]}
                    </th>
                  ))}
                  <th className="num">Total</th>
                  <th className="num">Credit</th>
                </tr>
              </thead>
              <tbody>
                {summary.byCustomer.slice(0, 15).map((r) => (
                  <tr key={r.customerId}>
                    <td>
                      <Link href={`/customers/${r.customerId}?tab=balances`}>{r.customerName}</Link>
                    </td>
                    {AGING_BUCKETS.map((b) => (
                      <td key={b} className="num col-phone-hide">
                        {formatPeso(r.aging[b])}
                      </td>
                    ))}
                    <td className="num strong">{formatPeso(r.aging.total)}</td>
                    <td className="num">{formatPeso(r.credit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
