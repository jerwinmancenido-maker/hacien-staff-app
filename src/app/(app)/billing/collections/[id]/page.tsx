import Link from "next/link";
import { formatBookletNumber, formatSerialDisplay } from "@/lib/billing/booklet";
import { notFound } from "next/navigation";
import { requirePagePermission } from "@/lib/auth/current-user";
import { can, canDeleteDocument } from "@/lib/permissions";
import { isCashEnabled } from "@/lib/cash/features";
import { formatDate, formatPeso } from "@/lib/format";
import { getCollectionView } from "@/lib/billing/views";
import { collectionDeleteBlocked } from "@/lib/services/document-delete";
import { Activity } from "@/components/Activity";
import { BillingNav } from "@/components/billing/BillingNav";
import { CollectionStatusChip, MethodLabel, PRINTABLE_DISCLAIMER } from "@/components/billing/BillingParts";
import { DeleteButton, VoidButton } from "@/components/purchasing/DocButtons";
import { PillTabs } from "@/components/PillTabs";
import { RecordBreadcrumbLabel } from "@/components/Sidebar";
import { Chip, PageHeader } from "@/components/ui";
import { CollectionAttachmentForm } from "@/components/billing/CollectionAttachmentForm";
import { uploadMaxMb } from "@/lib/business-docs/sniff";
import {
  addCollectionAttachmentsAction,
  deleteCollectionAction,
  markCollectionCheckedAction,
  voidCollectionAction,
} from "../../actions";

const day = (ymd: string | null) => (ymd ? formatDate(new Date(`${ymd}T00:00:00.000Z`)) : "—");

export default async function CollectionDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  const user = await requirePagePermission("view");
  const { id } = await params;
  const { tab: raw } = await searchParams;
  const tab = raw === "attachments" || raw === "activity" ? raw : "allocations";
  const c = await getCollectionView(id);
  if (!c) notFound();
  const canManage = can(user, "manage_billing");
  const canAttach = can(user, "record_billing");
  const cashOn = await isCashEnabled();
  const canVoid = canManage && c.status === "POSTED" && !c.withholdings.some((w) => w.status === "RECEIVED");
  // A void collection the server would refuse to delete (official receipt,
  // allocations, 2307, attachments incl. archived) is kept for BIR records —
  // show the note, not a Delete button that only refuses.
  const deleteBlocked =
    canDeleteDocument(user) && c.status === "VOID" ? await collectionDeleteBlocked(c) : false;

  return (
    <>
      <RecordBreadcrumbLabel label={c.number} />
      <PageHeader
        title={
          <>
            {c.number}
            <CollectionStatusChip status={c.status} />
            {c.isDeposit && <Chip tone="blue">Deposit</Chip>}
            {c.needsAdminCheck && c.status !== "VOID" && <Chip tone="dark">Needs Admin review</Chip>}
          </>
        }
        subtitle={`${c.customer.name} · ${PRINTABLE_DISCLAIMER}`}
        actions={
          <>
            <Link className="btn btn-secondary" href={`/print/collections/${id}`} target="_blank">
              Print / Save PDF
            </Link>
            {user.isAdmin && c.needsAdminCheck && c.status !== "VOID" && (
              <form action={markCollectionCheckedAction.bind(null, id)}>
                <button className="btn" type="submit">
                  Mark checked
                </button>
              </form>
            )}
            {canVoid && (
              <VoidButton
                label="Void"
                docLabel={`collection ${c.number}`}
                body="Voiding reverses allocations and billing statuses."
                onVoid={voidCollectionAction.bind(null, id)}
              />
            )}
            {canDeleteDocument(user) && c.status === "VOID" && !deleteBlocked && (
              <DeleteButton
                number={c.number}
                body={`${c.number} will be deleted. This cannot be undone, and its number will not be reused.`}
                onDelete={deleteCollectionAction.bind(null, id)}
              />
            )}
            {canDeleteDocument(user) && c.status === "VOID" && deleteBlocked && (
              <span className="small muted">Kept for BIR records</span>
            )}
          </>
        }
      />
      <BillingNav active="collections" />
      {c.status === "VOID" && (
        <div className="alert error" role="status">
          <b>Void.</b> {c.voidReason}
        </div>
      )}

      <div className="card">
        <dl className="kv kv-grid">
          <dt>Customer</dt>
          <dd>
            <Link href={`/customers/${c.customer.id}`}>{c.customer.name}</Link>
          </dd>
          <dt>Date</dt>
          <dd>{day(c.date)}</dd>
          <dt>Method</dt>
          <dd>
            <MethodLabel method={c.method} />
          </dd>
          <dt>Reference</dt>
          <dd>{c.reference ?? "—"}</dd>
          {c.method === "CHECK" && (
            <>
              <dt>Bank</dt>
              <dd>{c.checkBank ?? "—"}</dd>
              <dt>Check date</dt>
              <dd>{day(c.checkDate)}</dd>
            </>
          )}
          <dt>Receipt no.</dt>
          <dd>{formatSerialDisplay(c.receiptNo) ?? "—"}</dd>
          <dt>Deposited to</dt>
          <dd>
            {c.cashAccount ? (
              cashOn ? (
                <Link href={`/cash/accounts/${c.cashAccount.id}`}>{c.cashAccount.name}</Link>
              ) : (
                c.cashAccount.name
              )
            ) : (
              <span className="faint">Not assigned</span>
            )}
          </dd>
          <dt>Amount received</dt>
          <dd className="num strong">{formatPeso(c.amountReceived)}</dd>
          <dt>Cash applied</dt>
          <dd className="num">{formatPeso(c.cashApplied)}</dd>
          <dt>Unapplied credit</dt>
          <dd className="num">{formatPeso(c.unappliedCredit)}</dd>
          {c.notes && (
            <>
              <dt>Notes</dt>
              <dd style={{ whiteSpace: "pre-wrap" }}>{c.notes}</dd>
            </>
          )}
        </dl>
      </div>

      <PillTabs
        active={tab}
        tabs={[
          { key: "allocations", label: "Allocations", count: c.allocations.length, href: `/billing/collections/${id}?tab=allocations` },
          { key: "activity", label: "Activity", href: `/billing/collections/${id}?tab=activity` },
          { key: "attachments", label: "Attachments", count: c.attachments.length, href: `/billing/collections/${id}?tab=attachments` },
        ]}
      />

      {tab === "allocations" && (
        <div className="card">
          {c.allocations.length === 0 ? (
            <p className="faint">Fully unapplied — customer credit.</p>
          ) : (
            <div className="table-wrap">
              <table className="list">
                <thead>
                  <tr>
                    <th>Billing</th>
                    <th>Booklet</th>
                    <th className="num">Cash</th>
                    <th className="num">2307</th>
                  </tr>
                </thead>
                <tbody>
                  {c.allocations.map((a) => (
                    <tr key={a.id}>
                      <td>
                        <Link href={`/billing/billings/${a.billing.id}`}>{a.billing.number}</Link>
                      </td>
                      <td>#{formatBookletNumber(a.billing.invoiceNo)}</td>
                      <td className="num">{formatPeso(a.cashApplied)}</td>
                      <td className="num">{formatPeso(a.withholdingApplied)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {c.withholdings.length > 0 && (
            <div style={{ marginTop: 12 }}>
              <h3 className="section-title">BIR 2307</h3>
              <ul className="plain-list">
                {c.withholdings.map((w) => (
                  <li key={w.id} className="small">
                    {formatPeso(w.amount)} · {w.status === "RECEIVED" ? `Received${w.receivedAt ? ` ${day(w.receivedAt)}` : ""}` : "Pending"}
                    {w.periodFrom && w.periodTo ? ` · Period ${w.periodFrom} to ${w.periodTo}` : ""}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {tab === "activity" && (
        <Activity targets={[{ entityType: "Collection", ids: [c.id] }]} viewer={user} />
      )}

      {tab === "attachments" && (
        <div className="card">
          {c.attachments.length === 0 ? (
            <p className="faint">No attachments.</p>
          ) : (
            <ul className="plain-list">
              {c.attachments.map((a) => (
                <li key={a.id}>
                  <a href={a.href} target="_blank" rel="noreferrer">
                    {a.fileName}
                  </a>{" "}
                  <span className="faint small">
                    {Math.max(1, Math.round(a.sizeBytes / 1024))} KB · {a.uploadedBy} · {formatDate(a.createdAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {canAttach && c.status !== "VOID" ? (
            <CollectionAttachmentForm
              action={addCollectionAttachmentsAction.bind(null, id)}
              maxMb={uploadMaxMb()}
            />
          ) : c.status === "VOID" ? (
            <p className="faint small">Void collections can&apos;t take new attachments.</p>
          ) : (
            <p className="faint small">Your role can view collections but not attach files.</p>
          )}
        </div>
      )}
    </>
  );
}
