// Pricelist §3.1.2 — the review-and-restore screen for one batch.
// Every Item the batch's apply, rollback or a designation revocation
// flagged waits here with the plan's columns: old/new governing DP,
// old/new proposed price, the floor result (B4's mechanism),
// committed-source status and the §5.1 state. One action restores
// many at once; each restore writes its own audit row. A price can
// only come back when the row passes the floor and — for published
// listings — the readiness gate; increases and FIRM restores need a
// committed list (the service enforces all of it; refusals name the
// rows). Leaving the price blank clears the flag only.

import Link from "next/link";
import { requirePagePermission } from "@/lib/auth/current-user";
import { can } from "@/lib/permissions";
import { db } from "@/lib/db";
import { formatDate, formatPeso } from "@/lib/format";
import { pricelistRestore } from "@/lib/pricelist/restore";
import { Chip, EmptyState, PageHeader } from "@/components/ui";
import { ListIcon } from "@/components/Icons";
import { restoreItemsAction } from "./actions";

export const dynamic = "force-dynamic";

const pesoOrDash = (v: string | null) => (v ? formatPeso(v) : "—");

export default async function ReviewRestorePage({
  params,
  searchParams,
}: {
  params: Promise<{ batchId: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const user = await requirePagePermission("view");
  const { batchId } = await params;
  const sp = await searchParams;
  const batch = await db.pricelistImportBatch.findUnique({ where: { id: batchId } });
  if (!batch) {
    return (
      <>
        <PageHeader title="Review & restore" />
        <EmptyState icon={<ListIcon size={20} />} title="List not found" line="That price list no longer exists." />
      </>
    );
  }
  const queue = await pricelistRestore.listReviewQueue(batchId);
  const canEdit = can(user, "manage_settings");

  return (
    <>
      <PageHeader
        title={`Review & restore — ${batch.vendorBrand}`}
        subtitle={`${batch.supplierCode} · list of ${formatDate(batch.listDate)} · ${batch.sourceFileName}`}
        actions={
          <Link className="btn" href="/pricelist">
            All price lists
          </Link>
        }
      />
      {sp.error ? <div className="alert error">{sp.error}</div> : null}
      {queue.length === 0 ? (
        <EmptyState
          icon={<ListIcon size={20} />}
          title="Queue clear"
          line="No products from this list are waiting for review. When an apply sets a price aside, the product lands here."
        />
      ) : (
        <form action={restoreItemsAction.bind(null, batchId)}>
          <table className="list" aria-label="Review queue">
            <thead>
              <tr>
                <th></th>
                <th>Product</th>
                <th>Governing DP (old → new)</th>
                <th>Proposed price (old → new)</th>
                <th>Floor</th>
                <th>Source</th>
                <th>Freshness</th>
                <th>Restore at (₱)</th>
                <th>Firm</th>
              </tr>
            </thead>
            <tbody>
              {queue.map((r) => (
                <tr key={r.catalogueItemId}>
                  <td>
                    <input type="checkbox" name="itemId" value={r.itemId} disabled={!canEdit} />
                  </td>
                  <td>
                    {r.itemName}
                    {r.sku ? ` · ${r.sku}` : ""}
                    {r.published ? "" : " (unpublished)"}
                    {r.beforePrice ? (
                      <>
                        <br />
                        <small>Price set aside: {formatPeso(r.beforePrice)}</small>
                      </>
                    ) : null}
                  </td>
                  <td>
                    {pesoOrDash(r.oldGoverningDp)} → {pesoOrDash(r.newGoverningDp)}
                  </td>
                  <td>
                    {pesoOrDash(r.oldProposedPrice)} → {pesoOrDash(r.newProposedPrice)}
                  </td>
                  <td>
                    {r.floorPrice
                      ? r.proposedClearsFloor
                        ? `${formatPeso(r.floorPrice)} — proposed clears`
                        : `${formatPeso(r.floorPrice)} — proposed is below`
                      : "—"}
                  </td>
                  <td>{r.committed ? <Chip tone="blue">Committed</Chip> : "Not committed"}</td>
                  <td>
                    <Chip tone={r.freshnessState === "FRESH" ? "green" : "amber"}>{r.freshnessState}</Chip>
                  </td>
                  <td>
                    <input
                      type="text"
                      name={`price-${r.itemId}`}
                      defaultValue={r.newProposedPrice ?? ""}
                      placeholder="Blank = clear flag only"
                      disabled={!canEdit}
                      style={{ width: 110 }}
                    />
                  </td>
                  <td>
                    <input type="checkbox" name={`firm-${r.itemId}`} disabled={!canEdit || !r.committed} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {canEdit ? (
            <div style={{ marginTop: 12 }}>
              <button type="submit" className="btn primary">
                Restore selected
              </button>
            </div>
          ) : (
            <div className="alert warn">Only an admin can restore prices.</div>
          )}
        </form>
      )}
    </>
  );
}
