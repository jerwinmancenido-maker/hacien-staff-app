import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requirePagePermission } from "@/lib/auth/current-user";
import { can } from "@/lib/permissions";
import { db } from "@/lib/db";
import { money } from "@/lib/documents/common";
import { billingToday } from "@/lib/billing/dates";
import { billingBalance } from "@/lib/billing/status";
import { formatDate, isoDate } from "@/lib/format";
import { fromScaled, ratePctLabel, toScaled } from "@/lib/quotes/calc";
import { CASH_ACCOUNT_TYPE_LABELS } from "@/lib/cash/labels";
import { isCashEnabled } from "@/lib/cash/features";
import { defaultCashAccountId, listActiveCashAccounts } from "@/lib/services/cash-accounts";
import { withholdingCodePrefill } from "@/lib/services/collections";
import { BillingNav } from "@/components/billing/BillingNav";
import { CollectionForm, type OpenBillingRow } from "@/components/billing/CollectionForm";
import { PageHeader } from "@/components/ui";
import { recordCollectionAction } from "../../actions";

export default async function NewCollectionPage({ searchParams }: { searchParams: Promise<{ customerId?: string }> }) {
  const user = await requirePagePermission("view");
  if (!can(user, "record_billing")) redirect("/no-access");
  const { customerId } = await searchParams;

  if (!customerId) {
    const customers = await db.customer.findMany({
      where: { active: true },
      orderBy: { name: "asc" },
      take: 200,
      select: { id: true, name: true },
    });
    return (
      <>
        <PageHeader title="Record collection" subtitle="Pick a customer." />
        <BillingNav active="collections" />
        <div className="card">
          <ul className="plain-list">
            {customers.map((c) => (
              <li key={c.id}>
                <Link href={`/billing/collections/new?customerId=${c.id}`}>{c.name}</Link>
              </li>
            ))}
          </ul>
        </div>
      </>
    );
  }

  const customer = await db.customer.findUnique({ where: { id: customerId } });
  if (!customer) notFound();

  const billings = await db.billing.findMany({
    where: { customerId, status: { in: ["OPEN", "PARTIALLY_PAID"] } },
    include: {
      allocations: { where: { collection: { status: "POSTED" } } },
    },
    orderBy: [{ dueDate: "asc" }, { invoiceDate: "asc" }],
  });

  // Settlement-only deduction amounts already placed on these billings
  // settled part of them without cash — the balance offered here must
  // exclude them, or the form would offer money that is already settled.
  const settledRows = billings.length
    ? await db.collectionDeduction.findMany({
        where: {
          billingId: { in: billings.map((b) => b.id) },
          kind: "OTHER",
          cashAffecting: false,
          collection: { status: "POSTED" },
        },
        select: { billingId: true, amount: true },
      })
    : [];
  const settledByBilling = new Map<string, bigint>();
  for (const r of settledRows) {
    if (!r.billingId) continue;
    settledByBilling.set(r.billingId, (settledByBilling.get(r.billingId) ?? 0n) + toScaled(money(r.amount), 2));
  }

  const openBillings: OpenBillingRow[] = (
    await Promise.all(
      billings.map(async (b) => {
        const cash = b.allocations.reduce((a, x) => a + toScaled(money(x.cashApplied), 2), 0n);
        const wh = b.allocations.reduce((a, x) => a + toScaled(money(x.withholdingApplied), 2), 0n);
        const balance = billingBalance(money(b.amount), {
          cashApplied: fromScaled(cash, 2),
          withholdingApplied: fromScaled(wh, 2),
          settledApplied: fromScaled(settledByBilling.get(b.id) ?? 0n, 2),
        });
        if (toScaled(balance, 2) <= 0n) return null;
        const defaultCodes = await withholdingCodePrefill(db, b.id);
        return {
          id: b.id,
          invoiceNo: b.invoiceNo,
          number: b.number,
          dueDate: formatDate(b.dueDate),
          amount: money(b.amount),
          balance,
          defaultRate: defaultCodes[0]?.rate ?? "0.0000",
          defaultAtc: defaultCodes[0]?.atcCode ?? null,
          defaultCodes,
        };
      }),
    )
  ).filter((b): b is OpenBillingRow => b != null);

  // ATC catalogue for the 2307 line editor: staff pick each line's ATC
  // from the customer's certificate (never auto-generated from a pick).
  const atcRates = await db.withholdingRate.findMany({
    where: { active: true, atcCode: { not: null } },
    orderBy: [{ sortOrder: "asc" }, { label: "asc" }],
    select: { label: true, atcCode: true, rate: true },
  });
  const atcOptions = [
    ...new Map(
      atcRates.map((r) => {
        const rate = Number(r.rate).toFixed(4);
        const atc = r.atcCode!;
        return [`${atc}|${rate}`, { atc, rate, label: `${r.label} · ${atc} · ${ratePctLabel(rate)}` }] as const;
      }),
    ).values(),
  ];

  const today = billingToday();
  const cashOn = await isCashEnabled();
  const cashAccounts = cashOn ? await listActiveCashAccounts() : [];
  const defaultCash = cashOn ? await defaultCashAccountId() : null;

  return (
    <>
      <PageHeader title="Record collection" subtitle={customer.name} />
      <BillingNav active="collections" />
      <div className="card">
        <CollectionForm
          action={recordCollectionAction}
          canEdit
          canOverrideRates={user.isAdmin}
          atcOptions={atcOptions}
          customerId={customer.id}
          customerName={customer.name}
          openBillings={openBillings}
          cashEnabled={cashOn}
          cashAccounts={cashAccounts.map((a) => ({
            id: a.id,
            name: a.name,
            typeLabel: CASH_ACCOUNT_TYPE_LABELS[a.type],
            hint: a.accountHintLast4,
          }))}
          defaults={{
            date: isoDate(today),
            amountReceived: "",
            method: "CASH",
            receiptNo: "",
            cashAccountId: defaultCash ?? "",
          }}
        />
      </div>
    </>
  );
}
