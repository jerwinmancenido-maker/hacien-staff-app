"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useFormAction } from "@/components/useFormAction";
import { NoIdUploadWarning } from "@/components/NoIdUploadWarning";
import type { FormState } from "@/lib/validation/forms";
import { PAYMENT_METHODS, PAYMENT_METHOD_LABELS } from "@/lib/validation/payables";
import { formatDate, formatPeso } from "@/lib/format";
import { fromScaled, toScaled } from "@/lib/quotes/calc";
import { CashAccountSelect, type CashAccountOption } from "@/components/cash/CashAccountSelect";
import { FileInput } from "@/components/FileInput";
import { maskBankAccountNumber } from "@/lib/bank-mask";

export type OpenBillRow = {
  id: string;
  billNumber: string;
  dueDate: string;
  amount: string;
  balance: string;
  purchaseOrderId?: string | null;
};

type AllocRow = { billId: string; cash: string; withholding: string; rate: string; atc: string };

/** Parse a money field to scaled cents; blank/invalid → 0n for live totals. */
function cents(raw: string): bigint {
  const s = raw.trim();
  if (!s) return 0n;
  try {
    return toScaled(s, 2);
  } catch {
    return 0n;
  }
}

function autoAllocate(amountPaid: string, bills: OpenBillRow[]): AllocRow[] {
  let left = cents(amountPaid);
  return bills.map((b) => {
    const bal = cents(b.balance);
    const take = left > 0n ? (bal < left ? bal : left) : 0n;
    left -= take;
    return {
      billId: b.id,
      cash: take > 0n ? fromScaled(take, 2) : "",
      withholding: "",
      rate: "",
      atc: "",
    };
  });
}

function dayLabel(ymd: string) {
  try {
    return formatDate(new Date(`${ymd}T00:00:00.000Z`));
  } catch {
    return ymd;
  }
}

export function PaymentForm({
  action,
  supplierId,
  supplierName,
  supplierBankNumber,
  supplierBankName,
  defaults,
  openBills,
  cashAccounts = [],
  cashEnabled = false,
  canEdit,
  paymentRequest = null,
}: {
  action: (state: FormState, form: FormData) => Promise<FormState>;
  supplierId: string;
  supplierName: string;
  supplierBankNumber?: string | null;
  /** The supplier's OWN bank (resolved server-side); never assume one. */
  supplierBankName?: string | null;
  defaults: { date: string; amountPaid: string; method: string; cashAccountId?: string };
  openBills: OpenBillRow[];
  cashAccounts?: CashAccountOption[];
  /** When false (CASH_ENABLED off), hide the paid-from account selector. */
  cashEnabled?: boolean;
  canEdit: boolean;
  /** ERP adoption item 3: this payment settles an APPROVED payment request. */
  paymentRequest?: { id: string; billNumber: string; amount: string } | null;
}) {
  const { state, pending, submit, formRef } = useFormAction(action);
  const [dismissedWarning, setDismissedWarning] = useState<string | null>(null);
  const e = state.fieldErrors ?? {};
  const [method, setMethod] = useState(defaults.method || "BANK_TRANSFER");
  const [showEwt, setShowEwt] = useState(false);

  const totalOpen = useMemo(
    () => fromScaled(openBills.reduce((a, b) => a + cents(b.balance), 0n), 2),
    [openBills],
  );

  const startingAmount = defaults.amountPaid || (cents(totalOpen) > 0n ? totalOpen : "");
  const [amount, setAmount] = useState(startingAmount);
  const [allocs, setAllocs] = useState<AllocRow[]>(() => autoAllocate(startingAmount, openBills));

  if (!canEdit) {
    return (
      <div className="empty">
        <p className="faint">You can look at payments, but only an Admin can record one.</p>
      </div>
    );
  }

  if (openBills.length === 0) {
    return (
      <div className="empty">
        <p>
          <b>{supplierName}</b> has no unpaid bills to pay against.
        </p>
        <p className="faint">Record a supplier bill on a purchase order first, then come back here.</p>
        <p style={{ marginTop: 12 }}>
          <Link className="btn btn-secondary" href={`/suppliers/${supplierId}`}>
            Open supplier
          </Link>{" "}
          <Link className="btn" href="/purchase-orders">
            Go to purchase orders
          </Link>
        </p>
      </div>
    );
  }

  const setAmountAndAlloc = (raw: string) => {
    setAmount(raw);
    setAllocs(autoAllocate(raw, openBills));
  };

  const cashSum = allocs.reduce((a, x) => a + cents(x.cash), 0n);
  const whSum = allocs.reduce((a, x) => a + cents(x.withholding), 0n);
  const paid = cents(amount);
  const leftToAllocate = paid - cashSum;
  const canSave = paid > 0n && leftToAllocate === 0n;

  const updateAlloc = (i: number, patch: Partial<AllocRow>) => {
    const next = [...allocs];
    next[i] = { ...next[i]!, ...patch };
    setAllocs(next);
  };

  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={(ev) => {
        ev.preventDefault();
        submit(ev.currentTarget);
      }}
    >
      {state.message && (
        <div className={`alert ${state.ok ? "ok" : "error"}`} role="status">
          {state.message}
        </div>
      )}
      {state.warning && state.warning !== dismissedWarning && (
        <div className="alert warn" role="alert">
          <p>{state.warning}</p>
          <input type="hidden" name="confirmOverBalance" value="1" />
          <div className="form-actions">
            <button className="btn" type="submit" disabled={pending}>
              Save anyway
            </button>
            <button className="btn btn-secondary" type="button" onClick={() => setDismissedWarning(state.warning ?? null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      <input type="hidden" name="supplierId" value={supplierId} />
      {paymentRequest && (
        <>
          <input type="hidden" name="paymentRequestId" value={paymentRequest.id} />
          <div className="alert" role="status" style={{ marginBottom: 16 }}>
            Paying the approved payment request of <b>{formatPeso(paymentRequest.amount)}</b> for bill{" "}
            <b>{paymentRequest.billNumber}</b>. This payment must put at least that much against that bill — saving
            marks the request Paid.
          </div>
          {e.paymentRequestId && (
            <div className="alert error" role="alert" style={{ marginBottom: 16 }}>
              {e.paymentRequestId}
            </div>
          )}
        </>
      )}

      <div className="form-grid">
        <div className="field full">
          <label>Supplier</label>
          <div>
            <Link href={`/suppliers/${supplierId}`}>{supplierName}</Link>
            {supplierBankNumber && (
              <div className="hint">
                {supplierBankName ? `${supplierBankName} · ` : ""}
                {maskBankAccountNumber(supplierBankNumber)}
              </div>
            )}
            <div className="hint">Open balance: {formatPeso(totalOpen)}</div>
          </div>
        </div>

        <div className={`field${e.date ? " has-error" : ""}`}>
          <label htmlFor="date">Date</label>
          <input id="date" name="date" type="date" defaultValue={state.values?.date ?? defaults.date} />
          <div className="hint">Defaults to today.</div>
          {e.date && <div className="error">{e.date}</div>}
        </div>

        <div className={`field${e.method ? " has-error" : ""}`}>
          <label htmlFor="method">How you paid</label>
          <select id="method" name="method" value={method} onChange={(ev) => setMethod(ev.target.value)}>
            {PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>
                {PAYMENT_METHOD_LABELS[m]}
              </option>
            ))}
          </select>
          {e.method && <div className="error">{e.method}</div>}
        </div>

        <div className={`field${e.reference ? " has-error" : ""}`}>
          <label htmlFor="reference">
            {method === "BANK_TRANSFER"
              ? "Bank transfer reference"
              : method === "CHECK"
                ? "Check number"
                : "Reference"}
          </label>
          <input
            id="reference"
            name="reference"
            placeholder={
              method === "BANK_TRANSFER"
                ? "e.g. bank transaction reference"
                : method === "CHECK"
                  ? "e.g. 0012345"
                  : "e.g. transfer or GCash reference"
            }
            defaultValue={state.values?.reference ?? ""}
          />
          {method === "BANK_TRANSFER" && supplierBankNumber && (
            <div className="hint">
              Paying to {supplierBankName ? `${supplierBankName} · ` : ""}
              {maskBankAccountNumber(supplierBankNumber)}
            </div>
          )}
          {e.reference && <div className="error">{e.reference}</div>}
        </div>

        {method === "CHECK" && (
          <>
            <div className={`field${e.checkBank ? " has-error" : ""}`}>
              <label htmlFor="checkBank">Bank name</label>
              <input id="checkBank" name="checkBank" placeholder="Name of the bank" defaultValue={state.values?.checkBank ?? ""} />
              {e.checkBank && <div className="error">{e.checkBank}</div>}
            </div>
            <div className={`field${e.checkDate ? " has-error" : ""}`}>
              <label htmlFor="checkDate">Check date</label>
              <input id="checkDate" name="checkDate" type="date" defaultValue={state.values?.checkDate ?? ""} />
              {e.checkDate && <div className="error">{e.checkDate}</div>}
            </div>
          </>
        )}

        <div className={`field${e.amountPaid ? " has-error" : ""}`}>
          <label htmlFor="amountPaid">Amount</label>
          <input
            id="amountPaid"
            name="amountPaid"
            inputMode="decimal"
            value={amount}
            onChange={(ev) => setAmountAndAlloc(ev.target.value)}
          />
          <div className="hint">
            Starts as the total still owed ({formatPeso(totalOpen)}). Change it if you paid less.{" "}
            <button type="button" className="btn-link small" onClick={() => setAmountAndAlloc(totalOpen)}>
              Reset to full balance
            </button>
          </div>
          {e.amountPaid && <div className="error">{e.amountPaid}</div>}
        </div>

        {cashEnabled && (
          <CashAccountSelect
            accounts={cashAccounts}
            defaultValue={state.values?.cashAccountId ?? defaults.cashAccountId ?? ""}
            allowBlank
            blankLabel={cashAccounts.length ? "Not assigned" : "Not assigned (add a cash account later)"}
            error={e.cashAccountId}
            label="Paid from"
            hint="Which cash or bank account the money left. Leave blank if you are not sure yet."
          />
        )}

        <div className={`field full${e.notes ? " has-error" : ""}`}>
          <label htmlFor="notes">Notes (optional)</label>
          <textarea id="notes" name="notes" rows={2} defaultValue={state.values?.notes ?? ""} />
          {e.notes && <div className="error">{e.notes}</div>}
        </div>

        <div className={`field full${e.files ? " has-error" : ""}`}>
          <label htmlFor="files">Proof</label>
          <FileInput id="files" name="files" accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg" multiple />
          <NoIdUploadWarning />
          <div className="hint">Bank screenshot or deposit slip — PDF, JPG or PNG, up to 5 files (required).</div>
          {e.files && <div className="error">{e.files}</div>}
        </div>
      </div>

      <h3 className="section-title" style={{ marginTop: 24 }}>
        Bills paid
      </h3>
      <p className="faint small">
        Put the cash against the oldest bills first. The amounts below must add up to the cash paid.
      </p>

      {e.allocations && (
        <div className="alert error" role="status">
          {e.allocations}
        </div>
      )}

      <div className="table-wrap">
        <table className="list" aria-label="Bills paid">
          <thead>
            <tr>
              <th>Supplier bill</th>
              <th>Due</th>
              <th className="num">Still owed</th>
              <th className="num">Cash on this payment</th>
              {showEwt && (
                <>
                  <th className="num">Withheld (EWT)</th>
                  <th className="num">Rate %</th>
                  <th>ATC code</th>
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {openBills.map((b, i) => {
              const row = allocs[i] ?? { billId: b.id, cash: "", withholding: "", rate: "", atc: "" };
              return (
                <tr key={b.id}>
                  <td>
                    <input type="hidden" name="allocBillId" value={b.id} />
                    {b.purchaseOrderId ? (
                      <Link className="strong" href={`/purchase-orders/${b.purchaseOrderId}?tab=bills`}>
                        {b.billNumber}
                      </Link>
                    ) : (
                      <span className="strong">{b.billNumber}</span>
                    )}
                    <div className="faint small">Bill total {formatPeso(b.amount)}</div>
                  </td>
                  <td>{dayLabel(b.dueDate)}</td>
                  <td className="num">{formatPeso(b.balance)}</td>
                  <td className="num">
                    <input
                      className="input"
                      name="allocCash"
                      inputMode="decimal"
                      aria-label={`Cash for bill ${b.billNumber}`}
                      value={row.cash}
                      onChange={(ev) => updateAlloc(i, { cash: ev.target.value })}
                      style={{ width: 110, textAlign: "right" }}
                    />
                  </td>
                  {showEwt && (
                    <>
                      <td className="num">
                        <input
                          className="input"
                          name="allocWithholding"
                          inputMode="decimal"
                          aria-label={`Withholding for bill ${b.billNumber}`}
                          value={row.withholding}
                          onChange={(ev) => updateAlloc(i, { withholding: ev.target.value })}
                          style={{ width: 100, textAlign: "right" }}
                        />
                      </td>
                      <td className="num">
                        <input
                          className="input"
                          name="allocRate"
                          inputMode="decimal"
                          placeholder="1"
                          aria-label={`Rate % for bill ${b.billNumber}`}
                          value={row.rate}
                          onChange={(ev) => updateAlloc(i, { rate: ev.target.value })}
                          style={{ width: 64, textAlign: "right" }}
                        />
                        {e[`allocations.${i}.withholdingRate`] && <div className="error">{e[`allocations.${i}.withholdingRate`]}</div>}
                      </td>
                      <td>
                        <input
                          className="input"
                          name="allocAtc"
                          placeholder="e.g. WC010"
                          aria-label={`ATC for bill ${b.billNumber}`}
                          value={row.atc}
                          onChange={(ev) => updateAlloc(i, { atc: ev.target.value })}
                          style={{ width: 88 }}
                        />
                        {e[`allocations.${i}.atcCode`] && <div className="error">{e[`allocations.${i}.atcCode`]}</div>}
                      </td>
                    </>
                  )}
                  {!showEwt && (
                    <>
                      <input type="hidden" name="allocWithholding" value={row.withholding || "0"} />
                      <input type="hidden" name="allocRate" value={row.rate || "0"} />
                      <input type="hidden" name="allocAtc" value={row.atc || ""} />
                    </>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <p className="faint small" style={{ marginTop: 8 }}>
        <button type="button" className="btn-link small" onClick={() => setShowEwt((v) => !v)}>
          {showEwt ? "Hide withholding (EWT)" : "Add withholding (EWT) — uncommon; pending RDO"}
        </button>
        {showEwt && (
          <span className="faint">
            {" "}
            — EWT is expanded withholding tax. Rate is a percent (enter 1 for 1%). ATC is the BIR alphanumeric tax code.
          </span>
        )}
      </p>

      <div
        className="card"
        style={{ marginTop: 16, padding: "12px 16px", background: leftToAllocate === 0n ? "var(--green-bg)" : "var(--amber-bg)" }}
        role="status"
        aria-live="polite"
      >
        <dl className="kv" style={{ margin: 0 }}>
          <dt>Cash paid</dt>
          <dd className="num">{formatPeso(fromScaled(paid, 2))}</dd>
          <dt>Applied to bills</dt>
          <dd className="num">{formatPeso(fromScaled(cashSum, 2))}</dd>
          <dt>
            <b>Left to allocate</b>
          </dt>
          <dd className="num strong">
            {leftToAllocate === 0n
              ? "₱0.00 — ready to save"
              : leftToAllocate > 0n
                ? `${formatPeso(fromScaled(leftToAllocate, 2))} still needs to go on a bill`
                : `${formatPeso(fromScaled(-leftToAllocate, 2))} too much on bills — lower a cash amount`}
          </dd>
          {whSum > 0n && (
            <>
              <dt>Withholding total</dt>
              <dd className="num">{formatPeso(fromScaled(whSum, 2))}</dd>
            </>
          )}
        </dl>
      </div>

      <div style={{ marginTop: 20, display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
        <button className="btn" type="submit" disabled={pending || !canSave} aria-busy={pending || undefined}>
          {pending ? "Saving…" : "Save payment"}
        </button>
        {!canSave && paid > 0n && (
          <span className="faint small">Fix “Left to allocate” to ₱0.00 before saving.</span>
        )}
        <Link className="btn btn-secondary" href="/payables/payments">
          Cancel
        </Link>
      </div>
    </form>
  );
}
