import { RecordBreadcrumbLabel } from "@/components/Sidebar";
import Link from "next/link";
import { formatBookletNumber } from "@/lib/billing/booklet";
import { notFound } from "next/navigation";
import { requirePagePermission } from "@/lib/auth/current-user";
import { can, canSeeTin } from "@/lib/permissions";
import { getCustomer } from "@/lib/services/companies";
import { getSettingsSnapshot } from "@/lib/settings";
import { WITHHOLDING_LABELS } from "@/lib/validation/companies";
import { formatDate, formatPeso } from "@/lib/format";
import { db } from "@/lib/db";
import { ConfirmAction } from "@/components/ConfirmAction";
import { ContactCards } from "@/components/ContactCards";
import { CustomerOverview } from "@/components/CustomerOverview";
import { PillTabs } from "@/components/PillTabs";
import { Activity } from "@/components/Activity";
import { Chip, EmptyState, PageHeader } from "@/components/ui";
import { AddressCards } from "@/components/AddressCards";
import { DocumentsTab } from "@/components/DocumentsTab";
import { TransactionsTab, type TransactionsSearch } from "@/components/TransactionsTab";
import { listAddresses } from "@/lib/services/addresses";
import { documentExpiryCounts, expiryWarningDays } from "@/lib/services/business-documents";
import { listTransactions, openDocumentStats } from "@/lib/services/transactions";
import { customerArSnapshot, listBillings, listCollections } from "@/lib/billing/views";
import { customerExposure } from "@/lib/billing/customer-exposure";
import { listItemHistory } from "@/lib/items/history";
import { ApplyCreditForm } from "@/components/billing/ApplyCreditForm";
import { OverdueBadge } from "@/components/billing/BillingParts";
import { PlusIcon, CoinIcon } from "@/components/Icons";
import { resolveCompanyTab } from "@/lib/company-tabs";
import { listWithholdingRates, toSnapshot } from "@/lib/services/withholding";
import {
  allowGovVatOption,
  customerWithholdingChipLabel,
  parseWithholdingPick,
  WITHHOLDING_DEFAULT_CODES,
} from "@/lib/quotes/withholding-defaults";
import { CustomerForm } from "../CustomerForm";
import { duplicateCustomerAction, saveCustomerAction, setCustomerActiveAction } from "../actions";
import { sendStatementReminderAction } from "./statement-actions";
import { StatementReminderForm } from "@/components/billing/StatementReminderForm";
import { currentTaxCategoryWarning } from "@/lib/print/tax-category";
import { statementReminderPreview } from "@/lib/services/statement-reminder";

/** YMD string -> settled date style, via the shared formatDate() (the local day() wrapper pattern). */
const day = (ymdStr: string | null) => (ymdStr ? formatDate(new Date(`${ymdStr}T00:00:00.000Z`)) : "");

export default async function CustomerPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string; archived?: string } & TransactionsSearch>;
}) {
  const user = await requirePagePermission("view");
  const { id } = await params;
  const search = await searchParams;
  const tab = resolveCompanyTab(search.tab);
  const customer = await getCustomer(id);
  if (!customer) notFound();
  const { settings } = await getSettingsSnapshot();
  const canEdit = can(user, "edit_data");
  const whRates = (await listWithholdingRates(undefined, { activeOnly: true })).map(toSnapshot);
  const rates = allowGovVatOption()
    ? whRates
    : whRates.filter((r) => r.code !== WITHHOLDING_DEFAULT_CODES.GOV_VAT_5);
  const allRates = (await listWithholdingRates(undefined, { activeOnly: false })).map(toSnapshot);
  const savedPick = parseWithholdingPick(customer.defaultWithholding);
  const savedPickSnaps = savedPick == null ? null : allRates.filter((r) => savedPick.includes(r.code));
  const pickChip = customerWithholdingChipLabel(savedPickSnaps);
  const { contacts, ...record } = customer;
  const main = contacts.find((c) => c.isMain && c.active);
  const owner = { kind: "customer", id } as const;
  const warnDays = await expiryWarningDays();
  const [addresses, docCounts, docStats, ar, exposure, txnList] = await Promise.all([
    listAddresses(owner, { includeArchived: true }),
    documentExpiryCounts(owner, warnDays),
    openDocumentStats(owner, user),
    customerArSnapshot(id),
    // Finding 1022: the overview shows the ONE customerExposure helper figure
    // (third caller after the SO page and the billing form), so the credit
    // warning here can never quote a different number than those surfaces.
    customerExposure(db, id),
    // Finding 206: ONE unfiltered listTransactions call — the same source the
    // Transactions tab lists. Its totalRows is the tab count and its first-page
    // rows feed the Overview's document numbers, so both surfaces always agree
    // with the tab itself (no second query that could drift).
    listTransactions(owner, {}, user),
  ]);
  const docIds = (await db.businessDocument.findMany({ where: { customerId: id }, select: { id: true } })).map((d) => d.id);
  const overdueLabel = ar.anyOverdue ? `Overdue ${formatPeso(ar.overdue)}` : null;

  // Fetch latest audit activity timestamp for overview stat card
  const lastActivity = await db.auditLog.findFirst({
    where: {
      OR: [
        { entityType: "Customer", entityId: id },
        { entityType: "Contact", entityId: { in: contacts.map((c) => c.id) } },
        { entityType: "Address", entityId: { in: addresses.map((a) => a.id) } },
        { entityType: "BusinessDocument", entityId: { in: docIds } },
      ],
    },
    orderBy: { at: "desc" },
    select: { at: true },
  });
  // Latest of the audit log, documents, and the last quote / SO / billing /
  // collection / delivery change. Transactions never wrote audit rows for the
  // customer itself, so their updatedAt is the activity signal — without it
  // a November bill and payment still showed an October last activity.
  const docChanges = await Promise.all([
    db.quote.findFirst({ where: { customerId: id }, orderBy: { updatedAt: "desc" }, select: { updatedAt: true } }),
    db.salesOrder.findFirst({ where: { customerId: id }, orderBy: { updatedAt: "desc" }, select: { updatedAt: true } }),
    db.billing.findFirst({ where: { customerId: id }, orderBy: { updatedAt: "desc" }, select: { updatedAt: true } }),
    db.collection.findFirst({ where: { customerId: id }, orderBy: { updatedAt: "desc" }, select: { updatedAt: true } }),
    db.delivery.findFirst({ where: { salesOrder: { customerId: id } }, orderBy: { updatedAt: "desc" }, select: { updatedAt: true } }),
  ]);
  const lastActivityAt =
    [lastActivity?.at, docStats?.lastDocAt, ...docChanges.map((d) => d?.updatedAt)]
      .filter((d): d is Date => !!d)
      .sort((a, b) => b.getTime() - a.getTime())[0] ?? null;

  return (
    <>
      <RecordBreadcrumbLabel label={customer.name} />
      <PageHeader
        title={
          <>
            {customer.name}
            <Chip tone="grey">{pickChip}</Chip>
            {!(savedPick && savedPick.length > 0 && customer.withholdingType === "NONE") && (
              <Chip tone="grey">
                {WITHHOLDING_LABELS[customer.withholdingType]}
              </Chip>
            )}
            {!customer.active ? (
              <Chip tone="grey">Inactive</Chip>
            ) : (
              <Chip tone="grey">Active</Chip>
            )}
            {ar.anyOverdue && <OverdueBadge label="Overdue" />}
          </>
        }
        subtitle={
          [
            canSeeTin(user) && customer.tin ? `TIN: ${customer.tin}` : null,
            main ? `Main contact: ${main.name}` : null,
          ]
            .filter(Boolean)
            .join(" · ") || "Customer record"
        }
        actions={
          canEdit && (
            <>
              {customer.active ? (
                <ConfirmAction
                  action={setCustomerActiveAction.bind(null, id, false)}
                  label="Mark inactive"
                  title="Mark inactive?"
                  body="It can't be used on new documents. History stays."
                  danger
                />
              ) : (
                <ConfirmAction
                  action={setCustomerActiveAction.bind(null, id, true)}
                  label="Mark active"
                  title="Mark active?"
                  body="It can be used on new documents again."
                />
              )}
              <ConfirmAction
                action={duplicateCustomerAction.bind(null, id)}
                label="Duplicate customer"
                title={`Duplicate ${customer.name}?`}
                body="Creates a copy with (copy) in the name and copies saved addresses. The TIN is left blank."
                confirmLabel="Duplicate"
              />
              <Link className="btn" href={`/contacts/new?customer=${id}`}>
                <PlusIcon /> Add contact
              </Link>
            </>
          )
        }
      />

      <PillTabs
        active={tab}
        tabs={[
          { key: "overview", label: "Overview", href: `/customers/${id}` },
          { key: "details", label: "Details", href: `/customers/${id}?tab=details` },
          {
            key: "addresses",
            label: "Addresses",
            count: addresses.filter((a) => !a.archivedAt).length,
            dot: addresses.some((a) => !a.archivedAt && a.needsReview) ? "amber" : undefined,
            href: `/customers/${id}?tab=addresses`,
          },
          {
            key: "contacts",
            label: "Contacts",
            count: contacts.filter((c) => c.active).length,
            href: `/customers/${id}?tab=contacts`,
          },
          {
            key: "documents",
            label: "Documents",
            count: docCounts.active,
            dot: docCounts.expired ? "red" : docCounts.expiring ? "amber" : undefined,
            href: `/customers/${id}?tab=documents`,
          },
          { key: "transactions", label: "Transactions", count: txnList.totalRows, href: `/customers/${id}?tab=transactions` },
          { key: "balances", label: "Balances", href: `/customers/${id}?tab=balances` },
          { key: "prices", label: "Price history", href: `/customers/${id}?tab=prices` },
          { key: "activity", label: "Activity", href: `/customers/${id}?tab=activity` },
        ]}
      />

      {tab === "overview" && (
        <CustomerOverview
          canSeeTin={canSeeTin(user)}
          customer={customer}
          contacts={contacts}
          canEdit={canEdit}
          lastActivityDate={lastActivityAt}
          addresses={addresses}
          docCounts={docCounts}
          docStats={docStats}
          warnDays={warnDays}
          ar={{ ...ar, overdueLabel }}
          exposure={exposure}
          recentDocs={txnList.rows.slice(0, 5)}
        />
      )}

      {tab === "details" && (
        <div className="card">
          <CustomerForm
            customer={record}
            terms={settings.lists.paymentTerms}
            rates={rates}
            action={saveCustomerAction.bind(null, id)}
            canEdit={canEdit}
            canSeeTin={canSeeTin(user)}
            canEditWithholding={user.isAdmin}
            addresses={addresses}
          />
        </div>
      )}

      {tab === "addresses" && (
        <AddressCards addresses={addresses} ownerKind="customer" ownerId={id} canEdit={canEdit} />
      )}

      {tab === "contacts" && (
        <ContactCards
          contacts={contacts}
          ownerKind="customer"
          ownerId={id}
          canEdit={canEdit}
          emptyLine="Add a contact so we know who to talk to."
        />
      )}

      {tab === "documents" && (
        <DocumentsTab owner={owner} canEdit={canEdit} showArchived={search.archived === "1"} warnDays={warnDays} />
      )}

      {tab === "transactions" && <TransactionsTab owner={owner} user={user} contacts={contacts} search={search} />}

      {tab === "balances" && <CustomerBalances customerId={id} canManage={can(user, "manage_billing")} />}
      {tab === "prices" && <CustomerPriceHistory customerId={id} />}

      {tab === "activity" && (
        <Activity
          targets={[
            { entityType: "Customer", ids: [id] },
            { entityType: "Contact", ids: contacts.map((c) => c.id) },
            { entityType: "Address", ids: addresses.map((a) => a.id) },
            { entityType: "BusinessDocument", ids: docIds },
          ]}
          title="Recent activity"
        />
      )}
    </>
  );
}

/** S-55: prices this customer was last quoted/charged per item. Prices only — never costs. */
async function CustomerPriceHistory({ customerId }: { customerId: string }) {
  const rows = await listItemHistory({ customerId });
  return (
    <div className="details-stack">
      <div className="card">
        <div className="card-head">
          <h2>Price history</h2>
        </div>
        {rows.length === 0 ? (
          <p className="faint">No quoted prices for this customer yet.</p>
        ) : (
          <div className="table-wrap">
            <table className="list" aria-label="Customer price history">
              <thead>
                <tr>
                  <th>Item</th>
                  <th className="num">Last price</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.key}>
                    <td>{row.description}</td>
                    <td className="num">
                      {row.lastPrice != null ? (
                        <>
                          {formatPeso(row.lastPrice)}
                          <div className="small faint">
                            {row.lastPriceRef} · {day(row.lastPriceDate)}
                          </div>
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

async function CustomerBalances({ customerId, canManage }: { customerId: string; canManage: boolean }) {
  const [ar, billings, collections, reminderPreview, taxCategoryWarning] = await Promise.all([
    customerArSnapshot(customerId),
    listBillings({ customerId }),
    listCollections({ customerId }),
    canManage ? statementReminderPreview(customerId) : Promise.resolve(null),
    currentTaxCategoryWarning(),
  ]);
  const openForCredit = billings
    .filter((b) => b.status !== "VOID" && Number(b.balance) > 0)
    .map((b) => ({
      id: b.id,
      label: `Booklet #${formatBookletNumber(b.invoiceNo)} (${b.number})`,
      balance: b.balance,
    }));
  return (
    <div className="details-stack">
      <div className="card">
        <div className="card-head">
          <h2>Balances</h2>
          <div className="right">
            <Link className="btn-link small" href={`/print/statements/${customerId}`}>
              Print statement →
            </Link>
          </div>
        </div>
        <dl className="kv kv-grid">
          <dt>Balance due</dt>
          <dd className="num strong">{formatPeso(ar.balanceDue)}</dd>
          <dt>Overdue</dt>
          <dd className="num">
            {formatPeso(ar.overdue)} {ar.anyOverdue && <OverdueBadge label="Overdue" />}
          </dd>
          <dt>Customer credit</dt>
          <dd className="num">{formatPeso(ar.credit)}</dd>
          <dt>Deposits held</dt>
          <dd className="num">{formatPeso(ar.deposits)}</dd>
        </dl>
        {canManage && (
          <div className="form-actions" style={{ marginTop: 12 }}>
            <Link className="btn btn-secondary" href={`/billing/billings/new`}>
              Record billing
            </Link>
            <Link className="btn" href={`/billing/collections/new?customerId=${customerId}`}>
              Record collection
            </Link>
          </div>
        )}
        {canManage && (
          <ApplyCreditForm customerId={customerId} availableCredit={ar.credit} billings={openForCredit} />
        )}
        {canManage && reminderPreview ? (
          <StatementReminderForm
            taxCategoryWarning={taxCategoryWarning}
            configured={reminderPreview.configured}
            recipient={reminderPreview.recipient}
            lastSentAt={reminderPreview.lastSentAt}
            action={sendStatementReminderAction.bind(null, customerId)}
          />
        ) : null}
      </div>
      <div className="card">
        <h2>Open billings</h2>
        {billings.filter((b) => b.status !== "VOID" && Number(b.balance) > 0).length === 0 ? (
          <EmptyState icon={<CoinIcon size={20} />} line="No open billing balances." />
        ) : (
          <ul className="plain-list">
            {billings
              .filter((b) => b.status !== "VOID" && Number(b.balance) > 0)
              .map((b) => (
                <li key={b.id}>
                  <Link href={`/billing/billings/${b.id}`}>Booklet #{formatBookletNumber(b.invoiceNo)}</Link> · {formatPeso(b.balance)} balance{" "}
                  <OverdueBadge label={b.overdue.label} />
                </li>
              ))}
          </ul>
        )}
      </div>
      <div className="card">
        <h2>Recent collections</h2>
        {collections.length === 0 ? (
          <EmptyState icon={<CoinIcon size={20} />} line="No collections yet." />
        ) : (
          <ul className="plain-list">
            {collections.slice(0, 10).map((c) => (
              <li key={c.id}>
                <Link href={`/billing/collections/${c.id}`}>{c.number}</Link> · {formatPeso(c.amountReceived)}
                {c.isDeposit ? " · deposit" : ""}
                {Number(c.unappliedCredit) > 0 ? ` · credit ${formatPeso(c.unappliedCredit)}` : ""}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
