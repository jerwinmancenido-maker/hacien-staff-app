// Allocation rules for collections → billings, including customer credit
// (unapplied cash). Pure validation; the service enforces them inside a TX.

import { fromScaled, toScaled } from "../quotes/calc";
import { billingBalance } from "./status";

export type AllocationInput = {
  billingId: string;
  cashApplied: string;
  withholdingApplied: string;
};

export type AllocationIssue = { field?: string; message: string };

export type BillingForAlloc = {
  id: string;
  amount: string;
  /** Already applied from *other* posted collections (exclude the one being edited). */
  alreadyCash: string;
  alreadyWithholding: string;
  /** Already settled without cash by settlement-only deduction rows on other posted collections. */
  alreadySettled?: string;
};

/**
 * Validate a set of allocations against open billings and the cash received.
 * - Per billing: existing (incl. settled-without-cash) + new cash + withholding ≤ billing.amount
 * - Sum of cashApplied ≤ amountReceived (remainder = customer credit)
 * - Each applied amount ≥ 0; at least one of cash/withholding > 0 per row
 * - No duplicate billing ids
 */
export function validateAllocations(
  amountReceived: string,
  allocations: readonly AllocationInput[],
  billings: readonly BillingForAlloc[],
): AllocationIssue | null {
  const byId = new Map(billings.map((b) => [b.id, b]));
  const seen = new Set<string>();
  let cashSum = 0n;
  for (const a of allocations) {
    if (seen.has(a.billingId)) return { field: "allocations", message: "A billing appears more than once in the allocation." };
    seen.add(a.billingId);
    const billing = byId.get(a.billingId);
    if (!billing) return { field: "allocations", message: "One of the billings isn't open for this customer." };
    let cash: bigint;
    let wh: bigint;
    try {
      cash = toScaled(a.cashApplied || "0", 2);
      wh = toScaled(a.withholdingApplied || "0", 2);
    } catch {
      return { field: "allocations", message: "Enter cash and withholding as numbers with up to 2 decimals." };
    }
    if (cash < 0n || wh < 0n) return { field: "allocations", message: "Applied amounts can't be negative." };
    if (cash === 0n && wh === 0n) return { field: "allocations", message: "Each allocation needs cash or withholding greater than 0." };
    const remaining = toScaled(
      billingBalance(billing.amount, {
        cashApplied: billing.alreadyCash,
        withholdingApplied: billing.alreadyWithholding,
        settledApplied: billing.alreadySettled ?? "0.00",
      }),
      2,
    );
    if (cash + wh > remaining) {
      return {
        field: "allocations",
        message: `Allocation exceeds the remaining balance on a billing (₱${fromScaled(remaining, 2)} left).`,
      };
    }
    cashSum += cash;
  }
  const received = toScaled(amountReceived, 2);
  if (cashSum > received) {
    return {
      field: "allocations",
      message: `Cash applied (₱${fromScaled(cashSum, 2)}) can't exceed the amount received (₱${fromScaled(received, 2)}).`,
    };
  }
  return null;
}

/**
 * Auto-fill oldest-open billings first with cash only (no withholding), up to
 * amountReceived. Used as the default when recording a collection.
 */
export function autoAllocateOldestFirst(
  amountReceived: string,
  billings: readonly (BillingForAlloc & { dueDate: Date })[],
): AllocationInput[] {
  const sorted = [...billings].sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime() || a.id.localeCompare(b.id));
  let left = toScaled(amountReceived, 2);
  const out: AllocationInput[] = [];
  for (const b of sorted) {
    if (left <= 0n) break;
    const rem = toScaled(
      billingBalance(b.amount, {
        cashApplied: b.alreadyCash,
        withholdingApplied: b.alreadyWithholding,
        settledApplied: b.alreadySettled ?? "0.00",
      }),
      2,
    );
    if (rem <= 0n) continue;
    const take = rem < left ? rem : left;
    out.push({ billingId: b.id, cashApplied: fromScaled(take, 2), withholdingApplied: "0.00" });
    left -= take;
  }
  return out;
}

/** True when applying `cash` more would exceed the collection's unapplied credit. */
export function wouldExceedCredit(unapplied: string, additionalCash: string): boolean {
  return toScaled(additionalCash, 2) > toScaled(unapplied, 2);
}

export type CreditSource = {
  /** "collection" = unapplied cash on a POSTED collection; "credit" = unapplied return credit. */
  kind: "collection" | "credit";
  sourceId: string;
  unappliedCredit: string;
};

/**
 * Spread `amount` of customer credit onto one billing from credit sources
 * (oldest / caller order first). Cash only — credit apply never creates 2307.
 * Returns empty when amount is 0; throws via callers when amount exceeds credit.
 */
export function planCreditApplication(
  amount: string,
  sources: readonly CreditSource[],
  billingId: string,
): Array<{ kind: "collection" | "credit"; sourceId: string; billingId: string; cashApplied: string; withholdingApplied: string }> {
  let left = toScaled(amount, 2);
  if (left < 0n) throw new Error("Amount can't be negative.");
  const out: Array<{ kind: "collection" | "credit"; sourceId: string; billingId: string; cashApplied: string; withholdingApplied: string }> = [];
  for (const s of sources) {
    if (left <= 0n) break;
    const avail = toScaled(s.unappliedCredit, 2);
    if (avail <= 0n) continue;
    const take = avail < left ? avail : left;
    out.push({
      kind: s.kind,
      sourceId: s.sourceId,
      billingId,
      cashApplied: fromScaled(take, 2),
      withholdingApplied: "0.00",
    });
    left -= take;
  }
  if (left > 0n) {
    throw new Error(`Not enough customer credit (₱${fromScaled(left, 2)} short).`);
  }
  return out;
}

/** min(a, b) for money strings at 2 dp (scaled bigint). */
export function minMoney(a: string, b: string): string {
  const aa = toScaled(a, 2);
  const bb = toScaled(b, 2);
  return fromScaled(aa < bb ? aa : bb, 2);
}

/**
 * Cash for an allocation row after staff edit its 2307 code lines (the
 * collection form's setCodes). The take is re-derived with the auto-fill's
 * own arithmetic (computeAlloc) for the NEW certificate total: the
 * billing's balance, less the new withholding, less this billing's
 * reserved settlement-only share (`settledShare`), capped by the cash
 * still unallocated from the amount received (the other rows' cash is the
 * caller's `otherCash`). Returns "" when nothing is left for cash,
 * matching the form's blank-for-zero convention.
 *
 * Why the take is recomputed instead of holding the old applied total:
 * holding it made the certificate eat the cash. Typing ₱5,000 received on
 * a ₱10,000 billing and then a ₱600 certificate re-derived the cash to
 * ₱4,400 and stranded the ₱600 difference as unapplied credit, while the
 * certificate-first order posted cash ₱5,000 + withholding ₱600 (Errands
 * R2 verdict, item 2). Recomputing the take keeps the cash whenever
 * cash + withholding (+ the reserved share) fits the balance — the
 * certificate adds on top and the remaining balance shrinks — and trims
 * the cash only by the excess when the pair genuinely passes the
 * balance, so the two entry orders post the same record. A
 * full-settlement row stays a full settlement: clearing or shrinking its
 * certificate gives the room back to cash, exactly as the auto-fill
 * would take it with the new lines.
 *
 * Plain Number arithmetic, mirroring the form's own: the inputs are raw
 * form text (possibly mid-typing), which must never throw here. Rows
 * whose cash staff typed by hand never pass through this helper — that
 * asymmetry is deliberate (finding 1409). The previous split (prevCash /
 * prevWithholding) stays in the input shape the form passes but no
 * longer feeds the result: the take is recomputed from the caps alone,
 * which is what makes the two entry orders agree.
 */
export function rederivedCashAfterCodesEdit(args: {
  prevCash: string;
  prevWithholding: string;
  newWithholding: string;
  balance: string;
  amountReceived: string;
  otherCash: string;
  /** This billing's settlement-only share, reserved by the auto-fill under the new lines. */
  settledShare?: string;
}): string {
  const cents = (v: string) => Math.round((Number(v) || 0) * 100);
  let next = cents(args.balance) - cents(args.newWithholding) - cents(args.settledShare ?? "0");
  next = Math.min(next, cents(args.amountReceived) - cents(args.otherCash));
  if (next <= 0) return "";
  return (next / 100).toFixed(2);
}
