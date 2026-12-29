// Failed-login rate limits, backed by the LoginAttempt table:
// - per email + IP: MAX_FAILED_LOGINS failures in the window;
// - per email from any IP: MAX_FAILED_LOGINS_PER_EMAIL failures, so rotating
//   (or spoofing) IPs can't buy unlimited guesses at one account.
// A successful sign-in clears the count.

import { createHash } from "node:crypto";
import type { Db } from "../db";

export const MAX_FAILED_LOGINS = 5;
export const MAX_FAILED_LOGINS_PER_EMAIL = 20;
export const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;
export const TOO_MANY_TRIES = "Too many tries. Wait 15 minutes and try again.";
/** LoginAttempt.email is VarChar(191). */
export const LOGIN_ATTEMPT_EMAIL_MAX = 191;

/**
 * Rate-limit key for a signed-in password change.
 * Short addresses stay `pwd:<email>`. A 191-character address plus the prefix
 * does not fit the column, so those use a hash and the limit can still be stored.
 */
export function passwordChangeAttemptEmail(email: string): string {
  const key = `pwd:${email}`;
  if (key.length <= LOGIN_ATTEMPT_EMAIL_MAX) return key;
  return `pwd:${createHash("sha256").update(email).digest("hex")}`;
}

export type Attempt = { success: boolean; createdAt: Date };
export type IpAttempt = Attempt & { ip: string };

/** Pure rule: blocked if `max` failures within the window since the last success. */
export function isRateLimited(attempts: readonly Attempt[], now: Date = new Date(), max: number = MAX_FAILED_LOGINS): boolean {
  const since = now.getTime() - LOCKOUT_WINDOW_MS;
  const lastSuccess = Math.max(0, ...attempts.filter((a) => a.success).map((a) => a.createdAt.getTime()));
  const failures = attempts.filter(
    (a) => !a.success && a.createdAt.getTime() > since && a.createdAt.getTime() > lastSuccess,
  ).length;
  return failures >= max;
}

/** Pure rule over all recent attempts for one email: the per-IP limit, then the per-email cap. */
export function isLoginBlocked(attempts: readonly IpAttempt[], ip: string, now: Date = new Date()): boolean {
  return (
    isRateLimited(
      attempts.filter((a) => a.ip === ip),
      now,
      MAX_FAILED_LOGINS,
    ) || isRateLimited(attempts, now, MAX_FAILED_LOGINS_PER_EMAIL)
  );
}

export async function checkLoginRateLimit(db: Db, email: string, ip: string, now = new Date()): Promise<boolean> {
  const attempts = await db.loginAttempt.findMany({
    where: { email, createdAt: { gt: new Date(now.getTime() - LOCKOUT_WINDOW_MS) } },
    select: { ip: true, success: true, createdAt: true },
  });
  return isLoginBlocked(attempts, ip, now);
}

// Forgot-password request limits (Duet audit 2026-12-27, M6). The page is
// public, so without a limit anyone can flood a staff inbox, use up the
// SMTP daily sending quota, or time the answer to learn which emails are
// staff. Each request is recorded in LoginAttempt under a "rst:" key
// (never as a success) BEFORE it is counted, so parallel requests can't
// all pass a check that ran before any of them was written; a request that
// turns out blocked marks its row success:true so it no longer counts. Limits: 3 per email per 15 min,
// 10 per email per day, 10 per IP per 15 min.
export const RESET_KEY_PREFIX = "rst:";
/** Rate-limit keys that are not real emails. Sign-in refuses them, so a failed login can't poison a counter. */
export const RESERVED_KEY_PREFIXES = [RESET_KEY_PREFIX, "pwd:"] as const;
/** Reset emails one address can trigger per window. */
export const MAX_RESETS_PER_EMAIL = 3;
/** Reset requests one IP can make per window, across all addresses. */
export const MAX_RESETS_PER_IP = 10;
/**
 * Reset requests per window from visitors whose IP is unknown (no trusted
 * proxy). They share one bucket, so this caps rows written, not who is served.
 */
export const MAX_RESETS_UNKNOWN_IP = 200;
/**
 * Reset rows (blocked ones included) one known IP may write per window.
 * Past this the request is dropped before any write, so a blocked IP can't
 * grow the table without bound. Well above MAX_RESETS_PER_IP on purpose:
 * the insert-then-count check stays the authority.
 */
export const MAX_RESET_WRITES_PER_IP = 50;

/**
 * True when a typed sign-in email could land in a rate-limit key's bucket.
 * The column compares under utf8mb4_unicode_ci, so "rśt:" or a fullwidth
 * colon would match "rst:" there; fold first, then refuse any colon (no
 * staff address has one), which covers every reserved prefix.
 */
export function isReservedKey(email: string): boolean {
  return resetEmailForm(email).includes(":");
}

/**
 * The form an address is counted under. The database compares emails
 * accent- and case-insensitively (utf8mb4_unicode_ci), so "jerwín@" finds the
 * same user as "jerwin@". Fold the same way here (NFKD, drop combining marks,
 * lowercase), or every variant would get a fresh limit. Format characters
 * (soft hyphen, zero-width) are ignored by the collation, so drop them too.
 * Known gap: letters the collation equates but NFKD doesn't split (e.g.
 * ß/ss) still get their own key; the per-IP cap bounds that.
 */
export function resetEmailForm(email: string): string {
  return email.normalize("NFKD").replace(/[\p{M}\p{Cf}]/gu, "").trim().toLowerCase();
}

/** Rate-limit key for a reset request; hashed when prefix + email would not fit the column. */
export function resetRequestKey(email: string): string {
  const folded = resetEmailForm(email);
  const key = `${RESET_KEY_PREFIX}${folded}`;
  if (key.length <= LOGIN_ATTEMPT_EMAIL_MAX) return key;
  return `${RESET_KEY_PREFIX}${createHash("sha256").update(folded).digest("hex")}`;
}

/** Reset emails one address can trigger per rolling day (the window caps rate, this caps volume). */
export const MAX_RESETS_PER_EMAIL_DAY = 10;
export const RESET_DAY_MS = 24 * 60 * 60 * 1000;

export type ResetCounts = { emailWindow: number; emailDay: number; ipWindow: number };

/**
 * Pure rule over counts that INCLUDE the current request: blocked when the
 * email has more than MAX_RESETS_PER_EMAIL in the window or
 * MAX_RESETS_PER_EMAIL_DAY in a day, or the IP more than MAX_RESETS_PER_IP.
 * The per-IP cap is skipped for "unknown" (no trusted proxy), where every
 * visitor shares one bucket.
 */
export function isResetBlocked(counts: ResetCounts, ip: string): boolean {
  if (counts.emailWindow > MAX_RESETS_PER_EMAIL) return true;
  if (counts.emailDay > MAX_RESETS_PER_EMAIL_DAY) return true;
  if (ip === "unknown") return false;
  return counts.ipWindow > MAX_RESETS_PER_IP;
}

/**
 * Record this reset request, then decide whether it may send a mail. The
 * row is written first and counted with the others, so of N parallel
 * requests at most the cap are allowed. A blocked request marks its own
 * row success:true (rst: rows are never real successes), so blocked
 * requests don't count and can't extend a lockout. Under a
 * burst this can fail closed (fewer mails than the cap), never open.
 * Unknown-IP requests over their shared cap are dropped without a write.
 * Returns true when the request may send.
 */
let warnedUnknownIp = false;

export async function claimResetRequest(db: Db, email: string, ip: string, now = new Date()): Promise<boolean> {
  const since = new Date(now.getTime() - LOCKOUT_WINDOW_MS);
  const dayStart = new Date(now.getTime() - RESET_DAY_MS);
  if (ip === "unknown") {
    if (!warnedUnknownIp) {
      warnedUnknownIp = true;
      console.warn("[forgot-password] client IP is unknown; per-IP reset limit is off. Check TRUSTED_PROXY_COUNT against the proxies in front of the app.");
    }
    const shared = await db.loginAttempt.count({
      where: { ip, email: { startsWith: RESET_KEY_PREFIX }, createdAt: { gt: since } },
    });
    if (shared >= MAX_RESETS_UNKNOWN_IP) return false;
  }
  if (ip !== "unknown") {
    const written = await db.loginAttempt.count({
      where: { ip, email: { startsWith: RESET_KEY_PREFIX }, createdAt: { gt: since } },
    });
    if (written >= MAX_RESET_WRITES_PER_IP) return false;
  }
  const key = resetRequestKey(email);
  const row = await db.loginAttempt.create({ data: { email: key, ip, success: false, createdAt: now } });
  const [emailWindow, emailDay, ipWindow] = await Promise.all([
    db.loginAttempt.count({ where: { email: key, success: false, createdAt: { gt: since } } }),
    db.loginAttempt.count({ where: { email: key, success: false, createdAt: { gt: dayStart } } }),
    ip === "unknown"
      ? Promise.resolve(0)
      : db.loginAttempt.count({
          where: { ip, email: { startsWith: RESET_KEY_PREFIX }, success: false, createdAt: { gt: since } },
        }),
  ]);
  const blocked = isResetBlocked({ emailWindow, emailDay, ipWindow }, ip);
  if (blocked) {
    // Hard deletes are not allowed in this app; mark the row so the
    // success:false counts above skip it. The unknown-IP write cap counts
    // every rst: row, so these still bound writes.
    await db.loginAttempt.update({ where: { id: row.id }, data: { success: true } });
    console.warn(`[forgot-password] reset request blocked ip=${ip.slice(0, 64)}`);
  }
  return !blocked;
}
