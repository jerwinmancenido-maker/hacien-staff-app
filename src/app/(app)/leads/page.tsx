import Link from "next/link";
import type { LeadStatus, LeadSubmissionType } from "@prisma/client";
import { requirePagePermission } from "@/lib/auth/current-user";
import { formatDateTime } from "@/lib/format";
import { can } from "@/lib/permissions";
import { LEAD_STATUS_LABELS, LEAD_TYPE_LABELS, listLeads } from "@/lib/leads/views";
import { bulkChangeLeadStatusAction } from "./actions";
import { Chip, EmptyState, PageHeader } from "@/components/ui";
import { ListIcon } from "@/components/Icons";
import { ListPager } from "@/components/ListPager";
import { ListScrollRestore } from "@/components/ListScrollRestore";

export const dynamic = "force-dynamic";

const STATUSES = Object.keys(LEAD_STATUS_LABELS) as LeadStatus[];
const TYPES = Object.keys(LEAD_TYPE_LABELS) as LeadSubmissionType[];

/**
 * Leads inbox (connect-direct plan §2.3, PR 4): website submissions as
 * first-class records. Status + type filter chips, newest first, and the
 * bulk status change — tick rows, pick one status, apply: the spam-flood
 * defence (a flood of junk leads is closed in one pass, one status event
 * and audit row per lead).
 */
export default async function LeadsPage({
  searchParams,
}: {
  searchParams: Promise<{
    status?: string;
    type?: string;
    test?: string;
    page?: string;
    bulkChanged?: string;
    bulkSkipped?: string;
    bulkTruncated?: string;
  }>;
}) {
  const user = await requirePagePermission("view");
  const canEdit = can(user, "edit_data");
  const sp = await searchParams;
  const status = STATUSES.includes(sp.status as LeadStatus) ? (sp.status as LeadStatus) : null;
  const type = TYPES.includes(sp.type as LeadSubmissionType) ? (sp.type as LeadSubmissionType) : null;
  // Explicit staff toggle only: the default view hides nothing.
  const hideTest = sp.test === "hide";
  const requestedPage = Math.max(1, Number(sp.page ?? "1") || 1);
  const { rows, total, totalPages, page } = await listLeads({ status, type, page: requestedPage, hideTest });

  // The bulk action redirects back with its outcome counts; render them
  // once as a notice (the params ride along only on that redirect).
  const bulkChanged =
    sp.bulkChanged !== undefined && sp.bulkChanged !== "" ? Number(sp.bulkChanged) : null;
  const bulkNotice =
    bulkChanged !== null && Number.isFinite(bulkChanged)
      ? (() => {
          const skipped = Number(sp.bulkSkipped ?? 0) || 0;
          const truncated = Number(sp.bulkTruncated ?? 0) || 0;
          const parts = [`${bulkChanged} lead${bulkChanged === 1 ? "" : "s"} updated.`];
          if (skipped > 0) {
            parts.push(`${skipped} skipped — already in that status or no longer there.`);
          }
          if (truncated > 0) {
            parts.push(`${truncated} more were not processed — the bulk limit is 100 leads at a time.`);
          }
          return { warn: skipped > 0 || truncated > 0, text: parts.join(" ") };
        })()
      : null;

  const hrefFor = (p: number) => {
    const q = new URLSearchParams();
    if (status) q.set("status", status);
    if (type) q.set("type", type);
    if (hideTest) q.set("test", "hide");
    if (p > 1) q.set("page", String(p));
    const s = q.toString();
    return s ? `/leads?${s}` : "/leads";
  };
  const chipHref = (patch: { status?: LeadStatus | null; type?: LeadSubmissionType | null; test?: boolean }) => {
    const s = patch.status !== undefined ? patch.status : status;
    const t = patch.type !== undefined ? patch.type : type;
    const h = patch.test !== undefined ? patch.test : hideTest;
    const q = new URLSearchParams();
    if (s) q.set("status", s);
    if (t) q.set("type", t);
    if (h) q.set("test", "hide");
    const str = q.toString();
    return str ? `/leads?${str}` : "/leads";
  };

  const table = (
    <div className="table-wrap phone-cards">
      <table className="list" aria-label="Leads">
        <thead>
          <tr>
            {canEdit && <th aria-label="Select for bulk change" />}
            <th>Lead</th>
            <th className="col-phone-cap">From</th>
            <th className="col-phone-hide">Type</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              {canEdit && (
                <td>
                  <input type="checkbox" name="leadIds" value={r.id} aria-label={`Select ${r.number}`} />
                </td>
              )}
              <td data-col="number" data-label="Lead">
                <Link href={`/leads/${r.id}`}>{r.number}</Link>
                <div className="small faint">Received {formatDateTime(r.createdAt)}</div>
                {r.possibleDuplicate && (
                  <div>
                    <Chip tone="amber">Possible duplicate</Chip>
                  </div>
                )}
                {r.messagePlaceholder && (
                  <div>
                    <Chip tone="amber">Placeholder message</Chip>
                  </div>
                )}
              </td>
              <td className="col-phone-cap" data-label="From">
                {r.name}
                <div className="small faint">{r.companyName || "No company given"}</div>
                <div className="small faint">
                  {r.matchedCustomerName ? `Match proposed: ${r.matchedCustomerName}` : "No customer match proposed"}
                </div>
              </td>
              <td className="col-phone-hide" data-label="Type">
                <Chip tone="grey">{LEAD_TYPE_LABELS[r.submissionType]}</Chip>
              </td>
              <td data-col="status" data-label="Status">
                <Chip tone={r.status === "RECEIVED" ? "amber" : r.status === "COMPLETED" ? "green" : "grey"}>
                  {LEAD_STATUS_LABELS[r.status]}
                </Chip>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <>
      <ListScrollRestore />
      <PageHeader title="Leads" subtitle="Website submissions, newest first." />
      {bulkNotice && (
        <div className={bulkNotice.warn ? "alert warn" : "alert ok"} role="status">
          {bulkNotice.text}
        </div>
      )}
      <div className="toolbar" role="group" aria-label="Filter by status">
        <Link className={`filter-chip${!status ? " active" : ""}`} href={chipHref({ status: null })}>
          All
        </Link>
        {STATUSES.map((s) => (
          <Link key={s} className={`filter-chip${status === s ? " active" : ""}`} href={chipHref({ status: s })}>
            {LEAD_STATUS_LABELS[s]}
          </Link>
        ))}
      </div>
      <div className="toolbar" role="group" aria-label="Filter by type">
        <Link className={`filter-chip${!type ? " active" : ""}`} href={chipHref({ type: null })}>
          All types
        </Link>
        {TYPES.map((t) => (
          <Link key={t} className={`filter-chip${type === t ? " active" : ""}`} href={chipHref({ type: t })}>
            {LEAD_TYPE_LABELS[t]}
          </Link>
        ))}
      </div>
      <div className="toolbar" role="group" aria-label="Filter test leads">
        <Link className={`filter-chip${!hideTest ? " active" : ""}`} href={chipHref({ test: false })}>
          All leads
        </Link>
        <Link className={`filter-chip${hideTest ? " active" : ""}`} href={chipHref({ test: true })}>
          Hide test leads
        </Link>
      </div>
      {rows.length === 0 ? (
        <EmptyState icon={<ListIcon size={20} />}
          title="No leads"
          line={
            status || type || hideTest
              ? "No leads match this filter yet."
              : "Website submissions will appear here as the website sends them."
          }
        />
      ) : canEdit ? (
        <form action={bulkChangeLeadStatusAction}>
          <input type="hidden" name="filterStatus" value={status ?? ""} />
          <input type="hidden" name="filterType" value={type ?? ""} />
          <input type="hidden" name="filterTest" value={hideTest ? "hide" : ""} />
          <div className="toolbar" role="group" aria-label="Bulk status change">
            <label className="small" htmlFor="bulk-lead-status">
              Tick leads, then set them all to
            </label>
            <select id="bulk-lead-status" name="status" defaultValue="CLOSED">
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {LEAD_STATUS_LABELS[s]}
                </option>
              ))}
            </select>
            <button type="submit" className="btn">
              Apply to ticked
            </button>
          </div>
          {table}
        </form>
      ) : (
        table
      )}
      <ListPager
        page={page}
        totalPages={totalPages}
        total={total}
        noun="leads"
        hrefFor={hrefFor}
        jumpAction="/leads"
        jumpParams={{ status: status ?? "", type: type ?? "", test: hideTest ? "hide" : "" }}
      />
    </>
  );
}
