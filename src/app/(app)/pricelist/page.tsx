// Pricelist (plan §3.1) — the batch list: every imported distributor
// list with its status, its committed-source state (§3.3), and the
// two B5 surfaces: bulk-confirm for a staged list (§3.1.1(a)(5)) and
// the review-and-restore queue (§3.1.2) for a batch whose apply,
// rollback or a designation revocation flagged Items. The
// freshness / review banner (§5.3, B6) sits above the list: the
// live flagged count, the last sweep run, the failure-safeguard
// state, and the manual runbook act.

import Link from "next/link";
import { requirePagePermission } from "@/lib/auth/current-user";
import { db } from "@/lib/db";
import { formatDate, formatDateTime } from "@/lib/format";
import { can } from "@/lib/permissions";
import { pricelistSweep } from "@/lib/pricelist/sweep";
import { pricelistLineage } from "@/lib/pricelist/lineage";
import { runSweepNowAction } from "./actions";
import { Chip, EmptyState, PageHeader } from "@/components/ui";
import { ListIcon } from "@/components/Icons";

export const dynamic = "force-dynamic";

const STATUS_LABELS: Record<string, string> = {
  STAGED: "Staged",
  REVIEWED: "Reviewed",
  APPLIED: "Applied",
  ROLLED_BACK: "Rolled back",
  RETIRED: "Retired",
};

export default async function PricelistPage({
  searchParams,
}: {
  searchParams: Promise<{ notice?: string; error?: string }>;
}) {
  const user = await requirePagePermission("view");
  const sp = await searchParams;
  const sweep = await pricelistSweep.status();
  const canRunSweep = can(user, "manage_settings");
  const batches = await db.pricelistImportBatch.findMany({
    orderBy: [{ listDate: "desc" }, { createdAt: "desc" }],
    take: 50,
  });
  const ids = batches.map((b) => b.id);
  const [flagged, designations] = await Promise.all([
    ids.length
      ? db.storeCatalogueItem.groupBy({
          by: ["reviewFlagBatchId"],
          where: { reviewFlag: true, reviewFlagBatchId: { in: ids } },
          _count: { _all: true },
        })
      : Promise.resolve([]),
    ids.length
      ? db.committedSourceDesignation.findMany({
          where: { batchId: { in: ids }, revokedAt: null },
          select: { batchId: true },
        })
      : Promise.resolve([]),
  ]);
  const flaggedByBatch = new Map(flagged.map((f) => [f.reviewFlagBatchId, f._count._all]));
  const committed = new Set(designations.map((d) => d.batchId));
  // Designation coverage (hash-guard amendment §4/§5 item 7): a
  // designation act lands per batch, and a workbook's sheets now
  // stage as separate batches — so coverage is shown in both
  // groupings (by source file, and by lineage, which survives the
  // monthly rename) with partial coverage visible before anyone
  // designates.
  const coverage = await pricelistLineage.designationCoverage();

  return (
    <>
      <PageHeader
        title="Pricelist"
        subtitle="Distributor price lists feeding the store catalogue. Confirm a staged list's matches, then work the review queue after an apply."
      />
      {sp.notice ? <div className="alert ok">{sp.notice}</div> : null}
      {sp.error ? <div className="alert error">{sp.error}</div> : null}
      {sweep.watchdog.state !== "OK" ? (
        <div className={sweep.watchdog.state === "ESCALATE" ? "alert error" : "alert warn"} role="alert">
          {sweep.watchdog.label} Run the sweep by hand below, or set affected products to on-quotation from the
          review queue.
        </div>
      ) : null}
      <section className="card" aria-label="Freshness and review">
        <h2>Freshness &amp; review</h2>
        <p>
          {sweep.flaggedCount} product{sweep.flaggedCount === 1 ? "" : "s"} flagged for review.{" "}
          {sweep.lastRun ? (
            <>
              Last sweep {formatDateTime(sweep.lastRun.startedAt)} (
              {sweep.lastRun.trigger === "MANUAL" ? "manual" : "scheduled"}) — {sweep.lastRun.itemsChecked}{" "}
              checked, {sweep.lastRun.itemsDemoted} demoted, {sweep.lastRun.status.toLowerCase()}.
            </>
          ) : (
            "No sweep has run yet."
          )}
        </p>
        {canRunSweep ? (
          <form action={runSweepNowAction}>
            <button type="submit" className="btn small">
              Run sweep now
            </button>
          </form>
        ) : null}
      </section>
      {batches.length === 0 ? (
        <EmptyState
          icon={<ListIcon size={20} />}
          title="No price lists yet"
          line="Lists are staged from the pricelist import command. Once a list is staged, its matches can be confirmed here."
        />
      ) : (
        <table className="list" aria-label="Pricelist batches">
          <thead>
            <tr>
              <th>Supplier</th>
              <th>Brand</th>
              <th>List date</th>
              <th>File</th>
              <th>Status</th>
              <th>Source</th>
              <th>Needs review</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {batches.map((b) => {
              const needs = flaggedByBatch.get(b.id) ?? 0;
              return (
                <tr key={b.id}>
                  <td>{b.supplierCode}</td>
                  <td>{b.vendorBrand}</td>
                  <td>{formatDate(b.listDate)}</td>
                  <td>{b.sourceFileName}</td>
                  <td>
                    <Chip tone={b.status === "APPLIED" ? "green" : b.status === "ROLLED_BACK" ? "red" : "grey"}>
                      {STATUS_LABELS[b.status] ?? b.status}
                    </Chip>
                  </td>
                  <td>{committed.has(b.id) ? <Chip tone="blue">Committed source</Chip> : "—"}</td>
                  <td>{needs > 0 ? <Chip tone="amber">{needs} item{needs === 1 ? "" : "s"}</Chip> : "—"}</td>
                  <td>
                    {canRunSweep && (b.status === "STAGED" || b.status === "REVIEWED" || b.status === "APPLIED") ? (
                      <Link className="btn small" href={`/pricelist/${b.id}/operate`}>
                        Operate
                      </Link>
                    ) : null}{" "}
                    {b.status === "STAGED" ? (
                      <Link className="btn small" href={`/pricelist/${b.id}/confirm`}>
                        Confirm matches
                      </Link>
                    ) : null}{" "}
                    {needs > 0 ? (
                      <Link className="btn small" href={`/pricelist/${b.id}/restore`}>
                        Review &amp; restore
                      </Link>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {coverage.byLineage.length > 0 ? (
        <section className="card" aria-label="Designation coverage">
          <h2>Designation coverage</h2>
          <p>
            A committed-source designation lands per batch. A workbook&apos;s sheets stage as separate batches, so
            check both views before designating — a group is covered only when every batch in it is designated.
          </p>
          <h3>By lineage</h3>
          <ul>
            {coverage.byLineage.map((g) => (
              <li key={`lin-${g.supplierCode}-${g.vendorBrand}-${g.groupLabel}`}>
                {g.supplierCode} / {g.vendorBrand} — {g.groupLabel}
                {g.retired ? " (retired)" : ""}: {g.designatedCount}/{g.batches.length} designated{" "}
                {g.designatedCount < g.batches.length ? <Chip tone="amber">partial</Chip> : <Chip tone="green">covered</Chip>}
              </li>
            ))}
          </ul>
          <h3>By source file</h3>
          <ul>
            {coverage.byFile.map((g) => (
              <li key={`file-${g.supplierCode}-${g.vendorBrand}-${g.groupLabel}`}>
                {g.supplierCode} / {g.vendorBrand} — {g.groupLabel}: {g.designatedCount}/{g.batches.length}{" "}
                designated{" "}
                {g.designatedCount < g.batches.length ? <Chip tone="amber">partial</Chip> : <Chip tone="green">covered</Chip>}
                <ul>
                  {g.batches.map((b) => (
                    <li key={b.batchId}>
                      sheet &quot;{b.sheetIdentity}&quot;, header row {b.headerRow} — file hash{" "}
                      {b.sourceFileHash.slice(0, 12)}… — {b.designated ? "designated" : "not designated"}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
