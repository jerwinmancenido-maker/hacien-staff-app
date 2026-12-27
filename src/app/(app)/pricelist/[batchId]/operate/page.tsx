// Pricelist operator door (Release 35, plan §3) — the per-batch
// operate page: load a decision set, preview it through the service's
// own dry run, record the review, apply it — Phase A and Phase B in
// the services' own order — plus Retire and the read-only journal
// report. Guard: session + manage_settings for the page itself (a
// deliberate stricter choice than the sibling pages, §3.1): this
// page exists only to act. Every section renders under its own §3.2
// predicate and the services remain the enforcement; after every act
// the page re-reads the batch and renders from the read-back (§5.4).

import Link from "next/link";
import { requirePagePermission } from "@/lib/auth/current-user";
import { db } from "@/lib/db";
import { formatDate, formatDateTime } from "@/lib/format";
import {
  isReadableReviewSegment,
  readOperateJournal,
  reviewSegmentCounts,
  type JournalApplySegment,
  type JournalReviewSegment,
} from "@/lib/pricelist/decision-file";
import { Chip, EmptyState, PageHeader } from "@/components/ui";
import { ListIcon } from "@/components/Icons";
import { OperateForm } from "./OperateForm";
import {
  applyBatchAction,
  applyPhaseBAction,
  previewDecisionsAction,
  retireBatchAction,
  reviewDecisionsAction,
} from "./actions";

export const dynamic = "force-dynamic";

const MONO = { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", wordBreak: "break-all" as const };

const STATUS_LABELS: Record<string, string> = {
  STAGED: "Staged",
  REVIEWED: "Reviewed",
  APPLIED: "Applied",
  ROLLED_BACK: "Rolled back",
  RETIRED: "Retired",
};

function segmentCounts(segment: JournalReviewSegment): { applyCount: number; skipCount: number } | null {
  // Same entry-level validation the apply guard uses
  // (decisionEntryViolation, via reviewSegmentCounts): a malformed
  // entry yields no counts and never throws during render.
  return reviewSegmentCounts(segment);
}

function RecordedReview({ segment, names }: { segment: JournalReviewSegment; names: Map<string, string> }) {
  const counts = segmentCounts(segment);
  return (
    <>
      <p className="small">
        Digest: <span style={MONO}>{segment.digest}</span>
      </p>
      <p className="small">
        Recorded by {segment.reviewedById ? (names.get(segment.reviewedById) ?? segment.reviewedById) : "—"}
        {segment.reviewedAt ? <> · {formatDateTime(new Date(segment.reviewedAt))}</> : null}
        {counts ? (
          <>
            {" "}
            · {counts.applyCount + counts.skipCount} decided rows ({counts.applyCount} to apply, {counts.skipCount}{" "}
            to skip)
          </>
        ) : null}
      </p>
    </>
  );
}

function effectCount(segment: JournalApplySegment, type: string): number {
  return segment.effects.filter(
    (e) => typeof e === "object" && e !== null && (e as { type?: unknown }).type === type,
  ).length;
}

export default async function OperateBatchPage({
  params,
  searchParams,
}: {
  params: Promise<{ batchId: string }>;
  searchParams: Promise<{ error?: string; notice?: string }>;
}) {
  await requirePagePermission("manage_settings");
  const { batchId } = await params;
  const sp = await searchParams;
  const batch = await db.pricelistImportBatch.findUnique({ where: { id: batchId } });
  if (!batch) {
    return (
      <>
        <PageHeader title="Operate list" />
        <EmptyState icon={<ListIcon size={20} />} title="List not found" line="That price list no longer exists." />
      </>
    );
  }

  const journal = readOperateJournal(batch.applyJournal);
  const served = batch.status === "STAGED" || batch.status === "REVIEWED" || batch.status === "APPLIED";
  const optionRowCount = served
    ? await db.pricelistImportRow.count({ where: { batchId, optionAttach: true } })
    : 0;
  const hasOptionRows = optionRowCount > 0;

  const actorIds = [
    journal.review?.reviewedById,
    journal.apply?.appliedById,
    journal.phaseB?.review?.reviewedById,
    journal.phaseB?.apply?.appliedById,
  ].filter((id): id is string => typeof id === "string");
  const actors = actorIds.length
    ? await db.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true } })
    : [];
  const names = new Map(actors.map((a) => [a.id, a.name]));

  const rawPhaseBReview = journal.phaseB?.review;
  // A recorded review segment whose decisions are absent, not an
  // array, or malformed at entry level is NOT readable (the same
  // validation the apply guard uses): it renders the "no readable
  // review record" state for its phase, with no Apply/Apply B
  // button and no counts — exactly as a missing segment does.
  const phaseAReview = isReadableReviewSegment(journal.review) ? journal.review : undefined;
  const phaseBReview = isReadableReviewSegment(rawPhaseBReview) ? rawPhaseBReview : undefined;
  const phaseBReviewUnreadable = Boolean(rawPhaseBReview) && !phaseBReview;
  const phaseBApplied = Boolean(journal.phaseB?.apply);
  const identityLine = (
    <>
      {batch.supplierCode} · {batch.vendorBrand} · list of {formatDate(batch.listDate)} · {batch.sourceFileName}
      {batch.sheetIdentity ? <> · sheet: {batch.sheetIdentity}</> : null}
    </>
  );

  return (
    <>
      <PageHeader
        title={`Operate — ${batch.vendorBrand}`}
        subtitle={`${batch.supplierCode} · list of ${formatDate(batch.listDate)} · ${batch.sourceFileName}`}
        actions={
          <Link className="btn" href="/pricelist">
            All price lists
          </Link>
        }
      />
      {sp.error ? (
        <div className="alert error" role="alert">
          {sp.error}
        </div>
      ) : null}
      {sp.notice ? (
        <div className="alert ok" role="status">
          {sp.notice}
        </div>
      ) : null}

      <section className="card" aria-label="Batch">
        <p>
          <strong>{batch.vendorBrand}</strong> — {identityLine}{" "}
          <Chip tone={batch.status === "APPLIED" ? "green" : batch.status === "ROLLED_BACK" ? "red" : "grey"}>
            {STATUS_LABELS[batch.status] ?? batch.status}
          </Chip>
        </p>
      </section>

      {batch.classificationStale && served ? (
        <div className="alert warn" role="alert">
          This list&apos;s classification no longer matches the state it was staged against; what can still be done
          depends on the list&apos;s state.
        </div>
      ) : null}

      {!served ? (
        <section className="card" aria-label="Closed list">
          <p>
            {batch.status === "RETIRED"
              ? "This list is retired — it can no longer be reviewed or applied."
              : "This list was rolled back — it can no longer be reviewed or applied."}
          </p>
        </section>
      ) : (
        <>
          {/* §3.2 item 1 — Phase A */}
          {batch.status === "STAGED" || batch.status === "REVIEWED" ? (
            <section className="card" aria-label="Phase A — decision set">
              <h2>Phase A — decision set</h2>
              {batch.status === "STAGED" ? (
                <OperateForm
                  batchId={batchId}
                  phase="A"
                  previewAction={previewDecisionsAction.bind(null, batchId)}
                  reviewAction={reviewDecisionsAction.bind(null, batchId)}
                />
              ) : phaseAReview ? (
                <>
                  <p className="small">The review for this list stands as recorded:</p>
                  <RecordedReview segment={phaseAReview} names={names} />
                  <form action={applyBatchAction.bind(null, batchId)} style={{ marginTop: 12 }}>
                    <p className="small">
                      Applying runs exactly this reviewed set on this list: {identityLine}. Source file:{" "}
                      {batch.sourceFileName}. Recorded digest: <span style={MONO}>{phaseAReview.digest}</span>
                      {(() => {
                        const counts = segmentCounts(phaseAReview);
                        return counts ? (
                          <>
                            {" "}
                            · {counts.applyCount} rows to apply, {counts.skipCount} to skip.
                          </>
                        ) : null;
                      })()}
                    </p>
                    {hasOptionRows && !rawPhaseBReview ? (
                      <div className="alert warn" role="alert">
                        This list carries option rows, but no Phase B review is recorded. Once this apply lands, a
                        Phase B review can no longer be recorded — review the options first if they should ever
                        apply.
                      </div>
                    ) : null}
                    <p style={{ marginTop: 12 }}>
                      <button type="submit" className="btn primary">
                        Apply this list
                      </button>
                    </p>
                  </form>
                </>
              ) : (
                <p>This list is reviewed, but its journal carries no readable review record — nothing can apply until the lane has looked.</p>
              )}
            </section>
          ) : null}

          {/* §3.2 item 2 — Phase B, keyed on the journal segment */}
          {!phaseBApplied ? (
            <section className="card" aria-label="Phase B — options decision set">
              <h2>Phase B — options</h2>
              {phaseBReviewUnreadable ? (
                <p>
                  This list has a recorded Phase B review, but its journal carries no readable Phase B review record
                  — nothing can apply until the lane has looked.
                </p>
              ) : !hasOptionRows ? (
                <p>This list has no Phase B — it carries no option rows, so there is no options decision set for it.</p>
              ) : phaseBReview ? (
                <>
                  <p className="small">The Phase B review for this list stands as recorded:</p>
                  <RecordedReview segment={phaseBReview} names={names} />
                  {batch.status === "APPLIED" ? (
                    <form action={applyPhaseBAction.bind(null, batchId)} style={{ marginTop: 12 }}>
                      <p className="small">
                        Applying runs exactly this reviewed options set on this list: {identityLine}. Source file:{" "}
                        {batch.sourceFileName}. Recorded digest: <span style={MONO}>{phaseBReview.digest}</span>
                        {(() => {
                          const counts = segmentCounts(phaseBReview);
                          return counts ? (
                            <>
                              {" "}
                              · {counts.applyCount} rows to apply, {counts.skipCount} to skip.
                            </>
                          ) : null;
                        })()}
                      </p>
                      <p style={{ marginTop: 12 }}>
                        <button type="submit" className="btn primary">
                          Apply Phase B
                        </button>
                      </p>
                    </form>
                  ) : (
                    <p>Phase B applies after Phase A — once this list is applied, its options can be applied from this page.</p>
                  )}
                </>
              ) : batch.status === "APPLIED" ? (
                <p>
                  This list&apos;s options were never reviewed, and a Phase B review can no longer be recorded now
                  that the list is applied.
                </p>
              ) : (
                <OperateForm
                  batchId={batchId}
                  phase="B"
                  previewAction={previewDecisionsAction.bind(null, batchId)}
                  reviewAction={reviewDecisionsAction.bind(null, batchId)}
                />
              )}
            </section>
          ) : null}

          {/* §3.2 item 3 — Retire (STAGED only) */}
          {batch.status === "STAGED" ? (
            <section className="card" aria-label="Retire this list">
              <h2>Retire this list</h2>
              <p>
                Retire the {batch.vendorBrand} list from {batch.sourceFileName}. Retiring is one-way. This list can
                never be reviewed or applied afterwards.
                {rawPhaseBReview ? " Its recorded Phase B review goes with it." : ""}
              </p>
              <form action={retireBatchAction.bind(null, batchId)} style={{ marginTop: 12 }}>
                <button type="submit" className="btn btn-danger">
                  Retire this list
                </button>
              </form>
            </section>
          ) : null}

          {/* §3.2 item 4 — Journal report (APPLIED, read-only) */}
          {batch.status === "APPLIED" && journal.apply ? (
            <section className="card" aria-label="Journal report">
              <h2>Journal report</h2>
              <h3>Phase A apply</h3>
              <p className="small">
                Applied by{" "}
                {journal.apply.appliedById ? (names.get(journal.apply.appliedById) ?? journal.apply.appliedById) : "—"}
                {journal.apply.appliedAt ? <> · {formatDateTime(new Date(journal.apply.appliedAt))}</> : null}
              </p>
              <ul>
                <li>{effectCount(journal.apply, "item-created")} products created</li>
                <li>{effectCount(journal.apply, "record-created")} records created</li>
                <li>{effectCount(journal.apply, "record-superseded")} records superseded</li>
                <li>{effectCount(journal.apply, "record-retired")} records retired</li>
              </ul>
              {journal.apply.affectedItemIds.length > 0 ? (
                <p className="small">Affected products: {journal.apply.affectedItemIds.join(", ")}</p>
              ) : null}
              {journal.apply.demotedItemIds.length > 0 ? (
                <p className="small">Demoted products: {journal.apply.demotedItemIds.join(", ")}</p>
              ) : null}
              {journal.phaseB?.apply ? (
                <>
                  <h3>Phase B apply</h3>
                  <p className="small">
                    Applied by{" "}
                    {journal.phaseB.apply.appliedById
                      ? (names.get(journal.phaseB.apply.appliedById) ?? journal.phaseB.apply.appliedById)
                      : "—"}
                    {journal.phaseB.apply.appliedAt ? (
                      <> · {formatDateTime(new Date(journal.phaseB.apply.appliedAt))}</>
                    ) : null}
                  </p>
                  <ul>
                    <li>{journal.phaseB.apply.linksCreated ?? 0} links created</li>
                    <li>{effectCount(journal.phaseB.apply, "item-created")} option products created</li>
                    <li>{effectCount(journal.phaseB.apply, "record-created")} records created</li>
                    <li>{effectCount(journal.phaseB.apply, "record-superseded")} records superseded</li>
                    <li>{effectCount(journal.phaseB.apply, "record-retired")} records retired</li>
                  </ul>
                  {journal.phaseB.apply.unresolvedLinks.length > 0 ? (
                    <>
                      <p>
                        <strong>Unresolved links</strong> — these units could not be linked to the option product;
                        check each one:
                      </p>
                      <ul>
                        {journal.phaseB.apply.unresolvedLinks.map((link) => (
                          <li key={`${link.optionItemId}-${link.unitRowId}`}>
                            Unit {link.unitName ?? "unnamed"}
                            {link.unitCode ? <> ({link.unitCode})</> : null} — staged row {link.unitRowId}, option
                            product {link.optionItemId}
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : null}
                </>
              ) : null}
            </section>
          ) : null}
        </>
      )}
    </>
  );
}
