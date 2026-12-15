// Pricelist §3.1.1(a)(5) — the bulk-confirm screen for one staged
// list. Exact part-number matches can be confirmed many at once (an
// audit row each, via pricelistConfirm); every other actionable row
// is recorded as a skip in the same review — stated on the page, not
// hidden. Suggested matches are shown WITH their suggested product's
// kind and unit (the S2/S3 carried duty) but are decided in the full
// review, not here. Row numbers are the staging report's data-row
// ordinals, labelled as such (the S2 carried item).

import Link from "next/link";
import { requirePagePermission } from "@/lib/auth/current-user";
import { can } from "@/lib/permissions";
import { db } from "@/lib/db";
import { formatDate, formatPeso } from "@/lib/format";
import { pricelistConfirm } from "@/lib/pricelist/confirm";
import { Chip, EmptyState, PageHeader } from "@/components/ui";
import { ListIcon } from "@/components/Icons";
import { confirmAllMatchesAction, confirmMatchesAction } from "./actions";

export const dynamic = "force-dynamic";

const CLASS_LABELS: Record<string, string> = {
  MATCHED_CHANGED: "Matched — changed",
  MATCHED_UNCHANGED: "Matched — unchanged",
  DATES_ONLY: "Dates only",
  REMOVED: "Removed from list",
  SUGGESTED_MATCH: "Suggested match",
  NEAR_MATCH: "Near match",
  CANDIDATE: "New product",
  CONFLICT: "Conflict",
  REJECTED: "Rejected",
};

export default async function ConfirmMatchesPage({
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
        <PageHeader title="Confirm matches" />
        <EmptyState icon={<ListIcon size={20} />} title="List not found" line="That price list no longer exists." />
      </>
    );
  }
  // listConfirmable refuses non-STAGED batches (it mirrors the
  // confirm act's door), so only a staged list is asked for its rows;
  // every other status renders the "already reviewed" notice below.
  const rows = batch.status === "STAGED" ? await pricelistConfirm.listConfirmable(batchId) : [];
  const canEdit = can(user, "manage_settings");
  const exactCount = rows.filter((r) => r.exactMpn && r.classification !== "MATCHED_UNCHANGED").length;

  return (
    <>
      <PageHeader
        title={`Confirm matches — ${batch.vendorBrand}`}
        subtitle={`${batch.supplierCode} · list of ${formatDate(batch.listDate)} · ${batch.sourceFileName} · status: ${batch.status.toLowerCase()}`}
        actions={
          <Link className="btn" href="/pricelist">
            All price lists
          </Link>
        }
      />
      {sp.error ? <div className="alert error">{sp.error}</div> : null}
      {batch.status !== "STAGED" ? (
        <div className="alert warn">This list has already been reviewed — bulk-confirm only runs on a staged list.</div>
      ) : (
        <>
          <p>
            Tick the exact part-number matches you confirm, then confirm them in one action. Every other row of this
            list — including new products, suggested matches and conflicts — is recorded as <strong>skipped</strong>{" "}
            in the same review, so decide those rows before confirming if any of them should apply. Confirming is
            the review step only: nothing is written to products until the list is applied.
          </p>
          <form action={confirmMatchesAction.bind(null, batchId)}>
            <table className="list" aria-label="Staged rows">
              <thead>
                <tr>
                  <th></th>
                  <th>Data row</th>
                  <th>Part number</th>
                  <th>Name</th>
                  <th>DP</th>
                  <th>Class</th>
                  <th>Matched / suggested product</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const product = r.matchedItem ?? r.suggestedItem;
                  return (
                    <tr key={r.rowId}>
                      <td>
                        {r.exactMpn && r.classification !== "MATCHED_UNCHANGED" ? (
                          <input type="checkbox" name="rowId" value={r.rowId} disabled={!canEdit} />
                        ) : null}
                      </td>
                      <td>{r.rowNumber ?? "—"}</td>
                      <td>{r.distributorPartCode ?? "—"}</td>
                      <td>{r.name ?? "—"}</td>
                      <td>{r.dp ? formatPeso(r.dp) : "—"}</td>
                      <td>
                        <Chip tone={r.exactMpn ? "green" : r.classification === "REJECTED" ? "red" : "grey"}>
                          {CLASS_LABELS[r.classification] ?? r.classification}
                        </Chip>
                      </td>
                      <td>
                        {product ? (
                          <>
                            {product.name}
                            {product.sku ? ` · ${product.sku}` : ""} · {product.kind} · per {product.unit}
                            {r.matchedItemActive === false ? " (inactive)" : ""}
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {canEdit ? (
              <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                <button type="submit" className="btn primary">
                  Confirm selected matches
                </button>
                <button type="submit" className="btn" formAction={confirmAllMatchesAction.bind(null, batchId)}>
                  Confirm all {exactCount} exact matches
                </button>
              </div>
            ) : (
              <div className="alert warn">Only an admin can confirm matches.</div>
            )}
          </form>
        </>
      )}
    </>
  );
}
