import Link from "next/link";
import type { Address, Contact, Customer, WithholdingType } from "@prisma/client";
import { formatDate, formatDateTime, formatPeso, initials } from "@/lib/format";
import { WITHHOLDING_LABELS } from "@/lib/validation/companies";
import { customerWithholdingChipLabel, parseWithholdingPick } from "@/lib/quotes/withholding-defaults";
import { listWithholdingRates, toSnapshot } from "@/lib/services/withholding";
import type { AgingAmounts } from "@/lib/billing/aging";
import { Avatar, Chip, type ChipTone } from "./ui";
import { OverdueBadge } from "./billing/BillingParts";
import { DocumentsCard, OpenDocsCards, type DocCounts, type OpenDocStats } from "./OverviewCards";
import { creditLimitWarningText, type CustomerExposure } from "@/lib/billing/customer-exposure";
import { CreditLimitWarning } from "./billing/CreditLimitWarning";
import { formatAddress } from "@/lib/addresses/format";
import { TRANSACTION_KIND_LABELS, type TransactionRow } from "@/lib/services/transactions";
import { PlusIcon } from "./Icons";

/** Brand: black/white/blue; WH and type chips stay grey/neutral. Red only for overdue. */
const TONE: Record<WithholdingType, ChipTone> = {
  GOVERNMENT: "grey",
  TOP_WITHHOLDING_AGENT: "grey",
  NONE: "grey",
};

function pickTone(_pick: string[] | null): ChipTone {
  void _pick;
  return "grey";
}

export async function CustomerOverview({
  canSeeTin = true,
  customer,
  contacts,
  canEdit,
  lastActivityDate,
  addresses,
  docCounts,
  docStats,
  warnDays,
  ar,
  exposure,
  recentDocs = [],
}: {
  customer: Customer;
  contacts: Contact[];
  canEdit?: boolean;
  lastActivityDate?: Date | null;
  addresses: Address[];
  docCounts: DocCounts;
  docStats: OpenDocStats;
  warnDays: number;
  ar?: { aging: AgingAmounts; overdue: string; credit: string; anyOverdue: boolean; balanceDue: string; hasBillings?: boolean; overdueLabel?: string | null };
  /** Finding 1022: exposure from the ONE helper (src/lib/billing/customer-exposure.ts). */
  exposure: CustomerExposure;
  /** Finding 206: latest rows from the page's one listTransactions call (the
   * Transactions tab's own source). Numbers/kind/date only — never amounts. */
  recentDocs?: TransactionRow[];
  /** S-58: false hides the TIN row (view-only users). */
  canSeeTin?: boolean;
}) {
  const basePath = `/customers/${customer.id}`;
  const activeAddresses = addresses.filter((a) => !a.archivedAt);
  const mainAddress =
    activeAddresses.find((a) => a.isDefault && a.kind === "BILLING") ?? activeAddresses.find((a) => a.isDefault && a.kind === "OFFICE") ?? activeAddresses[0];
  const activeContacts = contacts.filter((c) => c.active);
  const mainContact = contacts.find((c) => c.isMain && c.active) ?? activeContacts[0];
  const pick = parseWithholdingPick(customer.defaultWithholding);
  const rates = (await listWithholdingRates(undefined, { activeOnly: false })).map(toSnapshot);
  const pickSnaps = pick == null ? null : rates.filter((r) => pick.includes(r.code));
  const pickLabel = customerWithholdingChipLabel(pickSnaps);

  return (
    <div className="overview-dashboard">
      {/* 1. Header Profile Card */}
      <div className="card overview-profile-card">
        <div className="overview-profile-header">
          <div className="overview-avatar" aria-hidden>
            {initials(customer.name)}
          </div>
          <div className="overview-identity">
            <div className="overview-name-row">
              <h2 className="overview-title">{customer.name}</h2>
              {/* Saved pick is the withholding signal — never show type "No withholding" while rates are picked. */}
              <Chip tone={pickTone(pick)}>{pickLabel}</Chip>
              {!(pick && pick.length > 0 && customer.withholdingType === "NONE") && (
                <Chip tone={TONE[customer.withholdingType]}>
                  {WITHHOLDING_LABELS[customer.withholdingType]}
                </Chip>
              )}
              {!customer.active ? (
                <Chip tone="grey">Inactive</Chip>
              ) : (
                <Chip tone="grey">Active</Chip>
              )}
              {ar?.anyOverdue && <OverdueBadge label={ar.overdueLabel ?? "Overdue"} />}
            </div>
            <div className="overview-meta-grid">
              {canSeeTin ? (
                <div>
                  <div className="meta-label">TIN</div>
                  <div className="meta-val num" style={{ textAlign: "left" }}>
                    {customer.tin ?? <span className="faint">—</span>}
                  </div>
                </div>
              ) : null}
              <div>
                <div className="meta-label">Default terms</div>
                <div className="meta-val">{customer.defaultTerms ?? <span className="faint">—</span>}</div>
              </div>
              <div>
                <div className="meta-label">Address</div>
                <div className="meta-val">
                  {mainAddress ? (
                    <Link href={`${basePath}?tab=addresses`}>{formatAddress(mainAddress)}</Link>
                  ) : (
                    <span className="faint">—</span>
                  )}
                </div>
              </div>
              <div>
                <div className="meta-label">Main contact</div>
                <div className="meta-val">
                  {mainContact ? (
                    <span>
                      <strong>{mainContact.name}</strong>
                      {mainContact.role ? ` · ${mainContact.role}` : ""}
                    </span>
                  ) : (
                    <span className="faint">No contact set</span>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Finding 1022: the warning is the helper's own sentence (same text as
          the SO page and billing form) — the old balance-due-only comparison
          quoted a different figure and is gone, so surfaces cannot drift. */}
      <CreditLimitWarning text={creditLimitWarningText(exposure)} />

      {/* 2. Stat Cards Grid */}
      <div className="stat-grid">
        <Link className={`card stat stat-link${ar && Number(ar.overdue) > 0 ? " stat-red" : ""}`} href={`${basePath}?tab=balances`}>
          <div className="label">Balance due</div>
          <div className="value num">{formatPeso(ar?.balanceDue ?? 0)}</div>
          <div className="foot">
            {ar && Number(ar.credit) > 0 ? `Credit ${formatPeso(ar.credit)}` : "Gross outstanding"}
          </div>
        </Link>
        <div className="card stat">
          <div className="label">Credit exposure</div>
          <div className="value num">{formatPeso(exposure.totalExposure)}</div>
          <div className="foot">
            {exposure.creditLimit != null ? `Limit ${formatPeso(exposure.creditLimit)} · ` : "No limit set · "}
            Due {formatPeso(exposure.arOutstanding)} + unbilled {formatPeso(exposure.unbilledOpenOrders)}
          </div>
        </div>
        <OpenDocsCards stats={docStats} basePath={basePath} showTotals />
        <DocumentsCard counts={docCounts} basePath={basePath} warnDays={warnDays} />
        <div className="card stat">
          <div className="label">Last activity</div>
          <div className="value" style={{ fontSize: 16, marginTop: 10 }}>
            {lastActivityDate ? formatDateTime(lastActivityDate) : "—"}
          </div>
          <div className="foot">Records, quotes and SOs</div>
        </div>
      </div>

      {/* 3. AR aging (gross) & Notes */}
      <div className="overview-split-grid">
        <div className="card">
          <div className="card-head">
            <h2>Accounts receivable aging (gross)</h2>
            <div className="right">
              <span className="faint small">{formatPeso(ar?.aging.total ?? 0)} total</span>
            </div>
          </div>
          <p className="faint small" style={{ margin: "0 0 8px" }}>
            Gross: full balances still owed, before any customer credit is applied.
          </p>
          <div className="aging-bar-track" aria-hidden>
            <div className={`aging-bar-fill${!ar || Number(ar.aging.total) === 0 ? " empty" : ""}`} style={ar && Number(ar.aging.total) > 0 ? { width: "100%" } : undefined} />
          </div>
          <div className="aging-buckets-grid">
            {(
              [
                ["current", "green", "Current"],
                ["d1_30", "amber", "1–30 d"],
                ["d31_60", "orange", "31–60 d"],
                ["d61_90", "red", "61–90 d"],
                ["d90_plus", "dark-red", "90+ d"],
              ] as const
            ).map(([key, tone, label]) => (
              <div key={key} className="aging-bucket">
                <div className="aging-dot-label">
                  <span className={`aging-dot ${tone}`} /> {label}
                </div>
                <div className="aging-amt num">{formatPeso(ar?.aging[key] ?? 0)}</div>
              </div>
            ))}
          </div>
          <div className="aging-note faint small">
            {!ar ? (
              <span>Nothing billed yet.</span>
            ) : Number(ar.aging.total) === 0 ? (
              // D33: an all-paid customer has nothing OUTSTANDING — "Nothing
              // billed yet" is only true when no billing exists at all.
              <span>{ar.hasBillings ? "Nothing outstanding." : "Nothing billed yet."}</span>
            ) : Number(ar.overdue) > 0 ? (
              <span>Overdue {formatPeso(ar.overdue)}.</span>
            ) : null}
            <Link href={`/print/statements/${customer.id}`}>Print statement</Link>
          </div>
        </div>

        {/* Contacts Strip */}
        <div className="card">
          <div className="card-head">
            <h2>Contacts ({activeContacts.length})</h2>
            <div className="right">
              <Link className="btn-link small" href={`/customers/${customer.id}?tab=contacts`}>
                View all →
              </Link>
            </div>
          </div>
          {activeContacts.length === 0 ? (
            <div className="empty-strip">
              <span className="faint small">No contacts yet.</span>
              {canEdit && (
                <Link
                  className="btn btn-secondary btn-sm"
                  href={`/contacts/new?customer=${customer.id}`}
                  style={{ marginLeft: 8 }}
                >
                  <PlusIcon size={12} /> Add contact
                </Link>
              )}
            </div>
          ) : (
            <div className="contacts-strip-list">
              {activeContacts.slice(0, 3).map((c) => (
                <div key={c.id} className="contacts-strip-item">
                  <Avatar name={c.name} small />
                  <div className="strip-info">
                    <div className="strip-name">
                      <strong>{c.name}</strong>
                      {c.isMain && <Chip tone="dark">Main</Chip>}
                    </div>
                    <div className="strip-sub faint small">
                      {c.role ? `${c.role} · ` : ""}
                      {c.email || c.phone || "No details"}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Finding 206: the records a researcher came for, on the Overview —
            the latest document numbers from the Transactions tab's own rows,
            in the Contacts strip's card pattern. Numbers, kind and date only:
            no amount is rendered, so no role gains a money/cost figure here
            (listTransactions already strips cost fields for non-cost roles).
            Status is read for one thing only: marking a void row as void,
            the way the Transactions tab marks the same row (hunt scenario 3). */}
        <div className="card">
          <div className="card-head">
            <h2>Recent documents</h2>
            <div className="right">
              <Link className="btn-link small" href={`${basePath}?tab=transactions`}>
                View all →
              </Link>
            </div>
          </div>
          {recentDocs.length === 0 ? (
            <div className="empty-strip">
              <span className="faint small">No documents yet.</span>
            </div>
          ) : (
            <ul className="plain-list">
              {recentDocs.map((r) => {
                // Hunt scenario 3 (fix round): a voided document must read as
                // void here too — the Transactions tab renders the same row
                // inactive (its .inactive rows sit at opacity 0.6) and chips
                // it "Void" (STATUS_TONE VOID = red). Mirror both with the
                // card's own elements: the existing Chip component and the
                // same 0.6 opacity on the row. Non-void rows are unchanged.
                const isVoid = r.status === "VOID";
                return (
                  <li key={`${r.kind}-${r.id}`} style={isVoid ? { opacity: 0.6 } : undefined}>
                    <Link href={r.href}>{r.number}</Link> · {TRANSACTION_KIND_LABELS[r.kind]} ·{" "}
                    {formatDate(new Date(`${r.date}T00:00:00.000Z`))}
                    {isVoid && (
                      <>
                        {" "}· <Chip tone="red">Void</Chip>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

    </div>
  );
}
