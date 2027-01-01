// Collections (CR-YYYY-####): record customer payments / advances. Cash may be
// left unapplied as customer credit and applied to later billings. When
// withholding is applied, a PENDING Withholding2307 row is created/updated.

import type { Prisma } from "@prisma/client";
import { db, type Tx } from "../db";
import { writeAudit } from "../audit";
import { assertCan, assertCanMarkAdminCheck, staffNeedsAdminCheck, type PermissionUser } from "../permissions";
import { getSettingsSnapshot } from "../settings";
import { allocateDocNumber, ensureSeries } from "../documents/series";
import { DocRuleError, DOC_TX, money, withTxRetry, ymd } from "../documents/common";
import { fromScaled, toScaled, type WithholdingSnapshot } from "../quotes/calc";
import { WITHHOLDING_DEFAULT_CATALOG } from "../quotes/withholding-defaults";
import { validateAllocations, planCreditApplication, type AllocationInput, type BillingForAlloc, type CreditSource } from "../billing/allocations";
import { bookletRangeError, formatBookletNumber, parseBookletSerial } from "../billing/booklet";
import { billingToday } from "../billing/dates";
import { billingBalance, unappliedCash } from "../billing/status";
import { assertCashEnabled, isCashEnabled } from "../cash/features";
import type { ApplyCreditInput, CollectionInput, Mark2307ReceivedInput } from "../validation/billing";
import { COLLECTION_METHOD_LABELS } from "../validation/billing";
import { voidReasonSchema } from "../validation/quotes";
import { createAttachments, discardUploads, prepareUploads, type UploadFile } from "./attachments";
import { recomputeBillingStatus } from "./billings";
import { defaultExpenseCategoryId } from "./expenses";
import { notifyPaymentReceived } from "../messaging/order-text-triggers";
import { notifyCollectionRecorded } from "./alerts";
import { notifyPushForSection } from "./push";
import { notifyCustomerCreditApplied, notifyCustomerPaymentReceived } from "./customer-notify";
import { claimBookletSerial } from "./booklet";
import {
  deductionsError,
  deductionExpenseNotes,
  distributeSettlementOnly,
  feeRowsTotal,
  normaliseDeductions,
  settlementOnlyTotal,
} from "../billing/deductions";
import { assertPeriodOpen } from "./period-close";

export type CollectionActor = PermissionUser & { id: string };

function assertManageBilling(actor: CollectionActor) {
  assertCan(actor, "manage_billing");
}

async function lockCustomer(tx: Tx, customerId: string) {
  const rows = await tx.$queryRaw<{ id: string; name: string }[]>`SELECT \`id\`, \`name\` FROM \`Customer\` WHERE \`id\` = ${customerId} FOR UPDATE`;
  if (!rows[0]) throw new DocRuleError("Customer not found.");
  return rows[0];
}

async function lockBillings(tx: Tx, ids: string[]) {
  if (!ids.length) return;
  // Lock in id order to avoid deadlocks between concurrent collections.
  const sorted = [...ids].sort();
  for (const id of sorted) {
    await tx.$queryRaw`SELECT \`id\` FROM \`Billing\` WHERE \`id\` = ${id} FOR UPDATE`;
  }
}

async function billingsForAlloc(tx: Tx, customerId: string, excludeCollectionId?: string): Promise<(BillingForAlloc & { dueDate: Date; salesOrderId: string })[]> {
  const rows = await tx.billing.findMany({
    where: { customerId, status: { not: "VOID" } },
    include: {
      allocations: {
        where: {
          collection: { status: "POSTED", ...(excludeCollectionId ? { id: { not: excludeCollectionId } } : {}) },
        },
      },
    },
    orderBy: [{ dueDate: "asc" }, { invoiceDate: "asc" }],
  });
  // Settlement-only deduction rows placed on these billings by other
  // posted collections already settled part of them without cash — the
  // remaining balance for new allocations must exclude those amounts,
  // or a later collection could settle a billing twice.
  const settledRows = rows.length
    ? await tx.collectionDeduction.findMany({
        where: {
          billingId: { in: rows.map((b) => b.id) },
          kind: "OTHER",
          cashAffecting: false,
          collection: { status: "POSTED", ...(excludeCollectionId ? { id: { not: excludeCollectionId } } : {}) },
        },
        select: { billingId: true, amount: true },
      })
    : [];
  const settledByBilling = new Map<string, bigint>();
  for (const r of settledRows) {
    if (!r.billingId) continue;
    settledByBilling.set(r.billingId, (settledByBilling.get(r.billingId) ?? 0n) + toScaled(money(r.amount), 2));
  }
  return rows.map((b) => ({
    id: b.id,
    amount: money(b.amount),
    dueDate: b.dueDate,
    salesOrderId: b.salesOrderId,
    alreadyCash: fromScaled(
      b.allocations.reduce((a, x) => a + toScaled(money(x.cashApplied), 2), 0n),
      2,
    ),
    alreadyWithholding: fromScaled(
      b.allocations.reduce((a, x) => a + toScaled(money(x.withholdingApplied), 2), 0n),
      2,
    ),
    alreadySettled: fromScaled(settledByBilling.get(b.id) ?? 0n, 2),
  }));
}

export type WithholdingCodeLine = { rate: string; atcCode: string | null; amount: string };

/**
 * Prefill ATC codes for a 2307.
 * - The SO withholding snapshot is the authority for the withholding total
 *   (the quote/SO detail and the billing totals are all computed from it), so
 *   prefer its codes whenever it has any. Item-level codes are only a subset:
 *   a goods-only order still carries a percentage-tax code (WB080) in the
 *   snapshot, and preferring item codes dropped it — the whole withholding
 *   then collapsed onto the single goods code (WI640) on the 2307 record.
 * - If the SO has no snapshot, fall back to distinct ATCs from its lines.
 */
export async function withholdingCodesFromSo(
  tx: Tx,
  salesOrderId: string,
): Promise<{ rate: string; atcCode: string | null }[]> {
  const so = await tx.salesOrder.findUnique({
    where: { id: salesOrderId },
    select: {
      withholding: true,
      items: {
        select: { withholdingRate: true, withholdingAtc: true, removedAt: true },
      },
    },
  });
  if (!so) return [];
  const snap = (so.withholding ?? []) as WithholdingSnapshot[];
  const fromSnap = snap
    .filter((s) => toScaled(s.rate, 4) > 0n)
    .map((s) => ({ rate: Number(s.rate).toFixed(4), atcCode: s.atcCode ?? null }));

  // The snapshot is stale for lines removed after the SO was written: a
  // snapshot code stays unless its ATC survives only on removed lines.
  // Codes with no line at all (SO-level codes) stay, since nothing says
  // they were removed. (S-19: removed WI157 line, snapshot still lists it.)
  const liveAtcs = new Set<string>();
  const removedAtcs = new Set<string>();
  for (const item of so.items) {
    const atc = item.withholdingAtc?.trim() || null;
    if (!atc) continue;
    (item.removedAt ? removedAtcs : liveAtcs).add(atc);
  }
  const gated = fromSnap.filter(
    (c) => c.atcCode == null || !removedAtcs.has(c.atcCode) || liveAtcs.has(c.atcCode),
  );
  if (fromSnap.length > 0) return gated;

  const fromLines = new Map<string, { rate: string; atcCode: string | null }>();
  for (const item of so.items) {
    if (item.removedAt) continue;
    const rate = item.withholdingRate != null ? Number(item.withholdingRate).toFixed(4) : "0.0000";
    if (toScaled(rate, 4) <= 0n) continue;
    const atc = item.withholdingAtc?.trim() || null;
    if (!atc) continue;
    if (!fromLines.has(atc)) fromLines.set(atc, { rate, atcCode: atc });
  }
  return [...fromLines.values()];
}

/**
 * Split a billing's remaining withholding across the SO's per-code amounts.
 * Pure: shares follow each code's share of the SO withholding total (not the
 * rate weight — bases differ, e.g. a services code can be 2% of a ₱0 base),
 * cents go to the last code so the parts sum exactly to the remaining total.
 */
export function splitBillingWithholding(
  parts: readonly { rate: string; atcCode: string | null; amount: string }[],
  remainingTotal: string,
): WithholdingCodeLine[] {
  if (!parts.length) return [];
  const total = parts.reduce((a, p) => a + toScaled(money(p.amount), 2), 0n);
  const remaining = toScaled(money(remainingTotal), 2);
  if (total <= 0n || remaining <= 0n) {
    return parts.map((p) => ({ rate: p.rate, atcCode: p.atcCode, amount: "0.00" }));
  }
  let used = 0n;
  return parts.map((p, i) => {
    const amt =
      i === parts.length - 1 ? remaining - used : (remaining * toScaled(money(p.amount), 2)) / total;
    used += amt;
    return { rate: p.rate, atcCode: p.atcCode, amount: fromScaled(amt, 2) };
  });
}

/**
 * Customer-default hint (ERP payment-entry model): when neither the
 * billing's stored breakdown nor the SO carries any code, the customer's
 * saved default pick lends its CODES ONLY — bare rows with blank
 * amounts, resolved through the ATC catalogue. The typed amount on the
 * certificate always rules; a hint amount is never pre-filled.
 */
async function customerHintPrefill(
  tx: Tx,
  salesOrderId: string,
): Promise<{ rate: string; atcCode: string | null; amount?: string }[]> {
  const so = await tx.salesOrder.findUnique({
    where: { id: salesOrderId },
    select: { customer: { select: { defaultWithholding: true } } },
  });
  const codes = ((so?.customer.defaultWithholding ?? []) as string[]).filter(
    (c): c is string => typeof c === "string" && c.length > 0,
  );
  if (!codes.length) return [];
  const rates = await tx.withholdingRate.findMany({
    where: { code: { in: codes }, active: true },
    select: { code: true, rate: true, atcCode: true },
  });
  const byCode = new Map(rates.map((r) => [r.code, r]));
  return codes.flatMap((code) => {
    const r = byCode.get(code);
    if (!r) return [];
    return [{ rate: Number(r.rate).toFixed(4), atcCode: r.atcCode ?? null, amount: "" }];
  });
}

/**
 * Per-ATC prefill amounts for a billing's remaining withholding, for the new
 * collection form. Prefers the billing's stored issue-time breakdown,
 * pro-rated by remaining expected withholding, so later SO edits can never
 * move an issued SI's 2307 split. Legacy billings with a null breakdown get
 * bare codes (blank amounts) — never a live-SO fallback.
 */
export async function withholdingCodePrefill(
  tx: Tx,
  billingId: string,
): Promise<{ rate: string; atcCode: string | null; amount?: string }[]> {
  const billing = await tx.billing.findUnique({
    where: { id: billingId },
    include: { allocations: { where: { collection: { status: "POSTED" } } } },
  });
  if (!billing) return [];
  const bare = (await withholdingCodesFromSo(tx, billing.salesOrderId)).map((c) => ({ ...c, amount: "" }));
  // A1 (revised): use the billing's stored split only. Older billings (null)
  // stay on bare codes — do not rebuild from the live SO after an allowed
  // post-issue money edit.
  const storedBreakdown = (billing.withholdingBreakdown ?? null) as
    | { rate: string; atcCode: string | null; amount: string }[]
    | null;
  if (!storedBreakdown?.length) {
    if (bare.length) return bare;
    return customerHintPrefill(tx, billing.salesOrderId);
  }
  const parts = storedBreakdown.map((x) => ({
    rate: x.rate,
    atcCode: x.atcCode ?? null,
    amount: money(x.amount),
  }));
  const already = billing.allocations.reduce((a, x) => a + toScaled(money(x.withholdingApplied), 2), 0n);
  const remaining = toScaled(money(billing.withholdingExpected), 2) - already;
  if (remaining <= 0n) return bare;
  return splitBillingWithholding(parts, fromScaled(remaining, 2));
}

/**
 * Split a withholding total across ATC codes by rate weight (equal-base assumption).
 * Server collection save does **not** auto-call this when the SO has multiple codes —
 * the form must post per-ATC amounts (bases may differ, so rate-weight is unsafe).
 */
export function splitWithholdingAcrossCodes(
  total: string,
  codes: readonly { rate: string; atcCode: string | null }[],
): WithholdingCodeLine[] {
  if (!codes.length) return [];
  const totalScaled = toScaled(money(total), 2);
  if (totalScaled <= 0n) return codes.map((c) => ({ ...c, amount: "0.00" }));
  const weights = codes.map((c) => toScaled(c.rate, 4));
  const weightSum = weights.reduce((a, w) => a + w, 0n);
  if (weightSum <= 0n) {
    const n = BigInt(codes.length);
    const each = totalScaled / n;
    let used = 0n;
    return codes.map((c, i) => {
      const amt = i === codes.length - 1 ? totalScaled - used : each;
      used += amt;
      return { rate: c.rate, atcCode: c.atcCode, amount: fromScaled(amt, 2) };
    });
  }
  let used = 0n;
  return codes.map((c, i) => {
    const amt = i === codes.length - 1 ? totalScaled - used : (totalScaled * weights[i]!) / weightSum;
    used += amt;
    return { rate: c.rate, atcCode: c.atcCode, amount: fromScaled(amt, 2) };
  });
}

function resolveCodeLines(
  whAmount: string,
  codes: WithholdingCodeLine[] | undefined,
  fallbackRate: string,
  fallbackAtc: string | null,
): WithholdingCodeLine[] {
  if (codes?.length) return codes.filter((c) => toScaled(money(c.amount), 2) > 0n);
  if (toScaled(money(whAmount), 2) <= 0n) return [];
  return [{ rate: fallbackRate, atcCode: fallbackAtc, amount: money(whAmount) }];
}

/** Fail closed before any 2307 write — blank or duplicate ATC collapses in replace2307Lines. */
export function assertDistinctAtcCodes(lines: readonly WithholdingCodeLine[]) {
  if (!lines.length) return;
  const seen = new Set<string>();
  for (const line of lines) {
    const atc = line.atcCode?.trim() ?? "";
    if (!atc) {
      throw new DocRuleError(
        "Each 2307 line needs an ATC code. Blank ATC codes are not allowed.",
        "allocations",
      );
    }
    const key = atc.toUpperCase();
    if (seen.has(key)) {
      throw new DocRuleError(
        `Duplicate ATC code ${atc}. Enter each ATC only once.`,
        "allocations",
      );
    }
    seen.add(key);
  }
}

/**
 * Fail closed before any 2307 write — a line amount without a rate saves
 * as 0.0000 and the 2307-received worksheet then renders its income as
 * ₱0.00 (finding 1664). Mirrors the payables rule: a withheld amount
 * without a rate cannot post. Amount-0 lines are unaffected.
 */
export function assertCodeLineRates(lines: readonly WithholdingCodeLine[]) {
  for (const line of lines) {
    if (toScaled(money(line.amount), 2) > 0n && !(Number(line.rate) > 0)) {
      throw new DocRuleError("Enter the withholding rate for this bill.", "allocations");
    }
  }
}

/** Replace per-ATC lines without hard deletes (zero old rows; upsert by ATC). */
async function replace2307Lines(tx: Tx, withholding2307Id: string, lines: WithholdingCodeLine[]) {
  // Guard every caller — blank/duplicate ATC would collapse on upsert-by-ATC.
  assertDistinctAtcCodes(lines);
  // Soft-clear existing amounts — records are never deleted.
  await tx.withholding2307Line.updateMany({ where: { withholding2307Id }, data: { amount: "0.00" } });
  for (const line of lines) {
    const existing = await tx.withholding2307Line.findFirst({
      where: { withholding2307Id, atcCode: line.atcCode ?? null },
    });
    if (existing) {
      await tx.withholding2307Line.update({
        where: { id: existing.id },
        data: { rate: line.rate, amount: money(line.amount) },
      });
    } else {
      await tx.withholding2307Line.create({
        data: {
          withholding2307Id,
          rate: line.rate,
          atcCode: line.atcCode,
          amount: money(line.amount),
        },
      });
    }
  }
}

async function upsert2307(
  tx: Tx,
  args: {
    billingId: string;
    collectionId: string;
    customerId: string;
    amount: string;
    rate: string;
    atcCode: string | null;
    lines: WithholdingCodeLine[];
    /** True when the caller posted a codes[] array (even if all amounts were ≤ 0). */
    codesWereProvided?: boolean;
    /** BIR 2307 period the certificate covers (optional, both ends together). */
    periodFrom?: Date | null;
    periodTo?: Date | null;
    /** Record the 2307 as received in the same pass as the collection. */
    received?: boolean;
    receivedAt?: Date | null;
  },
) {
  // Codes posted but every amount ≤ 0 → resolveCodeLines yields []; do not save a parent with no lines.
  if (args.codesWereProvided && args.lines.length === 0) {
    throw new DocRuleError(
      "2307 code amounts must be greater than zero.",
      "allocations",
    );
  }
  const lineSum = args.lines.reduce((a, l) => a + toScaled(money(l.amount), 2), 0n);
  const amount = args.lines.length ? fromScaled(lineSum, 2) : money(args.amount);
  const first = args.lines[0];
  const rate = first?.rate ?? args.rate;
  const atcCode = first?.atcCode ?? args.atcCode;

  if (toScaled(amount, 2) <= 0n) {
    // Clear any prior pending row for this collection+billing if withholding was removed.
    const existing = await tx.withholding2307.findFirst({
      where: { billingId: args.billingId, collectionId: args.collectionId, status: "PENDING" },
    });
    if (existing) {
      await replace2307Lines(tx, existing.id, []);
      await tx.withholding2307.update({
        where: { id: existing.id },
        data: { amount: "0.00", notes: "Cleared — withholding no longer applied." },
      });
    }
    return null;
  }
  const existing = await tx.withholding2307.findFirst({
    where: { billingId: args.billingId, collectionId: args.collectionId },
  });
  if (existing) {
    if (existing.status === "RECEIVED") {
      // Keep received rows; create a new pending delta only if amount grew — for simplicity update notes.
      return existing;
    }
    const updated = await tx.withholding2307.update({
      where: { id: existing.id },
      data: {
        amount,
        rate,
        atcCode,
        periodFrom: args.periodFrom ?? null,
        periodTo: args.periodTo ?? null,
        ...(args.received && args.receivedAt
          ? { status: "RECEIVED", receivedAt: args.receivedAt }
          : {}),
      },
    });
    await replace2307Lines(tx, existing.id, args.lines);
    return updated;
  }
  const created = await tx.withholding2307.create({
    data: {
      billingId: args.billingId,
      collectionId: args.collectionId,
      customerId: args.customerId,
      rate,
      atcCode,
      amount,
      periodFrom: args.periodFrom ?? null,
      periodTo: args.periodTo ?? null,
      status: args.received && args.receivedAt ? "RECEIVED" : "PENDING",
      receivedAt: args.received && args.receivedAt ? args.receivedAt : null,
    },
  });
  await replace2307Lines(tx, created.id, args.lines);
  return created;
}

/**
 * Collection fee bounds (REQ-COLLECTION-FEES-001). Returns a plain refusal
 * message, or null when the fee is acceptable. The fee is money the
 * channel kept out of the collection, so it can never be negative and
 * never more than what was collected.
 */
export function collectionFeeError(feeAmount: string, amountReceived: string): string | null {
  const fee = toScaled(money(feeAmount), 2);
  if (fee < 0n) return "Collection fee can't be negative.";
  if (fee > toScaled(money(amountReceived), 2)) {
    return `Collection fee can't be more than the amount received (₱${money(amountReceived)}). Lower the fee.`;
  }
  return null;
}

/**
 * Notes fingerprint for a collection's fee expense — mirrors the store
 * gateway-fee fingerprint ("Gateway fee withheld from settlement - web
 * order …, payment ref ….") so fee expenses read the same everywhere.
 */
export function collectionFeeExpenseNotes(collectionNumber: string, billingNumbers: readonly string[]): string {
  const base = `Collection fee withheld from collection - collection ${collectionNumber}`;
  if (!billingNumbers.length) return `${base}.`;
  return `${base}, billing ${billingNumbers.join(", ")}.`;
}

/**
 * Fee expense category (REQ-COLLECTION-FEES-001): the category named
 * "Collection fees" when an Admin has created one, else "Bank charges",
 * else the house default — the same resolution shape as the store
 * gateway fee (Gap 7). Resolved before the transaction so a missing
 * category refuses the collection cleanly, before anything is written.
 */
async function collectionFeeCategory(): Promise<{ id: string; label: string }> {
  for (const label of ["Collection fees", "Bank charges"]) {
    const cat = await db.expenseCategory.findFirst({
      where: { label, active: true },
      select: { id: true, label: true },
      orderBy: { createdAt: "asc" },
    });
    if (cat) return cat;
  }
  const fallbackId = await defaultExpenseCategoryId();
  if (fallbackId) {
    const cat = await db.expenseCategory.findUnique({
      where: { id: fallbackId },
      select: { id: true, label: true },
    });
    if (cat) return cat;
  }
  throw new DocRuleError(
    "No active expense category exists, so the collection fee cannot be expensed. Add an expense category under Cash first.",
    "feeAmount",
  );
}

export async function recordCollection(
  input: Omit<
    CollectionInput,
    "isDeposit" | "w2307PeriodFrom" | "w2307PeriodTo" | "w2307Received" | "w2307ReceivedAt"
  > & {
    isDeposit?: boolean;
    w2307PeriodFrom?: Date | null;
    w2307PeriodTo?: Date | null;
    w2307Received?: boolean;
    w2307ReceivedAt?: Date | null;
  },
  actor: CollectionActor,
  files: readonly UploadFile[] = [],
) {
  assertCan(actor, "record_billing");
  if (toScaled(input.amountReceived, 2) <= 0n) throw new DocRuleError("Amount received must be greater than 0.", "amountReceived");
  // BIR 2307 in one pass: period + received flag apply to every 2307 this
  // collection creates (only meaningful when withholding lines exist).
  const w2307PeriodFrom = input.w2307PeriodFrom ?? null;
  const w2307PeriodTo = input.w2307PeriodTo ?? null;
  const w2307Received = input.w2307Received === true;
  const w2307ReceivedAt = w2307Received ? (input.w2307ReceivedAt ?? input.date) : null;

  // Collection deductions (ERP payment-entry model, 2026-11-28): the
  // PR #354 fee, generalised to a rows list. The legacy feeAmount folds
  // in as one FEE row, so fee-only callers keep exactly their behaviour
  // — including the stored feeAmount / feeExpenseId, which stay synced
  // to the FEE rows below. Validated before anything is written.
  const legacyFee = money(input.feeAmount ?? "0");
  if (toScaled(legacyFee, 2) < 0n) throw new DocRuleError("Collection fee can't be negative.", "feeAmount");
  const deductionRows = normaliseDeductions(input);
  const appliedScaled = input.allocations.reduce(
    (a, x) => a + toScaled(money(x.cashApplied || "0"), 2) + toScaled(money(x.withholdingApplied || "0"), 2),
    0n,
  );
  const withholdingScaled = input.allocations.reduce(
    (a, x) => a + toScaled(money(x.withholdingApplied || "0"), 2),
    0n,
  );
  const dedError = deductionsError(deductionRows, {
    amountReceived: input.amountReceived,
    applied: input.isDeposit ? "0.00" : fromScaled(appliedScaled, 2),
    withholding: fromScaled(withholdingScaled, 2),
  });
  if (dedError) {
    throw new DocRuleError(dedError, input.deductions?.length ? "deductions" : "feeAmount");
  }
  const feeAmount = feeRowsTotal(deductionRows);
  const hasFee = toScaled(feeAmount, 2) > 0n;
  const hasDeductions = deductionRows.length > 0;
  const postsExpenses = deductionRows.some((r) => r.cashAffecting);
  const feeCategory = postsExpenses ? await collectionFeeCategory() : null;

  const snap = await getSettingsSnapshot();
  const format = snap.settings.numbering.collection;
  const expenseFormat = snap.settings.numbering.expense;
  const year = input.date.getUTCFullYear();
  await ensureSeries(db, "COLLECTION", year, format);
  if (postsExpenses) await ensureSeries(db, "EXPENSE", year, expenseFormat);
  const uploads = await prepareUploads(files);

  try {
    // Q16 S-95: order text AFTER the collection transaction commits, never
    // inside it, so a text failure can never roll back the payment.
    const collection = await withTxRetry(() =>
      db.$transaction(async (tx) => {
        const customer = await lockCustomer(tx, input.customerId);
        // Audit E: a deposit is money held, never allocated at record time.
        if (input.isDeposit && input.allocations.length > 0) {
          throw new DocRuleError("A deposit can't be allocated to a billing. Untick Deposit, or apply it later from Apply credit.", "allocations");
        }
        const allocInputs: AllocationInput[] = input.allocations.map((a) => ({
          billingId: a.billingId,
          cashApplied: a.cashApplied,
          withholdingApplied: a.withholdingApplied,
        }));
        await lockBillings(
          tx,
          allocInputs.map((a) => a.billingId),
        );
        await assertPeriodOpen(tx, input.date);
        const open = await billingsForAlloc(tx, customer.id);
        const issue = validateAllocations(input.amountReceived, allocInputs, open);
        if (issue) throw new DocRuleError(issue.message, issue.field);

        const number = await allocateDocNumber(tx, "COLLECTION", year, format);
        if (input.cashAccountId) {
          await assertCashEnabled();
          const acct = await tx.cashAccount.findUnique({ where: { id: input.cashAccountId } });
          if (!acct || !acct.active) {
            throw new DocRuleError("Pick an active cash account, or leave it blank (Not assigned).", "cashAccountId");
          }
        }

        // A cash-affecting deduction row (fee / kept amount) posts a
        // linked expense on the collection's account, below. With no
        // account picked, that expense lands account-less: the cash
        // position never sees it, while the full amount received still
        // counts as unassigned inflow — cash would read high by
        // exactly the deduction. Refuse it while cash is on.
        // Settlement-only rows move no cash (postsExpenses is false)
        // and stay allowed; with cash off there is no cash position to
        // overstate, so the pinned account-less expense design stands.
        if (!input.cashAccountId && postsExpenses && (await isCashEnabled())) {
          throw new DocRuleError(
            "Pick the cash account the fee or deduction came out of — it can't sit on an unassigned collection.",
            "cashAccountId",
          );
        }

        // Digit-only / DR-prefixed receiptNo is a CR booklet serial (range + used/spoiled).
        const crSerial = parseBookletSerial(input.receiptNo);
        let receiptNo = input.receiptNo;
        if (crSerial != null) {
          const crRange = snap.settings.invoiceBooklet.collectionReceipt;
          const crRangeErr = bookletRangeError(crSerial, crRange, "CR");
          if (crRangeErr) throw new DocRuleError(crRangeErr, "receiptNo");
          await tx.$queryRaw`SELECT \`id\` FROM \`SpoiledBookletNumber\` WHERE \`type\` = 'CR' AND \`number\` = ${crSerial} FOR UPDATE`;
          const spoiled = await tx.spoiledBookletNumber.findFirst({
            where: { type: "CR", number: crSerial },
            select: { id: true },
          });
          const collections = await tx.collection.findMany({
            where: { receiptNo: { not: null } },
            select: { receiptNo: true },
          });
          const taken = collections.some((c) => parseBookletSerial(c.receiptNo) === crSerial);
          if (spoiled || taken) {
            throw new DocRuleError(
              `CR no. ${formatBookletNumber(crSerial)} is already used / marked spoiled.`,
              "receiptNo",
            );
          }
          await claimBookletSerial(tx, "CR", crSerial);
          receiptNo = String(crSerial);
        }

        const collection = await tx.collection.create({
          data: {
            number,
            customerId: customer.id,
            date: input.date,
            method: input.method,
            reference: input.reference,
            checkBank: input.checkBank,
            checkDate: input.checkDate,
            receiptNo,
            amountReceived: input.amountReceived,
            feeAmount,
            cashAccountId: input.cashAccountId ?? null,
            notes: input.notes,
            isDeposit: input.isDeposit ?? false,
            needsAdminCheck: staffNeedsAdminCheck(actor),
            createdById: actor.id,
          },
        });

        const touched = new Set<string>();
        for (const a of input.allocations) {
          const cash = money(a.cashApplied);
          const wh = money(a.withholdingApplied);
          if (toScaled(cash, 2) === 0n && toScaled(wh, 2) === 0n) continue;
          await tx.collectionAllocation.create({
            data: {
              collectionId: collection.id,
              billingId: a.billingId,
              cashApplied: cash,
              withholdingApplied: wh,
              appliedOn: input.date,
            },
          });
          touched.add(a.billingId);
          if (toScaled(wh, 2) > 0n) {
            const billing = open.find((b) => b.id === a.billingId)!;
            const soCodes = await withholdingCodesFromSo(tx, billing.salesOrderId);
            const fallback = soCodes[0] ?? { rate: "0.0000", atcCode: null };
            const rate = a.withholdingRate || fallback.rate;
            const atc = a.atcCode !== undefined && a.atcCode !== null ? a.atcCode : fallback.atcCode;
            // Multi-code SO: require per-ATC amounts (rate-weight auto-split is wrong when bases differ).
            if ((!a.codes || a.codes.length === 0) && soCodes.length > 1) {
              throw new DocRuleError(
                "Enter a withholding amount for each ATC code on this billing.",
                "allocations",
              );
            }
            const codes = a.codes as WithholdingCodeLine[] | undefined;
            const lines = resolveCodeLines(wh, codes, rate, atc);
            // Fail closed on a missing rate, incl. the SO fallback line
            // (an SO with no codes resolves to rate 0.0000) — finding 1664.
            assertCodeLineRates(lines);
            // Line amounts must equal the validated withholding allocation (fail closed).
            if (lines.length) {
              const lineSum = lines.reduce((sum, l) => sum + toScaled(money(l.amount), 2), 0n);
              if (lineSum !== toScaled(wh, 2)) {
                throw new DocRuleError(
                  "2307 code amounts must add up to the withholding total for this billing.",
                  "allocations",
                );
              }
            }
            // Staff may record standard SO codes; custom rates need Admin.
            // Fail closed when the SO has no standard codes — any posted codes need Admin.
            if (!actor.isAdmin && lines.length) {
              // Staff may record the SO's codes and any line on the ATC
              // catalogue — the certificate they are copying carries
              // catalogue ATCs (ERP payment-entry model, 2026-11-28:
              // lines are chosen by staff from the certificate, never
              // generated from a pick). A rate/ATC pair on neither list
              // is a custom rate and still needs an Admin; fail closed.
              const standard = new Set(soCodes.map((c) => `${c.atcCode ?? ""}|${Number(c.rate)}`));
              // The catalogue is DEFINED in code (Pass 3 -
              // quotes/withholding-defaults.ts); the WithholdingRate
              // table below is its Settings-managed copy, seeded from
              // those same rows. Consult the definition as well as the
              // table: on a database whose base seed has not run the
              // table is empty, and the standard BIR pairs must still
              // record. Active Settings rows (incl. admin-added rates)
              // count too.
              for (const r of WITHHOLDING_DEFAULT_CATALOG) {
                if (r.active) standard.add(`${r.atcCode}|${Number(r.rate)}`);
              }
              const catalogue = await tx.withholdingRate.findMany({
                where: { active: true },
                select: { atcCode: true, rate: true },
              });
              for (const r of catalogue) standard.add(`${r.atcCode ?? ""}|${Number(r.rate)}`);
              for (const line of lines) {
                const key = `${line.atcCode ?? ""}|${Number(line.rate)}`;
                if (!standard.has(key)) {
                  throw new DocRuleError(
                    soCodes.length
                      ? "Only an Admin can override withholding rates on a 2307. Use a rate from the ATC list or the sales order."
                      : "Only an Admin can set withholding rates when the sales order has none.",
                    "allocations",
                  );
                }
              }
            }
            const w2307 = await upsert2307(tx, {
              billingId: a.billingId,
              collectionId: collection.id,
              customerId: customer.id,
              amount: wh,
              rate,
              atcCode: atc,
              lines,
              codesWereProvided: !!(codes && codes.length > 0),
              periodFrom: w2307PeriodFrom,
              periodTo: w2307PeriodTo,
              received: w2307Received,
              receivedAt: w2307ReceivedAt,
            });
            // Settlement-ledger mirror (finding 1397): one WITHHOLDING
            // deduction row per billing, linked to its 2307 record. The
            // allocation + 2307 rows stay the source of truth; this row
            // never posts an expense and never touches the cash account.
            if (w2307) {
              await tx.collectionDeduction.create({
                data: {
                  collectionId: collection.id,
                  kind: "WITHHOLDING",
                  label: null,
                  amount: wh,
                  cashAffecting: false,
                  expenseId: null,
                  billingId: a.billingId,
                  withholding2307Id: w2307.id,
                },
              });
              if (w2307Received || w2307PeriodFrom || w2307PeriodTo) {
                await writeAudit(tx, {
                  userId: actor.id,
                  entityType: "Withholding2307",
                  entityId: w2307.id,
                  action: "update",
                  before: { status: "PENDING" },
                  after: {
                    status: w2307.status,
                    ...(w2307.receivedAt ? { receivedAt: ymd(w2307.receivedAt) } : {}),
                    ...(w2307.periodFrom ? { periodFrom: ymd(w2307.periodFrom) } : {}),
                    ...(w2307.periodTo ? { periodTo: ymd(w2307.periodTo) } : {}),
                    source: `Collection ${number}`,
                  },
                  diff: false,
                });
              }
            }
          }
        }
        // Settlement-only rows settle the billings they land on: spread
        // their total across the touched billings, oldest first (the
        // `open` list is due-date order), each billing taking no more
        // than what is left of its balance after its prior settlements
        // and this collection's cash + withholding. The shares are
        // stored below as one deduction row per billing (the
        // WITHHOLDING mirror pattern), and the recompute after this
        // block counts them toward the billings' statuses.
        const settlementTotal = settlementOnlyTotal(deductionRows);
        const allocByBilling = new Map(allocInputs.map((a) => [a.billingId, a]));
        const settlementShares =
          toScaled(settlementTotal, 2) > 0n
            ? distributeSettlementOnly(
                settlementTotal,
                open
                  .filter((b) => touched.has(b.id))
                  .map((b) => {
                    const a = allocByBilling.get(b.id);
                    const room =
                      toScaled(b.amount, 2) -
                      toScaled(b.alreadyCash, 2) -
                      toScaled(b.alreadyWithholding, 2) -
                      toScaled(b.alreadySettled ?? "0", 2) -
                      toScaled(money(a?.cashApplied || "0"), 2) -
                      toScaled(money(a?.withholdingApplied || "0"), 2);
                    return { billingId: b.id, room: fromScaled(room > 0n ? room : 0n, 2) };
                  }),
              )
            : [];
        // Mutable copy of the shares: each settlement-only row below
        // consumes them in order until it is fully placed.
        const shareLeft = new Map(settlementShares.map((s) => [s.billingId, toScaled(s.amount, 2)]));
        const shareOrder = settlementShares.map((s) => s.billingId);

        // --- Collection deductions (ERP payment-entry model): every
        // cash-affecting row posts a linked expense on the SAME cash
        // account as the collection, so the account lands net of what
        // the channel / payer kept (received − cash-affecting rows);
        // settlement-only rows post no expense — their per-billing
        // shares are stored on the rows themselves (billingId set) and
        // settle the billings at the recompute below; this block never
        // writes a Billing row directly. Each expense links to the sale
        // of the first allocated billing (the gateway-fee pattern,
        // Gap 7); an unallocated collection (credit / deposit) links no
        // sale. The FEE total and the first FEE expense stay mirrored
        // on the collection's legacy feeAmount / feeExpenseId fields.
        let feeExpenseNumber: string | null = null;
        let firstFeeExpenseId: string | null = null;
        if (hasDeductions) {
          const touchedBillings = input.allocations.filter((a) => touched.has(a.billingId));
          const firstBilling = open.find((b) => b.id === touchedBillings[0]?.billingId);
          const linkedSo = firstBilling
            ? await tx.salesOrder.findUnique({
                where: { id: firstBilling.salesOrderId },
                select: { number: true, businessId: true },
              })
            : null;
          const billingRows = touchedBillings.length
            ? await tx.billing.findMany({
                where: { id: { in: touchedBillings.map((a) => a.billingId) } },
                select: { id: true, number: true },
              })
            : [];
          const numberById = new Map(billingRows.map((b) => [b.id, b.number]));
          const billingNumbers = touchedBillings
            .map((a) => numberById.get(a.billingId))
            .filter((n): n is string => !!n);
          for (const row of deductionRows) {
            let expenseId: string | null = null;
            if (row.cashAffecting && feeCategory) {
              const expenseNumber = await allocateDocNumber(tx, "EXPENSE", year, expenseFormat);
              const exp = await tx.expense.create({
                data: {
                  number: expenseNumber,
                  date: input.date,
                  supplierId: null,
                  payeeText: COLLECTION_METHOD_LABELS[input.method],
                  categoryId: feeCategory.id,
                  amount: row.amount,
                  withholdingApplied: "0",
                  cashAccountId: input.cashAccountId ?? null,
                  receiptNo: null,
                  notes: deductionExpenseNotes(row, number, billingNumbers),
                  salesOrderId: firstBilling?.salesOrderId ?? null,
                  purchaseOrderId: null,
                  businessId: linkedSo?.businessId ?? null,
                  createdById: actor.id,
                },
              });
              expenseId = exp.id;
              if (row.kind === "FEE" && !firstFeeExpenseId) {
                firstFeeExpenseId = exp.id;
                feeExpenseNumber = expenseNumber;
              }
              await writeAudit(tx, {
                userId: actor.id,
                entityType: "Expense",
                entityId: exp.id,
                action: "create",
                after: {
                  number: expenseNumber,
                  date: ymd(input.date),
                  payee: COLLECTION_METHOD_LABELS[input.method],
                  category: feeCategory.label,
                  amount: row.amount,
                  withholdingApplied: "0.00",
                  cashAccount: input.cashAccountId ?? null,
                  ...(linkedSo ? { salesOrder: linkedSo.number } : {}),
                  source: `Collection ${number}`,
                },
              });
            }
            if (row.cashAffecting) {
              await tx.collectionDeduction.create({
                data: {
                  collectionId: collection.id,
                  kind: row.kind,
                  label: row.label,
                  amount: row.amount,
                  cashAffecting: row.cashAffecting,
                  expenseId,
                },
              });
            } else {
              // Settlement-only: one stored row per billing share, each
              // naming the billing it settles; any part that fits no
              // billing stays as one unplaced row, as before.
              let left = toScaled(row.amount, 2);
              for (const billingId of shareOrder) {
                if (left <= 0n) break;
                const avail = shareLeft.get(billingId) ?? 0n;
                if (avail <= 0n) continue;
                const take = avail < left ? avail : left;
                shareLeft.set(billingId, avail - take);
                left -= take;
                await tx.collectionDeduction.create({
                  data: {
                    collectionId: collection.id,
                    kind: row.kind,
                    label: row.label,
                    amount: fromScaled(take, 2),
                    cashAffecting: false,
                    expenseId: null,
                    billingId,
                  },
                });
              }
              if (left > 0n) {
                await tx.collectionDeduction.create({
                  data: {
                    collectionId: collection.id,
                    kind: row.kind,
                    label: row.label,
                    amount: fromScaled(left, 2),
                    cashAffecting: false,
                    expenseId: null,
                  },
                });
              }
            }
          }
          if (firstFeeExpenseId) {
            await tx.collection.update({
              where: { id: collection.id },
              data: { feeExpenseId: firstFeeExpenseId },
            });
          }
        }

        // Recompute after the deduction rows exist: the settlement-only
        // shares stored above count toward the billings' statuses.
        // Every share lands on a touched billing, so this set is complete.
        for (const billingId of touched) await recomputeBillingStatus(tx, billingId, actor.id);

        await createAttachments(tx, uploads, { collectionId: collection.id }, actor.id);

        const cashApplied = allocInputs.reduce((acc, a) => acc + toScaled(a.cashApplied || "0", 2), 0n);
        const credit = fromScaled(toScaled(input.amountReceived, 2) - cashApplied, 2);
        await writeAudit(tx, {
          userId: actor.id,
          entityType: "Collection",
          entityId: collection.id,
          action: "create",
          after: {
            number,
            customer: customer.name,
            date: ymd(input.date),
            method: input.method,
            receiptNo: input.receiptNo,
            amountReceived: input.amountReceived,
            ...(hasFee ? { feeAmount, feeExpense: feeExpenseNumber } : {}),
            ...(hasDeductions
              ? {
                  deductions: deductionRows.map((r) => ({
                    kind: r.kind,
                    label: r.label,
                    amount: r.amount,
                    cashAffecting: r.cashAffecting,
                  })),
                }
              : {}),
            cashAccountId: input.cashAccountId ?? null,
            cashApplied: fromScaled(cashApplied, 2),
            unappliedCredit: credit,
            allocations: allocInputs.length,
            attachments: uploads.length,
          },
        });
        return collection;
      }, DOC_TX),
    );
    await notifyPaymentReceived(collection.id, actor.id);
    // Adoption item 8: email alert for the team (post-commit, never throws).
    await notifyCollectionRecorded(collection.id, actor.id).catch(() => {});
    // Phase 3 P3-E (#64): phone push for the same event (post-commit, never throws).
    await notifyPushForSection("collections").catch(() => {});
    // Adoption item 16: payment-received email to the customer, one per
    // billing settled (post-commit, never throws).
    await notifyCustomerPaymentReceived(collection.id, actor.id).catch(() => {});
    return collection;
  } catch (e) {
    await discardUploads(uploads);
    throw e;
  }
}

/**
 * Apply unapplied credit from posted collections onto open billings.
 * Never lets applied cash exceed each collection's remaining credit.
 */
export async function applyCustomerCredit(input: ApplyCreditInput, actor: CollectionActor) {
  assertManageBilling(actor);
  const result = await withTxRetry(() =>
    db.$transaction(async (tx) => {
      await lockCustomer(tx, input.customerId);
      const collectionIds = [...new Set(input.allocations.map((a) => a.collectionId))].sort();
      const billingIds = [...new Set(input.allocations.map((a) => a.billingId))];
      // Lock collections then their allocation rows (locking reads → latest committed)
      // so concurrent applies cannot overdraw the same credit under REPEATABLE READ.
      for (const id of collectionIds) {
        await tx.$queryRaw`SELECT \`id\` FROM \`Collection\` WHERE \`id\` = ${id} FOR UPDATE`;
        await tx.$queryRaw`SELECT \`id\` FROM \`CollectionAllocation\` WHERE \`collectionId\` = ${id} FOR UPDATE`;
      }
      await lockBillings(tx, billingIds);

      const collections = await tx.collection.findMany({
        where: { id: { in: collectionIds }, customerId: input.customerId, status: "POSTED" },
      });
      if (collections.length !== collectionIds.length) throw new DocRuleError("One of the collections isn't posted for this customer.");
      for (const c of collections) await assertPeriodOpen(tx, c.date);
      const targetBillings = await tx.billing.findMany({
        where: { id: { in: billingIds } },
        select: { invoiceDate: true },
      });
      for (const b of targetBillings) await assertPeriodOpen(tx, b.invoiceDate);

      const creditLeft = new Map<string, bigint>();
      for (const c of collections) {
        // Locking read of cash applied (same snapshot as the FOR UPDATE above).
        const appliedRows = await tx.$queryRaw<{ cashApplied: { toFixed(n: number): string } | string | number }[]>`
          SELECT \`cashApplied\` FROM \`CollectionAllocation\` WHERE \`collectionId\` = ${c.id} FOR UPDATE`;
        const applied = appliedRows.reduce((a, x) => a + toScaled(money(x.cashApplied), 2), 0n);
        creditLeft.set(c.id, toScaled(money(c.amountReceived), 2) - applied);
      }

      const open = await billingsForAlloc(tx, input.customerId);
      // Simulate incremental application for validation.
      const sim = new Map(open.map((b) => [b.id, { ...b }]));
      const touched = new Set<string>();
      // Cash actually written per billing, for the post-commit customer
      // email (notifyCustomerCreditApplied).
      const appliedByBilling = new Map<string, bigint>();

      for (const a of input.allocations) {
        const cash = toScaled(a.cashApplied, 2);
        const wh = toScaled(a.withholdingApplied || "0", 2);
        if (cash < 0n || wh < 0n) throw new DocRuleError("Applied amounts can't be negative.", "allocations");
        if (cash === 0n && wh === 0n) continue;
        // Credit is unapplied *cash* only. Withholding-only (or any new 2307) on
        // a credit apply would shrink AR without consuming credit.
        if (wh > 0n) {
          throw new DocRuleError(
            "Withholding can't be applied from customer credit. Record 2307 when you collect the payment, then apply cash credit only.",
            "allocations",
          );
        }
        if (cash === 0n) continue;
        const left = creditLeft.get(a.collectionId) ?? 0n;
        if (cash > left) {
          throw new DocRuleError(
            `Cash applied exceeds the unapplied credit on a collection (₱${fromScaled(left, 2)} left). Reduce the amount or pick another collection with credit.`,
            "allocations",
          );
        }
        const billing = sim.get(a.billingId);
        if (!billing) {
          throw new DocRuleError(
            "One of the billings isn't open for this customer. Refresh the page and pick an open billing.",
            "allocations",
          );
        }
        // Remaining room excludes settlement-only shares already placed
        // on the billing (billingsForAlloc's alreadySettled, the PR #398
        // definition): credit is cash, and cash applied past
        // amount - cash - withholding - settled would settle it twice.
        const rem =
          toScaled(billing.amount, 2) -
          toScaled(billing.alreadyCash, 2) -
          toScaled(billing.alreadyWithholding, 2) -
          toScaled(billing.alreadySettled ?? "0", 2);
        // Applied amount is cash-only; credit consumed must equal applied amount.
        if (cash > rem) {
          throw new DocRuleError(
            `Allocation exceeds the remaining balance on a billing (₱${fromScaled(rem, 2)} left). Lower the amount to at most the open balance.`,
            "allocations",
          );
        }

        // Always insert a new dated row (never merge) so statement "as of"
        // opening credit can ignore applications on/after the period start.
        await tx.collectionAllocation.create({
          data: {
            collectionId: a.collectionId,
            billingId: a.billingId,
            cashApplied: fromScaled(cash, 2),
            withholdingApplied: "0.00",
            appliedOn: billingToday(),
          },
        });
        creditLeft.set(a.collectionId, left - cash);
        billing.alreadyCash = fromScaled(toScaled(billing.alreadyCash, 2) + cash, 2);
        touched.add(a.billingId);
        appliedByBilling.set(a.billingId, (appliedByBilling.get(a.billingId) ?? 0n) + cash);
      }

      for (const billingId of touched) await recomputeBillingStatus(tx, billingId, actor.id);
      await writeAudit(tx, {
        userId: actor.id,
        entityType: "Customer",
        entityId: input.customerId,
        action: "update",
        before: null,
        after: { creditApplied: input.allocations.length, billings: [...touched] },
        diff: false,
      });
      return {
        applied: input.allocations.length,
        billings: [...touched],
        perBilling: [...appliedByBilling].map(([billingId, cash]) => ({
          billingId,
          cashApplied: fromScaled(cash, 2),
        })),
      };
    }, DOC_TX),
  );
  // Adoption item 16 follow-up: held credit announces itself when it is
  // APPLIED to a billing — the moment the collection-time email promised
  // and skipped while the money was held (post-commit, never throws).
  await notifyCustomerCreditApplied(input.customerId, result.perBilling, actor.id).catch(() => {});
  return result;
}

export async function voidCollection(id: string, reason: string, actor: CollectionActor) {
  assertManageBilling(actor);
  const parsedReason = voidReasonSchema.safeParse(reason);
  if (!parsedReason.success) {
    throw new DocRuleError(parsedReason.error.issues[0]?.message ?? "A reason is required.", "reason");
  }
  const why = parsedReason.data;

  return withTxRetry(() =>
    db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT \`id\` FROM \`Collection\` WHERE \`id\` = ${id} FOR UPDATE`;
      const before = await tx.collection.findUnique({
        where: { id },
        include: {
          allocations: true,
          withholdings: true,
          feeExpense: true,
          deductions: { include: { expense: true } },
        },
      });
      if (!before) throw new DocRuleError("Collection not found.");
      if (before.status === "VOID") throw new DocRuleError("This collection is already void.");

      await lockBillings(
        tx,
        before.allocations.map((a) => a.billingId),
      );
      await assertPeriodOpen(tx, before.date);

      // Received 2307s block void — staff must keep the tax certificate trail.
      const received = before.withholdings.filter((w) => w.status === "RECEIVED");
      if (received.length) {
        throw new DocRuleError("This collection has a received 2307. It can't be voided.");
      }

      const now = new Date();
      const after = await tx.collection.update({
        where: { id },
        data: { status: "VOID", voidedAt: now, voidReason: why, needsAdminCheck: false },
      });
      // Soft-clear pending 2307 amounts (keep rows for audit; same as upsert2307
      // when withholding is removed — amount 0.00, status stays PENDING).
      for (const w of before.withholdings) {
        if (w.status === "PENDING") {
          await replace2307Lines(tx, w.id, []);
          await tx.withholding2307.update({
            where: { id: w.id },
            data: {
              amount: "0.00",
              notes: `Voided with collection ${before.number}: ${why}`,
            },
          });
        }
      }
      // Deduction expenses (PR #354 fee, generalised): void every
      // expense this collection posted — the legacy feeExpense link and
      // every deduction row's expense, deduped by id — mirroring
      // voidExpense's semantics inline: status VOID + reason, a
      // DocumentVoid snapshot, and an audit row. Posted-balance math
      // excludes VOID expenses, so the cash account un-lands every
      // cash-affecting deduction together with the collection.
      // Settlement-only and WITHHOLDING rows posted no expense.
      type LinkedExpense = NonNullable<typeof before.feeExpense>;
      const voidLinkedExpense = async (expense: LinkedExpense) => {
        const voidReason = `Voided with collection ${before.number}: ${why}`;
        await tx.expense.update({
          where: { id: expense.id },
          data: { status: "VOID", voidedAt: now, voidReason },
        });
        await tx.documentVoid.create({
          data: {
            docType: "EXPENSE",
            docNumber: expense.number,
            docId: expense.id,
            reason: voidReason,
            snapshot: JSON.parse(JSON.stringify(expense)) as Prisma.InputJsonValue,
            voidedById: actor.id,
            voidedAt: now,
          },
        });
        await writeAudit(tx, {
          userId: actor.id,
          entityType: "Expense",
          entityId: expense.id,
          action: "void",
          before: { status: "POSTED", amount: money(expense.amount) },
          after: { status: "VOID", voidReason },
          diff: false,
        });
      };
      const linkedExpenses = new Map<string, LinkedExpense>();
      if (before.feeExpense) linkedExpenses.set(before.feeExpense.id, before.feeExpense);
      for (const d of before.deductions) {
        if (d.expense) linkedExpenses.set(d.expense.id, d.expense);
      }
      for (const expense of linkedExpenses.values()) {
        if (expense.status !== "VOID") await voidLinkedExpense(expense);
      }
      for (const a of before.allocations) await recomputeBillingStatus(tx, a.billingId, actor.id);

      await tx.documentVoid.create({
        data: {
          docType: "COLLECTION",
          docNumber: before.number,
          docId: id,
          reason: why,
          snapshot: JSON.parse(JSON.stringify(before)) as Prisma.InputJsonValue,
          voidedById: actor.id,
          voidedAt: now,
        },
      });
      await writeAudit(tx, {
        userId: actor.id,
        entityType: "Collection",
        entityId: id,
        action: "void",
        before: { status: "POSTED", amountReceived: money(before.amountReceived) },
        after: {
          status: "VOID",
          voidReason: why,
          ...(before.feeExpense ? { feeExpense: before.feeExpense.number } : {}),
          ...(before.deductions.length
            ? { deductions: before.deductions.map((d) => ({ kind: d.kind, amount: money(d.amount) })) }
            : {}),
        },
        diff: false,
      });
      return after;
    }, DOC_TX),
  );
}

export async function mark2307Received(
  id: string,
  input: Mark2307ReceivedInput,
  actor: CollectionActor,
  files: readonly UploadFile[] = [],
) {
  assertManageBilling(actor);
  const uploads = await prepareUploads(files);
  try {
    return await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT \`id\` FROM \`Withholding2307\` WHERE \`id\` = ${id} FOR UPDATE`;
      const row = await tx.withholding2307.findUnique({ where: { id } });
      if (!row) throw new DocRuleError("2307 record not found.");
      if (row.status === "RECEIVED") throw new DocRuleError("This 2307 is already marked received.");
      if (toScaled(money(row.amount), 2) <= 0n) throw new DocRuleError("Nothing to receive on a zero-amount 2307.");

      const after = await tx.withholding2307.update({
        where: { id },
        data: { status: "RECEIVED", receivedAt: input.receivedAt, notes: input.notes ?? row.notes },
      });
      await createAttachments(tx, uploads, { withholding2307Id: id }, actor.id);
      await writeAudit(tx, {
        userId: actor.id,
        entityType: "Withholding2307",
        entityId: id,
        action: "update",
        before: { status: "PENDING" },
        after: { status: "RECEIVED", receivedAt: ymd(input.receivedAt), attachments: uploads.length },
        diff: false,
      });
      return after;
    });
  } catch (e) {
    await discardUploads(uploads);
    throw e;
  }
}

/**
 * Attach supporting files (check scan, BIR 2307, OR) to a POSTED collection
 * after the fact (Dec 21 report, item 3) — no void/re-record needed.
 * Same permission as recording a collection; the ledger, allocations,
 * receipt number and status are never touched. Every file is its own
 * DocumentAttachment row with its own create audit, plus one Collection
 * audit entry naming the batch; uploader and time ride the rows.
 */
export async function addCollectionAttachments(
  id: string,
  files: readonly UploadFile[],
  actor: CollectionActor,
) {
  assertCan(actor, "record_billing");
  if (files.length === 0) throw new DocRuleError("Pick at least one file to attach.", "files");
  const uploads = await prepareUploads(files);
  try {
    return await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT \`id\` FROM \`Collection\` WHERE \`id\` = ${id} FOR UPDATE`;
      const c = await tx.collection.findUnique({ where: { id }, select: { id: true, number: true, status: true } });
      if (!c) throw new DocRuleError("Collection not found.");
      if (c.status === "VOID") {
        throw new DocRuleError("A void collection can't take new attachments. Attach to the replacement collection instead.", "files");
      }
      await createAttachments(tx, uploads, { collectionId: id }, actor.id);
      await writeAudit(tx, {
        userId: actor.id,
        entityType: "Collection",
        entityId: id,
        action: "update",
        before: {},
        after: {
          attachmentsAdded: uploads.map((u) => u.fileName),
          attachmentsAddedCount: uploads.length,
          statusUnchanged: c.status,
        },
        diff: false,
      });
      return { id, number: c.number, attached: uploads.length };
    });
  } catch (e) {
    await discardUploads(uploads);
    throw e;
  }
}

/** Admin clears the staff-recorded check flag. Same transaction as the audit row. */
export async function markCollectionChecked(id: string, actor: CollectionActor) {
  assertCanMarkAdminCheck(actor);
  return db.$transaction(async (tx) => {
    const before = await tx.collection.findUnique({ where: { id } });
    if (!before) throw new DocRuleError("Collection not found.");
    if (!before.needsAdminCheck) return before;
    const now = new Date();
    const after = await tx.collection.update({
      where: { id },
      data: { needsAdminCheck: false, adminCheckedAt: now, adminCheckedById: actor.id },
    });
    await writeAudit(tx, {
      userId: actor.id,
      entityType: "Collection",
      entityId: id,
      action: "update",
      before: { needsAdminCheck: true },
      after: { needsAdminCheck: false, adminCheckedAt: now.toISOString() },
      diff: false,
    });
    return after;
  });
}

/** Customer credit = sum of unapplied cash on posted collections. */
export async function customerCreditBalance(customerId: string): Promise<string> {
  const collections = await db.collection.findMany({
    where: { customerId, status: "POSTED" },
    include: { allocations: true },
  });
  let credit = 0n;
  for (const c of collections) {
    const u = unappliedCash(
      money(c.amountReceived),
      c.allocations.map((a) => money(a.cashApplied)),
    );
    credit += toScaled(u, 2);
  }
  // Audit D: unapplied credit from customer returns (credit memos) counts too.
  const returnCredits = await db.customerCredit.findMany({
    where: { customerId, customerReturn: { status: "POSTED" } },
    include: { applications: true },
  });
  for (const c of returnCredits) {
    const applied = c.applications.reduce((a, x) => a + toScaled(money(String(x.cashApplied)), 2), 0n);
    credit += toScaled(money(String(c.amount)), 2) - applied;
  }
  return fromScaled(credit, 2);
}

/**
 * Audit E: deposits held — unapplied cash on POSTED collections flagged
 * isDeposit. A deposit's credit can be partly applied later (Apply credit),
 * so this is the still-unapplied part, not the amount received.
 */
export async function customerDepositBalance(customerId: string): Promise<string> {
  const collections = await db.collection.findMany({
    where: { customerId, status: "POSTED", isDeposit: true },
    include: { allocations: true },
  });
  let deposits = 0n;
  for (const c of collections) {
    const u = unappliedCash(
      money(c.amountReceived),
      c.allocations.map((a) => money(a.cashApplied)),
    );
    deposits += toScaled(u, 2);
  }
  return fromScaled(deposits, 2);
}

/**
 * Audit D: the simple apply path (customer page / billing page). Applies
 * `amount` of customer credit onto one open billing, drawing FIFO across
 * BOTH credit sources — unapplied collection cash and unapplied return
 * credit, oldest first — in one transaction. Cash only, never 2307.
 */
export async function applyCreditSimple(customerId: string, billingId: string, amount: string, actor: CollectionActor) {
  assertManageBilling(actor);
  const want = toScaled(amount, 2);
  if (want <= 0n) throw new DocRuleError("Enter an amount greater than 0.", "amount");
  const result = await withTxRetry(() =>
    db.$transaction(async (tx) => {
      await lockCustomer(tx, customerId);
      await lockBillings(tx, [billingId]);
      const billing = await tx.billing.findUnique({
        where: { id: billingId },
        include: {
          allocations: { where: { collection: { status: "POSTED" } } },
          // Audit D: only POSTED returns count — a voided return un-applies its credit.
          creditApplications: { where: { customerCredit: { customerReturn: { status: "POSTED" } } } },
          // Settlement-only shares placed on the billing already settled
          // part of it without cash — the open balance must exclude them,
          // or credit could be applied past what is truly still owed.
          collectionDeductions: {
            where: { kind: "OTHER", cashAffecting: false, collection: { status: "POSTED" } },
            select: { amount: true },
          },
        },
      });
      if (!billing || billing.customerId !== customerId) {
        throw new DocRuleError("That billing isn't open for this customer. Refresh the page and try again.", "billingId");
      }
      if (billing.status === "VOID") throw new DocRuleError("That billing is void.", "billingId");
      await assertPeriodOpen(tx, billing.invoiceDate);
      const cashApplied =
        billing.allocations.reduce((a, x) => a + toScaled(money(x.cashApplied), 2), 0n) +
        billing.creditApplications.reduce((a, x) => a + toScaled(money(String(x.cashApplied)), 2), 0n);
      const whApplied = billing.allocations.reduce((a, x) => a + toScaled(money(x.withholdingApplied), 2), 0n);
      const settledApplied = billing.collectionDeductions.reduce((a, x) => a + toScaled(money(x.amount), 2), 0n);
      const remaining = toScaled(
        billingBalance(money(billing.amount), {
          cashApplied: fromScaled(cashApplied, 2),
          withholdingApplied: fromScaled(whApplied, 2),
          settledApplied: fromScaled(settledApplied, 2),
        }),
        2,
      );
      if (want > remaining) {
        throw new DocRuleError(
          `That is more than the billing's open balance (₱${fromScaled(remaining, 2)} left). Lower the amount.`,
          "amount",
        );
      }
      const collections = await tx.collection.findMany({
        where: { customerId, status: "POSTED" },
        include: { allocations: true },
        orderBy: [{ date: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      });
      const returnCredits = await tx.customerCredit.findMany({
        where: { customerId, customerReturn: { status: "POSTED" } },
        include: { applications: true, customerReturn: { select: { returnDate: true, createdAt: true } } },
      });
      const sources: (CreditSource & { date: Date; createdAt: Date })[] = [
        ...collections.map((c) => ({
          kind: "collection" as const,
          sourceId: c.id,
          unappliedCredit: unappliedCash(money(c.amountReceived), c.allocations.map((a) => money(a.cashApplied))),
          date: c.date,
          createdAt: c.createdAt,
        })),
        ...returnCredits.map((c) => ({
          kind: "credit" as const,
          sourceId: c.id,
          unappliedCredit: fromScaled(
            toScaled(money(String(c.amount)), 2) -
              c.applications.reduce((a, x) => a + toScaled(money(String(x.cashApplied)), 2), 0n),
            2,
          ),
          date: c.customerReturn.returnDate,
          createdAt: c.customerReturn.createdAt,
        })),
      ];
      sources.sort((a, b) => a.date.getTime() - b.date.getTime() || a.createdAt.getTime() - b.createdAt.getTime());
      const totalCredit = fromScaled(
        sources.reduce((acc, s) => acc + toScaled(s.unappliedCredit, 2), 0n),
        2,
      );
      if (want > toScaled(totalCredit, 2)) {
        throw new DocRuleError(
          `Only ₱${totalCredit} credit is available. Lower the amount or record a collection first.`,
          "amount",
        );
      }
      let planned;
      try {
        planned = planCreditApplication(amount, sources, billingId);
      } catch (err) {
        throw new DocRuleError(err instanceof Error ? err.message : "Couldn't plan the credit apply.", "amount");
      }
      if (planned.length === 0) {
        throw new DocRuleError("No unapplied credit to apply. Record a collection first.", "amount");
      }
      for (const row of planned) {
        if (row.kind === "collection") {
          const src = collections.find((c) => c.id === row.sourceId);
          if (src) await assertPeriodOpen(tx, src.date);
        }
      }
      for (const row of planned) {
        if (row.kind === "collection") {
          await tx.collectionAllocation.create({
            data: {
              collectionId: row.sourceId,
              billingId,
              cashApplied: row.cashApplied,
              withholdingApplied: "0.00",
              appliedOn: billingToday(),
            },
          });
        } else {
          await tx.customerCreditApplication.create({
            data: {
              customerCreditId: row.sourceId,
              billingId,
              cashApplied: row.cashApplied,
              appliedOn: billingToday(),
            },
          });
        }
      }
      await recomputeBillingStatus(tx, billingId, actor.id);
      await writeAudit(tx, {
        userId: actor.id,
        entityType: "Customer",
        entityId: customerId,
        action: "update",
        before: null,
        after: { creditApplied: planned.length, billings: [billingId] },
        diff: false,
      });
      // Cash actually written to this billing across all FIFO sources,
      // for the post-commit customer email (notifyCustomerCreditApplied).
      const appliedTotal = planned.reduce((a, r) => a + toScaled(r.cashApplied, 2), 0n);
      return {
        applied: planned.length,
        billings: [billingId],
        perBilling: [{ billingId, cashApplied: fromScaled(appliedTotal, 2) }],
      };
    }, DOC_TX),
  );
  // Adoption item 16 follow-up: applying held credit (collection cash or
  // return credit) is when the customer hears about it (post-commit,
  // never throws).
  await notifyCustomerCreditApplied(customerId, result.perBilling, actor.id).catch(() => {});
  return result;
}
