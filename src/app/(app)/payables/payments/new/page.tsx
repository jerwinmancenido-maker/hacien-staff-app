import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePagePermission } from "@/lib/auth/current-user";
import { canMaintainSupplierPayment } from "@/lib/permissions";
import { maskBankAccountNumber } from "@/lib/bank-mask";
import { resolveSupplierBank } from "@/lib/banks";
import { db } from "@/lib/db";
import { formatPeso, manilaToday } from "@/lib/format";
import { money, ymd } from "@/lib/documents/common";
import { openSupplierBillsForPayment } from "@/lib/services/supplier-payments";
import { supplierPayableBalance } from "@/lib/payables/views";
import { CASH_ACCOUNT_TYPE_LABELS } from "@/lib/cash/labels";
import { isCashEnabled } from "@/lib/cash/features";
import { defaultCashAccountId, listActiveCashAccounts } from "@/lib/services/cash-accounts";
import { PaymentForm } from "@/components/payables/PaymentForm";
import { PayablesNav } from "@/components/payables/PayablesNav";
import { EmptyState, PageHeader } from "@/components/ui";
import { AlertTriangleIcon, CoinIcon } from "@/components/Icons";
import { recordSupplierPaymentAction } from "../../actions";

export default async function NewPaymentPage({
  searchParams,
}: {
  searchParams: Promise<{ supplierId?: string; requestId?: string }>;
}) {
  const user = await requirePagePermission("view");
  const canManage = canMaintainSupplierPayment(user);
  const sp = await searchParams;
  // ERP adoption item 3: arriving from an APPROVED payment request pins
  // the supplier and pre-fills the amount; the request settles on save.
  const payRequest = sp.requestId
    ? await db.supplierPaymentRequest.findUnique({
        where: { id: sp.requestId },
        include: { supplierBill: { select: { id: true, billNumber: true, supplierId: true } } },
      })
    : null;
  const activeRequest =
    payRequest && payRequest.status === "APPROVED" ? payRequest : null;
  if (activeRequest && !sp.supplierId) sp.supplierId = activeRequest.supplierBill.supplierId;
  const suppliers = await db.supplier.findMany({
    where: { active: true },
    orderBy: { name: "asc" },
    select: { id: true, name: true },
    take: 500,
  });

  if (!sp.supplierId) {
    const withBalances = await Promise.all(
      suppliers.map(async (s) => ({ ...s, balance: await supplierPayableBalance(s.id) })),
    );
    const owing = withBalances.filter((s) => Number(s.balance) > 0);

    return (
      <>
        <PageHeader title="Record a payment" subtitle="Choose who you paid. Only unpaid supplier bills show next." />
        <PayablesNav active="payments" />
        <div className="card">
          {!canManage ? (
            <EmptyState icon={<AlertTriangleIcon size={20} />} title="View only" line="Ask an Admin if you need a payment recorded." />
          ) : owing.length === 0 ? (
            <div className="empty" style={{ padding: "8px 0" }}>
              <EmptyState icon={<CoinIcon size={20} />}
                title="Nothing to pay"
                line="No supplier has an unpaid bill yet. Record a supplier bill on a PO first."
              />
              <p style={{ marginTop: 12 }}>
                <Link className="btn" href="/purchase-orders">
                  Go to Purchase Orders
                </Link>
              </p>
            </div>
          ) : (
            <>
              <p className="faint small" style={{ marginBottom: 12 }}>
                Suppliers with an open balance:
              </p>
              <ul className="plain-list">
                {owing.map((s) => (
                  <li key={s.id} style={{ display: "flex", justifyContent: "space-between", gap: 16, padding: "8px 0" }}>
                    <Link href={`/payables/payments/new?supplierId=${s.id}`}>{s.name}</Link>
                    <span className="num faint">{formatPeso(s.balance)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </>
    );
  }

  const supplier = await db.supplier.findUnique({
    where: { id: sp.supplierId as string },
    select: { id: true, name: true, bankAccountNumber: true, bankName: true, bankBranch: true },
  });
  if (!supplier) notFound();
  const maskedBankNumber = maskBankAccountNumber(supplier.bankAccountNumber);
  const openRaw = await openSupplierBillsForPayment(supplier.id);
  // With a request in play, its bill goes first so the form's
  // auto-allocation covers it before anything else.
  const open = activeRequest
    ? [...openRaw].sort((a, b) => (a.id === activeRequest.supplierBillId ? -1 : b.id === activeRequest.supplierBillId ? 1 : 0))
    : openRaw;
  const today = ymd(manilaToday())!;
  const cashOn = await isCashEnabled();
  const cashAccounts = cashOn ? await listActiveCashAccounts() : [];
  const defaultCash = cashOn ? await defaultCashAccountId() : null;

  return (
    <>
      <PageHeader
        title="Record a payment"
        subtitle={`Paying ${supplier.name}. Enter what left the bank, then check the bills below.`}
      />
      <PayablesNav active="payments" />
      <div className="card">
        <PaymentForm
          action={recordSupplierPaymentAction}
          supplierId={supplier.id}
          supplierName={supplier.name}
          supplierBankNumber={maskedBankNumber}
          supplierBankName={resolveSupplierBank(supplier).bankName}
          defaults={{
            date: today,
            amountPaid: activeRequest ? money(activeRequest.amount) : "",
            method: "BANK_TRANSFER",
            cashAccountId: defaultCash ?? "",
          }}
          paymentRequest={
            activeRequest
              ? { id: activeRequest.id, billNumber: activeRequest.supplierBill.billNumber, amount: money(activeRequest.amount) }
              : null
          }
          cashEnabled={cashOn}
          cashAccounts={cashAccounts.map((a) => ({
            id: a.id,
            name: a.name,
            typeLabel: CASH_ACCOUNT_TYPE_LABELS[a.type],
            hint: a.accountHintLast4,
          }))}
          openBills={open.map((b) => ({
            id: b.id,
            billNumber: b.billNumber,
            dueDate: ymd(b.dueDate)!,
            amount: b.amount,
            balance: b.balance,
            purchaseOrderId: b.purchaseOrderId,
          }))}
          canEdit={canManage}
        />
      </div>
    </>
  );
}
