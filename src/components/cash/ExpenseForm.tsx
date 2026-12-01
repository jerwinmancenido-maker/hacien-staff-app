"use client";

import Link from "next/link";
import { useState } from "react";
import { useFormAction } from "@/components/useFormAction";
import { NoIdUploadWarning } from "@/components/NoIdUploadWarning";
import { FileInput } from "@/components/FileInput";
import { clientUploadSizeError } from "@/lib/business-docs/sniff";
import type { FormState } from "@/lib/validation/forms";
import { CashAccountSelect, type CashAccountOption } from "./CashAccountSelect";
import { SearchPicker } from "@/components/SearchPicker";
import { FALLBACK_SHORT_NAME } from "@/lib/settings/identity";

export function ExpenseForm({
  action,
  defaults,
  accounts,
  categories,
  suppliers,
  salesOrders = [],
  purchaseOrders = [],
  businesses = [],
  ownCompanyName = FALLBACK_SHORT_NAME,
  canEdit,
  maxMb,
}: {
  action: (state: FormState, form: FormData) => Promise<FormState>;
  defaults: {
    date: string;
    supplierId: string;
    payeeText: string;
    categoryId: string;
    amount: string;
    withholdingApplied: string;
    cashAccountId: string;
    receiptNo: string;
    notes: string;
    salesOrderId?: string;
    purchaseOrderId?: string;
  };
  accounts: CashAccountOption[];
  categories: { id: string; label: string }[];
  suppliers: { id: string; name: string }[];
  salesOrders?: { id: string; label: string; meta?: string }[];
  purchaseOrders?: { id: string; label: string; meta?: string }[];
  /** Business entity (2026-11-19): for UNLINKED expenses; linked ones follow their order. */
  businesses?: { id: string; name: string }[];
  ownCompanyName?: string;
  canEdit: boolean;
  maxMb: number;
}) {
  const { state, pending, submit, formRef } = useFormAction(action);
  const [dismissedWarning, setDismissedWarning] = useState<string | null>(null);
  const e = state.fieldErrors ?? {};
  const [useSupplier, setUseSupplier] = useState(!!defaults.supplierId);
  const [supplierId, setSupplierId] = useState(state.values?.supplierId ?? defaults.supplierId);
  const [showWh, setShowWh] = useState(!!defaults.withholdingApplied && defaults.withholdingApplied !== "0" && defaults.withholdingApplied !== "0.00");
  const [fileError, setFileError] = useState<string | null>(null);
  // E4: the Business pick applies only to UNLINKED expenses — track the
  // link picks so the picker can hide while an order is linked.
  const [linkedSoId, setLinkedSoId] = useState(state.values?.salesOrderId ?? defaults.salesOrderId ?? "");
  const [linkedPoId, setLinkedPoId] = useState(state.values?.purchaseOrderId ?? defaults.purchaseOrderId ?? "");
  const isLinked = linkedSoId !== "" || linkedPoId !== "";

  if (!canEdit) {
    return (
      <div className="empty">
        <p className="faint">You can look at expenses, but only an Admin or Approver can record one.</p>
      </div>
    );
  }

  if (accounts.length === 0) {
    return (
      <div className="empty">
        <p>Add a cash or bank account first — every expense is paid from one.</p>
        <p style={{ marginTop: 12 }}>
          <Link className="btn" href="/cash/accounts/new">
            Add your first bank account
          </Link>
        </p>
      </div>
    );
  }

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
      <div className="form-grid">
        <div className={`field${e.date ? " has-error" : ""}`}>
          <label htmlFor="date">
            Date<span className="req"> *</span>
          </label>
          <input id="date" name="date" type="date" defaultValue={state.values?.date ?? defaults.date} />
          {e.date && <div className="error">{e.date}</div>}
        </div>
        <div className={`field${e.categoryId ? " has-error" : ""}`}>
          <label htmlFor="categoryId">
            Category<span className="req"> *</span>
          </label>
          <select id="categoryId" name="categoryId" defaultValue={state.values?.categoryId ?? defaults.categoryId}>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
          <div className="hint">What kind of cost this is (rent, internet, etc.).</div>
          {e.categoryId && <div className="error">{e.categoryId}</div>}
        </div>
        <div className={`field${e.amount ? " has-error" : ""}`}>
          <label htmlFor="amount">
            Amount paid<span className="req"> *</span>
          </label>
          <input id="amount" name="amount" defaultValue={state.values?.amount ?? defaults.amount} inputMode="decimal" />
          <div className="hint">Cash that left the account (₱). Do not include VAT input tax — {ownCompanyName} is non-VAT.</div>
          {e.amount && <div className="error">{e.amount}</div>}
        </div>
        <CashAccountSelect
          accounts={accounts}
          defaultValue={state.values?.cashAccountId ?? defaults.cashAccountId}
          required
          error={e.cashAccountId}
          label="Paid from"
          hint="Which cash or bank account the money left."
        />
        <div className="field full">
          <label>Who was paid?</label>
          <div className="hint" style={{ marginBottom: 8 }}>
            Pick a supplier from your list, or type any other payee name.
          </div>
          <div style={{ display: "flex", gap: 16, marginBottom: 8 }}>
            <label>
              <input type="radio" checked={useSupplier} onChange={() => setUseSupplier(true)} /> Existing supplier
            </label>
            <label>
              <input type="radio" checked={!useSupplier} onChange={() => setUseSupplier(false)} /> Other payee
            </label>
          </div>
          {useSupplier ? (
            <div className={`field${e.supplierId ? " has-error" : ""}`} style={{ margin: 0 }}>
              <SearchPicker
                id="supplierId"
                ariaLabel="Supplier"
                value={supplierId}
                options={suppliers.map((s) => ({ id: s.id, label: s.name }))}
                placeholder="Pick a supplier…"
                emptyOptionLabel="Pick a supplier…"
                onPick={setSupplierId}
              />
              <input type="hidden" name="supplierId" value={supplierId} />
              <input type="hidden" name="payeeText" value="" />
              {e.supplierId && <div className="error">{e.supplierId}</div>}
              {e.payeeText && <div className="error">{e.payeeText}</div>}
            </div>
          ) : (
            <div className={`field${e.payeeText ? " has-error" : ""}`} style={{ margin: 0 }}>
              <input
                id="payeeText"
                name="payeeText"
                defaultValue={state.values?.payeeText ?? defaults.payeeText}
                placeholder="e.g. Meralco, PLDT, landlord"
              />
              <input type="hidden" name="supplierId" value="" />
              {e.payeeText && <div className="error">{e.payeeText}</div>}
            </div>
          )}
        </div>
        <div className={`field${e.salesOrderId ? " has-error" : ""}`}>
          <label htmlFor="salesOrderId">Linked sales order (optional)</label>
          <SearchPicker
            id="salesOrderId"
            ariaLabel="Linked sales order"
            value={linkedSoId}
            options={salesOrders}
            placeholder="Pick a sales order…"
            emptyOptionLabel="No linked order"
            onPick={setLinkedSoId}
          />
          <input type="hidden" name="salesOrderId" value={linkedSoId} />
          <div className="hint">Delivery fee for this order (e.g. Lalamove)? Pick Transport and link the order.</div>
          {e.salesOrderId && <div className="error">{e.salesOrderId}</div>}
        </div>
        <div className={`field${e.purchaseOrderId ? " has-error" : ""}`}>
          <label htmlFor="purchaseOrderId">Linked purchase order (optional)</label>
          <SearchPicker
            id="purchaseOrderId"
            ariaLabel="Linked purchase order"
            value={linkedPoId}
            options={purchaseOrders}
            placeholder="Pick a purchase order…"
            emptyOptionLabel="No linked order"
            onPick={setLinkedPoId}
          />
          <input type="hidden" name="purchaseOrderId" value={linkedPoId} />
          {e.purchaseOrderId && <div className="error">{e.purchaseOrderId}</div>}
        </div>
        {businesses.length > 0 && !isLinked && (
          <div className={`field full${e.businessId ? " has-error" : ""}`}>
            <label htmlFor="businessId">Business (unlinked expenses only)</label>
            <select id="businessId" name="businessId" defaultValue={state.values?.businessId ?? ""}>
              <option value="">{ownCompanyName} (own company)</option>
              {businesses.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
            <div className="hint">This pick applies only when no order is linked.</div>
            {e.businessId && <div className="error">{e.businessId}</div>}
          </div>
        )}
        {businesses.length > 0 && isLinked && (
          <div className="field">
            <label>Business</label>
            <div className="hint">Follows the linked order&apos;s business — a linked expense can&apos;t be tagged separately.</div>
          </div>
        )}
        <div className={`field${e.receiptNo ? " has-error" : ""}`}>
          <label htmlFor="receiptNo">OR / receipt no.</label>
          <input id="receiptNo" name="receiptNo" defaultValue={state.values?.receiptNo ?? defaults.receiptNo} />
          <div className="hint">Official receipt or acknowledgment number from the payee (manual).</div>
          {e.receiptNo && <div className="error">{e.receiptNo}</div>}
        </div>
        <div className="field full">
          <label>
            <input type="checkbox" checked={showWh} onChange={(ev) => setShowWh(ev.target.checked)} /> Withholding (EWT) applied
          </label>
          <div className="hint">Optional. Expanded withholding tax if you withheld on this payment. Cash leaving the account is still the amount above.</div>
        </div>
        {showWh && (
          <div className={`field${e.withholdingApplied ? " has-error" : ""}`}>
            <label htmlFor="withholdingApplied">Withholding amount</label>
            <input
              id="withholdingApplied"
              name="withholdingApplied"
              defaultValue={state.values?.withholdingApplied ?? defaults.withholdingApplied}
              inputMode="decimal"
            />
            {e.withholdingApplied && <div className="error">{e.withholdingApplied}</div>}
          </div>
        )}
        {!showWh && <input type="hidden" name="withholdingApplied" value="0" />}
        <div className="field full">
          <label htmlFor="notes">Notes</label>
          <textarea id="notes" name="notes" rows={2} defaultValue={state.values?.notes ?? defaults.notes} />
        </div>
        <div className={`field full${e.files || fileError ? " has-error" : ""}`}>
          <label htmlFor="files">Receipt photo / PDF (optional)</label>
          <FileInput
            id="files"
            name="files"
            accept=".pdf,.png,.jpg,.jpeg"
            multiple
            onFilesChange={(files) => {
              const err = clientUploadSizeError(files, maxMb);
              setFileError(err);
              return err;
            }}
          />
          <NoIdUploadWarning />
          {(e.files || fileError) && <div className="error">{e.files ?? fileError}</div>}
        </div>
      </div>
      <div className="form-actions">
        <button className="btn" type="submit" disabled={pending || !!fileError} aria-busy={pending || undefined}>
          {pending ? "Saving…" : "Record expense"}
        </button>
        <Link className="btn btn-secondary" href="/cash/expenses">
          Cancel
        </Link>
      </div>
    </form>
  );
}
