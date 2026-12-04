// Display formatting. Money is pesos (₱1,234.56); dates are shown in Asia/Manila.

export const TIME_ZONE = "Asia/Manila";

const pesoFormatter = new Intl.NumberFormat("en-PH", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatPeso(amount: number | string | { toString(): string }): string {
  const n = typeof amount === "number" ? amount : Number(amount.toString());
  const sign = n < 0 ? "-" : "";
  return `${sign}₱${pesoFormatter.format(Math.abs(n))}`;
}

const pesoWholeFormatter = new Intl.NumberFormat("en-PH", {
  maximumFractionDigits: 0,
});

/**
 * Limits and similar whole-peso ceilings: drop ".00" when the amount is an
 * exact peso (e.g. ₱3,000,000). Fractional amounts keep two decimals.
 */
export function formatPesoLimit(amount: number | string | { toString(): string }): string {
  const n = typeof amount === "number" ? amount : Number(amount.toString());
  if (!Number.isFinite(n)) return formatPeso(0);
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  const cents = Math.round(abs * 100);
  if (cents % 100 === 0) {
    return `${sign}₱${pesoWholeFormatter.format(cents / 100)}`;
  }
  return formatPeso(amount);
}

/**
 * S-72: group a money input with commas as it is typed, e.g. "25500.50" →
 * "25,500.50", so a mistyped price is easier to spot in the price box.
 * Only the integer part is grouped; the fraction is kept exactly as typed
 * (including a trailing dot), and invalid input is returned unchanged so
 * validation still reports it. Safe to store: money parsing (`toScaled`)
 * and amount validation both strip commas before checking.
 */
export function formatMoneyInput(raw: string): string {
  const stripped = raw.replace(/,/g, "");
  const match = /^(-?)(\d*)(\.\d*)?$/.exec(stripped);
  if (!match || match[2] === "") return raw;
  const sign = match[1] ?? "";
  const int = match[2] ?? "";
  const frac = match[3] ?? "";
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${sign}${grouped}${frac}`;
}

/**
 * Always whole pesos (no centavos), e.g. ₱274,000. Home KPI cards and the
 * Sales chart tooltip now use {@link formatPeso} with cents (wording item 18);
 * this helper has no remaining display callers.
 */
export function formatPesoWhole(amount: number | string | { toString(): string }): string {
  const n = typeof amount === "number" ? amount : Number(amount.toString());
  if (!Number.isFinite(n)) return "₱0";
  const sign = n < 0 ? "-" : "";
  return `${sign}₱${pesoWholeFormatter.format(Math.round(Math.abs(n)))}`;
}

const dateFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "short",
  day: "numeric",
});

const dateTimeFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/** e.g. "Oct 30, 2026" in Manila time. */
export function formatDate(date: Date): string {
  return dateFormatter.format(date);
}

/** e.g. "Oct 30, 2026, 8:05 AM" in Manila time. */
export function formatDateTime(date: Date): string {
  return dateTimeFormatter.format(date);
}

/** Hour of day in Manila, for the "Good morning" greeting. */
export function manilaHour(date: Date = new Date()): number {
  return Number(
    new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, hour: "numeric", hourCycle: "h23" }).format(date),
  );
}

/**
 * Avatar initials from LETTERS ONLY (7.11, findings 65/106): split into
 * whitespace-separated words, keep only words containing a Unicode letter,
 * and take each kept word's first letter — so "Ana (Admin)" is "AA", never
 * "A(". A parenthesised word still counts (its letters are letters); a word
 * with no letter (digits, punctuation only) is skipped and the search moves
 * inward. One letter-bearing word yields one initial; none yields "?".
 */
export function initials(name: string): string {
  const letters = name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.match(/\p{L}/u)?.[0])
    .filter((ch): ch is string => Boolean(ch));
  if (letters.length === 0) return "?";
  return ((letters[0] ?? "") + (letters.length > 1 ? (letters[letters.length - 1] ?? "") : "")).toUpperCase();
}

/** Today's date in Manila as a date-only value (00:00 UTC of that calendar day), for DATE columns. */
export function manilaToday(now: Date = new Date()): Date {
  const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  return new Date(`${ymd}T00:00:00.000Z`);
}

/** Offset of Asia/Manila from UTC at an instant, from the tz database. */
function manilaOffsetMs(at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const wallAsUtc = Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"), part("second"));
  return wallAsUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** Start of Jan 1 of `year` in Manila, as a UTC instant. */
export function manilaYearStart(year: number): Date {
  const jan1Utc = Date.UTC(year, 0, 1);
  let start = new Date(jan1Utc - manilaOffsetMs(new Date(jan1Utc)));
  // Re-derive at the candidate instant: if the offset differs there
  // (a zone change at the boundary), land exactly on local midnight.
  const refined = new Date(jan1Utc - manilaOffsetMs(start));
  if (refined.getTime() !== start.getTime()) start = refined;
  return start;
}

/** A date-only value as YYYY-MM-DD (for <input type="date">). */
export function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 24 * 60 * 60 * 1000);
}
