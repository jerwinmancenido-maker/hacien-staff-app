import { Fragment } from "react";
import Link from "next/link";
import {
  peso,
  type Drill,
  type SalesPerformanceModel,
} from "@/lib/sales-performance/compute";
import { PERIOD_KEYS, PERIOD_LABELS, type PeriodKey } from "@/lib/sales-performance/period";
import type { SalesPerformancePageData } from "@/lib/sales-performance/load";
import { fromScaled, toScaled } from "@/lib/quotes/calc";

function href(period: PeriodKey, category: string, drill?: string): string {
  const params = new URLSearchParams();
  if (period !== "mtd") params.set("period", period);
  if (category !== "all") params.set("category", category);
  if (drill) params.set("drill", drill);
  const qs = params.toString();
  return `/sales-performance${qs ? `?${qs}` : ""}`;
}

function sumAmounts(rows: { amount?: string; balance?: string }[], key: "amount" | "balance"): string {
  let total = 0n;
  for (const row of rows) {
    const value = row[key];
    if (value) total += toScaled(value, 2);
  }
  return fromScaled(total, 2);
}

function countLabel(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function niceAxis(maxVal: number): { max: number; ticks: number[] } {
  if (!Number.isFinite(maxVal) || maxVal <= 0) return { max: 100, ticks: [100, 75, 50, 25, 0] };
  const exp = Math.pow(10, Math.floor(Math.log10(maxVal)));
  const frac = maxVal / exp;
  const nice = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 2.5 ? 2.5 : frac <= 5 ? 5 : 10;
  const top = nice * exp;
  return { max: top, ticks: [top, top * 0.75, top * 0.5, top * 0.25, 0] };
}

function axisLabel(tick: number): string {
  if (tick === 0) return "₱0";
  if (tick >= 1_000_000) return `₱${(tick / 1_000_000).toFixed(1)}M`;
  if (tick >= 1_000) return `₱${Math.round(tick / 1_000)}k`;
  return `₱${Math.round(tick)}`;
}

function FilterBar({ model }: { model: SalesPerformanceModel }) {
  const { period, selectedCategory } = model;
  const filtered = period.key !== "mtd" || selectedCategory !== "all";
  return (
    <div className="sp-filters">
      <div className="sp-chip-rail" role="group" aria-label="Period">
        {PERIOD_KEYS.map((key) => (
          <Link
            key={key}
            className={`sp-chip${key === period.key ? " is-active" : ""}`}
            href={href(key, selectedCategory)}
            aria-current={key === period.key ? "true" : undefined}
            aria-pressed={key === period.key}
          >
            {PERIOD_LABELS[key]}
          </Link>
        ))}
        <details className="sp-cat-select">
          <summary className="sp-chip" aria-label={`Category filter: ${model.selectedCategoryLabel}`}>
            {model.selectedCategoryLabel} <span aria-hidden="true">▾</span>
          </summary>
          <div className="sp-cat-menu">
            {model.categoryOptions.map((opt) => (
              <Link
                key={opt.value}
                href={href(period.key, opt.value)}
                aria-current={opt.value === selectedCategory ? "true" : undefined}
              >
                {opt.label}
              </Link>
            ))}
          </div>
        </details>
      </div>
      <p className="sp-range">
        Period: <strong>{period.rangeLabel}</strong>
        {selectedCategory !== "all" ? ` · ${model.selectedCategoryLabel}` : ""}
      </p>
      {filtered ? (
        <Link className="sp-clear" href="/sales-performance">
          Clear filters
        </Link>
      ) : null}
    </div>
  );
}

function DrillTable({ drill, asOfLabel, backHref }: { drill: Drill; asOfLabel: string; backHref: string }) {
  const hasRows = drill.rows.length > 0;
  return (
    <section className="sp-drill" aria-label="Source list">
      <Link className="sp-back" href={backHref}>
        ← Back to Sales Performance
      </Link>
      <div className="sp-card sp-drill-card">
        <div className="sp-drill-head">
          <div>
            <h2>{drill.title}</h2>
            <p className="sp-drill-meta">
              {drill.subtitle} · Source: {drill.document} · As of {asOfLabel}
            </p>
          </div>
        </div>
        {hasRows ? (
          <div className="sp-table-wrap">
            <table className="sp-table">
              <caption className="sp-sr">{drill.title}</caption>
              <thead>
                <tr>
                  {drill.columns.map((col) => (
                    <th key={col.label} scope="col" className={col.align === "right" ? "sp-num" : ""}>
                      {col.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {drill.rows.map((row, ri) => (
                  <tr key={`${drill.key}-${ri}`}>
                    {row.cells.map((cell, ci) => {
                      const col = drill.columns[ci]!;
                      const classes = [
                        ci === 0 ? "sp-primary-cell" : "",
                        col.align === "right" ? "sp-num" : "",
                        col.nowrap ? "sp-nw" : "",
                      ]
                        .filter(Boolean)
                        .join(" ");
                      return (
                        <td key={ci} className={classes} data-label={col.label}>
                          {cell}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={drill.columns.length}>{drill.totalLabel}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        ) : (
          <p className="sp-empty-line">{drill.totalLabel}</p>
        )}
        {drill.note ? <p className="sp-drill-note">{drill.note}</p> : null}
      </div>
    </section>
  );
}

function DashboardEmptyState({ model, asOfLabel, drillKey, backHref }: { model: SalesPerformanceModel; asOfLabel: string; drillKey?: string; backHref?: string }) {
  const drill = drillKey ? model.drills[drillKey] : undefined;
  if (drill) return <DrillTable drill={drill} asOfLabel={asOfLabel} backHref={backHref ?? "/sales-performance"} />;
  return (
    <>
      <div className="sp-band">
        <h2>Confirmed sales orders</h2>
        <p>Sales counts confirmed sales orders only.</p>
      </div>
      <div className="sp-primary-grid">
        <div className="sp-card sp-kpi">
          <p className="sp-kpi-title">Sales this month</p>
          <p className="sp-absence-title">No confirmed sales orders yet.</p>
          <p className="sp-kpi-note">New orders will appear here once they are confirmed.</p>
        </div>
        <div className="sp-card sp-kpi">
          <p className="sp-kpi-title">Sales year to date</p>
          <p className="sp-absence-title">No confirmed sales orders yet.</p>
          <p className="sp-kpi-note">New orders will appear here once they are confirmed.</p>
        </div>
      </div>

      <div className="sp-band">
        <h2>Invoiced, collected and receivables</h2>
        <p>These are not sales. They count their own documents.</p>
      </div>
      <div className="sp-support-grid">
        <div className="sp-card sp-support-card">
          <p className="sp-kpi-title">Invoiced</p>
          <p className="sp-absence-title">No invoices yet.</p>
          <p className="sp-kpi-note">Sales invoices dated in this period.</p>
        </div>
        <div className="sp-card sp-support-card">
          <p className="sp-kpi-title">Collected</p>
          <p className="sp-absence-title">No receipts yet.</p>
          <p className="sp-kpi-note">Official receipts dated in this period.</p>
        </div>
        <div className="sp-card sp-support-card">
          <p className="sp-kpi-title">Gross margin</p>
          <p className="sp-absence-title">No cost data yet</p>
          <p className="sp-kpi-note">Margin appears once item cost is recorded on sales lines.</p>
        </div>
        <div className="sp-card sp-support-card">
          <p className="sp-kpi-title">AR outstanding</p>
          <p className="sp-absence-title">Nothing outstanding.</p>
          <p className="sp-kpi-note">Unpaid invoice balances as of today.</p>
        </div>
        <div className="sp-card sp-support-card">
          <p className="sp-kpi-title">AR overdue</p>
          <p className="sp-absence-title">No overdue invoices.</p>
          <p className="sp-kpi-note">Past due date, private customers; government billings are not aged overdue.</p>
        </div>
      </div>

      <div className="sp-card sp-life-head" style={{ marginTop: 16 }}>
        <h2>Where orders are now</h2>
        <p className="sp-life-sub">
          Each order appears once, at the stage it is in today. Stage amounts are not added together. As-of snapshot, not
          period-filtered.
        </p>
        <p className="sp-empty-line">No orders in the lifecycle yet.</p>
      </div>

      <div className="sp-band">
        <h2>Tables</h2>
      </div>
      <div className="sp-tables-grid">
        <div className="sp-card sp-table-card sp-span-7">
          <div className="sp-card-head">
            <div>
              <h3>Top customers by sales</h3>
              <p className="sp-sub">Confirmed sales orders dated in the selected period</p>
            </div>
          </div>
          <p className="sp-empty-line">No confirmed sales orders in this period.</p>
        </div>
        <div className="sp-card sp-table-card sp-span-5">
          <div className="sp-card-head">
            <div>
              <h3>Open quotes nearing close</h3>
              <p className="sp-sub">Open quotes by Quote.validUntil</p>
            </div>
          </div>
          <p className="sp-empty-line">No open quotes right now.</p>
        </div>
        <div className="sp-card sp-table-card sp-span-12">
          <div className="sp-card-head">
            <div>
              <h3>Overdue invoices</h3>
              <p className="sp-sub">Unpaid private-customer balances past Billing.dueDate; government billings excluded</p>
            </div>
          </div>
          <p className="sp-empty-line">No overdue invoices.</p>
        </div>
      </div>

      <div className="sp-band">
        <h2>Charts</h2>
      </div>
      <div className="sp-charts-grid">
        <div className="sp-card sp-chart-card sp-span-7">
          <div className="sp-card-head">
            <div>
              <h3>Monthly sales vs last year</h3>
              <p className="sp-sub">Confirmed sales orders by month</p>
            </div>
          </div>
          <p className="sp-empty-line">No confirmed sales orders yet. No months to plot.</p>
        </div>
        <div className="sp-card sp-chart-card sp-span-5">
          <div className="sp-card-head">
            <div>
              <h3>Sales by category</h3>
              <p className="sp-sub">Real Item.category values; blank categories appear as Uncategorised</p>
            </div>
          </div>
          <p className="sp-empty-line">No categorised sales yet.</p>
        </div>
      </div>
    </>
  );
}

export function SalesPerformanceView({ data, drillKey }: { data: SalesPerformancePageData; drillKey?: string }) {
  const { model, asOfLabel } = data;
  const empty = model.empty;
  const drill = drillKey ? model.drills[drillKey] : undefined;
  const backHref = href(model.period.key, model.selectedCategory);

  return (
    <div className="sp-dashboard">
      <div className="sp-head">
        <h1>Sales Performance</h1>
        <p className="sp-as-of">As of {asOfLabel}</p>
      </div>
      <FilterBar model={model} />

      {drill ? (
        <DrillTable drill={drill} asOfLabel={asOfLabel} backHref={backHref} />
      ) : empty ? (
        <DashboardEmptyState model={model} asOfLabel={asOfLabel} />
      ) : (
        <>
          {model.zeroResult ? (
            <div className="sp-card sp-zero">
              <h2>No records match these filters.</h2>
              <p>
                Nothing dated in this period and category, so the period figures are empty. Receivables, open quotes
                and order stages below are as of today and still shown.
              </p>
              <Link className="sp-btn" href="/sales-performance">
                Clear filters
              </Link>
            </div>
          ) : null}
          <Dashboard data={data} />
        </>
      )}

      <footer className="sp-footnote">
        <p>Amounts in Philippine pesos (₱), non-VAT basis. Sales counts confirmed sales orders only.</p>
        <p>Each figure opens the records behind it. Totals match their record lists as of the timestamp above.</p>
        <p>
          Not shown: target attainment, customer mix, customer-type filter, and stage aging and conversion. The ERP has no
          sales-target setting, no confirmed government/private customer-type field, and no per-stage history. Margin excludes
          lines with no recorded cost. Category labels come from live Item.category values; blank categories appear as
          Uncategorised.
        </p>
      </footer>
    </div>
  );
}

function Dashboard({ data }: { data: SalesPerformancePageData }) {
  const { model, graceDays } = data;
  const { kpis, period, selectedCategory } = model;
  const catQuery = selectedCategory;

  const salesMtdHas = kpis.salesMtd.count > 0;
  const salesYtdHas = kpis.salesYtd.count > 0;
  const invoicedHas = kpis.invoiced.count > 0;
  const collectedHas = kpis.collected.count > 0;
  const arOpenHas = kpis.arOutstanding.count > 0;
  const arOverdueHas = kpis.arOverdue.count > 0;
  const marginHas = !kpis.margin.restricted && kpis.margin.pct !== null;

  const top = model.customers.top;
  const topSum = sumAmounts(top, "amount");
  const topAllLabel =
    top.length > 0
      ? `Top ${top.length} total ${peso(topSum)} of ${peso(model.customers.totalAmount)}`
      : "No confirmed sales orders in this period.";

  const openQ = model.openQuotes;
  const openQTopSum = sumAmounts(openQ.top, "amount");
  const openQFoot =
    openQ.count > 0
      ? `${openQ.top.length} soonest of ${countLabel(openQ.count, "open quote")} · ${peso(openQTopSum)} shown of ${peso(openQ.totalAmount)} open in total`
      : "No open quotes right now.";

  const od = model.overdue;
  const odSum = sumAmounts(od.top, "balance");
  const odFoot = od.count > 0 ? `Top ${od.top.length} overdue total ${peso(odSum)} of ${peso(od.totalAmount)} overdue` : "No overdue invoices.";

  const monthly = model.monthly;
  const monthlySum = sumAmounts(monthly.months, "amount");
  const priorSum = sumAmounts(
    monthly.months.map((m) => ({ amount: m.priorAmount ?? "0.00" })),
    "amount",
  );
  const maxMonthly = Math.max(
    ...monthly.months.map((m) => Math.max(Number(m.amount), Number(m.priorAmount ?? 0))),
    0,
  );
  const axis = niceAxis(maxMonthly);
  const activeMonthRows = monthly.months.filter((m) => m.orders > 0);

  const cats = model.categories.rows;
  const maxCat = Math.max(...cats.map((c) => Number(c.amount)), 0);
  const lifecycle = model.lifecycle;

  return (
    <>
      <div className="sp-band">
        <h2>Confirmed sales orders</h2>
        <p>Sales counts confirmed sales orders only.</p>
      </div>
      <div className="sp-primary-grid">
        {salesMtdHas ? (
          <Link className="sp-card sp-kpi" href={href(period.key, catQuery, "sales-mtd")} data-metric="sales_mtd">
            <p className="sp-kpi-title">Sales this month</p>
            <p className="sp-kpi-value">{peso(kpis.salesMtd.amount)}</p>
            <p className="sp-kpi-note">Confirmed sales orders dated {model.mtdRangeLabel}</p>
            <p className="sp-kpi-count">{countLabel(kpis.salesMtd.count, "confirmed order")}</p>
            <p className="sp-filter-note">Not filtered by category</p>
            <span className="sp-kpi-link">View orders →</span>
          </Link>
        ) : (
          <div className="sp-card sp-kpi" data-metric="sales_mtd">
            <p className="sp-kpi-title">Sales this month</p>
            <p className="sp-absence-title">No confirmed sales orders this month.</p>
            <p className="sp-kpi-note">New orders will appear here once they are confirmed.</p>
            <p className="sp-filter-note">Not filtered by category</p>
          </div>
        )}
        {salesYtdHas ? (
          <Link className="sp-card sp-kpi" href={href(period.key, catQuery, "sales-ytd")} data-metric="sales_ytd">
            <p className="sp-kpi-title">Sales year to date</p>
            <p className="sp-kpi-value">{peso(kpis.salesYtd.amount)}</p>
            <p className="sp-kpi-note">Confirmed sales orders dated {model.ytdRangeLabel}</p>
            <p className="sp-kpi-count">{countLabel(kpis.salesYtd.count, "confirmed order")}</p>
            <p className="sp-filter-note">Not filtered by category</p>
            <span className="sp-kpi-link">View orders →</span>
          </Link>
        ) : (
          <div className="sp-card sp-kpi" data-metric="sales_ytd">
            <p className="sp-kpi-title">Sales year to date</p>
            <p className="sp-absence-title">No confirmed sales orders yet.</p>
            <p className="sp-kpi-note">New orders will appear here once they are confirmed.</p>
            <p className="sp-filter-note">Not filtered by category</p>
          </div>
        )}
      </div>

      <div className="sp-band">
        <h2>Invoiced, collected and receivables</h2>
        <p>These are not sales. They count their own documents.</p>
      </div>
      <div className="sp-support-grid">
        {invoicedHas ? (
          <Link className="sp-card sp-support-card" href={href(period.key, catQuery, "invoiced")} data-metric="invoiced">
            <p className="sp-kpi-title">Invoiced</p>
            <p className="sp-support-value">{peso(kpis.invoiced.amount)}</p>
            <p className="sp-kpi-note">Sales invoices dated in this period.</p>
            <p className="sp-filter-note">Not filtered by category</p>
            <span className="sp-kpi-link">View invoices →</span>
          </Link>
        ) : (
          <div className="sp-card sp-support-card" data-metric="invoiced">
            <p className="sp-kpi-title">Invoiced</p>
            <p className="sp-absence-title">No invoices in this period.</p>
            <p className="sp-kpi-note">Sales invoices dated in this period.</p>
            <p className="sp-filter-note">Not filtered by category</p>
          </div>
        )}
        {collectedHas ? (
          <Link className="sp-card sp-support-card" href={href(period.key, catQuery, "collected")} data-metric="collected">
            <p className="sp-kpi-title">Collected</p>
            <p className="sp-support-value">{peso(kpis.collected.amount)}</p>
            <p className="sp-kpi-note">Official receipts dated in this period.</p>
            <p className="sp-filter-note">Not filtered by category</p>
            <span className="sp-kpi-link">View receipts →</span>
          </Link>
        ) : (
          <div className="sp-card sp-support-card" data-metric="collected">
            <p className="sp-kpi-title">Collected</p>
            <p className="sp-absence-title">No receipts in this period.</p>
            <p className="sp-kpi-note">Official receipts dated in this period.</p>
            <p className="sp-filter-note">Not filtered by category</p>
          </div>
        )}
        {kpis.margin.restricted ? (
          <div className="sp-card sp-support-card" data-metric="gross_margin">
            <p className="sp-kpi-title">Gross margin</p>
            <p className="sp-absence-title">Cost data is restricted for your role.</p>
            <p className="sp-kpi-note">Margin is only shown to users who can see costs.</p>
            {selectedCategory !== "all" ? <p className="sp-filter-note">Filtered by category</p> : null}
          </div>
        ) : marginHas ? (
          <Link className="sp-card sp-support-card" href={href(period.key, catQuery, "margin")} data-metric="gross_margin">
            <p className="sp-kpi-title">Gross margin</p>
            <p className="sp-support-value">{kpis.margin.pct}</p>
            <p className="sp-kpi-note">
              Margin based on {peso(kpis.margin.costedSales)} of {peso(kpis.margin.totalSales)} in confirmed sales with cost
              recorded.
            </p>
            {selectedCategory !== "all" ? <p className="sp-filter-note">Filtered by category</p> : null}
            <span className="sp-kpi-link">View costed lines →</span>
          </Link>
        ) : (
          <div className="sp-card sp-support-card" data-metric="gross_margin">
            <p className="sp-kpi-title">Gross margin</p>
            <p className="sp-absence-title">No cost data yet</p>
            <p className="sp-kpi-note">Margin appears once item cost is recorded on sales lines.</p>
            {selectedCategory !== "all" ? <p className="sp-filter-note">Filtered by category</p> : null}
          </div>
        )}
        {arOpenHas ? (
          <Link className="sp-card sp-support-card" href={href(period.key, catQuery, "ar-outstanding")} data-metric="ar_outstanding">
            <p className="sp-kpi-title">AR outstanding</p>
            <p className="sp-support-value">{peso(kpis.arOutstanding.amount)}</p>
            <p className="sp-kpi-note">Unpaid invoice balances as of {model.asOfYmd}.</p>
            <p className="sp-filter-note">Not filtered by category</p>
            <span className="sp-kpi-link">View open invoices →</span>
          </Link>
        ) : (
          <div className="sp-card sp-support-card" data-metric="ar_outstanding">
            <p className="sp-kpi-title">AR outstanding</p>
            <p className="sp-absence-title">Nothing outstanding.</p>
            <p className="sp-kpi-note">Unpaid invoice balances as of today.</p>
            <p className="sp-filter-note">Not filtered by category</p>
          </div>
        )}
        {arOverdueHas ? (
          <Link className="sp-card sp-support-card" href={href(period.key, catQuery, "ar-overdue")} data-metric="ar_overdue">
            <p className="sp-kpi-title">AR overdue</p>
            <p className="sp-support-value">{peso(kpis.arOverdue.amount)}</p>
            <p className="sp-kpi-note">
              Past due date, private customers; government billings are not aged overdue.
            </p>
            <p className="sp-filter-note">Not filtered by category</p>
            <span className="sp-kpi-link">View overdue invoices →</span>
          </Link>
        ) : (
          <div className="sp-card sp-support-card" data-metric="ar_overdue">
            <p className="sp-kpi-title">AR overdue</p>
            <p className="sp-absence-title">No overdue invoices.</p>
            <p className="sp-kpi-note">Past due date, private customers; government billings are not aged overdue.</p>
            <p className="sp-filter-note">Not filtered by category</p>
          </div>
        )}
      </div>

      <div className="sp-card sp-life-head" style={{ marginTop: 16 }} data-metric="lifecycle">
        <h2>Where orders are now</h2>
        <p className="sp-life-sub">
          Each order appears once, at the stage it is in today. Stage amounts are not added together. As-of snapshot, not
          period-filtered.
        </p>
        <p className="sp-filter-note">Not filtered by category</p>
        <div className="sp-life-grid">
          {lifecycle.stages.map((stage, idx) => (
            <Fragment key={stage.key}>
              {idx > 0 ? (
                <span className="sp-life-sep" aria-hidden="true">
                  ›
                </span>
              ) : null}
              <Link className="sp-life-cell" href={href(period.key, catQuery, `stage-${stage.key}`)} data-metric={`lifecycle_${stage.key}`}>
                <span className="sp-life-name">{stage.label}</span>
                <span className="sp-life-count">
                  {stage.key === "quote_sent" ? countLabel(stage.count, "quote") : countLabel(stage.count, "order")}
                </span>
                <span className="sp-life-amount">{stage.count > 0 ? peso(stage.amount) : "—"}</span>
              </Link>
            </Fragment>
          ))}
        </div>
      </div>

      <div className="sp-band">
        <h2>Tables</h2>
      </div>
      <div className="sp-tables-grid">
        <div className="sp-card sp-table-card sp-span-5" data-metric="top_customers">
          <div className="sp-card-head">
            <div>
              <h3>Top customers by sales</h3>
              <p className="sp-sub">
                Confirmed sales orders dated {period.rangeLabel}
                {selectedCategory !== "all" ? ` · ${model.selectedCategoryLabel}` : ""}
              </p>
              <p className="sp-table-meta">
                {countLabel(model.customers.count, "customer")} bought in this period
              </p>
            </div>
            {top.length > 0 ? (
              <Link className="sp-link sp-view-all" href={href(period.key, catQuery, "top-customers")}>
                View all →
              </Link>
            ) : null}
          </div>
          {top.length === 0 ? (
            <p className="sp-empty-line">No confirmed sales orders in this period.</p>
          ) : (
            <div className="sp-table-wrap">
              <table className="sp-table">
                <caption className="sp-sr">Top customers by confirmed sales</caption>
                <thead>
                  <tr>
                    <th scope="col" className="sp-num">
                      #
                    </th>
                    <th scope="col">Customer</th>
                    <th scope="col" className="sp-num">
                      Confirmed sales (₱)
                    </th>
                    <th scope="col" className="sp-num">
                      Share
                    </th>
                    <th scope="col" className="sp-num">
                      Orders
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {top.map((c) => (
                    <tr key={c.customerId}>
                      <td className="sp-num sp-nw" data-label="#">
                        {c.rank}
                      </td>
                      <td className="sp-primary-cell" data-label="Customer">
                        <Link className="sp-row-link" href={c.href}>
                          {c.customerName}
                        </Link>
                      </td>
                      <td className="sp-num" data-label="Confirmed sales (₱)">
                        {peso(c.amount)}
                      </td>
                      <td className="sp-num" data-label="Share">
                        {c.share}
                      </td>
                      <td className="sp-num" data-label="Orders">
                        {c.orders}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={5}>{topAllLabel}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>

        <div className="sp-card sp-table-card sp-span-7" data-metric="open_quotes">
          <div className="sp-card-head">
            <div>
              <h3>Open quotes nearing close</h3>
              <p className="sp-sub">Open quotes by Quote.validUntil · days left from {model.asOfYmd}</p>
              <p className="sp-filter-note">Not filtered by category</p>
            </div>
            {openQ.count > 0 ? (
              <Link className="sp-link sp-view-all" href={href(period.key, catQuery, "open-quotes")}>
                View all →
              </Link>
            ) : null}
          </div>
          {openQ.top.length === 0 ? (
            <p className="sp-empty-line">No open quotes right now.</p>
          ) : (
            <div className="sp-table-wrap">
              <table className="sp-table sp-quotes-table">
                <caption className="sp-sr">Open quotes nearing close</caption>
                <thead>
                  <tr>
                    <th scope="col">Quote no.</th>
                    <th scope="col">Customer</th>
                    <th scope="col">Date sent</th>
                    <th scope="col">Valid until</th>
                    <th scope="col" className="sp-num">
                      Days left
                    </th>
                    <th scope="col" className="sp-num">
                      Amount (₱)
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {openQ.top.map((q) => (
                    <tr key={q.id}>
                      <td className="sp-primary-cell sp-nw" data-label="Quote no.">
                        <Link className="sp-row-link" href={q.href}>
                          {q.number}
                        </Link>
                      </td>
                      <td data-label="Customer">{q.customerName}</td>
                      <td className="sp-nw" data-label="Date sent">
                        {q.dateYmd}
                      </td>
                      <td className="sp-nw" data-label="Valid until">
                        {q.validUntilYmd}
                      </td>
                      <td className="sp-num" data-label="Days left">
                        {countLabel(q.daysLeft, "day")}
                      </td>
                      <td className="sp-num" data-label="Amount (₱)">
                        {peso(q.amount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={6}>{openQFoot}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>

        <div className="sp-card sp-table-card sp-span-12" data-metric="overdue_invoices">
          <div className="sp-card-head">
            <div>
              <h3>Overdue invoices</h3>
              <p className="sp-sub">
                Unpaid private-customer balances past Billing.dueDate · grace period {graceDays} {graceDays === 1 ? "day" : "days"} ·
                government billings excluded · as of {model.asOfYmd}
              </p>
              <p className="sp-filter-note">Not filtered by category</p>
            </div>
            {od.count > 0 ? (
              <Link className="sp-link sp-view-all" href={href(period.key, catQuery, "overdue-invoices")}>
                View all →
              </Link>
            ) : null}
          </div>
          {od.top.length === 0 ? (
            <p className="sp-empty-line">No overdue invoices.</p>
          ) : (
            <div className="sp-table-wrap">
              <table className="sp-table">
                <caption className="sp-sr">Overdue invoices</caption>
                <thead>
                  <tr>
                    <th scope="col">Invoice no.</th>
                    <th scope="col">Customer</th>
                    <th scope="col">Invoice date</th>
                    <th scope="col">Due date</th>
                    <th scope="col" className="sp-num">
                      Days overdue
                    </th>
                    <th scope="col" className="sp-num">
                      Amount (₱)
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {od.top.map((r) => (
                    <tr key={r.id}>
                      <td className="sp-primary-cell sp-nw" data-label="Invoice no.">
                        <Link className="sp-row-link" href={r.href}>
                          {r.number}
                        </Link>
                      </td>
                      <td data-label="Customer">{r.customerName}</td>
                      <td className="sp-nw" data-label="Invoice date">
                        {r.invoiceDateYmd}
                      </td>
                      <td className="sp-nw" data-label="Due date">
                        {r.dueDateYmd}
                      </td>
                      <td className="sp-num" data-label="Days overdue">
                        {countLabel(r.daysOverdue, "day")}
                      </td>
                      <td className="sp-num" data-label="Amount (₱)">
                        {peso(r.balance)}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={6}>{odFoot}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>
      </div>

      <div className="sp-band">
        <h2>Charts</h2>
      </div>
      <div className="sp-charts-grid">
        <div className="sp-card sp-chart-card sp-span-7" data-metric="monthly_sales">
          {!monthly.lowTrend && monthly.activeMonths > 0 ? (
            <input type="checkbox" id="sp-monthly-table-toggle" className="sp-toggle-input" aria-label="Show monthly sales table" />
          ) : null}
          <div className="sp-card-head">
            <div>
              <h3>Monthly sales vs last year</h3>
              <p className="sp-sub">
                Confirmed sales orders by month · Jan–Dec {monthly.year}
              </p>
              <p className="sp-filter-note">Not filtered by category</p>
            </div>
            {!monthly.lowTrend && monthly.activeMonths > 0 ? (
              <label htmlFor="sp-monthly-table-toggle" className="sp-toggle-btn">
                Table
              </label>
            ) : null}
          </div>
          {monthly.activeMonths === 0 ? (
            <p className="sp-empty-line">No confirmed sales orders yet. No months to plot.</p>
          ) : monthly.lowTrend ? (
            <>
              <p className="sp-chart-note">
                One month of history so far. A trend appears once there are at least two months.
              </p>
              <div className="sp-table-wrap">
                <table className="sp-table">
                  <caption className="sp-sr">Monthly confirmed sales</caption>
                  <thead>
                    <tr>
                      <th scope="col">Month</th>
                      <th scope="col" className="sp-num">
                        Confirmed sales (₱)
                      </th>
                      <th scope="col">Last year</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeMonthRows.map((m) => (
                      <tr key={m.key}>
                        <td className="sp-primary-cell" data-label="Month">
                          {m.fullLabel}
                        </td>
                        <td className="sp-num" data-label="Confirmed sales (₱)">
                          {peso(m.amount)}
                        </td>
                        <td data-label="Last year">{m.hasPrior ? peso(m.priorAmount ?? "0.00") : "No prior-year data"}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td colSpan={3}>
                        Total {peso(monthlySum)} · {countLabel(monthly.activeMonths, "month")} · Year-on-year change needs last
                        year&apos;s figures
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </>
          ) : (
            <>
              <p className="sp-yoy">{monthly.yoyText}</p>
              <div className="sp-legend">
                <span>
                  <i className="sp-swatch is-this" />
                  This year (confirmed sales orders)
                </span>
                <span>
                  <i className="sp-swatch is-prior" />
                  Last year
                </span>
              </div>
              <div className="sp-monthly-chart" role="img" aria-label={`Monthly confirmed sales for ${monthly.year} versus ${monthly.year - 1}`}>
                <div className="sp-yaxis" aria-hidden="true">
                  {axis.ticks.map((t) => (
                    <span key={t}>{axisLabel(t)}</span>
                  ))}
                </div>
                <div className="sp-plot">
                  <div className="sp-gridlines" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                    <i />
                    <i />
                  </div>
                  <div className="sp-bar-groups">
                    {monthly.months.map((m) => {
                      const hThis = Math.min(100, (Number(m.amount) / axis.max) * 100);
                      const hPrior = m.hasPrior ? Math.min(100, (Number(m.priorAmount ?? 0) / axis.max) * 100) : 0;
                      return (
                        <Link
                          key={m.key}
                          className="sp-month-group"
                          href={href(period.key, catQuery, `month-${m.key}`)}
                          aria-label={`${m.fullLabel}: ${peso(m.amount)}, ${countLabel(m.orders, "order")}; last year: ${
                            m.hasPrior ? peso(m.priorAmount ?? "0.00") : "No prior-year data"
                          }`}
                        >
                          <span className="sp-bars">
                            <span className="sp-bar is-this" style={{ height: `${hThis}%` }} />
                            {m.hasPrior ? (
                              <span className="sp-bar is-prior" style={{ height: `${hPrior}%` }} />
                            ) : (
                              <span className="sp-bar-missing" />
                            )}
                          </span>
                          <span className="sp-month-label">{m.label}</span>
                          {!m.hasPrior ? <span className="sp-no-prior">No prior-year data</span> : null}
                        </Link>
                      );
                    })}
                  </div>
                </div>
              </div>
              <div className="sp-table-twin">
                <div className="sp-table-wrap">
                  <table className="sp-table">
                    <caption className="sp-sr">Monthly confirmed sales vs last year</caption>
                    <thead>
                      <tr>
                        <th scope="col">Month</th>
                        <th scope="col" className="sp-num">
                          This year (₱)
                        </th>
                        <th scope="col" className="sp-num">
                          Orders
                        </th>
                        <th scope="col" className="sp-num">
                          Last year (₱)
                        </th>
                        <th scope="col" className="sp-num">
                          Prior-year orders
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {monthly.months.map((m) => (
                        <tr key={m.key}>
                          <td className="sp-primary-cell" data-label="Month">
                            {m.fullLabel}
                          </td>
                          <td className="sp-num" data-label="This year (₱)">
                            {peso(m.amount)}
                          </td>
                          <td className="sp-num" data-label="Orders">
                            {m.orders}
                          </td>
                          <td className="sp-num" data-label="Last year (₱)">
                            {m.hasPrior ? peso(m.priorAmount ?? "0.00") : "No prior-year data"}
                          </td>
                          <td className="sp-num" data-label="Prior-year orders">
                            {m.priorOrders ?? "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr>
                        <td colSpan={5}>
                          This year total {peso(monthlySum)} · prior year (months with data) {peso(priorSum)}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>

        <div className="sp-card sp-chart-card sp-cat-card sp-span-5" data-metric="sales_by_category">
          {cats.length > 0 ? (
            <input type="checkbox" id="sp-cat-table-toggle" className="sp-toggle-input" aria-label="Show sales by category table" />
          ) : null}
          <div className="sp-card-head">
            <div>
              <h3>Sales by category</h3>
              <p className="sp-sub">Real Item.category values; blank categories appear as Uncategorised</p>
            </div>
            {cats.length > 0 ? (
              <label htmlFor="sp-cat-table-toggle" className="sp-toggle-btn">
                Table
              </label>
            ) : null}
          </div>
          {cats.length === 0 ? (
            <p className="sp-empty-line">No categorised sales yet.</p>
          ) : (
            <>
              <div className="sp-cat-bars">
                {cats.map((c) => (
                  <Link key={c.key} className="sp-cat-row" href={href(period.key, c.key, "category")}>
                    <span className="sp-cat-name">
                      {c.label}
                      {c.sublabel ? <span className="sp-cat-sub">{c.sublabel}</span> : null}
                    </span>
                    <span className="sp-cat-track">
                      <span className="sp-cat-fill" style={{ width: `${maxCat > 0 ? (Number(c.amount) / maxCat) * 100 : 0}%` }} />
                    </span>
                    <span className="sp-cat-val">
                      {peso(c.amount)} · {c.share}
                    </span>
                  </Link>
                ))}
              </div>
              <div className="sp-table-twin">
                <div className="sp-table-wrap">
                  <table className="sp-table">
                    <caption className="sp-sr">Sales by category</caption>
                    <thead>
                      <tr>
                        <th scope="col">Category</th>
                        <th scope="col" className="sp-num">
                          Confirmed sales (₱)
                        </th>
                        <th scope="col" className="sp-num">
                          Share
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {cats.map((c) => (
                        <tr key={c.key}>
                          <td className="sp-primary-cell" data-label="Category">
                            {c.label}
                          </td>
                          <td className="sp-num" data-label="Confirmed sales (₱)">
                            {peso(c.amount)}
                          </td>
                          <td className="sp-num" data-label="Share">
                            {c.share}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr>
                        <td colSpan={3}>
                          Total {peso(model.categories.totalAmount)} · shares sum to 100.0%; rounding remainder goes to the
                          largest row
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}
