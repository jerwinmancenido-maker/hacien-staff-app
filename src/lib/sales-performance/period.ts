// Sales Performance dashboard: pure period range helpers.
// Dates are Manila calendar dates. A "today" passed in here is a DATE-style
// Date at UTC midnight (the same shape as billingToday() in src/lib/billing/dates.ts).

export type PeriodKey = "mtd" | "last_month" | "quarter" | "ytd";

export const PERIOD_KEYS: readonly PeriodKey[] = ["mtd", "last_month", "quarter", "ytd"];

export const PERIOD_LABELS: Record<PeriodKey, string> = {
  mtd: "This month",
  last_month: "Last month",
  quarter: "This quarter",
  ytd: "Year to date",
};

export type PeriodRange = {
  key: PeriodKey;
  label: string;
  fromYmd: string;
  toYmd: string;
  /** Printed beside the filter chips, e.g. "1-16 Dec 2026". */
  rangeLabel: string;
};

export const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

export function parsePeriodKey(raw: string | string[] | undefined | null): PeriodKey {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return (PERIOD_KEYS as readonly string[]).includes(value ?? "") ? (value as PeriodKey) : "mtd";
}

export function ymdOf(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function dateOfYmd(ymd: string): Date {
  return new Date(`${ymd}T00:00:00.000Z`);
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function addDaysYmd(ymd: string, days: number): string {
  const d = dateOfYmd(ymd);
  d.setUTCDate(d.getUTCDate() + days);
  return ymdOf(d);
}

/** Whole calendar days from `fromYmd` to `toYmd` (negative when to < from). */
export function daysBetweenYmd(fromYmd: string, toYmd: string): number {
  const a = dateOfYmd(fromYmd).getTime();
  const b = dateOfYmd(toYmd).getTime();
  return Math.round((b - a) / 86_400_000);
}

/** "16 Dec 2026" */
export function formatDayMonthYear(ymd: string): string {
  const d = dateOfYmd(ymd);
  return `${d.getUTCDate()} ${MONTH_SHORT[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** "1-16 Dec 2026"; spans months cleanly and years when needed. */
export function formatRangeLabel(fromYmd: string, toYmd: string): string {
  const a = dateOfYmd(fromYmd);
  const b = dateOfYmd(toYmd);
  const am = MONTH_SHORT[a.getUTCMonth()];
  const bm = MONTH_SHORT[b.getUTCMonth()];
  if (a.getUTCFullYear() === b.getUTCFullYear() && a.getUTCMonth() === b.getUTCMonth()) {
    return `${a.getUTCDate()}-${b.getUTCDate()} ${bm} ${b.getUTCFullYear()}`;
  }
  if (a.getUTCFullYear() === b.getUTCFullYear()) {
    return `${a.getUTCDate()} ${am}-${b.getUTCDate()} ${bm} ${b.getUTCFullYear()}`;
  }
  return `${a.getUTCDate()} ${am} ${a.getUTCFullYear()}-${b.getUTCDate()} ${bm} ${b.getUTCFullYear()}`;
}

export function periodRange(key: PeriodKey, today: Date): PeriodRange {
  const todayYmd = ymdOf(today);
  const y = today.getUTCFullYear();
  const m = today.getUTCMonth() + 1;
  let fromYmd: string;
  let toYmd: string;
  switch (key) {
    case "last_month": {
      const py = m === 1 ? y - 1 : y;
      const pm = m === 1 ? 12 : m - 1;
      fromYmd = `${py}-${pad2(pm)}-01`;
      toYmd = `${py}-${pad2(pm)}-${pad2(lastDayOfMonth(py, pm))}`;
      break;
    }
    case "quarter": {
      const qStart = Math.floor((m - 1) / 3) * 3 + 1;
      fromYmd = `${y}-${pad2(qStart)}-01`;
      toYmd = todayYmd;
      break;
    }
    case "ytd":
      fromYmd = `${y}-01-01`;
      toYmd = todayYmd;
      break;
    case "mtd":
    default:
      fromYmd = `${y}-${pad2(m)}-01`;
      toYmd = todayYmd;
      break;
  }
  return {
    key,
    label: PERIOD_LABELS[key],
    fromYmd,
    toYmd,
    rangeLabel: formatRangeLabel(fromYmd, toYmd),
  };
}

/** Month-to-date bounds used by the two fixed headline sales cards. */
export function monthToDateRange(today: Date): { fromYmd: string; toYmd: string } {
  return periodRange("mtd", today).fromYmd
    ? { fromYmd: periodRange("mtd", today).fromYmd, toYmd: ymdOf(today) }
    : { fromYmd: ymdOf(today), toYmd: ymdOf(today) };
}

/** "15 Dec 2026, 5:45 PM PHT" from an instant, in Asia/Manila. */
export function formatAsOfPht(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(now);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  return `${Number(get("day"))} ${get("month")} ${get("year")}, ${get("hour")}:${get("minute")} ${get("dayPeriod")} PHT`;
}
