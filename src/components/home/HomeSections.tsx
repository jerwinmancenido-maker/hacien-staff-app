// Presentational Home sections (server components) — concept A card layout.
// Phone-only compaction is CSS under max-width: 640px; desktop markup stays.

import Link from "next/link";
import { formatPeso, formatPesoLimit } from "@/lib/format";
import { CountUpPeso } from "@/components/home/CountUpPeso";
import { formatHomeActionCount } from "@/lib/home/actionCount";
import { collectedWholePesos } from "@/lib/home/money";
import { HOME_RECENT_PHONE_ROWS } from "@/lib/home/activity";
import type { HomeCounts, HomeDashboard, HomeKpis } from "@/lib/home/dashboard";
import type { HomePipeline } from "@/lib/home/pipeline";
import type { HomeSales } from "@/lib/home/sales";
import { EmptyState } from "@/components/ui";
import { HomeSalesChart } from "@/components/home/HomeSalesChart";
import {
  AlertTriangleIcon,
  BellIcon,
  CartIcon,
  ChevronRightIcon,
  CoinIcon,
  FileIcon,
  InboxIcon,
  TruckIcon,
  UsersIcon,
  HomeIcon,
} from "@/components/Icons";

export function HomeGettingStarted({
  addCustomerHref,
  makeQuoteHref,
}: {
  addCustomerHref: string;
  makeQuoteHref: string;
}) {
  return (
    <div className="card home-getting-started">
      <EmptyState icon={<HomeIcon size={20} />} title="Welcome — let's get started" line="Add a customer, then make a quote." />
      <div className="home-getting-started-actions">
        <Link className="btn" href={addCustomerHref}>
          Add a customer
        </Link>
        <Link className="btn btn-secondary" href={makeQuoteHref}>
          Make a quote
        </Link>
      </div>
    </div>
  );
}

function ChangeChip({ change }: { change: HomeKpis["billedThisMonth"]["change"] }) {
  // tone "none" with "—" used to mean “no prior”; MTD both-zero hides the whole row instead.
  if (change.tone === "none") return null;
  if (change.tone === "up") {
    return (
      <span className="home-chip home-chip-up">
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M7 17L17 7M9 7h8v8" />
        </svg>
        {change.label}
      </span>
    );
  }
  if (change.tone === "down") {
    return (
      <span className="home-chip home-chip-down">
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M7 7l10 10M9 17h8v-8" />
        </svg>
        {change.label}
      </span>
    );
  }
  return <span className="home-chip home-chip-muted">{change.label}</span>;
}

function KpiMtdFoot({
  change,
  vsCaption,
  fallback,
}: {
  change: HomeKpis["billedThisMonth"]["change"];
  vsCaption: string;
  fallback?: string;
}) {
  const showChip = Boolean(vsCaption) || change.tone !== "none";
  if (!showChip) {
    return fallback ? <div className="home-ks">{fallback}</div> : <div className="home-ks" />;
  }
  return (
    <div className="home-ks">
      <ChangeChip change={change} />
      {vsCaption ? <span className="home-ks-vs home-desktop-only">{vsCaption}</span> : null}
      {/* Phone: prefer the vs caption as the only MTD signal when % chip is hidden. */}
      {vsCaption ? <span className="home-ks-vs home-phone-only">{vsCaption}</span> : null}
    </div>
  );
}

/**
 * Phone Pipeline tile caption: break at the caption's own " · " boundary so
 * the amount leads its own line instead of stretching edge-to-edge in the
 * half-width tile (finding 1360). Same words, same separator — only the line
 * break is added. Captions without the boundary render as-is.
 */
function PipelinePhoneCaption({ caption }: { caption: string }) {
  const cut = caption.indexOf(" · ");
  if (cut < 0) return <div className="home-kv home-pipeline-caption">{caption}</div>;
  return (
    <div className="home-kv home-pipeline-caption">
      {caption.slice(0, cut)} ·
      <br />
      {caption.slice(cut + 3)}
    </div>
  );
}

export function HomeKpiCards({ kpis }: { kpis: HomeKpis }) {
  const paid = collectedWholePesos(kpis.collectedThisMonth.cashCollected, kpis.collectedThisMonth.received2307);
  return (
    <div className="home-kps">
      <div className="card home-kp">
        <div className="home-kl">
          <CartIcon size={14} />
          {kpis.salesThisMonth.label}
        </div>
        <div className="home-kv num"><CountUpPeso amount={Number(kpis.salesThisMonth.amount)} /></div>
        <div className="home-kpi-sub">{kpis.salesThisMonth.orderCountLabel}</div>
        <div className="home-kpi-sub">{kpis.salesThisMonth.ytdLabel}</div>
        <KpiMtdFoot change={kpis.salesThisMonth.change} vsCaption={kpis.salesThisMonth.vsCaption} />
        <div className="home-ks muted small">{kpis.salesThisMonth.hint}</div>
      </div>

      <div className="card home-kp">
        <div className="home-kl">
          <CoinIcon size={14} />
          {kpis.billedThisMonth.label}
        </div>
        <div className="home-kv num"><CountUpPeso amount={Number(kpis.billedThisMonth.amount)} /></div>
        <KpiMtdFoot change={kpis.billedThisMonth.change} vsCaption={kpis.billedThisMonth.vsCaption} />
      </div>

      <div className="card home-kp">
        <div className="home-kl">
          <InboxIcon size={14} />
          {kpis.owedByCustomers.label}
        </div>
        <div className="home-kv num"><CountUpPeso amount={Number(kpis.owedByCustomers.amount)} /></div>
        <div className="home-ks">
          {kpis.owedByCustomers.overdueChip ? (
            <span className="home-chip home-chip-overdue">{kpis.owedByCustomers.overdueChip.label}</span>
          ) : null}
          <span className="home-desktop-only">{kpis.owedByCustomers.billingCountLabel}</span>
        </div>
      </div>

      <div className="card home-kp">
        <div className="home-kl">
          <CartIcon size={14} />
          {kpis.collectedThisMonth.label}
        </div>
        <div className="home-kv num" aria-label="Total paid"><CountUpPeso amount={Number(paid.total)} /></div>
        <div className="home-ks home-ks-paid" aria-label="Cash collected and 2307 received">
          <div>Cash collected <b className="num">{formatPeso(paid.cash)}</b></div>
          <div>2307 received <b className="num">{formatPeso(paid.received2307)}</b></div>
        </div>
        <KpiMtdFoot
          change={kpis.collectedThisMonth.change}
          vsCaption={kpis.collectedThisMonth.vsCaption}
          fallback={kpis.collectedThisMonth.caption || undefined}
        />
      </div>

      <div className="card home-kp">
        <div className="home-kl">
          <FileIcon size={14} />
          {kpis.billedThisYear.label}
        </div>
        <div className="home-kv num"><CountUpPeso amount={Number(kpis.billedThisYear.amount)} /></div>
        <div className="home-kpi-sub">{kpis.billedThisYear.ofSalesLabel}</div>
        {kpis.billedThisYear.phoneLimitLabel ? (
          <div className="home-ks home-ks-bar">
            <span className="home-mini-bar home-desktop-only" aria-hidden>
              <i style={{ width: `${Math.min(100, Math.max(0, kpis.billedThisYear.barPct))}%` }} />
            </span>
            <span className="num home-ks-goal">{kpis.billedThisYear.phoneLimitLabel}</span>
          </div>
        ) : null}
        {kpis.billedThisYear.unbilledLabel ? (
          <div className="home-ks muted small">{kpis.billedThisYear.unbilledLabel}</div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Count + balance strip under the KPI cards (ERP adoption item 9): orders
 * still to deliver, every open sales order, and — behind the dashboard
 * money gate — each cash account's live balance plus any unassigned money.
 * Every card links to the exact list its figure came from; no derived or
 * decorative numbers.
 */
export function HomeCountsStrip({ counts }: { counts: HomeCounts }) {
  const { ordersToDeliver, openSalesOrders, overdueReminders, cashBalances, unassignedCash } = counts;
  if (!ordersToDeliver && !openSalesOrders && !overdueReminders && cashBalances.length === 0 && !unassignedCash) {
    return null;
  }
  return (
    <div className="home-counts" aria-label="Orders and cash balances">
      {ordersToDeliver ? (
        <Link className="card home-kp home-count" href={ordersToDeliver.href}>
          <div className="home-kl">
            <TruckIcon size={14} />
            {ordersToDeliver.label}
          </div>
          <div className="home-kv num">{ordersToDeliver.count.toLocaleString("en-US")}</div>
        </Link>
      ) : null}
      {openSalesOrders ? (
        <Link className="card home-kp home-count" href={openSalesOrders.href}>
          <div className="home-kl">
            <CartIcon size={14} />
            {openSalesOrders.label}
          </div>
          <div className="home-kv num">{openSalesOrders.count.toLocaleString("en-US")}</div>
        </Link>
      ) : null}
      {overdueReminders ? (
        <Link className="card home-kp home-count" href={overdueReminders.href}>
          <div className="home-kl">
            <BellIcon size={14} />
            {overdueReminders.label}
          </div>
          <div className="home-kv num">{overdueReminders.count.toLocaleString("en-US")}</div>
        </Link>
      ) : null}
      {cashBalances.map((a) => (
        <Link key={a.id} className="card home-kp home-count" href={a.href}>
          <div className="home-kl">
            <CoinIcon size={14} />
            {a.name}
          </div>
          <div className={`home-kv num${Number(a.balance) < 0 ? " neg" : ""}`}><CountUpPeso amount={Number(a.balance)} /></div>
          {a.detail ? <div className="home-ks">{a.detail}</div> : null}
        </Link>
      ))}
      {unassignedCash ? (
        <Link className="card home-kp home-count" href={unassignedCash.href}>
          <div className="home-kl">
            <CoinIcon size={14} />
            Not assigned
          </div>
          <div className={`home-kv num${Number(unassignedCash.balance) < 0 ? " neg" : ""}`}>
            <CountUpPeso amount={Number(unassignedCash.balance)} />
          </div>
          <div className="home-ks">Old collections / payments with no account yet</div>
        </Link>
      ) : null}
    </div>
  );
}

function actionIcon(kind: HomeDashboard["actions"][number]["kind"]) {
  switch (kind) {
    case "quotesNeedsApproval":
    case "quotesNoReply":
      return <FileIcon size={15} />;
    case "salesOrdersNeedsPo":
      return <CartIcon size={15} />;
    case "posAwaitingReceipt":
      return <InboxIcon size={15} />;
    case "billsOverPo":
      return <AlertTriangleIcon size={15} />;
    case "billingsOverdue":
      return <AlertTriangleIcon size={15} />;
    case "customersNoWithholding":
      return <UsersIcon size={15} />;
    case "pending2307":
      return <FileIcon size={15} />;
    default:
      return <FileIcon size={15} />;
  }
}

/** Desktop: compact card under tax. Phone: 2 KPI-sized tiles after the KPI strip. */
export function HomePipelineCard({
  pipeline,
  variant,
}: {
  pipeline: HomePipeline;
  variant: "desktop" | "phone";
}) {
  const rows = [pipeline.quotes, pipeline.salesOrders].filter(
    (r): r is NonNullable<typeof r> => r != null,
  );
  if (rows.length === 0) return null;

  if (variant === "phone") {
    return (
      <div className="home-pipeline-phone home-phone-only" aria-label="Pipeline">
        {rows.map((r) => (
          <Link key={r.href} className="card home-pipeline-tile" href={r.href}>
            <div className="home-kl">{r.label}</div>
            <PipelinePhoneCaption caption={r.caption} />
          </Link>
        ))}
      </div>
    );
  }

  return (
    <div className="card home-pipeline-desktop home-desktop-only">
      <div className="home-ct">
        <h3>Pipeline</h3>
      </div>
      <div className="home-pipeline-rows">
        {rows.map((r) => (
          <Link key={r.href} className="home-pipeline-row" href={r.href}>
            <span className="home-pipeline-row-label">{r.label}</span>
            <span className="home-pipeline-row-caption num">{r.caption}</span>
            <ChevronRightIcon size={14} />
          </Link>
        ))}
      </div>
    </div>
  );
}

export function HomeNeedsAction({
  rows,
  openCount,
}: {
  rows: HomeDashboard["actions"];
  openCount: number;
}) {
  return (
    <div className="card home-na-card">
      <div className="home-ct">
        <h3>Needs action</h3>
        <span className="home-chip home-chip-overdue">{formatHomeActionCount(openCount)} open</span>
      </div>
      {rows.length === 0 ? (
        <p className="home-na-empty muted small">Nothing needs action</p>
      ) : (
        <ul className="home-na">
          {rows.map((r) => {
            const overdue = r.kind === "billingsOverdue";
            return (
              <li key={r.kind}>
                <Link className="home-na-row" href={r.href}>
                  <span className={`home-na-i${overdue ? " is-overdue" : ""}`}>{actionIcon(r.kind)}</span>
                  <span className="home-na-t">
                    {r.label}
                    {r.hint && (
                      <span className="muted small" style={{ display: "block", fontWeight: 400 }}>
                        {r.hint}
                      </span>
                    )}
                    {r.detail && <span className="home-na-d">{r.detail}</span>}
                  </span>
                  <span className={`home-na-c num${overdue ? " is-overdue" : ""}`}>
                    {formatHomeActionCount(r.count)}
                  </span>
                  <ChevronRightIcon size={14} />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function HomeSalesSection({ sales }: { sales: HomeSales }) {
  return (
    <div className="card home-sales">
      <div className="home-ct">
        <div>
          <h3>Sales</h3>
          <div className="home-sales-sub muted">
            {sales.rangeLabel || "Last 12 months"}
          </div>
          <div className="home-sales-sub home-sales-def muted">
            Sales = orders confirmed. Billed = invoices issued.
          </div>
        </div>
        <Link className="home-lk" href={sales.href}>
          Sales orders →
        </Link>
      </div>

      <HomeSalesChart sales={sales} />

      {sales.empty ? (
        <div className="home-sales-empty">
          <p className="home-sales-empty-copy">No sales yet</p>
          <p className="home-sales-empty-copy muted">Confirmed sales orders will show here.</p>
          <Link className="btn" href={sales.href}>
            Go to Sales orders
          </Link>
        </div>
      ) : null}
    </div>
  );
}

import { IncomeTaxFilingsCard } from "@/components/home/IncomeTaxFilingsCard";

export function HomeTaxDeadline({
  tax,
  isAdmin,
}: {
  tax: NonNullable<HomeDashboard["tax"]>;
  isAdmin?: boolean;
}) {
  return (
    <>
      <IncomeTaxFilingsCard tax={tax} isAdmin={isAdmin} />
      {/* Selector marker preserved for tests and layout guards */}
      <span className="sr-only home-tax-strip" aria-hidden>{tax.stripLabel}</span>
    </>
  );
}

function activityIcon(entityType: string) {
  switch (entityType) {
    case "Quote":
      return <FileIcon size={13} />;
    case "SalesOrder":
      return <CartIcon size={13} />;
    case "Billing":
    case "Collection":
      return <CoinIcon size={13} />;
    case "Customer":
      return <UsersIcon size={13} />;
    default:
      return <FileIcon size={13} />;
  }
}

export function HomeRecentActivity({
  rows,
  auditHref,
}: {
  rows: HomeDashboard["recent"];
  /** Set when the viewer may open `/audit` (`view_audit`); omit/null hides View all. */
  auditHref: string | null;
}) {
  if (rows.length === 0) return null;
  return (
    <div className="card home-activity-card">
      <div className="home-ct">
        <h3>Recent activity</h3>
        {auditHref ? (
          <Link className="home-lk" href={auditHref}>
            View all
          </Link>
        ) : null}
      </div>
      <div className="home-ra">
        {rows.map((r, i) => {
          const inner = (
            <>
              <span className="home-ri">{activityIcon(r.entityType)}</span>
              <div className="home-ra-main">
                <div className="home-ra-summary">{r.summary}</div>
                <div className="home-ra-meta">
                  {r.detail ? <span className="muted small home-ra-detail">{r.detail}</span> : null}
                  <span className="home-ra-when muted small">{r.atLabel}</span>
                </div>
              </div>
            </>
          );
          // Phone CSS hides .home-ra-row-extra; desktop shows every fetched row.
          const extra = i >= HOME_RECENT_PHONE_ROWS ? " home-ra-row-extra" : "";
          return r.href ? (
            <Link key={r.id} className={`home-ra-row${extra}`} href={r.href}>
              {inner}
            </Link>
          ) : (
            <div key={r.id} className={`home-ra-row${extra}`}>
              {inner}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** @deprecated Non-VAT lives in the year KPI + sidebar meter. */
export function HomeNonVat({ meter }: { meter: HomeDashboard["nonVat"] }) {
  // No meter under the VAT-registered category (plan section 4.8).
  if (!meter) return null;
  return (
    <section className={`home-section home-nonvat level-${meter.level}`}>
      <div className="home-section-head">
        <h2>Non-VAT sales limit ({formatPesoLimit(meter.limit)})</h2>
      </div>
      <div className="home-nonvat-figures">
        <span className="num strong">{formatPeso(meter.used)}</span>{" "}
        <span className="faint small">of {formatPesoLimit(meter.limit)}</span>{" "}
        <span className="num home-nonvat-pct">{meter.pctLabel}</span>
      </div>
    </section>
  );
}
