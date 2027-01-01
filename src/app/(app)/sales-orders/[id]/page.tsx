import { RecordBreadcrumbLabel } from "@/components/Sidebar";
import { WonTick } from "@/components/WonTick";
import Link from "next/link";
import type { ReactNode } from "react";
import { formatSerialDisplay } from "@/lib/billing/booklet";
import { notFound } from "next/navigation";
import { requirePagePermission } from "@/lib/auth/current-user";
import { can, canDeleteDocument, canVoid } from "@/lib/permissions";
import { getSalesOrderView } from "@/lib/quotes/views";
import { getSoCostMargin, getSoPurchasing } from "@/lib/purchasing/views";
import { formatDate, formatPeso } from "@/lib/format";
import { getBookletView, listBillings, listSalesOrderCollections } from "@/lib/billing/views";
import { creditLimitWarningText, customerExposure } from "@/lib/billing/customer-exposure";
import { db } from "@/lib/db";
import { CreditLimitWarning } from "@/components/billing/CreditLimitWarning";
import { salesOrderMoney } from "@/lib/billing/status";
import { soBillingSummary } from "@/lib/services/billings";
import { toScaled } from "@/lib/quotes/calc";
import { percentOf, salesOrderStage } from "@/lib/progress";
import { sumMoney } from "@/lib/purchasing/cost-margin";
import { Activity } from "@/components/Activity";
import { BillingStatusChip, CollectionStatusChip, OverdueBadge } from "@/components/billing/BillingParts";
import { PillTabs } from "@/components/PillTabs";
import { Chip, EmptyState, PageHeader } from "@/components/ui";
import { CartIcon } from "@/components/Icons";
import { OVERRIDE_NOTE } from "@/lib/quotes/withholding-defaults";
import { ItemsTable, QuoteStatusChip, SoStatusChip, TotalsBox } from "@/components/docs/DocParts";
import { SalesOrderActions } from "@/components/docs/QuoteActions";
import { SoCostMarginTab } from "@/components/purchasing/SoCostMarginTab";
import { PoStatusChip } from "@/components/purchasing/PoParts";
import { GovernmentDealBox } from "@/components/sales-orders/GovernmentDealBox";
import { VoidButton } from "@/components/purchasing/DocButtons";
import { DeliverySection } from "@/components/sales-orders/DeliverySection";
import { AttachmentsTab } from "@/components/AttachmentsTab";
import { OwnAttachmentsCard } from "@/components/OwnAttachmentsCard";
import { archiveAttachmentAction } from "@/app/(app)/attachments/actions";
import { SALES_ORDER_ATTACHMENT_KINDS } from "@/lib/attachment-kinds";
import { createReminderAction } from "@/app/(app)/reminders/actions";
import { listSalesOrderDeliveries } from "@/lib/services/deliveries";
import { listCustomerReturns } from "@/lib/services/customer-returns";
import { soDeliveryOverviewLabel, soDeliveryProgress, soHasRemainingToDeliver } from "@/lib/sales-orders/delivery";
import { deleteSalesOrderAction, recordDeliveryAction, reclassifySalesOrderBusinessAction, setSalesOrderGapReasonAction, uploadSalesOrderAttachmentsAction, voidCustomerReturnAction, voidDeliveryForOrder, voidSalesOrderAction } from "../actions";
import { listBusinesses } from "@/lib/services/businesses";
import { getSettingsSnapshot } from "@/lib/settings";
import { salesOrderGapState } from "@/lib/services/reconciliation";

const day = (ymd: string | null) => (ymd ? formatDate(new Date(`${ymd}T00:00:00.000Z`)) : "—");

const TABS = ["overview", "documents", "deliveries", "returns", "cost-margin", "activity", "attachments"] as const;
type Tab = (typeof TABS)[number];

// Documents sub-tabs: the five document types, one shown at a time.
const DOC_TABS = ["source", "billings", "collections", "deliveries", "purchase-orders"] as const;
type DocTab = (typeof DOC_TABS)[number];

/**
 * Adoption item 12: one type group inside the Documents tab — a heading
 * carrying the group's true count, then the group's rows in the shared
 * list table (or a None-yet line when the group is empty). VOID rows are
 * listed and marked, never hidden.
 */
function DocGroup({ label, count, children }: { label: string; count: number; children: ReactNode }) {
  return (
    <>
      <h3>
        {label} <span className="faint">({count})</span>
      </h3>
      {count === 0 ? (
        <p className="faint">None yet.</p>
      ) : (
        <div className="table-wrap items-table">
          <table className="list" aria-label={label}>
            <thead>
              <tr>
                <th>Document</th>
                <th>Number</th>
                <th>Date</th>
                <th className="num">Amount</th>
                <th>Status</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>{children}</tbody>
          </table>
        </div>
      )}
    </>
  );
}

export default async function SalesOrderPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ created?: string; tab?: string; record?: string; doc?: string }>;
}) {
  const user = await requirePagePermission("view");
  const { id } = await params;
  const { created, tab: rawTab, record, doc: rawDoc } = await searchParams;
  // Built on the server without cost fields for users who can't see costs.
  const so = await getSalesOrderView(id, user);
  if (!so) notFound();
  // PO numbers for everyone; links (and Create POs) only for cost users.
  const purchasing = await getSoPurchasing(so.id, user);
  // Show Create POs while any line still has unordered qty. A partial PO
  // (or a voided one) must not hide the menu.
  // Quote-less SOs (store conversions) have no quote gate: they are paid
  // orders awaiting fulfilment, so POs can be raised on them directly.
  const canCreatePos = user.isAdmin && so.canSeeCosts && so.status === "OPEN" && (so.quote === null || so.quote.status === "WON") && purchasing.needsMorePo;
  const [billingSummary, billings, costMargin, deliveries, collections, returns, gapState] = await Promise.all([
    soBillingSummary(so.id),
    listBillings({ salesOrderId: so.id }),
    so.canSeeCosts ? getSoCostMargin(so.id, user) : Promise.resolve(null),
    listSalesOrderDeliveries(so.id),
    listSalesOrderCollections(so.id),
    listCustomerReturns(so.id),
    // E7: the gap-reason editor shows only while a billing gap exists.
    can(user, "edit_data") && so.status !== "VOID" ? salesOrderGapState(so.id) : Promise.resolve(null),
  ]);
  const money = billingSummary
    ? salesOrderMoney(so.status, billingSummary.contractPrice, [
        {
          status: "OPEN",
          amount: billingSummary.billed,
          cashApplied: billingSummary.cashCollected,
          withholdingApplied: billingSummary.withholdingCollected,
          settledApplied: billingSummary.settledApplied,
        },
      ])
    : null;
  // Adoption item 15: the derived stage for the header, from the SAME
  // item-7 measures the SO list computes — delivered from the live lines,
  // billed/paid from soBillingSummary (the list's exact aggregates:
  // non-void billings; POSTED allocations + POSTED return-credit
  // applications). Computed at render, never stored.
  const stage = billingSummary
    ? salesOrderStage(so.status, {
        deliveredPct: percentOf(
          sumMoney(so.items.map((i) => i.deliveredQty ?? "0.00")),
          sumMoney(so.items.map((i) => i.qty)),
        ),
        billedPct: percentOf(billingSummary.billed, billingSummary.contractPrice),
        paidPct: percentOf(billingSummary.collected, billingSummary.billed),
      })
    : null;
  const canBill = can(user, "record_billing") && so.status === "OPEN" && !so.businessId && money != null && toScaled(money.leftToBill, 2) > 0n;
  const canCollect = can(user, "record_billing") && so.status === "OPEN" && !so.businessId && money != null && toScaled(money.unpaidBilled, 2) > 0n;
  // Adoption item 12: Record delivery joins the Actions menu under the
  // same conditions the Deliveries tab itself uses (edit_data + OPEN)
  // plus something still left to deliver (the section's own computation).
  const canRecordDelivery =
    can(user, "edit_data") &&
    so.status === "OPEN" &&
    soHasRemainingToDeliver(so.items.map((i) => ({ qty: i.qty, deliveredQty: i.deliveredQty ?? "0.00" })));
  // Documents tab: VOID POs join the live ones there, marked VOID — the
  // tab is the register of everything ever linked to this order.
  // getSoPurchasing deliberately returns live POs only (its progress
  // maths), so the void ones are fetched here in the same row shape,
  // total kept cost-only exactly like the live rows.
  const voidPurchaseOrders = (
    await db.purchaseOrder.findMany({
      where: { salesOrderId: so.id, status: "VOID" },
      orderBy: [{ date: "desc" }, { number: "desc" }],
      select: { id: true, number: true, status: true, subtotal: true, supplier: { select: { name: true } } },
    })
  ).map((po) => ({
    id: po.id,
    number: po.number,
    status: po.status,
    supplierName: po.supplier.name,
    ...(so.canSeeCosts ? { total: po.subtotal.toString() } : {}),
  }));
  const documentPurchaseOrders = [...purchasing.purchaseOrders, ...voidPurchaseOrders];
  const sourceCount = (so.quote ? 1 : 0) + (so.storeOrder ? 1 : 0);
  // Business entity: Admins get the reclassify form; everyone sees the label.
  const allBusinesses = user.isAdmin ? await listBusinesses() : [];
  const { settings } = await getSettingsSnapshot();
  // Phase 2 #6: credit-limit warning (never a block). The SO save action
  // redirects to this page, so this banner is what "warn on SO save" shows;
  // the figure comes from the ONE customerExposure helper the billing form
  // also uses, so both screens always quote the same number (scenario C1).
  const exposure = await customerExposure(db, so.customer.id);
  const overdueOnSo = billings.find((b) => b.overdue.overdue && !b.isGovernment);

  // Documents is for everyone; Cost & margin stays cost-users only.
  const tab: Tab =
    rawTab === "cost-margin" ? (so.canSeeCosts ? "cost-margin" : "overview") : TABS.includes(rawTab as Tab) ? (rawTab as Tab) : "overview";
  // Documents sub-tabs: one document type at a time, Source first — an
  // absent or unknown doc param lands on Source.
  const docTab: DocTab = DOC_TABS.includes(rawDoc as DocTab) ? (rawDoc as DocTab) : "source";
  // DR booklet state for the delivery form's next-free hint — the same view
  // the booklet page prints, so the hint can never disagree with it.
  const drBooklet = tab === "deliveries" ? await getBookletView("DR") : null;
  const base = `/sales-orders/${id}`;
  const costWarnings = costMargin?.warnings.length ?? 0;

  return (
    <>
      <RecordBreadcrumbLabel label={so.number} />
      <WonTick />
      <PageHeader
        title={
          <>
            {so.number}
            {so.business && <Chip tone="dark">{so.business.shortLabel}</Chip>}
            {money?.completed ? <Chip tone="grey">Fully billed &amp; paid</Chip> : <SoStatusChip status={so.status} />}
            {stage && stage !== "Closed" && !(money?.completed && stage === "Paid in full") && <Chip tone="grey">{stage}</Chip>}
          </>
        }
        subtitle={
          <>
            {so.customer.name} · Buyer PO {so.buyerPoNo ?? "—"} {overdueOnSo && <OverdueBadge label={overdueOnSo.overdue.label} />}
          </>
        }
        actions={
          <SalesOrderActions id={so.id} number={so.number} status={so.status} canEdit={can(user, "edit_data")} canVoid={canVoid(user)} canDelete={canDeleteDocument(user)} voidAction={voidSalesOrderAction} deleteAction={deleteSalesOrderAction} billings={billings.map((b) => ({ id: b.id, number: b.number }))} canBill={canBill} canCreatePos={canCreatePos} canCollect={canCollect} canRecordDelivery={canRecordDelivery} customerId={so.customer.id} isAdmin={user.isAdmin} ownCompanyName={settings.company.name} currentBusinessId={so.businessId} businesses={allBusinesses} reclassifyBusinessAction={reclassifySalesOrderBusinessAction.bind(null, so.id)} showGapNote={gapState?.show ?? false} gapPartial={gapState?.partial ?? false} gapReasonCode={so.gapReasonCode} currentGapNote={so.gapNote} setGapReasonAction={setSalesOrderGapReasonAction.bind(null, so.id)} canRemind={can(user, "edit_data")} reminderAction={createReminderAction} />
        }
      />
      {created && (
        <div className="alert ok" role="status">
          Created {created} draft PO{created === "1" ? "" : "s"}. They need approval before they&apos;re sent.
        </div>
      )}
      {so.status === "VOID" && (
        <div className="alert error" role="status">
          <b>Void.</b> {so.voidReason}
        </div>
      )}
      {so.business && (
        <div className="alert warn" role="status">
          This order belongs to <b>{so.business.name}</b>. It is tracked here for operations and profit, and stays out of{" "}
          {settings.company.name}&apos;s sales, Books, and tax figures. Billing for it is issued by {so.business.name}, not
          from this app&apos;s booklet.
        </div>
      )}
      <CreditLimitWarning text={creditLimitWarningText(exposure)} />

      <PillTabs
        active={tab}
        tabs={[
          { key: "overview", label: "Overview", href: base },
          { key: "documents", label: "Documents", count: billings.length + collections.length + deliveries.length + documentPurchaseOrders.length + sourceCount, href: `${base}?tab=documents` },
          { key: "deliveries", label: "Deliveries", count: deliveries.length, href: `${base}?tab=deliveries` },
          {
            key: "returns",
            label: "Returns",
            count: returns.filter((r) => r.status === "POSTED").length,
            href: `${base}?tab=returns`,
          },
          ...(so.canSeeCosts
            ? [
                {
                  key: "cost-margin",
                  label: "Cost & margin",
                  count: costWarnings ? undefined : costMargin?.rows.length,
                  chip: costWarnings ? `${costWarnings} warning${costWarnings === 1 ? "" : "s"}` : undefined,
                  chipTone: costWarnings ? "amber" : undefined,
                  href: `${base}?tab=cost-margin`,
                } as const,
              ]
            : []),
          { key: "activity", label: "Activity", href: `${base}?tab=activity` },
          {
            key: "attachments",
            label: "Attachments",
            count: so.attachments.length + deliveries.flatMap((d) => d.attachments).length,
            href: `${base}?tab=attachments`,
          },
        ]}
      />

      {tab === "cost-margin" && costMargin && <SoCostMarginTab summary={costMargin} />}

      {tab === "documents" && (
        <div className="card">
          <h2>Documents</h2>
          <p className="small muted">Every document linked to this order, grouped by type with its count. Receiving and supplier bills stay in the Cost &amp; margin tab.</p>
          <PillTabs
            active={docTab}
            ariaLabel="Document types"
            tabs={[
              { key: "source", label: "Source", count: sourceCount, href: `${base}?tab=documents&doc=source` },
              { key: "billings", label: "Billings", count: billings.length, href: `${base}?tab=documents&doc=billings` },
              { key: "collections", label: "Collections", count: collections.length, href: `${base}?tab=documents&doc=collections` },
              { key: "deliveries", label: "Delivery receipts", count: deliveries.length, href: `${base}?tab=documents&doc=deliveries` },
              { key: "purchase-orders", label: "Purchase orders", count: documentPurchaseOrders.length, href: `${base}?tab=documents&doc=purchase-orders` },
            ]}
          />
          {docTab === "source" && (
            <DocGroup label="Source" count={sourceCount}>
              {so.quote && (
                <tr className="clickable row-has-link">
                  <td>
                    <Link href={`/quotes/${so.quote.id}`} className="row-stretched-link" tabIndex={-1} aria-hidden />
                    Source quote
                  </td>
                  <td className="strong">
                    <Link href={`/quotes/${so.quote.id}`} target="_blank" rel="noopener">{so.quote.number}</Link>
                  </td>
                  <td>{day(so.quote.date)}</td>
                  <td className="num">{formatPeso(so.quote.contractPrice)}</td>
                  <td>
                    <QuoteStatusChip status={so.quote.status} />
                  </td>
                  <td />
                </tr>
              )}
              {so.storeOrder && (
                <tr className="clickable row-has-link">
                  <td>
                    <Link href={`/store-orders/${so.storeOrder.id}`} className="row-stretched-link" tabIndex={-1} aria-hidden />
                    Web order
                  </td>
                  <td className="strong">
                    <Link href={`/store-orders/${so.storeOrder.id}`}>{so.storeOrder.number}</Link>
                  </td>
                  <td>{day(so.date)}</td>
                  <td className="num">{formatPeso(so.totals.contractPrice)}</td>
                  <td>Paid</td>
                  <td />
                </tr>
              )}
            </DocGroup>
          )}
          {docTab === "billings" && (
            <DocGroup label="Billings" count={billings.length}>
              {billings.map((b) => (
                <tr key={b.id} className="clickable row-has-link">
                  <td>
                    <Link href={`/billing/billings/${b.id}`} className="row-stretched-link" tabIndex={-1} aria-hidden />
                    Billing
                  </td>
                  <td className="strong">
                    <Link href={`/billing/billings/${b.id}`} target="_blank" rel="noopener">{b.number}</Link>
                  </td>
                  <td>{day(b.invoiceDate)}</td>
                  <td className="num">{formatPeso(b.amount)}</td>
                  <td>
                    <BillingStatusChip status={b.status} />
                  </td>
                  <td>
                    <Link href={`/print/billings/${b.id}`} target="_blank" rel="noopener">
                      Print
                    </Link>
                  </td>
                </tr>
              ))}
            </DocGroup>
          )}
          {docTab === "collections" && (
            <DocGroup label="Collections" count={collections.length}>
              {collections.map((c) => (
                <tr key={c.id} className="clickable row-has-link">
                  <td>
                    <Link href={`/billing/collections/${c.id}`} className="row-stretched-link" tabIndex={-1} aria-hidden />
                    Collection
                  </td>
                  <td className="strong">
                    <Link href={`/billing/collections/${c.id}`} target="_blank" rel="noopener">{c.number}</Link>
                  </td>
                  <td>{day(c.date)}</td>
                  <td className="num">{formatPeso(c.amountReceived)}</td>
                  <td>
                    <CollectionStatusChip status={c.status} />
                  </td>
                  <td />
                </tr>
              ))}
            </DocGroup>
          )}
          {docTab === "deliveries" && (
            <DocGroup label="Delivery receipts" count={deliveries.length}>
              {deliveries.map((d) => (
                <tr key={d.id} className="clickable row-has-link">
                  <td>
                    <Link href={`${base}?tab=deliveries`} className="row-stretched-link" tabIndex={-1} aria-hidden />
                    Delivery receipt
                  </td>
                  <td className="strong">
                    <Link href={`${base}?tab=deliveries`} target="_blank" rel="noopener">{formatSerialDisplay(d.drNumber)}</Link>
                  </td>
                  <td>{day(d.deliveryDate ? new Date(d.deliveryDate).toISOString().slice(0, 10) : null)}</td>
                  <td className="num">—</td>
                  <td>{d.voidedAt ? "Void" : "Delivered"}</td>
                  <td>
                    {!d.voidedAt && (
                      <Link href={`/print/deliveries/${d.id}/attachment`} target="_blank" rel="noopener">
                        Print
                      </Link>
                    )}
                  </td>
                </tr>
              ))}
            </DocGroup>
          )}
          {docTab === "purchase-orders" && (
            <DocGroup label="Purchase orders" count={documentPurchaseOrders.length}>
              {documentPurchaseOrders.map((p) => (
                <tr key={p.number} className={p.id ? "clickable row-has-link" : undefined}>
                  <td>
                    {p.id ? (
                      <Link href={`/purchase-orders/${p.id}`} className="row-stretched-link" tabIndex={-1} aria-hidden />
                    ) : null}
                    Purchase order · {p.supplierName}
                  </td>
                  <td className="strong">
                    {p.id ? <Link href={`/purchase-orders/${p.id}`} target="_blank" rel="noopener">{p.number}</Link> : p.number}
                  </td>
                  <td>—</td>
                  <td className="num">{p.total ? formatPeso(p.total) : "—"}</td>
                  <td>
                    <PoStatusChip status={p.status} />
                  </td>
                  <td />
                </tr>
              ))}
            </DocGroup>
          )}
        </div>
      )}
      {tab === "deliveries" && (
          <DeliverySection
            startOpen={record === "1"}
            nextDrNo={drBooklet?.nextFree ?? null}
            drSeriesFrom={drBooklet?.range.seriesFrom ?? null}
            drSeriesTo={drBooklet?.range.seriesTo ?? null}
            status={so.status}
            items={so.items.map((i) => ({
              id: i.id,
              description: i.description,
              unit: i.unit,
              qty: i.qty,
              deliveredQty: i.deliveredQty ?? "0.00",
            }))}
            deliveries={deliveries.map((d) => ({
              id: d.id,
              drNumber: d.drNumber,
              deliveryDate: d.deliveryDate,
              receivedBy: d.receivedBy,
              receivedDate: d.receivedDate,
              idSightChecked: d.idSightChecked,
              idCheckedBy: d.idCheckedBy,
              idCheckedAt: d.idCheckedAt,
              voidedAt: d.voidedAt,
              voidReason: d.voidReason,
              notes: d.notes,
              items: d.items.map((di) => ({
                id: di.id,
                salesOrderItemId: di.salesOrderItemId,
                qty: di.qty.toString(),
                serialNumbers: di.serialNumbers,
                salesOrderItem: di.salesOrderItem,
              })),
              attachments: d.attachments,
            }))}
            canEdit={can(user, "edit_data")}
            canVoid={canVoid(user)}
            action={recordDeliveryAction.bind(null, so.id)}
            voidAction={voidDeliveryForOrder.bind(null, so.id)}
          />
      )}
      {tab === "activity" && (
        <Activity
          targets={[
            { entityType: "SalesOrder", ids: [so.id] },
            { entityType: "Billing", ids: billings.map((b) => b.id) },
            { entityType: "Collection", ids: collections.map((c) => c.id) },
            { entityType: "Delivery", ids: deliveries.map((d) => d.id) },
          ]}
          viewer={user}
        />
      )}

      {tab === "returns" && (
        <div className="card">
          <div className="card-head">
            <h2>Returns from customer</h2>
            {so.status !== "VOID" && can(user, "edit_data") && (
              <Link className="btn btn-secondary" href={`/sales-orders/${so.id}/returns/new`}>
                Record return
              </Link>
            )}
          </div>
          {returns.length === 0 ? (
            <EmptyState icon={<CartIcon size={20} />} line="Nothing returned yet. Returned goods come off what was delivered, and their value becomes customer credit." />
          ) : (
            <div className="table-wrap items-table">
              <table className="list" aria-label="Customer returns">
                <thead>
                  <tr>
                    <th>Credit memo</th>
                    <th>Returned</th>
                    <th>Items</th>
                    <th className="num">Credit</th>
                    <th>Status</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {returns.map((r) => (
                    <tr key={r.id} className={r.status === "VOID" ? "inactive" : undefined}>
                      <td className="strong">{r.number}</td>
                      <td>{day(r.returnDate)}</td>
                      <td className="small">
                        {r.items.map((x, n) => (
                          <div key={n}>
                            {x.description.split("\n")[0]}: <b>{x.qtyReturned.replace(/\.00$/, "")}</b> × {formatPeso(x.unitPrice)} = {formatPeso(x.amount)}
                          </div>
                        ))}
                        {r.reason && <div className="faint">{r.reason}</div>}
                        {r.voidReason && <div className="faint">Void: {r.voidReason}</div>}
                      </td>
                      <td className="num">
                        {formatPeso(r.amount)}
                        {r.creditApplied !== "0.00" && <div className="faint">applied {formatPeso(r.creditApplied)}</div>}
                      </td>
                      <td>{r.status === "VOID" ? "Void" : "Posted"}</td>
                      <td>
                        {r.status !== "VOID" && canVoid(user) && (
                          <VoidButton
                            label="Void"
                            docLabel="customer return"
                            body={`${r.number} will be marked Void, its quantities put back on the order, and any credit already applied reversed.`}
                            onVoid={voidCustomerReturnAction.bind(null, id, r.id)}
                          />
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === "attachments" && (
        <div className="details-stack">
          <OwnAttachmentsCard
            title="Sales order files"
            emptyText="No files attached to this sales order yet. Attach the customer's PO here."
            files={so.attachments}
            canArchive={canDeleteDocument(user)}
            archiveAction={archiveAttachmentAction}
            upload={
              can(user, "edit_data") && so.status !== "VOID"
                ? { action: uploadSalesOrderAttachmentsAction.bind(null, so.id), kinds: SALES_ORDER_ATTACHMENT_KINDS, idPrefix: "so-attach" }
                : null
            }
          />
          {deliveries.some((d) => d.attachments.length > 0) && (
            <AttachmentsTab sections={[{ label: "Deliveries", files: deliveries.flatMap((d) => d.attachments) }]} />
          )}
        </div>
      )}

      {tab === "overview" && (
        <>
          <div className="card">
            <dl className="kv kv-grid">
              <dt>Customer</dt>
              <dd>
                <Link href={`/customers/${so.customer.id}`}>{so.customer.name}</Link>
              </dd>
              {so.quote ? (
                <>
                  <dt>From quote</dt>
                  <dd>
                    <Link href={`/quotes/${so.quote.id}`}>{so.quote.number}</Link> <QuoteStatusChip status={so.quote.status} />
                  </dd>
                </>
              ) : so.storeOrder ? (
                <>
                  <dt>Web order</dt>
                  <dd>
                    <Link href={`/store-orders/${so.storeOrder.id}`}>{so.storeOrder.number}</Link>
                  </dd>
                </>
              ) : (
                <>
                  <dt>From quote</dt>
                  <dd>—</dd>
                </>
              )}
              <dt>Buyer PO no.</dt>
              <dd>{so.buyerPoNo ?? "—"}</dd>
              {so.quote?.buyerPoNo?.trim() && so.quote.buyerPoNo.trim() !== so.buyerPoNo && (
                <>
                  <dt>RFQ no.</dt>
                  <dd>{so.quote.buyerPoNo.trim()}</dd>
                </>
              )}
              <dt>Buyer PO date</dt>
              <dd>{day(so.buyerPoDate)}</dd>
              <dt>SO date</dt>
              <dd>{day(so.date)}</dd>
              <dt>Tracking ref</dt>
              <dd>{so.trackingRef ?? "—"}</dd>
              <dt>Contact</dt>
              <dd>{so.contact ? `${so.contact.name}${so.contact.email ? ` · ${so.contact.email}` : ""}` : "—"}</dd>
              <dt>Delivery address</dt>
              <dd style={{ whiteSpace: "pre-wrap" }}>{so.deliveryAddress ?? "—"}</dd>
              <dt>Terms</dt>
              <dd>{so.terms ?? "—"}</dd>
              <dt>Withholding</dt>
              <dd>{so.withholding.length ? so.withholding.map((w) => w.label).join(", ") : "None"}</dd>
              {so.notes && (
                <>
                  <dt>Notes</dt>
                  <dd style={{ whiteSpace: "pre-wrap" }}>{so.notes}</dd>
                </>
              )}
            </dl>
          </div>
          {so.customer.withholdingType === "GOVERNMENT" && (
            <GovernmentDealBox so={so} canEdit={can(user, "edit_data")} />
          )}
          <div className="card">
            <h2>Items</h2>
            {so.changedLineCount > 0 && (
              <p className="small muted">
                {so.changedLineCount} line{so.changedLineCount === 1 ? "" : "s"} changed from quote
              </p>
            )}
            <ItemsTable
              items={so.items.map((i) => ({
                ...i,
                overrideNote: i.withholdingOverride ? OVERRIDE_NOTE : null,
              }))}
              showCosts={so.canSeeCosts}
              shortName={settings.identity.appShortName}
            />
            <div className="totals-wrap">
              <TotalsBox totals={so.totals} showCosts={so.canSeeCosts} />
            </div>
          </div>
          <p className="small muted">
            Deliveries:{" "}
            {soDeliveryOverviewLabel(
              soDeliveryProgress(
                so.items.map((i) => ({
                  qty: i.qty,
                  deliveredQty: i.deliveredQty ?? "0.00",
                })),
              ),
            )}{" "}
            · <Link href={`${base}?tab=deliveries`}>View →</Link>
          </p>
          {billingSummary && (
            <div className="card" aria-label="Billing">
              <div className="card-head">
                <h2>Billing</h2>
              </div>
              {money && (
                <dl className="kv kv-grid" aria-label="Sales order money">
                  <dt>Left to bill</dt>
                  <dd className="num">{formatPeso(money.leftToBill)}</dd>
                  <dt>Unpaid billed</dt>
                  <dd className="num">{formatPeso(money.unpaidBilled)}</dd>
                  <dt>Cash collected</dt>
                  <dd className="num">{formatPeso(money.cashCollected)}</dd>
                  <dt>2307 received</dt>
                  <dd className="num">{formatPeso(money.received2307)}</dd>
                  <dt>Total paid</dt>
                  <dd className="num strong">{formatPeso(money.totalPaid)}</dd>
                </dl>
              )}
              {billings.length === 0 && (
                <p className="faint">No billings yet. Write the booklet invoice number you issued.</p>
              )}
              <p>
                <Link href={`${base}?tab=documents&doc=billings`}>View billings →</Link>
              </p>
            </div>
          )}
          <div className="card so-purchasing-progress" aria-label="Purchasing">
            <div className="card-head">
              <h2>Purchasing progress</h2>
              <div className="right small muted">
                {purchasing.received} of {purchasing.total} received
                {so.canSeeCosts && (
                  <>
                    {" · "}
                    <Link className="btn-link small" href={`${base}?tab=cost-margin`}>
                      Cost &amp; margin →
                    </Link>
                  </>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </>
  );
}
