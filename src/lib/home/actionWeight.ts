// Weight for Home "Needs action" rows (finding 139): the ₱ amount and/or
// ageing behind each count, built ONLY from rows the dashboard already
// fetched for the count itself — no extra queries. Rows whose source list
// carries no amount (POs to receive, withholding-not-set customers) get an
// ageing line or nothing, never an invented figure. Pure — unit-tested.

import { formatPeso } from "../format";
import { sumPesoAmounts } from "./money";

/** Whole days from `ymd` to `todayYmd` (both YYYY-MM-DD); negative when future. */
export function daysSinceYmd(ymd: string, todayYmd: string): number {
  const a = new Date(`${ymd}T00:00:00.000Z`).getTime();
  const b = new Date(`${todayYmd}T00:00:00.000Z`).getTime();
  return Math.round((b - a) / 86_400_000);
}

function oldestYmd(ymds: readonly (string | null | undefined)[]): string | null {
  let best: string | null = null;
  for (const d of ymds) {
    if (d && (!best || d < best)) best = d;
  }
  return best;
}

function joinParts(parts: readonly (string | null | undefined)[]): string | undefined {
  const kept = parts.filter((p): p is string => Boolean(p));
  return kept.length ? kept.join(" · ") : undefined;
}

function amountPart(amounts: readonly string[]): string | null {
  if (amounts.length === 0) return null;
  return formatPeso(sumPesoAmounts(amounts));
}

function oldestAgePart(
  ymds: readonly (string | null | undefined)[],
  todayYmd: string,
  suffix: string,
): string | null {
  const oldest = oldestYmd(ymds);
  if (!oldest) return null;
  const days = daysSinceYmd(oldest, todayYmd);
  if (days <= 0) return null;
  return `oldest ${days} day${days === 1 ? "" : "s"} ${suffix}`;
}

/** Quotes waiting for approval / with no reply: contract-price total + oldest quote age. */
export function quoteActionWeight(
  rows: readonly { contractPrice: string; date: string }[],
  todayYmd: string,
  ageSuffix: "waiting" | "without reply",
): string | undefined {
  return joinParts([amountPart(rows.map((r) => r.contractPrice)), oldestAgePart(rows.map((r) => r.date), todayYmd, ageSuffix)]);
}

/** SOs needing a PO: contract-price total + oldest SO age. */
export function salesOrderActionWeight(
  rows: readonly { contractPrice: string; date: string }[],
  todayYmd: string,
): string | undefined {
  return joinParts([amountPart(rows.map((r) => r.contractPrice)), oldestAgePart(rows.map((r) => r.date), todayYmd, "old")]);
}

/**
 * POs to receive: no amount on the receiving list (costs are stripped), so
 * ageing only — days past the earliest expected date, else the oldest PO's age.
 */
export function receivingActionWeight(
  rows: readonly { date: string; expectedDate: string | null }[],
  todayYmd: string,
): string | undefined {
  const pastExpected = rows
    .map((r) => r.expectedDate)
    .filter((d): d is string => Boolean(d))
    .map((d) => daysSinceYmd(d, todayYmd))
    .filter((d) => d > 0);
  if (pastExpected.length) {
    const max = Math.max(...pastExpected);
    return `${max} day${max === 1 ? "" : "s"} past expected`;
  }
  return joinParts([oldestAgePart(rows.map((r) => r.date), todayYmd, "old")]);
}

/**
 * Bills over PO: the mapped PO list exposes the PO total, not the excess
 * billed over it, so no amount is shown — ageing from the oldest PO date only.
 */
export function billsOverPoActionWeight(
  rows: readonly { date: string }[],
  todayYmd: string,
): string | undefined {
  return joinParts([oldestAgePart(rows.map((r) => r.date), todayYmd, "old")]);
}

/**
 * Billings past due: amount is the dashboard's already-computed uncapped
 * overdue balance (arAgingSummary), ageing is the longest overdue stretch
 * among the fetched overdue rows (their own `overdue.days` vocabulary).
 */
export function billingsOverdueActionWeight(
  overdueAmount: string,
  rows: readonly { overdue: { days: number } }[],
): string | undefined {
  const maxDays = rows.reduce((m, r) => Math.max(m, r.overdue.days || 0), 0);
  return joinParts([
    formatPeso(overdueAmount),
    maxDays > 0 ? `overdue up to ${maxDays} day${maxDays === 1 ? "" : "s"}` : null,
  ]);
}

/** 2307 pending: amount is arAgingSummary's already-computed pending-2307 sum. */
export function pending2307ActionWeight(pendingAmount: string): string | undefined {
  return formatPeso(pendingAmount);
}
