"use client";

import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { useFormAction } from "@/components/useFormAction";
import { SaveStatus } from "@/components/SaveStatus";
import { FirstErrorFocus } from "@/components/FirstErrorFocus";
import { NoIdUploadWarning } from "@/components/NoIdUploadWarning";
import type { FormState } from "@/lib/validation/forms";
import { COLLECTION_METHODS, COLLECTION_METHOD_LABELS } from "@/lib/validation/billing";
import { formatPeso } from "@/lib/format";
import { formatBookletNumber } from "@/lib/billing/booklet";
import {
  deductionsError,
  distributeSettlementOnly,
  normaliseDeductions,
  settlementOnlyTotal,
  settlementProof,
  presetDivergenceText,
  withholdingWarningText,
} from "@/lib/billing/deductions";
import { rederivedCashAfterCodesEdit } from "@/lib/billing/allocations";
import {
  isCompleteMoneyInput,
  moneyInputError,
  safeMoneyInput,
} from "@/lib/billing/money-input";
import { ratePctLabel } from "@/lib/quotes/calc";
import { CashAccountSelect, type CashAccountOption } from "@/components/cash/CashAccountSelect";
import { WithholdingWarning } from "@/components/billing/WithholdingWarning";
import { FileInput } from "@/components/FileInput";

export type PrefillCode = { rate: string; atcCode: string | null; amount?: string };

export type OpenBillingRow = {
  id: string;
  invoiceNo: number;
  number: string;
  dueDate: string;
  amount: string;
  balance: string;
  defaultRate: string;
  defaultAtc: string | null;
  /** Prefill from SO lines / snapshot — one entry per ATC. */
  defaultCodes: PrefillCode[];
};

type DedRow = { key: number; kind: "FEE" | "OTHER"; label: string; amount: string; cashAffecting: boolean };

type AllocState = {
  billingId: string;
  cash: string;
  withholding: string;
  rate: string;
  atc: string;
  codes: { rate: string; atc: string; amount: string }[];
};

function codesForBilling(b: OpenBillingRow): AllocState["codes"] {
  if (b.defaultCodes.length > 0) {
    return b.defaultCodes.map((c) => ({
      rate: c.rate,
      atc: c.atcCode ?? "",
      amount: c.amount ?? "",
    }));
  }
  return [{ rate: b.defaultRate, atc: b.defaultAtc ?? "", amount: "" }];
}

/**
 * Cash take + 2307 split for a given amount received, oldest billing first.
 * The cash take reserves room for the prefilled withholding, or the auto-fill
 * would eat the whole balance in cash and the split could never apply.
 * Prefilled 2307 amounts only apply to a full settlement of the billing
 * (cash taken + withholding = remaining balance). On a partial collection the
 * withholding is staff's call, so the split stays blank instead of posting
 * the full remaining split.
 *
 * `staffCodes` carries the 2307 lines staff typed from the certificate for a
 * billing (finding 1409): those lines are staff's call at any settlement
 * size, so they stand as entered, and the cash take reserves room for THEIR
 * total — the split then comes out the same whether the certificate or the
 * amount was typed first.
 *
 * `settlementOnly` is the settlement-only deduction total: it settles the
 * oldest billings first, so the cash take reserves room for each billing's
 * share (balance − withholding − share) exactly as it reserves room for
 * the withholding — the service stores the same distribution.
 */
function computeAlloc(
  openBillings: OpenBillingRow[],
  received: number,
  staffCodes: (AllocState["codes"] | undefined)[] = [],
  settlementOnly = 0,
): AllocState[] {
  const { rows } = openBillings.reduce<{ left: number; settleLeft: number; rows: AllocState[] }>(
    (acc, b) => {
      const staff = staffCodes[acc.rows.length];
      const bal = Number(b.balance);
      const codes = staff ?? codesForBilling(b);
      const whSum = codes.reduce((a, c) => a + (Number(c.amount) || 0), 0);
      const shareRoom = Math.max(0, bal - whSum);
      const share = Math.min(acc.settleLeft, shareRoom);
      const reserve = shareRoom - share;
      const take = acc.left > 0 ? Math.min(reserve, acc.left) : 0;
      const fullSettlement =
        (take > 0 || share > 0) &&
        Math.round(take * 100) + Math.round(whSum * 100) + Math.round(share * 100) === Math.round(bal * 100);
      return {
        left: acc.left - take,
        settleLeft: acc.settleLeft - share,
        rows: [
          ...acc.rows,
          staff
            ? {
                billingId: b.id,
                cash: take > 0 ? take.toFixed(2) : "",
                withholding: whSum > 0 ? whSum.toFixed(2) : "",
                rate: codes[0]?.rate ?? b.defaultRate,
                atc: codes[0]?.atc ?? b.defaultAtc ?? "",
                codes,
              }
            : {
                billingId: b.id,
                cash: take > 0 ? take.toFixed(2) : "",
                withholding: fullSettlement && whSum > 0 ? whSum.toFixed(2) : "",
                rate: b.defaultRate,
                atc: b.defaultAtc ?? "",
                codes: fullSettlement ? codes : codes.map((c) => ({ ...c, amount: "" })),
              },
        ],
      };
    },
    { left: received, settleLeft: settlementOnly, rows: [] },
  );
  return rows;
}

/**
 * Option identity for the 2307 ATC picker: ATC + rate together, the same
 * key the new-collection page dedupes the catalogue by. One ATC can carry
 * several rates, so the ATC alone can never identify a pick — keyed by ATC
 * only, the picker silently landed on the first rate for that ATC and
 * overwrote the line's rate with it.
 */
export function atcOptionValue(o: { atc: string; rate: string }): string {
  return `${o.atc}|${o.rate}`;
}

/**
 * The picker's value for a 2307 line: the composite key of the catalogue
 * option the line names (ATC and rate both), or "" when the line names no
 * catalogue option (blank line, or a rate the catalogue no longer carries).
 */
export function atcSelectValue(
  options: readonly { atc: string; rate: string }[],
  code: { atc: string; rate: string },
): string {
  if (!code.atc || code.rate === "") return "";
  const match = options.find((o) => o.atc === code.atc && Number(o.rate) === Number(code.rate));
  return match ? atcOptionValue(match) : "";
}

export function CollectionForm({
  action,
  customerId,
  customerName,
  defaults,
  openBillings,
  cashAccounts = [],
  cashEnabled = false,
  canEdit,
  canOverrideRates = false,
  atcOptions = [],
}: {
  action: (state: FormState, form: FormData) => Promise<FormState>;
  customerId: string;
  customerName: string;
  defaults: { date: string; amountReceived: string; method: string; receiptNo: string; cashAccountId?: string };
  openBillings: OpenBillingRow[];
  cashAccounts?: CashAccountOption[];
  /** When false (CASH_ENABLED off), hide the deposited-to account selector. */
  cashEnabled?: boolean;
  canEdit: boolean;
  /** Admin only — Staff cannot type a custom rate/ATC. */
  canOverrideRates?: boolean;
  /** The ATC catalogue for the 2307 line editor (staff pick from the certificate). */
  atcOptions?: { atc: string; rate: string; label: string }[];
}) {
  const { state, pending, submit, saveStatus, retry, formRef } = useFormAction(action, { savedMessage: "Collection recorded" });
  const e = state.fieldErrors ?? {};
  const [method, setMethod] = useState(defaults.method || "CASH");
  const [amount, setAmount] = useState(defaults.amountReceived);
  // BIR 2307 in one pass (Dec 21 report): mark the certificates received and
  // record their period while logging the collection. The date field shows
  // only when the box is ticked; leave the box unticked to keep them PENDING.
  const [w2307Received, setW2307Received] = useState(false);
  // Billings whose CASH staff typed by hand — the amount-driven auto-fill
  // must never overwrite a hand-typed cash value.
  const [touched, setTouched] = useState<ReadonlySet<number>>(new Set());
  // Billings whose 2307 lines staff edited from the certificate. Editing the
  // certificate must not freeze the row (finding 1409): the lines stand as
  // entered, but the cash take still follows the typed amount, reserving
  // room for the entered withholding.
  const [codesTouched, setCodesTouched] = useState<ReadonlySet<number>>(new Set());

  const initialAlloc = useMemo(
    () => computeAlloc(openBillings, Number(defaults.amountReceived) || 0),
    [openBillings, defaults.amountReceived],
  );

  const [allocs, setAllocs] = useState(initialAlloc);
  // Audit E: deposit / advance — the full amount stays as customer credit.
  const [isDeposit, setIsDeposit] = useState(false);
  // Deduction rows (ERP payment-entry model): starts with one blank FEE
  // row, mirroring the old always-visible fee field; blank rows post
  // nothing.
  const [dedRows, setDedRows] = useState<DedRow[]>([
    { key: 0, kind: "FEE", label: "", amount: "", cashAffecting: true },
  ]);
  const dedKeyRef = useRef(1);

  function updateDedRow(key: number, patch: Partial<DedRow>) {
    changeDedRows(dedRows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  }

  function markTouched(i: number) {
    setTouched((prev) => (prev.has(i) ? prev : new Set(prev).add(i)));
  }

  function markCodesTouched(i: number) {
    setCodesTouched((prev) => (prev.has(i) ? prev : new Set(prev).add(i)));
  }

  // The form mounts with an empty amount (staff type it after the page loads),
  // so the mount-time allocation can never know the cash take — the 2307 split
  // has to follow the typed amount instead. When the amount changes, auto-fill
  // cash and the split for billings the amount fully settles; rows whose cash
  // staff typed by hand keep their values, and rows whose 2307 lines staff
  // entered from the certificate keep those lines while their cash follows.
  function onAmountChange(value: string) {
    setAmount(value);
    refreshAllocs(value, dedRows);
  }

  // The settlement-only total settles the oldest billings first, so the
  // cash auto-fill reserves room for it: changing a deduction row
  // re-runs the same refresh as changing the amount.
  function settlementOnlyOf(rows: DedRow[]): number {
    return rows.reduce((a, r) => a + (r.kind === "OTHER" && !r.cashAffecting ? Number(r.amount) || 0 : 0), 0);
  }

  function refreshAllocs(amountValue: string, deds: DedRow[]) {
    const staffCodes = allocs.map((row, i) => (codesTouched.has(i) ? row.codes : undefined));
    const fresh = computeAlloc(openBillings, Number(amountValue) || 0, staffCodes, settlementOnlyOf(deds));
    setAllocs((prev) => prev.map((row, i) => (touched.has(i) ? row : fresh[i]!)));
  }

  function changeDedRows(next: DedRow[]) {
    setDedRows(next);
    refreshAllocs(amount, next);
  }

  if (!canEdit) return <p className="faint">You can view collections but not record them.</p>;

  // Never feed half-typed money text to the strict parser during render:
  // "90364." (or a pasted peso sign / comma decimal) gets an inline message
  // and the safe strict-parseable stand-in ("90364" / "0") for live math.
  const amountInputError = moneyInputError(amount);
  const amountSafe = safeMoneyInput(amount);
  const cashSum = allocs.reduce((a, x) => a + (Number(x.cash) || 0), 0);
  const unapplied = Math.max(0, (Number(amountSafe) || 0) - cashSum);

  // Settlement proof (live): Applied = cash + deductions. The same
  // helpers run in the service, which refuses what the form flags here.
  const whSum = allocs.reduce((a, x) => a + (Number(x.withholding) || 0), 0);
  // Deduction rows follow the same rule: only complete 2dp amounts reach
  // normaliseDeductions; a half-typed row shows an inline message and
  // blocks submit instead of throwing mid-render.
  const dedRowErrors = dedRows.map((r) => {
    if (r.amount.trim() === "") return null;
    return moneyInputError(r.amount);
  });
  const dedRowInputError = dedRowErrors.find((x): x is string => x !== null) ?? null;
  const postedDedRows = normaliseDeductions({
    deductions: dedRows
      .filter((r) => isCompleteMoneyInput(r.amount) && Number(r.amount) > 0)
      .map((r) => ({ kind: r.kind, label: r.label, amount: r.amount, cashAffecting: r.cashAffecting })),
  });
  // Placed settlement-only: spread the settlement-only total across the
  // allocated billings oldest first, each up to what is left of its
  // balance after its cash + withholding — the same distribution the
  // service stores, so the proof below matches the recorded settlement.
  const placedShares = distributeSettlementOnly(
    settlementOnlyTotal(postedDedRows),
    allocs
      .filter((x) => (Number(x.cash) || 0) > 0 || (Number(x.withholding) || 0) > 0)
      .map((x) => {
        const b = openBillings.find((ob) => ob.id === x.billingId)!;
        const room = Number(b.balance) - (Number(x.cash) || 0) - (Number(x.withholding) || 0);
        return { billingId: x.billingId, room: Math.max(0, room).toFixed(2) };
      }),
  );
  const placedSettled = placedShares.reduce((a, s) => a + Number(s.amount), 0);
  const proof = settlementProof({
    cashApplied: cashSum.toFixed(2),
    withholdingApplied: whSum.toFixed(2),
    rows: postedDedRows,
    settledWithoutCash: placedSettled.toFixed(2),
  });
  // Finding 1666: warn-only withholding plausibility — the total 2307
  // withholding's share of the settled amount (the proof's Applied). It
  // never enters the submit's disabled condition; the collector can
  // still post a legitimate large deduction.
  const whWarning = isDeposit
    ? null
    : withholdingWarningText({ withholdingApplied: whSum.toFixed(2), settledAmount: proof.applied });

  // Finding 1667: surface-only preset divergence — when the 2307 rates on
  // the lines (the customer's stored preset, or staff's edits to it) would
  // withhold a different amount than the ruled 1% + 5% forecast split on
  // the amount being settled, show the exact difference before posting.
  // Recomputed from the live allocs on every render, so manual rate edits
  // re-evaluate it. It never enters the submit's disabled condition and
  // never changes which rates prefill.
  const presetNotice = isDeposit
    ? null
    : presetDivergenceText({
        billings: allocs.map((row) => ({
          settledAmount: ((Number(row.cash) || 0) + (Number(row.withholding) || 0)).toFixed(2),
          withholdingApplied: row.withholding || "0.00",
          rates: row.codes.map((c) => c.rate),
        })),
      });

  // One submit-blocking error surface: the field's inline message comes
  // first, then the deductions bounds (computed on the safe stand-in).
  const dedError =
    amountInputError ??
    dedRowInputError ??
    deductionsError(postedDedRows, {
      amountReceived: amountSafe || "0",
      // The bounds run on cash + withholding applied, exactly as the
      // service computes them — the settled-without-cash term belongs to
      // the displayed proof, not to the cash bounds.
      applied: isDeposit ? "0.00" : (cashSum + whSum).toFixed(2),
      withholding: proof.withholding,
    });
  // Show the BIR 2307 period / received controls only when this collection
  // actually carries 2307 withholding lines.
  const has2307 =
    !isDeposit &&
    (whSum > 0 ||
      allocs.some((row) => row.codes.some((c) => (Number(c.amount) || 0) > 0)));

  // A row whose cash + 2307 total passes its billing's balance can never
  // post — the service refuses it. Flag it here, on the same submit-
  // blocking surface as the deductions error, instead of only after a
  // submit round-trip. Auto-filled rows can't land in this state (setCodes
  // re-derives their cash when the certificate changes); a hand-typed cash
  // row can, when the certificate is corrected afterwards.
  const overAlloc = isDeposit
    ? null
    : (openBillings
        .map((b, i) => {
          const row = allocs[i];
          const appliedCents =
            Math.round((Number(row?.cash) || 0) * 100) + Math.round((Number(row?.withholding) || 0) * 100);
          return appliedCents > Math.round(Number(b.balance) * 100)
            ? { number: b.number, applied: appliedCents / 100, balance: Number(b.balance) }
            : null;
        })
        .find((x) => x !== null) ?? null);
  const overAllocError = overAlloc
    ? `Applied ${formatPeso(overAlloc.applied)} is more than the balance on ${overAlloc.number} (${formatPeso(overAlloc.balance)}) — lower the cash or the 2307 total.`
    : null;

  function setCodes(billingIndex: number, codes: AllocState["codes"]) {
    markCodesTouched(billingIndex);
    const next = [...allocs];
    const row = { ...next[billingIndex]! };
    const whTotal = codes.reduce((a, c) => a + (Number(c.amount) || 0), 0);
    const withholding = whTotal > 0 ? whTotal.toFixed(2) : "";
    // The settlement-only share this billing reserves under the new lines,
    // spread exactly as the auto-fill spreads it (oldest first; each
    // billing's room is its balance less its 2307 total — staff-entered
    // lines where edited, the prefilled split otherwise). The re-derived
    // cash must leave that share its room, or a certificate edit could
    // squeeze a placed share out of a settlement.
    let settleLeft = settlementOnlyOf(dedRows);
    let settledShare = 0;
    for (let j = 0; j <= billingIndex; j++) {
      const b = openBillings[j]!;
      const wh =
        j === billingIndex
          ? whTotal
          : codesTouched.has(j)
            ? Number(allocs[j]?.withholding) || 0
            : codesForBilling(b).reduce((a, c) => a + (Number(c.amount) || 0), 0);
      const share = Math.min(settleLeft, Math.max(0, Number(b.balance) - wh));
      if (j === billingIndex) settledShare = share;
      settleLeft -= share;
    }
    // A corrected certificate must not strand the row over its balance:
    // when the cash take was auto-filled (not hand-typed), re-derive it
    // for the new 2307 total with the auto-fill's own arithmetic — the
    // cash is kept whenever it fits and trimmed only by the excess, so
    // the certificate never eats cash already received. Hand-typed cash
    // never moves here — that asymmetry is deliberate (finding 1409);
    // the over-applied flag below catches a hand-typed row left over
    // its balance, before submit.
    const cash = touched.has(billingIndex)
      ? row.cash
      : rederivedCashAfterCodesEdit({
          prevCash: row.cash,
          prevWithholding: row.withholding,
          newWithholding: withholding,
          balance: openBillings[billingIndex]!.balance,
          amountReceived: amount,
          otherCash: allocs
            .reduce((a, x, j) => (j === billingIndex ? a : a + (Number(x.cash) || 0)), 0)
            .toFixed(2),
          settledShare: settledShare > 0 ? settledShare.toFixed(2) : "0.00",
        });
    next[billingIndex] = {
      ...row,
      codes,
      cash,
      withholding,
      rate: codes[0]?.rate ?? row.rate,
      atc: codes[0]?.atc ?? row.atc,
    };
    setAllocs(next);
  }

  function setCodeAmount(billingIndex: number, codeIndex: number, value: string) {
    const codes = [...allocs[billingIndex]!.codes];
    codes[codeIndex] = { ...codes[codeIndex]!, amount: value };
    setCodes(billingIndex, codes);
  }

  function setCodeRateAtc(billingIndex: number, codeIndex: number, rate: string, atc: string) {
    const codes = [...allocs[billingIndex]!.codes];
    codes[codeIndex] = { ...codes[codeIndex]!, rate, atc };
    setCodes(billingIndex, codes);
  }

  function addCodeRow(billingIndex: number) {
    setCodes(billingIndex, [...allocs[billingIndex]!.codes, { rate: "", atc: "", amount: "" }]);
  }

  function removeCodeRow(billingIndex: number, codeIndex: number) {
    setCodes(
      billingIndex,
      allocs[billingIndex]!.codes.filter((_, ci) => ci !== codeIndex),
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
      <FirstErrorFocus watch={state} />
      {state.message && (
        <div className={`alert ${state.ok ? "ok" : "error"}`} role="status">
          {state.message}
        </div>
      )}
      <input type="hidden" name="customerId" value={customerId} />
      <div className="form-grid">
        <div className="field full">
          <label>Customer</label>
          <div>
            <Link href={`/customers/${customerId}`}>{customerName}</Link>
          </div>
        </div>
        <div className={`field${e.date ? " has-error" : ""}`}>
          <label htmlFor="date">Date</label>
          <input id="date" name="date" type="date" defaultValue={state.values?.date ?? defaults.date} />
          {e.date && <div className="error">{e.date}</div>}
        </div>
        <div className={`field${e.method ? " has-error" : ""}`}>
          <label htmlFor="method">Method</label>
          <select id="method" name="method" value={method} onChange={(ev) => setMethod(ev.target.value)}>
            {COLLECTION_METHODS.map((m) => (
              <option key={m} value={m}>
                {COLLECTION_METHOD_LABELS[m]}
              </option>
            ))}
          </select>
          {e.method && <div className="error">{e.method}</div>}
        </div>
        <div className={`field${e.amountReceived || amountInputError ? " has-error" : ""}`}>
          <label htmlFor="amountReceived">Amount received</label>
          <input
            id="amountReceived"
            name="amountReceived"
            value={amount}
            onChange={(ev) => onAmountChange(ev.target.value)}
            inputMode="decimal"
            autoComplete="off"
            aria-invalid={e.amountReceived || amountInputError ? true : undefined}
          />
          {(e.amountReceived ?? amountInputError) && (
            <div className="error" role="alert">{e.amountReceived ?? amountInputError}</div>
          )}
          <div className="hint">Up to 2 decimals, e.g. 90364.80.</div>
        </div>
        <div className={`field${e.receiptNo ? " has-error" : ""}`}>
          <label htmlFor="receiptNo">OR / acknowledgment receipt no.</label>
          <input id="receiptNo" name="receiptNo" defaultValue={state.values?.receiptNo ?? defaults.receiptNo} />
          <div className="hint">Manual — the app does not issue official receipts.</div>
          {e.receiptNo && <div className="error">{e.receiptNo}</div>}
        </div>
        {cashEnabled && (
          <CashAccountSelect
            accounts={cashAccounts}
            defaultValue={state.values?.cashAccountId ?? defaults.cashAccountId ?? ""}
            allowBlank
            blankLabel={cashAccounts.length ? "Not assigned" : "Not assigned (add a cash account later)"}
            error={e.cashAccountId}
            label="Deposited to"
            hint="Which cash or bank account received this money. Leave blank if you are not sure yet."
          />
        )}
        {(method === "CHECK" || method === "BANK_TRANSFER" || method === "GCASH") && (
          <div className={`field${e.reference ? " has-error" : ""}`}>
            <label htmlFor="reference">{method === "CHECK" ? "Check no." : "Reference no."}</label>
            <input id="reference" name="reference" defaultValue={state.values?.reference ?? ""} />
            {e.reference && <div className="error">{e.reference}</div>}
          </div>
        )}
        {method === "CHECK" && (
          <>
            <div className={`field${e.checkBank ? " has-error" : ""}`}>
              <label htmlFor="checkBank">Bank</label>
              <input id="checkBank" name="checkBank" defaultValue={state.values?.checkBank ?? ""} />
              {e.checkBank && <div className="error">{e.checkBank}</div>}
            </div>
            <div className={`field${e.checkDate ? " has-error" : ""}`}>
              <label htmlFor="checkDate">Check date</label>
              <input id="checkDate" name="checkDate" type="date" defaultValue={state.values?.checkDate ?? ""} />
              {e.checkDate && <div className="error">{e.checkDate}</div>}
            </div>
          </>
        )}
        <div className="field full">
          <label htmlFor="notes">Notes</label>
          <textarea id="notes" name="notes" rows={2} defaultValue={state.values?.notes ?? ""} />
        </div>
        <div className={`field full${e.files ? " has-error" : ""}`}>
          <label htmlFor="files">Attachment (optional)</label>
          <FileInput id="files" name="files" accept=".pdf,.png,.jpg,.jpeg" multiple />
          <NoIdUploadWarning />
          {e.files && <div className="error">{e.files}</div>}
        </div>
      </div>

      <h3 className="section-title" style={{ marginTop: 24 }}>
        Deductions
      </h3>
      <p className="faint small">
        Amounts kept out of this payment, apart from the 2307 withholding entered per billing below. A fee — and an
        &ldquo;Other&rdquo; row kept from the cash — is recorded as an expense on the same account, so the account
        lands net. A settlement-only &ldquo;Other&rdquo; row settles the billing with no expense and no account
        movement.
      </p>
      {e.deductions && (
        <div className="alert error" role="alert">
          {e.deductions}
        </div>
      )}
      {e.feeAmount && (
        <div className="alert error" role="alert">
          {e.feeAmount}
        </div>
      )}
      {dedRows.map((r, ri) => (
        <div key={r.key} style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap", marginBottom: 8 }}>
          <input type="hidden" name="deductionKind" value={r.kind} />
          <input type="hidden" name="deductionLabel" value={r.label} />
          <input type="hidden" name="deductionAmount" value={r.amount} />
          <input type="hidden" name="deductionCashAffecting" value={r.cashAffecting ? "cash" : "settlement"} />
          <div className="field">
            <label htmlFor={`ded-kind-${r.key}`}>Kind</label>
            <select
              id={`ded-kind-${r.key}`}
              value={r.kind}
              onChange={(ev) =>
                updateDedRow(r.key, {
                  kind: ev.target.value as DedRow["kind"],
                  ...(ev.target.value === "FEE" ? { label: "", cashAffecting: true } : {}),
                })
              }
            >
              <option value="FEE">Fee (bank / channel charge)</option>
              <option value="OTHER">Other</option>
            </select>
          </div>
          {r.kind === "OTHER" && (
            <>
              <div className="field">
                <label htmlFor={`ded-label-${r.key}`}>Label</label>
                <input
                  id={`ded-label-${r.key}`}
                  value={r.label}
                  onChange={(ev) => updateDedRow(r.key, { label: ev.target.value })}
                  placeholder="What was kept, and why"
                  style={{ width: 220 }}
                />
              </div>
              <div className="field">
                <label htmlFor={`ded-cash-${r.key}`}>Cash effect</label>
                <select
                  id={`ded-cash-${r.key}`}
                  value={r.cashAffecting ? "cash" : "settlement"}
                  onChange={(ev) => updateDedRow(r.key, { cashAffecting: ev.target.value === "cash" })}
                >
                  <option value="cash">Kept from the cash — posts an expense</option>
                  <option value="settlement">Settlement only — no expense</option>
                </select>
              </div>
            </>
          )}
          <div className={`field${dedRowErrors[ri] ? " has-error" : ""}`}>
            <label htmlFor={`ded-amount-${r.key}`}>Amount</label>
            <input
              id={`ded-amount-${r.key}`}
              value={r.amount}
              onChange={(ev) => updateDedRow(r.key, { amount: ev.target.value })}
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.00"
              style={{ width: 110 }}
            />
            {dedRowErrors[ri] && <div className="error" role="alert">{dedRowErrors[ri]}</div>}
          </div>
          <button
            type="button"
            className="btn-link danger"
            aria-label={`Remove deduction ${ri + 1}`}
            onClick={() => changeDedRows(dedRows.filter((x) => x.key !== r.key))}
          >
            ✕
          </button>
        </div>
      ))}
      <div>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() =>
            changeDedRows([
              ...dedRows,
              { key: dedKeyRef.current++, kind: "OTHER", label: "", amount: "", cashAffecting: true },
            ])
          }
        >
          Add deduction
        </button>
      </div>

      <h3 className="section-title" style={{ marginTop: 24 }}>
        Allocate to open billings
      </h3>
      <label className="check" style={{ marginBottom: 8 }}>
        <input
          type="checkbox"
          name="isDeposit"
          checked={isDeposit}
          onChange={(ev) => setIsDeposit(ev.target.checked)}
        />{" "}
        Deposit / advance — keep the full amount as customer credit, don&apos;t allocate to any billing.
      </label>
      <p className="faint small">
        Leave cash unallocated to keep it as customer credit (advances / downpayments). Cash applied cannot exceed amount
        received. Unapplied: <strong>{formatPeso(isDeposit ? Number(amount) || 0 : unapplied)}</strong> The 2307 split fills in automatically once the amount
        fully covers a billing — clear it if the customer withheld less.
        {!canOverrideRates
          ? " Pick each 2307 line's ATC from the certificate and type the amount on it — only an Admin can set a rate that is not on the ATC list."
          : ""}
      </p>
      {e.allocations && (
        <div className="alert error" role="alert">
          {e.allocations}
        </div>
      )}
      {isDeposit ? (
        <p className="faint">Deposit — the full amount will be kept as customer credit. Apply it to a billing later from Apply credit.</p>
      ) : openBillings.length === 0 ? (
        <p className="faint">No open billings — the full amount will be kept as customer credit.</p>
      ) : (
        <div className="table-wrap">
          <table className="list">
            <thead>
              <tr>
                <th>Booklet</th>
                <th>Due</th>
                <th className="num">Balance</th>
                <th className="num">Cash</th>
                <th className="num">2307 total</th>
                <th>ATC codes</th>
              </tr>
            </thead>
            <tbody>
              {openBillings.map((b, i) => (
                <tr key={b.id}>
                  <td>
                    <input type="hidden" name="allocBillingId" value={b.id} />
                    <input type="hidden" name="allocWithholding" value={allocs[i]?.withholding ?? ""} />
                    <input type="hidden" name="allocRate" value={allocs[i]?.rate ?? ""} />
                    <input type="hidden" name="allocAtc" value={allocs[i]?.atc ?? ""} />
                    #{formatBookletNumber(b.invoiceNo)}
                    <div className="faint small">{b.number}</div>
                  </td>
                  <td>{b.dueDate}</td>
                  <td className="num">{formatPeso(b.balance)}</td>
                  <td>
                    <input
                      className="input"
                      name="allocCash"
                      value={allocs[i]?.cash ?? ""}
                      onChange={(ev) => {
                        markTouched(i);
                        const next = [...allocs];
                        next[i] = { ...next[i]!, cash: ev.target.value };
                        setAllocs(next);
                      }}
                      inputMode="decimal"
                      style={{ width: 100 }}
                    />
                  </td>
                  <td className="num">{allocs[i]?.withholding ? formatPeso(allocs[i]!.withholding) : "—"}</td>
                  <td>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {(allocs[i]?.codes ?? []).map((code, ci) => (
                        <div key={`${b.id}-${ci}`} style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                          <input type="hidden" name="allocCodeBillingId" value={b.id} />
                          <input type="hidden" name="allocCodeRate" value={code.rate} />
                          <input type="hidden" name="allocCodeAtc" value={code.atc} />
                          <span className="small">
                            {code.atc || "—"} · {ratePctLabel(Number(code.rate).toFixed(4))}
                          </span>
                          {!canOverrideRates && atcOptions.length > 0 ? (
                            <select
                              className="input"
                              aria-label={`2307 line ${ci + 1} ATC`}
                              value={atcSelectValue(atcOptions, code)}
                              onChange={(ev) => {
                                const opt = atcOptions.find((o) => atcOptionValue(o) === ev.target.value);
                                if (opt) setCodeRateAtc(i, ci, opt.rate, opt.atc);
                              }}
                              style={{ width: 230 }}
                            >
                              <option value="">Pick ATC from the certificate…</option>
                              {atcOptions.map((o) => (
                                <option key={atcOptionValue(o)} value={atcOptionValue(o)}>
                                  {o.label}
                                </option>
                              ))}
                            </select>
                          ) : null}
                          {canOverrideRates ? (
                            <>
                              <input
                                className="input"
                                value={code.rate}
                                onChange={(ev) => {
                                  markCodesTouched(i);
                                  const next = [...allocs];
                                  const codes = [...next[i]!.codes];
                                  codes[ci] = { ...codes[ci]!, rate: ev.target.value };
                                  next[i] = { ...next[i]!, codes, rate: codes[0]?.rate ?? next[i]!.rate };
                                  setAllocs(next);
                                }}
                                style={{ width: 100 }}
                                title="Rate fraction (Admin)"
                              />
                              <input
                                className="input"
                                value={code.atc}
                                onChange={(ev) => {
                                  markCodesTouched(i);
                                  const next = [...allocs];
                                  const codes = [...next[i]!.codes];
                                  codes[ci] = { ...codes[ci]!, atc: ev.target.value };
                                  next[i] = { ...next[i]!, codes, atc: codes[0]?.atc ?? next[i]!.atc };
                                  setAllocs(next);
                                }}
                                style={{ width: 72 }}
                                title="ATC (Admin)"
                              />
                            </>
                          ) : null}
                          <input
                            className="input"
                            name="allocCodeAmount"
                            value={code.amount}
                            onChange={(ev) => setCodeAmount(i, ci, ev.target.value)}
                            inputMode="decimal"
                            style={{ width: 100 }}
                            placeholder="Amount"
                            aria-label={`2307 amount for ${code.atc || "code"}`}
                          />
                          <button
                            type="button"
                            className="btn-link danger"
                            aria-label={`Remove 2307 line ${ci + 1}`}
                            onClick={() => removeCodeRow(i, ci)}
                          >
                            ✕
                          </button>
                        </div>
                      ))}
                      <div>
                        <button type="button" className="btn-link" onClick={() => addCodeRow(i)}>
                          + Add 2307 line
                        </button>
                      </div>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {has2307 && (
        <div className="card" style={{ marginTop: 16 }}>
          <h3 className="section-title" style={{ marginTop: 0 }}>
            BIR 2307 certificate
          </h3>
          <p className="faint small">
            Optional period the 2307 certificate(s) cover — for example the quarter: Q4 2026 is 2026-10-01 to
            2026-12-31. Tick &ldquo;Received&rdquo; to mark every 2307 recorded with this collection as received in
            one pass (otherwise they stay Pending until marked later). The files attached above stay on this
            collection.
          </p>
          <div className="form-grid">
            <div className={`field${e.w2307PeriodFrom ? " has-error" : ""}`}>
              <label htmlFor="w2307PeriodFrom">2307 period from</label>
              <input
                id="w2307PeriodFrom"
                name="w2307PeriodFrom"
                type="date"
                defaultValue={state.values?.w2307PeriodFrom ?? ""}
              />
              {e.w2307PeriodFrom && <div className="error">{e.w2307PeriodFrom}</div>}
            </div>
            <div className={`field${e.w2307PeriodTo ? " has-error" : ""}`}>
              <label htmlFor="w2307PeriodTo">2307 period to</label>
              <input
                id="w2307PeriodTo"
                name="w2307PeriodTo"
                type="date"
                defaultValue={state.values?.w2307PeriodTo ?? ""}
              />
              {e.w2307PeriodTo && <div className="error">{e.w2307PeriodTo}</div>}
            </div>
            <div className="field full">
              <label className="check">
                <input
                  type="checkbox"
                  name="w2307Received"
                  value="1"
                  checked={w2307Received}
                  onChange={(ev) => setW2307Received(ev.target.checked)}
                />{" "}
                Mark the 2307 certificate(s) for this collection as received
              </label>
            </div>
            {w2307Received && (
              <div className={`field${e.w2307ReceivedAt ? " has-error" : ""}`}>
                <label htmlFor="w2307ReceivedAt">2307 received date</label>
                <input
                  id="w2307ReceivedAt"
                  name="w2307ReceivedAt"
                  type="date"
                  defaultValue={state.values?.w2307ReceivedAt ?? defaults.date}
                />
                {e.w2307ReceivedAt && <div className="error">{e.w2307ReceivedAt}</div>}
              </div>
            )}
          </div>
        </div>
      )}

      {!isDeposit && (
        <p className="settlement-proof" role="status" style={{ marginTop: 20 }}>
          <strong>Settlement:</strong> Applied {formatPeso(proof.applied)} = cash {formatPeso(proof.cash)} +
          deductions {formatPeso(proof.deductions)}
          {Number(proof.settled) > 0 && <> · settled without cash {formatPeso(proof.settled)}</>}
          <span className="faint small">
            {" "}
            — deductions are the 2307 withholding plus the deduction rows. Cash is what lands in the account for
            these billings.
          </span>
        </p>
      )}
      {dedError && dedError !== amountInputError && dedError !== dedRowInputError && (
        <div className="alert error" role="alert">
          {dedError}
        </div>
      )}
      {overAllocError && (
        <div className="alert error" role="alert">
          {overAllocError}
        </div>
      )}
      <WithholdingWarning text={whWarning} />
      <WithholdingWarning text={presetNotice} />
      <div className="form-actions">
        <button className="btn" type="submit" disabled={pending || !!dedError || !!overAllocError} aria-busy={pending || undefined}>
          {pending ? "Saving…" : "Record collection"}
        </button>
        <SaveStatus status={saveStatus} onRetry={retry} />
        <Link className="btn btn-secondary" href="/billing/collections">
          Cancel
        </Link>
      </div>
    </form>
  );
}
