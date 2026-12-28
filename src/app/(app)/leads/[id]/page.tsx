import { notFound } from "next/navigation";
import { requirePagePermission } from "@/lib/auth/current-user";
import { formatDateTime } from "@/lib/format";
import { can, canSeeTin } from "@/lib/permissions";
import { formatAgreementAcceptedAt, getLeadDetail, LEAD_STATUS_LABELS, LEAD_TYPE_LABELS } from "@/lib/leads/views";
import { Chip, PageHeader } from "@/components/ui";
import { RecordBreadcrumbLabel } from "@/components/Sidebar";
import { LeadStatusChanger } from "@/components/leads/LeadStatusChanger";

export const dynamic = "force-dynamic";

/** Payload keys the labelled sections above already cover. */
const SHOWN_PAYLOAD_KEYS = new Set([
  "type",
  "name",
  "email",
  "phone",
  "company",
  "position",
  "tin",
  "businessType",
  "businessAddress",
  "location",
  "procurementType",
  "buyerReference",
  "message",
  "notes",
  "need",
  "details",
  "inquiryType",
  "budgetRange",
  "targetDate",
  "attachmentName",
  "attachmentSizeKb",
  "attachmentType",
  "agreementAcceptedAt",
  "agreementPolicyVersions",
  "antiSpamVerification",
]);

/**
 * The Describe-requirements payload carries its content as a formatted
 * `requirements` lines string: surface it as its own readable block
 * (the raw-extras dump below is no place for the customer's actual ask).
 */
function payloadRequirementsText(payload: unknown): string {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return "";
  const v = (payload as Record<string, unknown>).requirements;
  return typeof v === "string" ? v.trim() : "";
}

function extraPayloadRows(
  payload: unknown,
  alsoShown: ReadonlySet<string> = new Set(),
): Array<{ key: string; value: string }> {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return [];
  return Object.entries(payload as Record<string, unknown>)
    .filter(
      ([k, v]) =>
        !SHOWN_PAYLOAD_KEYS.has(k) && !alsoShown.has(k) && v !== null && v !== undefined && v !== "",
    )
    .map(([k, v]) => ({ key: k, value: typeof v === "string" ? v : JSON.stringify(v) }));
}

/**
 * The first non-empty raw value of the message chain (message, notes,
 * need, details) — what the website actually put in the message slot.
 * Shown in the Checks card when the placeholder flag is set, so staff
 * can see the exact value that was blanked (and tell a sentinel from a
 * terse real answer) without opening the database.
 */
function rawChainValue(payload: unknown): string {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return "";
  const rec = payload as Record<string, unknown>;
  for (const k of ["message", "notes", "need", "details"]) {
    const v = rec[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

/**
 * Lead detail (connect-direct plan §2.3, PR 4): EVERY field the intake
 * unpacked, labelled — TIN, business address, business type, position and
 * buyer reference included (the store plan's G2 lesson: a stored-but-hidden
 * field is a field staff cannot work). The attachment row is honest: the
 * website sends the file's name and size only, never the file. TIN follows
 * the existing canSeeTin rule (full for cost roles, masked otherwise).
 */
export default async function LeadDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePagePermission("view");
  const { id } = await params;
  const lead = await getLeadDetail(id, { showTin: canSeeTin(user) });
  if (!lead) notFound();
  const canEdit = can(user, "edit_data");
  const requirementsText = payloadRequirementsText(lead.payloadJson);
  // The requirements key leaves the extras only when its block rendered:
  // a non-string requirements value keeps its raw extras row.
  const extras = extraPayloadRows(lead.payloadJson, requirementsText ? new Set(["requirements"]) : new Set());
  const placeholderRaw = lead.messagePlaceholder ? rawChainValue(lead.payloadJson) : "";

  return (
    <>
      <RecordBreadcrumbLabel label={lead.number} />
      <PageHeader
        title={lead.number}
        subtitle={`Website ${LEAD_TYPE_LABELS[lead.submissionType]} · received ${formatDateTime(lead.createdAt)} via ${lead.sourceSurface}.`}
        actions={
          <Chip tone={lead.status === "RECEIVED" ? "amber" : lead.status === "COMPLETED" ? "green" : "grey"}>
            {LEAD_STATUS_LABELS[lead.status]}
          </Chip>
        }
      />

      {canEdit && (
        <div className="card">
          <LeadStatusChanger
            leadId={lead.id}
            current={lead.status}
            options={Object.entries(LEAD_STATUS_LABELS).map(([value, label]) => ({ value, label }))}
          />
        </div>
      )}

      <div className="card">
        <h2 className="card-title">Who sent it</h2>
        <dl className="kv kv-grid">
          <dt>Name</dt>
          <dd>{lead.name}</dd>
          <dt>Company</dt>
          <dd>{lead.companyName || "—"}</dd>
          <dt>Position</dt>
          <dd>{lead.position || "—"}</dd>
          <dt>Email</dt>
          <dd>{lead.email || "—"}</dd>
          <dt>Phone</dt>
          <dd>{lead.phone || "—"}</dd>
          <dt>TIN</dt>
          <dd>{lead.tinDisplay || "—"}</dd>
        </dl>
      </div>

      <div className="card">
        <h2 className="card-title">The business</h2>
        <dl className="kv kv-grid">
          <dt>Business type</dt>
          <dd>{lead.businessType || "—"}</dd>
          <dt>Business address</dt>
          <dd>{lead.businessAddress || "—"}</dd>
          <dt>Location</dt>
          <dd>{lead.location || "—"}</dd>
          <dt>Procurement type</dt>
          <dd>{lead.procurementType || "—"}</dd>
          <dt>Buyer reference</dt>
          <dd>{lead.buyerReference || "—"}</dd>
        </dl>
      </div>

      <div className="card">
        <h2 className="card-title">What they asked</h2>
        <dl className="kv kv-grid">
          <dt>Message</dt>
          <dd style={{ whiteSpace: "pre-wrap" }}>{lead.message || "—"}</dd>
          {requirementsText && (
            <>
              <dt>Requirements</dt>
              <dd style={{ whiteSpace: "pre-wrap" }}>{requirementsText}</dd>
            </>
          )}
          <dt>Inquiry type</dt>
          <dd>{lead.inquiryType || "—"}</dd>
          <dt>Budget range</dt>
          <dd>{lead.budgetRange || "—"}</dd>
          <dt>Target date</dt>
          <dd>{lead.targetDate || "—"}</dd>
          <dt>Attachment</dt>
          <dd>
            {lead.attachmentName
              ? `${lead.attachmentName}${lead.attachmentType ? ` (${lead.attachmentType})` : ""}${lead.attachmentSizeKb != null ? ` · ${lead.attachmentSizeKb} KB` : ""} — the customer reported an attachment; the file itself is not sent to the ERP.`
              : "—"}
          </dd>
          {lead.requirementCount != null && (
            <>
              <dt>Requirement lines</dt>
              <dd>{lead.requirementCount}</dd>
            </>
          )}
          {lead.agreementAcceptedAt && (
            <>
              <dt>Agreement accepted</dt>
              <dd>
                {formatAgreementAcceptedAt(lead.agreementAcceptedAt)}
                {lead.agreementPolicyVersions ? ` · ${lead.agreementPolicyVersions}` : ""}
              </dd>
            </>
          )}
        </dl>
        {extras.length > 0 && (
          <dl className="kv kv-grid">
            {extras.map((row) => (
              <div key={row.key} style={{ display: "contents" }}>
                <dt>{row.key}</dt>
                <dd style={{ whiteSpace: "pre-wrap" }}>{row.value}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>

      <div className="card">
        <h2 className="card-title">Checks & matching</h2>
        <dl className="kv kv-grid">
          <dt>Anti-spam</dt>
          <dd>
            {lead.antiSpamState === "ASSERTED_UNVERIFIED"
              ? "The website asserted its anti-spam checks passed; the ERP has not verified this itself."
              : "No anti-spam assertion was sent with this submission."}
          </dd>
          <dt>Customer match</dt>
          <dd>
            {lead.matchedCustomerName
              ? `Proposed: ${lead.matchedCustomerName}${lead.matchedContactName ? ` (contact: ${lead.matchedContactName})` : ""}`
              : "No customer match proposed"}
          </dd>
          <dt>Possible duplicate</dt>
          <dd>{lead.possibleDuplicate ? "Yes — same email and type arrived within a day under a different key" : "No"}</dd>
          <dt>Placeholder message</dt>
          <dd>
            {lead.messagePlaceholder
              ? `Yes — the website sent a placeholder${placeholderRaw ? ` (${placeholderRaw})` : ""} instead of the customer's requirements text, so no message was stored. Follow up with the customer.`
              : "No"}
          </dd>
          <dt>Sent from</dt>
          <dd>
            {lead.sourceSurface}
            {lead.sourceUrl ? ` · ${lead.sourceUrl}` : ""}
            {lead.userAgent ? ` · ${lead.userAgent}` : ""}
          </dd>
          {lead.submitterIp && (
            <>
              <dt>Submitter IP</dt>
              <dd>{lead.submitterIp}</dd>
            </>
          )}
        </dl>
      </div>

      <div className="card">
        <h2 className="card-title">Status history</h2>
        {lead.events.length === 0 ? (
          <p className="small faint">No status events yet.</p>
        ) : (
          <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
            {lead.events.map((e) => (
              <li key={e.id}>
                {LEAD_STATUS_LABELS[e.status]} — {formatDateTime(e.at)}
                {e.actorName ? ` · by ${e.actorName}` : ""}
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
