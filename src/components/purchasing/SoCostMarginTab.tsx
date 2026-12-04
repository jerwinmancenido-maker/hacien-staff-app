import Link from "next/link";
import { formatPeso } from "@/lib/format";
import type { CostMarginSummary } from "@/lib/purchasing/cost-margin";
import { toScaled } from "@/lib/quotes/calc";
import { PoStatusChip } from "./PoParts";

function marginValue(summary: CostMarginSummary, kind: "actual" | "after" | "planned") {
  if (kind === "planned") {
    if (toScaled(summary.plannedCost, 2) === 0n) return <>-</>;
    return (
      <>
        {formatPeso(summary.planned.margin)}
        <span className="muted"> ({summary.planned.marginPct}%)</span>
      </>
    );
  }
  if (summary.costState === "none") return <>-</>;
  const fig = kind === "actual" ? summary.actual : summary.afterWithholding;
  return (
    <>
      <span className="strong">{formatPeso(fig.margin)}</span>
      <span className="muted"> ({fig.marginPct}%)</span>
    </>
  );
}

export function SoCostMarginTab({ summary }: { summary: CostMarginSummary }) {
  return (
    <div className="details-stack" aria-label="Cost and margin">
      {summary.warnings.length > 0 && (
        <div className="details-stack">
          {summary.warnings.map((w) => (
            <div key={w.code} className="alert warn" role="status">
              <b>{w.title}</b>
              <div className="small" style={{ marginTop: 4 }}>
                {w.code === "BILLED_OVER_PO" && w.href ? (
                  <>
                    At least one supplier bill total is higher than its purchase-order total.{" "}
                    <Link href={w.href}>Check the PO&apos;s Match tab</Link> before paying the difference.
                  </>
                ) : (
                  w.hint
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="card">
        <div className="card-head">
          <h2>Purchases for this order</h2>
          <div className="right small muted">
            {summary.rows.length} PO{summary.rows.length === 1 ? "" : "s"} · void documents excluded
          </div>
        </div>
        {summary.rows.length === 0 ? (
          <p className="faint">No purchase orders linked to this sales order yet.</p>
        ) : (
          <div className="table-wrap cost-margin-purchases">
            <table className="list" aria-label="Purchases for this order">
              <thead>
                <tr>
                  <th>PO</th>
                  <th>Supplier</th>
                  <th>Status</th>
                  <th className="num">PO total</th>
                  <th className="num">Received</th>
                  <th className="num">Billed</th>
                  <th className="num">Cost used</th>
                </tr>
              </thead>
              <tbody>
                {summary.rows.map((po) => (
                  <tr key={po.id} className="clickable row-has-link">
                    <td>
                      <Link href={`/purchase-orders/${po.id}`} className="row-stretched-link" tabIndex={-1} aria-hidden />
                      <Link href={`/purchase-orders/${po.id}`}>{po.number}</Link>
                    </td>
                    <td>{po.supplierName}</td>
                    <td>
                      <PoStatusChip status={po.status} />
                    </td>
                    <td className="num">{formatPeso(po.poTotal)}</td>
                    <td className="num">{po.hasReceipts ? formatPeso(po.receivedValue) : "—"}</td>
                    <td className="num">{po.hasBills ? formatPeso(po.billedAmount) : "—"}</td>
                    <td className="num">
                      <span className="strong">{formatPeso(po.cost)}</span>
                      <div className="small muted">{po.basisLabel}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card">
        <div className="card-head">
          <h2>Cost &amp; margin</h2>
          <div className="right small muted">Cost basis: billed → received → PO total</div>
        </div>
        <dl className="kv kv-grid">
          <dt>SO contract total</dt>
          <dd className="num strong">{formatPeso(summary.contractPrice)}</dd>
          <dt>Cost so far</dt>
          <dd className="num strong">
            {formatPeso(summary.incurredCost)}
            {toScaled(summary.totalCost, 2) > toScaled(summary.incurredCost, 2) && (
              <div className="small faint" style={{ fontWeight: 400 }}>
                {formatPeso(summary.totalCost)} on order (PO total) — not yet received or billed.
              </div>
            )}
          </dd>
          {summary.linkedExpenses != null && toScaled(summary.linkedExpenses, 2) !== 0n && (
            <>
              <dt>Delivery &amp; linked expenses</dt>
              <dd className="num">{formatPeso(summary.linkedExpenses)}</dd>
            </>
          )}
          <dt>
            {summary.marginLabel} (before withholding)
          </dt>
          <dd className="num">{marginValue(summary, "actual")}</dd>
          <dt>
            {summary.costState === "partial" ? "Margin so far (after customer withholding)" : "Actual margin after customer withholding"}
          </dt>
          <dd className="num">
            {marginValue(summary, "after")}
            {summary.costState !== "none" && (
              <div className="small faint">
                Net received ({formatPeso(summary.afterWithholding.netReceived)}) minus cost so far. Percent of the
                contract price.
              </div>
            )}
          </dd>
          <dt>Planned margin (before withholding)</dt>
          <dd className="num">
            {marginValue(summary, "planned")}
            {toScaled(summary.plannedCost, 2) !== 0n && (
              <div className="small faint">Contract minus planned supplier cost, before customer withholding</div>
            )}
          </dd>
        </dl>
      </div>
    </div>
  );
}
