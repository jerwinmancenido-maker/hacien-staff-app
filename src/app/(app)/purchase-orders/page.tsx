import Link from "next/link";
import { requirePagePermission } from "@/lib/auth/current-user";
import { canSeeCosts } from "@/lib/permissions";
import { listPurchaseOrdersView, PO_STATUSES } from "@/lib/purchasing/views";
import { PO_STATUS_LABELS, type PoStatus } from "@/lib/purchasing/status";
import { formatPeso } from "@/lib/format";
import { DataTable } from "@/components/DataTable";
import { ProgressBars } from "@/components/ProgressBars";
import { Chip, EmptyState, PageHeader, PrimaryCell } from "@/components/ui";
import { PlusIcon, SearchIcon, BoxIcon } from "@/components/Icons";
import { SearchSubmitHint } from "@/components/SearchSubmitHint";
import { day, PoStatusChip } from "@/components/purchasing/PoParts";
import { listBusinesses } from "@/lib/services/businesses";
import { ListScrollRestore } from "@/components/ListScrollRestore";

type Search = { q?: string; status?: string; billedOver?: string; business?: string };

function href(s: Search, patch: Partial<Search>) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...s, ...patch })) if (v) p.set(k, v);
  const qs = p.toString();
  return `/purchase-orders${qs ? `?${qs}` : ""}`;
}

export default async function PurchaseOrdersPage({ searchParams }: { searchParams: Promise<Search> }) {
  // Audit F: every viewer can list POs; money stays cost-only.
  const user = await requirePagePermission("view");
  const withCosts = canSeeCosts(user);
  const s = await searchParams;
  const billedOver = s.billedOver === "1" && withCosts;
  const status = PO_STATUSES.includes(s.status as PoStatus) ? (s.status as PoStatus) : undefined;
  const businesses = await listBusinesses();
  const business =
    s.business === "own" || businesses.some((b) => b.id === s.business) ? s.business : undefined;
  const pos = await listPurchaseOrdersView({ q: s.q, status, billedOver: billedOver || undefined, businessId: business }, user);
  const filtered = !!(s.q || status || billedOver || business);

  return (
    <>
      <ListScrollRestore />
      <PageHeader
        title="Purchase Orders"
        subtitle="Purchase orders to suppliers. Create them from a sales order, or a standalone PO."
        actions={
          user.isAdmin && withCosts && (
            <Link className="btn" href="/purchase-orders/new">
              <PlusIcon /> New standalone PO
            </Link>
          )
        }
      />
      <div className="toolbar">
        <form className="search-pill" action="/purchase-orders" role="search">
          <SearchIcon />
          <label htmlFor="q" className="sr-only">
            Search by PO number, supplier or SO number
          </label>
          <input id="q" name="q" defaultValue={s.q} placeholder="Search PO, supplier, SO no." />
          {status && <input type="hidden" name="status" value={status} />}
        </form>
        <SearchSubmitHint />
        <Link
          className={`filter-chip${!status && !billedOver ? " active" : ""}`}
          href={href(s, { status: undefined, billedOver: undefined })}
        >
          All
        </Link>
        {PO_STATUSES.map((t) => (
          <Link
            key={t}
            className={`filter-chip${status === t && !billedOver ? " active" : ""}`}
            href={href(s, { status: t, billedOver: undefined })}
          >
            {PO_STATUS_LABELS[t]}
          </Link>
        ))}
        {withCosts && (
          <Link
            className={`filter-chip${billedOver ? " active" : ""}`}
            href={href(s, { status: undefined, billedOver: "1" })}
          >
            Bills over PO amount
          </Link>
        )}
      </div>
      {businesses.length > 0 && (
        <div className="toolbar" style={{ marginTop: 6 }}>
          <span className="small faint">Business:</span>
          <Link className={`filter-chip${!business ? " active" : ""}`} href={href(s, { business: undefined })}>
            All
          </Link>
          <Link className={`filter-chip${business === "own" ? " active" : ""}`} href={href(s, { business: "own" })}>
            Own company
          </Link>
          {businesses.filter((b) => b.active || b.id === business).map((b) => (
            <Link key={b.id} className={`filter-chip${business === b.id ? " active" : ""}`} href={href(s, { business: b.id })}>
              {b.shortLabel}
            </Link>
          ))}
        </div>
      )}
      {pos.length === 0 ? (
        <div className="card">
          {filtered ? (
            <EmptyState icon={<BoxIcon size={20} />} title="No matches" line="Try another number or supplier, or clear the filter." />
          ) : (
            <EmptyState icon={<BoxIcon size={20} />}
              title="All clear here"
              line="No purchase orders yet. Open a sales order and choose Create POs."
              action={
                <Link className="btn btn-secondary" href="/sales-orders">
                  Open sales orders
                </Link>
              }
            />
          )}
        </div>
      ) : (
        <DataTable
          label="Purchase Orders"
          wrapClassName="phone-cards midband-cards"
          columns={[
            { key: "number", label: "PO no." },
            { key: "supplier", label: "Supplier" },
            { key: "so", label: "Sales order", className: "col-phone-hide col-tab-hide" },
            // Audit F: no Total column for non-cost viewers.
            ...(withCosts ? [{ key: "total", label: "Total", numeric: true } as const] : []),
            { key: "status", label: "Status" },
            { key: "date", label: "Date", className: "col-phone-hide col-tab-hide" },
            { key: "expected", label: "Expected", className: "col-phone-hide col-tab-hide col-laptop-hide" },
            { key: "progress", label: "Progress", sortable: false },
          ]}
          rows={pos.map((o) => ({
            id: o.id,
            href: `/purchase-orders/${o.id}`,
            inactive: o.status === "VOID",
            cells: {
              number: (
                <span className="strong">
                  {o.number} {o.businessShortLabel && <Chip tone="dark">{o.businessShortLabel}</Chip>}
                </span>
              ),
              supplier: <PrimaryCell name={o.supplierName} />,
              so: o.salesOrder?.number ?? <span className="faint">Standalone</span>,
              total: o.subtotal == null ? "" : <span className="strong">{formatPeso(o.subtotal)}</span>,
              status: <PoStatusChip status={o.status} />,
              date: day(o.date),
              expected: day(o.expectedDate),
              progress: o.progress ? (
                <ProgressBars
                  context={o.number}
                  measures={[
                    { label: "Received", pct: o.progress.receivedPct },
                    { label: "Billed", pct: o.progress.billedPct },
                    { label: "Paid", pct: o.progress.paidPct },
                  ]}
                />
              ) : (
                <span className="faint">—</span>
              ),
            },
            sort: { number: o.number, supplier: o.supplierName, so: o.salesOrder?.number ?? "", total: Number(o.subtotal ?? 0), status: o.status, date: o.date, expected: o.expectedDate ?? "" },
          }))}
        />
      )}
    </>
  );
}
