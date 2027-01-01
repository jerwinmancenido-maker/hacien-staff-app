// Collection deductions (ERP payment-entry model, 2026-11-28): pure
// helpers shared by the collection service and the collection form.
// A deduction is an amount the payer kept out of a collection:
//   - Withholding (2307) — settlement-only; it lives on the allocations
//     and the Withholding2307 records, never in these rows, and never
//     touches the cash account.
//   - FEE — the channel's charge; cash-affecting, posts a linked
//     expense (the PR #354 collection fee, generalised).
//   - OTHER — any other kept amount, with a staff-typed label; the row
//     declares whether it is cash-affecting (posts a linked expense,
//     reduces what lands in the account) or settlement-only (settles
//     the billing, no account movement, no expense).
// Settlement proof: Applied = cash + deductions, where Applied is what
// the billings settle by (cash applied + withholding applied + the
// settlement-only amounts placed on a billing), cash is what actually
// lands toward them, and deductions = withholding + every row below.
// Neither cash nor the account movement may go negative.

import { fromScaled, toScaled } from "../quotes/calc";
import { WITHHOLDING_DEFAULT_ROWS } from "../quotes/withholding-defaults";
import { formatPeso } from "../format";

export type DeductionKind = "FEE" | "OTHER";

export type DeductionRowInput = {
  kind: DeductionKind;
  label?: string | null;
  amount: string;
  /** OTHER rows only; FEE is always cash-affecting. Default true. */
  cashAffecting?: boolean;
};

export type NormalisedDeduction = {
  kind: DeductionKind;
  label: string | null;
  amount: string;
  cashAffecting: boolean;
};

/** Normalise a money string to 2dp ("0" → "0.00"). */
export function money2(v: string | number | null | undefined): string {
  if (v === null || v === undefined || v === "") return "0.00";
  return fromScaled(toScaled(String(v), 2), 2);
}

function scaled(v: string): bigint {
  return toScaled(money2(v), 2);
}

/**
 * The expense-posting deduction rows for a collection: the posted rows,
 * plus the legacy scalar feeAmount (PR #354) folded in as one FEE row
 * when it is above zero, so old callers keep exactly their behaviour.
 */
export function normaliseDeductions(input: {
  feeAmount?: string | null;
  deductions?: readonly DeductionRowInput[] | null;
}): NormalisedDeduction[] {
  const rows: NormalisedDeduction[] = (input.deductions ?? []).map((r) => ({
    kind: r.kind,
    label: r.kind === "OTHER" ? (r.label?.trim() ? r.label.trim() : null) : null,
    amount: money2(r.amount),
    cashAffecting: r.kind === "FEE" ? true : (r.cashAffecting ?? true),
  }));
  const legacyFee = money2(input.feeAmount ?? "0");
  if (toScaled(legacyFee, 2) > 0n) {
    rows.unshift({ kind: "FEE", label: null, amount: legacyFee, cashAffecting: true });
  }
  return rows;
}

/** Sum of the expense-posting rows (FEE + OTHER). Withholding excluded. */
export function deductionRowsTotal(rows: readonly NormalisedDeduction[]): string {
  return fromScaled(
    rows.reduce((a, r) => a + scaled(r.amount), 0n),
    2,
  );
}

/** Sum of the settlement-only rows (OTHER, not cash-affecting). */
export function settlementOnlyTotal(rows: readonly NormalisedDeduction[]): string {
  return fromScaled(
    rows.filter((r) => !r.cashAffecting).reduce((a, r) => a + scaled(r.amount), 0n),
    2,
  );
}

/**
 * Spread a settlement-only total across billings, oldest first (the
 * caller passes them in due-date order), each billing taking no more
 * than its room — what is left of its balance after the cash and
 * withholding this collection applies to it. Returns the per-billing
 * shares; any part that fits nowhere is left unplaced (the row stays a
 * memo on the collection, exactly as before settlement-only rows
 * settled anything).
 */
export function distributeSettlementOnly(
  total: string,
  billings: readonly { billingId: string; room: string }[],
): { billingId: string; amount: string }[] {
  let left = scaled(total);
  const out: { billingId: string; amount: string }[] = [];
  for (const b of billings) {
    if (left <= 0n) break;
    const room = scaled(b.room);
    if (room <= 0n) continue;
    const take = room < left ? room : left;
    out.push({ billingId: b.billingId, amount: fromScaled(take, 2) });
    left -= take;
  }
  return out;
}

/** Sum of the FEE rows only — mirrored into Collection.feeAmount. */
export function feeRowsTotal(rows: readonly NormalisedDeduction[]): string {
  return fromScaled(
    rows.filter((r) => r.kind === "FEE").reduce((a, r) => a + scaled(r.amount), 0n),
    2,
  );
}

/**
 * Bounds for the deduction rows, or null when acceptable. Mirrors the
 * settlement proof: deductions (withholding + rows) may not exceed the
 * amount applied to the billings, and the rows may not exceed the
 * amount received — either way the cash left over would go negative.
 * The applied check is skipped when nothing is applied (a deposit or
 * credit collection: the amount-received bound alone governs, exactly
 * as the PR #354 fee behaved).
 */
export function deductionsError(
  rows: readonly NormalisedDeduction[],
  args: { amountReceived: string; applied: string; withholding: string },
): string | null {
  for (const r of rows) {
    if (scaled(r.amount) <= 0n) {
      return "Each deduction needs an amount above ₱0.00 — remove the row if it does not apply.";
    }
    if (r.kind === "OTHER" && !r.label) {
      return "Give each 'Other' deduction a label — it is written on the record it posts.";
    }
  }
  // Fail with a plain message, never a thrown parser error, if a caller hands
  // in half-typed text (the form now coerces before calling, but this keeps
  // the helper safe for any caller).
  if (!/^\d{1,13}(\.\d{1,2})?$/.test(args.amountReceived.trim())) {
    return "Enter an amount received with up to 2 decimals, like 90364.80 — no peso sign or commas.";
  }
  const rowsTotal = deductionRowsTotal(rows);
  if (scaled(rowsTotal) > scaled(args.amountReceived)) {
    if (rows.length === 1 && rows[0]!.kind === "FEE") {
      return `Collection fee can't be more than the amount received (₱${money2(args.amountReceived)}). Lower the fee.`;
    }
    return `Deductions can't be more than the amount received (₱${money2(args.amountReceived)}). Lower the deductions.`;
  }
  const applied = scaled(args.applied);
  if (applied > 0n) {
    const deductions = scaled(args.withholding) + scaled(rowsTotal);
    if (deductions > applied) {
      return `Deductions (₱${fromScaled(deductions, 2)}) can't be more than the amount applied to the billings (₱${money2(args.applied)}) — the cash left over would go below zero.`;
    }
  }
  return null;
}

/**
 * Notes fingerprint for a deduction's expense — the FEE wording is the
 * PR #354 fingerprint verbatim, so fee expenses read the same before
 * and after this generalisation.
 */
export function deductionExpenseNotes(
  row: Pick<NormalisedDeduction, "kind" | "label">,
  collectionNumber: string,
  billingNumbers: readonly string[],
): string {
  const head =
    row.kind === "FEE"
      ? `Collection fee withheld from collection - collection ${collectionNumber}`
      : `Collection deduction (${row.label ?? "Other"}) withheld from collection - collection ${collectionNumber}`;
  if (!billingNumbers.length) return `${head}.`;
  return `${head}, billing ${billingNumbers.join(", ")}.`;
}

/** The live settlement proof: Applied = cash + deductions. */
export function settlementProof(args: {
  cashApplied: string;
  withholdingApplied: string;
  rows: readonly NormalisedDeduction[];
  /**
   * The settlement-only amount that actually lands on a billing (the
   * placed share of the settlement-only rows, from
   * distributeSettlementOnly). It settles the billing without cash, so
   * it counts toward Applied — and, being already inside the deduction
   * rows total, it cancels out of the cash figure. Default 0.
   */
  settledWithoutCash?: string;
}): { applied: string; cash: string; deductions: string; withholding: string; settled: string } {
  const settled = scaled(args.settledWithoutCash ?? "0");
  const applied = scaled(args.cashApplied) + scaled(args.withholdingApplied) + settled;
  const deductions = scaled(args.withholdingApplied) + scaled(deductionRowsTotal(args.rows));
  return {
    applied: fromScaled(applied, 2),
    cash: fromScaled(applied - deductions, 2),
    deductions: fromScaled(deductions, 2),
    withholding: money2(args.withholdingApplied),
    settled: fromScaled(settled, 2),
  };
}

/**
 * Withholding plausibility ceiling (finding 1666): business withholding
 * runs 1–6% of the settled amount, so a share above 15% — headroom over
 * the ruled 6% — is implausible enough to warn about, never to block.
 * The settled amount is the settlement proof's Applied (cash +
 * withholding + placed settlement-only shares): the amount the billings
 * settle by in this collection.
 */
export const WITHHOLDING_WARNING_CEILING_PCT = 15;

/**
 * The warn-only withholding text for the collection form, or null when
 * the withholding share is plausible. Computed in scaled centavos — no
 * float ever carries the money or the share comparison. The percentage
 * is rounded to one decimal for display only; the warn decision itself
 * is the exact scaled comparison (strictly above the ceiling warns, at
 * the ceiling stays silent).
 */
export function withholdingWarningText(args: {
  withholdingApplied: string;
  settledAmount: string;
}): string | null {
  const wh = scaled(args.withholdingApplied);
  const settled = scaled(args.settledAmount);
  if (wh <= 0n || settled <= 0n) return null;
  if (wh * 100n <= settled * BigInt(WITHHOLDING_WARNING_CEILING_PCT)) return null;
  const tenths = (wh * 1000n + settled / 2n) / settled;
  const pct = tenths % 10n === 0n ? `${tenths / 10n}%` : `${tenths / 10n}.${tenths % 10n}%`;
  return `Check the withholding: ${formatPeso(fromScaled(wh, 2))} is ${pct} of the ${formatPeso(fromScaled(settled, 2))} being settled. Withholding is usually 1% to 6% — if this amount is right, you can still record the collection.`;
}

/**
 * The ruled forecast split (finding 1667): Jerwin's ruled withholding
 * forecast is a fixed 1% + 5%. The two legs are read from the seed rows
 * GOV_GOODS_1 (WI640 @ 1%) and GOV_VAT_5 (WV010/WV020 @ 5%) in
 * WITHHOLDING_DEFAULT_ROWS — the seed/default catalog in code — never
 * re-typed here. Later edits to the Settings -> Withholding catalog do
 * NOT move this comparison: it always uses the seed rows' 1% + 5%.
 */
export const RULED_SPLIT_RATES: readonly string[] = [
  WITHHOLDING_DEFAULT_ROWS.GOV_GOODS_1.rate,
  WITHHOLDING_DEFAULT_ROWS.GOV_VAT_5.rate,
];

/** A rate fraction string at scale 4; blank / unparsable rates count as zero. */
function rateScaled4(rate: string): bigint {
  try {
    return toScaled(rate, 4);
  } catch {
    return 0n;
  }
}

/**
 * Surface-only preset-divergence notice (finding 1667): the collection
 * form presets the customer's stored rates (e.g. WI640 @ 1% + WI157 @ 2%
 * = ₱600 on ₱20,000), whose combined effect can differ from the ruled
 * 1% + 5% split (₱1,200) without the difference ever being shown. This
 * helper returns the plain-words notice naming the exact ₱ difference,
 * or null when the preset's effect equals the ruled split's effect.
 *
 * The comparison is between RATES and their effect: per billing, the
 * preset effect is the settled amount (cash + withholding applied to
 * that billing in this collection) times the combined preset rate, and
 * the ruled effect is the same settled amount times the ruled combined
 * rate, each rounded to the nearest centavo; totals are summed across
 * the billings being settled. A preset whose combined rate equals the
 * ruled 6% is silent whatever amount was typed — a typed amount that
 * looks wrong for its rate is the finding-1666 plausibility warning's
 * job, not this notice's. A billing only counts when it carries a usable
 * preset rate and is actually being settled with withholding — a billing
 * with no rate lines, nothing settled, or nothing withheld has no preset
 * effect to compare. Warn-only: it never changes which rates prefill,
 * never edits a stored rate, and never blocks posting. All money math is
 * scaled centavos — no float carries the amounts or the comparison.
 */
export function presetDivergenceText(args: {
  billings: readonly { settledAmount: string; withholdingApplied: string; rates: readonly string[] }[];
}): string | null {
  const ruledRate = RULED_SPLIT_RATES.reduce((a, r) => a + rateScaled4(r), 0n);
  let settledTotal = 0n;
  let presetTotal = 0n;
  let ruledTotal = 0n;
  for (const b of args.billings) {
    const presetRate = b.rates.reduce((a, r) => a + rateScaled4(r), 0n);
    if (presetRate <= 0n) continue;
    const settled = scaled(b.settledAmount);
    const wh = scaled(b.withholdingApplied);
    if (settled <= 0n || wh <= 0n) continue;
    settledTotal += settled;
    presetTotal += (settled * presetRate + 5000n) / 10000n;
    ruledTotal += (settled * ruledRate + 5000n) / 10000n;
  }
  if (settledTotal <= 0n || presetTotal === ruledTotal) return null;
  const diff = presetTotal > ruledTotal ? presetTotal - ruledTotal : ruledTotal - presetTotal;
  return `Check the 2307 split: the preset rates withhold ${formatPeso(fromScaled(presetTotal, 2))} of the ${formatPeso(fromScaled(settledTotal, 2))} being settled, but the ruled forecast split is 1% + 5% — that would be ${formatPeso(fromScaled(ruledTotal, 2))}, a difference of ${formatPeso(fromScaled(diff, 2))}. The preset rates have not been changed; check the certificate before posting.`;
}
