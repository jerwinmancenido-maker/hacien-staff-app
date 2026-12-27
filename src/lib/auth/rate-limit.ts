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
// staff. Every request is recorded in LoginAttempt under a "rst:" key
// (never as a success) BEFORE it is counted, so parallel requests can't
// all pass a check that ran before any of them was written.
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

export function isReservedKey(email: string): boolean {
  const e = email.trim().toLowerCase();
  return RESERVED_KEY_PREFIXES.some((p) => e.startsWith(p));
}

/**
 * The form an address is counted under. The database compares emails
 * accent- and case-insensitively (utf8mb4_unicode_ci), so "jerwín@" finds the
 * same user as "jerwin@". Fold the same way here (NFKD, drop combining marks,
 * lowercase), or every variant would get a fresh limit.
 */
export function resetEmailForm(email: string): string {
  return email.normalize("NFKD").replace(/\p{M}/gu, "").trim().toLowerCase();
}

/** Rate-limit key for a reset request; hashed when prefix + email would not fit the column. */
export function resetRequestKey(email: string): string {
  const folded = resetEmailForm(email);
  const key = `${RESET_KEY_PREFIX}${folded}`;
  if (key.length <= LOGIN_ATTEMPT_EMAIL_MAX) return key;
  return `${RESET_KEY_PREFIX}${createHash("sha256").update(folded).digest("hex")}`;
}

/** Requests in the window, the current one included. */
function inWindow(attempts: readonly Attempt[], now: Date): number {
  const since = now.getTime() - LOCKOUT_WINDOW_MS;
  return attempts.filter((a) => !a.success && a.createdAt.getTime() > since).length;
}

/**
 * Pure rule over requests that INCLUDE the current one: blocked when the
 * email has more than MAX_RESETS_PER_EMAIL in the window, or the IP more
 * than MAX_RESETS_PER_IP. The per-IP cap is skipped for "unknown" (no
 * trusted proxy), where every visitor shares one bucket.
 */
export function isResetBlocked(
  emailAttempts: readonly Attempt[],
  ipAttempts: readonly Attempt[],
  ip: string,
  now: Date = new Date(),
): boolean {
  if (inWindow(emailAttempts, now) > MAX_RESETS_PER_EMAIL) return true;
  if (ip === "unknown") return false;
  return inWindow(ipAttempts, now) > MAX_RESETS_PER_IP;
}

/**
 * Record this reset request, then decide whether it may send a mail. The
 * row is written first and counted with the others, so of N parallel
 * requests at most the cap are allowed. Unknown-IP requests over their
 * shared cap are dropped without a write. Returns true when the request
 * may send.
 */
export async function claimResetRequest(db: Db, email: string, ip: string, now = new Date()): Promise<boolean> {
  const since = new Date(now.getTime() - LOCKOUT_WINDOW_MS);
  const select = { success: true, createdAt: true } as const;
  if (ip === "unknown") {
    const shared = await db.loginAttempt.count({
      where: { ip, email: { startsWith: RESET_KEY_PREFIX }, createdAt: { gt: since } },
    });
    if (shared >= MAX_RESETS_UNKNOWN_IP) return false;
  }
  const key = resetRequestKey(email);
  await db.loginAttempt.create({ data: { email: key, ip, success: false, createdAt: now } });
  const [emailAttempts, ipAttempts] = await Promise.all([
    db.loginAttempt.findMany({ where: { email: key, createdAt: { gt: since } }, select, take: MAX_RESETS_PER_EMAIL + 1 }),
    ip === "unknown"
      ? Promise.resolve([])
      : db.loginAttempt.findMany({
          where: { ip, email: { startsWith: RESET_KEY_PREFIX }, createdAt: { gt: since } },
          select,
          take: MAX_RESETS_PER_IP + 1,
        }),
  ]);
  const blocked = isResetBlocked(emailAttempts, ipAttempts, ip, now);
  if (blocked) console.warn(`[forgot-password] reset request blocked ip=${ip.slice(0, 64)}`);
  return !blocked;
}
