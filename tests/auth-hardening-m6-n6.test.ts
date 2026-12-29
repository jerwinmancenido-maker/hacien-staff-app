// Duet audit 2026-12-27, M6 + N6 (auth hardening). Behaviour tests: the
// real server actions run, with only the edges mocked (DB, request meta,
// after(), the mailer service, cookies/session).
// M6: the public Forgot-password page had no throttle.
// N6: a two-step code could be reused while still valid (~90 s).
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = { id: string; email: string; ip: string; success: boolean; createdAt: Date };
type UserRow = { id: string; email: string; active: boolean; totpSecret: string | null; totpLastStep: number | null };

const h = vi.hoisted(() => ({
  rows: [] as Row[],
  seq: 0,
  lastMs: 0,
  /** Strictly increasing row times, so no test depends on two rows landing in one millisecond. */
  nextTime: () => new Date((h.lastMs = Math.max(Date.now(), h.lastMs + 1))),
  users: new Map<string, UserRow>(),
  ip: "203.0.113.9",
  afterQueue: [] as (() => Promise<void>)[],
  pending: null as null | { userId: string; rememberMe: boolean },
}));

function matches(r: Row, where: Record<string, unknown>): boolean {
  if (typeof where.email === "string" && r.email !== where.email) return false;
  if (where.email && typeof where.email === "object") {
    const sw = (where.email as { startsWith?: string }).startsWith;
    if (sw && !r.email.startsWith(sw)) return false;
  }
  if (typeof where.ip === "string" && r.ip !== where.ip) return false;
  if (typeof where.success === "boolean" && r.success !== where.success) return false;
  const gt = (where.createdAt as { gt?: Date } | undefined)?.gt;
  if (gt && !(r.createdAt > gt)) return false;
  return true;
}

vi.mock("@/lib/db", () => {
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const loginAttempt = {
    create: async ({ data }: { data: Omit<Row, "id" | "createdAt"> & { createdAt?: Date } }) => {
      await tick();
      const row = { id: `r${++h.seq}`, createdAt: h.nextTime(), ...data } as Row;
      h.rows.push(row);
      return row;
    },
    findMany: async ({ where, take }: { where: Record<string, unknown>; take?: number }) => {
      await tick();
      const out = h.rows.filter((r) => matches(r, where));
      return take ? out.slice(0, take) : out;
    },
    // No delete here: the app's client refuses hard deletes (no-delete.ts).
    update: async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
      await tick();
      const r = h.rows.find((x) => x.id === where.id);
      if (!r) throw new Error("not found");
      return Object.assign(r, data);
    },
    count: async ({ where }: { where: Record<string, unknown> }) => {
      await tick();
      return h.rows.filter((r) => matches(r, where)).length;
    },
  };
  const user = {
    findUnique: async ({ where }: { where: { id?: string } }) => (where.id ? (h.users.get(where.id) ?? null) : null),
    // Same semantics as the SQL: update only while totpLastStep is null or lt step.
    updateMany: async ({ where, data }: { where: { id: string; OR: [{ totpLastStep: null }, { totpLastStep: { lt: number } }] }; data: { totpLastStep: number } }) => {
      await tick();
      const u = h.users.get(where.id);
      const lt = where.OR[1].totpLastStep.lt;
      if (!u || !(u.totpLastStep == null || u.totpLastStep < lt)) return { count: 0 };
      u.totpLastStep = data.totpLastStep;
      return { count: 1 };
    },
  };
  const db = { loginAttempt, user, $transaction: async (fn: (tx: unknown) => unknown) => fn({ loginAttempt, user }) };
  return { db };
});
vi.mock("@/lib/audit", () => ({ writeAudit: vi.fn(async () => undefined) }));
vi.mock("next/server", () => ({ after: (fn: () => Promise<void>) => h.afterQueue.push(fn) }));
vi.mock("next/navigation", () => ({ redirect: vi.fn(() => { throw new Error("REDIRECT"); }) }));
vi.mock("@/lib/auth/current-user", () => ({
  requestMeta: async () => ({ ip: h.ip, userAgent: "test" }),
  getCurrentUser: vi.fn(async () => null),
}));
vi.mock("@/lib/auth/two-factor", () => ({
  readPending: async () => h.pending,
  clearPendingCookie: vi.fn(async () => undefined),
  setPendingCookie: vi.fn(async () => undefined),
}));
vi.mock("@/lib/auth/session", () => ({
  createSession: vi.fn(async () => undefined),
  currentTokenHash: vi.fn(async () => null),
  destroyCurrentSession: vi.fn(async () => undefined),
  idleRemainingMs: vi.fn(async () => 0),
}));
vi.mock("@/lib/services/users", () => ({
  requestPasswordReset: vi.fn(async () => undefined),
  changePassword: vi.fn(),
  setPasswordWithToken: vi.fn(),
  UserRuleError: class extends Error {},
}));

import { changePasswordAction, forgotPassword, signIn, verifyTwoFactor } from "@/app/auth-actions";
import { getCurrentUser } from "@/lib/auth/current-user";
import { db } from "@/lib/db";
import { RESET_SENT, WRONG_CREDENTIALS } from "@/lib/auth/messages";
import {
  LOCKOUT_WINDOW_MS,
  LOGIN_ATTEMPT_EMAIL_MAX,
  MAX_RESETS_PER_EMAIL,
  MAX_RESETS_PER_EMAIL_DAY,
  MAX_RESETS_PER_IP,
  MAX_RESETS_UNKNOWN_IP,
  MAX_RESET_WRITES_PER_IP,
  RESET_KEY_PREFIX,
  resetRequestKey,
  isReservedKey,
  MAX_FAILED_LOGINS,
  MAX_TWO_STEP_FAILURES_LONG,
  MAX_TWO_STEP_FAILURES_PER_ACCOUNT,
  TOO_MANY_TRIES,
  TWO_STEP_LOCKED,
  TWO_STEP_LONG_WINDOW_MS,
  clearTwoStepCount,
  twoStepAttemptKey,
} from "@/lib/auth/rate-limit";
import { createSession } from "@/lib/auth/session";
import { encryptTotpSecret, matchTotpStep, totpCode } from "@/lib/auth/totp";
import { UserRuleError, changePassword, requestPasswordReset } from "@/lib/services/users";

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const ask = (email: string) => forgotPassword({}, form({ email }));
/** Run what after() queued, as Next does once the response is sent. */
const flushAfter = async () => {
  const q = h.afterQueue.splice(0);
  for (const fn of q) await fn();
};
const resetMock = vi.mocked(requestPasswordReset);

beforeEach(() => {
  h.rows.length = 0;
  h.users.clear();
  h.afterQueue.length = 0;
  h.ip = "203.0.113.9";
  h.pending = null;
  vi.clearAllMocks();
});

describe("M6: forgot-password request limit", () => {
  it(`sends at most ${MAX_RESETS_PER_EMAIL} mails per email per window, answering the same every time`, async () => {
    const answers = [];
    for (let i = 0; i < MAX_RESETS_PER_EMAIL + 3; i++) answers.push(await ask("staff@example.com"));
    for (const a of answers) expect(a).toEqual({ ok: true, message: RESET_SENT });
    await flushAfter();
    expect(resetMock).toHaveBeenCalledTimes(MAX_RESETS_PER_EMAIL);
  });

  it("parallel requests can't all pass the check (insert first, then count)", async () => {
    const answers = await Promise.all(Array.from({ length: 50 }, () => ask("staff@example.com")));
    for (const a of answers) expect(a).toEqual({ ok: true, message: RESET_SENT });
    await flushAfter();
    expect(resetMock.mock.calls.length).toBeLessThanOrEqual(MAX_RESETS_PER_EMAIL);
  });

  it("case, whitespace and accent variants share one limit", async () => {
    // utf8mb4_unicode_ci matches all of these to the same user.
    for (const e of ["jerwin@example.com", " JERWIN@example.com ", "jerwín@example.com", "jer\u200Bwin@example.com", "jerwin\u00AD@example.com"]) await ask(e);
    await flushAfter();
    expect(resetMock).toHaveBeenCalledTimes(MAX_RESETS_PER_EMAIL);
    expect(resetRequestKey("jerwín@example.com")).toBe(resetRequestKey("JERWIN@example.com"));
  });

  it(`caps one IP at ${MAX_RESETS_PER_IP} requests across different emails`, async () => {
    for (let i = 0; i < MAX_RESETS_PER_IP + 5; i++) await ask(`user${i}@example.com`);
    await flushAfter();
    expect(resetMock).toHaveBeenCalledTimes(MAX_RESETS_PER_IP);
  });

  it("with an unknown IP, skips the per-IP cap but stops writing past the shared cap", async () => {
    h.ip = "unknown";
    for (let i = 0; i < MAX_RESETS_PER_IP + 5; i++) await ask(`user${i}@example.com`);
    await flushAfter();
    expect(resetMock).toHaveBeenCalledTimes(MAX_RESETS_PER_IP + 5); // not one shared bucket of 10
    // Fill the shared unknown-IP bucket: further requests write nothing.
    const now = Date.now();
    for (let i = h.rows.length; i < MAX_RESETS_UNKNOWN_IP; i++) {
      h.rows.push({ id: `x${i}`, email: `${RESET_KEY_PREFIX}fill${i}@example.com`, ip: "unknown", success: false, createdAt: new Date(now) });
    }
    const before = h.rows.length;
    await ask("late@example.com");
    expect(h.rows.length).toBe(before);
  });

  it("forgets requests older than the window", async () => {
    const old = new Date(Date.now() - LOCKOUT_WINDOW_MS - 60_000);
    for (let i = 0; i < MAX_RESETS_PER_EMAIL; i++) {
      h.rows.push({ id: `o${i}`, email: resetRequestKey("staff@example.com"), ip: h.ip, success: false, createdAt: old });
    }
    await ask("staff@example.com");
    await flushAfter();
    expect(resetMock).toHaveBeenCalledTimes(1);
  });

  it("blocked requests don't count, so they can't extend the lockout", async () => {
    for (let i = 0; i < MAX_RESETS_PER_EMAIL + 5; i++) await ask("staff@example.com");
    expect(h.rows.filter((r) => !r.success)).toHaveLength(MAX_RESETS_PER_EMAIL);
    expect(h.rows).toHaveLength(MAX_RESETS_PER_EMAIL + 5);
  });

  it(`a known IP stops writing after ${MAX_RESET_WRITES_PER_IP} rows a window, blocked ones included`, async () => {
    for (let i = 0; i < MAX_RESET_WRITES_PER_IP + 20; i++) await ask("staff@example.com");
    expect(h.rows).toHaveLength(MAX_RESET_WRITES_PER_IP);
    expect(h.rows.filter((r) => !r.success)).toHaveLength(MAX_RESETS_PER_EMAIL);
  });

  it("the unknown-IP shared cap counts blocked rows too", async () => {
    h.ip = "unknown";
    const now = Date.now();
    for (let i = 0; i < MAX_RESETS_UNKNOWN_IP; i++) {
      h.rows.push({ id: `b${i}`, email: `${RESET_KEY_PREFIX}spam@example.com`, ip: "unknown", success: true, createdAt: new Date(now) });
    }
    await ask("fresh@example.com");
    await flushAfter();
    expect(resetMock).not.toHaveBeenCalled();
    expect(h.rows).toHaveLength(MAX_RESETS_UNKNOWN_IP);
  });

  it("blocked rows from earlier today don't count toward the day cap", async () => {
    const key = resetRequestKey("staff@example.com");
    const earlier = Date.now() - LOCKOUT_WINDOW_MS - 60 * 60 * 1000;
    for (let i = 0; i < MAX_RESETS_PER_EMAIL_DAY + 5; i++) {
      h.rows.push({ id: `k${i}`, email: key, ip: "198.51.100.7", success: true, createdAt: new Date(earlier) });
    }
    await ask("staff@example.com");
    await flushAfter();
    expect(resetMock).toHaveBeenCalledTimes(1);
  });

  it(`caps one email at ${MAX_RESETS_PER_EMAIL_DAY} mails per rolling day`, async () => {
    const now = Date.now();
    const key = resetRequestKey("staff@example.com");
    // Earlier today, spread over past windows: 9 sent already.
    for (let i = 0; i < MAX_RESETS_PER_EMAIL_DAY - 1; i++) {
      h.rows.push({ id: `d${i}`, email: key, ip: `198.51.100.${i}`, success: false, createdAt: new Date(now - LOCKOUT_WINDOW_MS - (i + 1) * 60 * 60 * 1000) });
    }
    for (let i = 0; i < 3; i++) await ask("staff@example.com");
    await flushAfter();
    expect(resetMock).toHaveBeenCalledTimes(1); // the 10th of the day; the rest are blocked
  });

  it("the mail goes out only after the response, and a mail error is swallowed", async () => {
    resetMock.mockRejectedValueOnce(new Error("SMTP down"));
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const answer = await ask("staff@example.com");
    expect(answer).toEqual({ ok: true, message: RESET_SENT });
    expect(resetMock).not.toHaveBeenCalled(); // nothing on the request path
    await expect(flushAfter()).resolves.toBeUndefined();
    expect(resetMock).toHaveBeenCalledWith("staff@example.com");
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it("long emails get a stable hashed key that fits the column", () => {
    const long = `${"x".repeat(185)}@b.co`;
    const key = resetRequestKey(long);
    expect(key.startsWith(RESET_KEY_PREFIX)).toBe(true);
    expect(key.length).toBeLessThanOrEqual(LOGIN_ATTEMPT_EMAIL_MAX);
    expect(resetRequestKey(long)).toBe(key);
  });

  it("sign-in refuses rate-limit keys as emails and records nothing, so a counter can't be poisoned", async () => {
    // Includes variants the database collation would still match to rst:/pwd:.
    for (const email of ["rst:staff@example.com", "PWD:staff@example.com", "rśt:staff@example.com", "pẃd:staff@example.com", "rst\uFF1Astaff@example.com", "r\u200Bst:staff@example.com", "tfa:u1", "TFA:u1", "tfá:u1"]) {
      const res = await signIn({}, form({ email, password: "whatever-password" }));
      expect(res.message).toBe(WRONG_CREDENTIALS);
    }
    expect(h.rows).toHaveLength(0);
  });
});

describe("N6: a two-step code is accepted once", () => {
  const secret = "JBSWY3DPEHPK3PXP"; // public sample base32 secret, not a real account
  const t = 1_800_000_000;
  const step = Math.floor(t / 30);

  it("matchTotpStep returns the matched 30-second step, within one step of skew", () => {
    expect(matchTotpStep(secret, totpCode(secret, t), t)).toBe(step);
    expect(matchTotpStep(secret, totpCode(secret, t - 30), t)).toBe(step - 1);
    expect(matchTotpStep(secret, totpCode(secret, t + 30), t)).toBe(step + 1);
    expect(matchTotpStep(secret, totpCode(secret, t - 60), t)).toBeNull();
    expect(matchTotpStep(secret, "12345", t)).toBeNull();
  });

  const signInWith = (code: string) => verifyTwoFactor({}, form({ code }));
  const setup = (lastStep: number | null = null) => {
    h.users.set("u1", { id: "u1", email: "staff@example.com", active: true, totpSecret: encryptTotpSecret(secret), totpLastStep: lastStep });
    h.pending = { userId: "u1", rememberMe: false };
  };
  const nowCode = () => totpCode(secret, Math.floor(Date.now() / 1000));

  it("the first use signs in; the same code again is refused and creates no session", async () => {
    setup();
    await expect(signInWith(nowCode())).rejects.toThrow("REDIRECT"); // signed in, redirected home
    expect(createSession).toHaveBeenCalledTimes(1);
    const again = await signInWith(nowCode());
    expect(again.message).toMatch(/already used/);
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(h.rows.at(-1)).toMatchObject({ email: "staff@example.com", success: false });
  });

  it("two parallel submits of one code: exactly one signs in", async () => {
    setup();
    const code = nowCode();
    const results = await Promise.allSettled([signInWith(code), signInWith(code)]);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1); // the one REDIRECT
    expect(createSession).toHaveBeenCalledTimes(1);
  });

  it("a wrong code is refused as wrong, and claims nothing", async () => {
    setup();
    const res = await signInWith("000000" === nowCode() ? "111111" : "000000");
    expect(res.message).toMatch(/not right/);
    expect(h.users.get("u1")!.totpLastStep).toBeNull();
    expect(createSession).not.toHaveBeenCalled();
  });

  it("after enrolment at this step, the same code can't sign in; the next step's code can", async () => {
    const nowStep = Math.floor(Math.floor(Date.now() / 1000) / 30);
    setup(nowStep); // what setupTwoFactorAction stores
    const res = await signInWith(nowCode());
    expect(res.message).toMatch(/already used/);
    expect(createSession).not.toHaveBeenCalled();
  });
});

describe("change password: guesses at the current password", () => {
  const change = () => changePasswordAction({}, form({ current: "guess", password: "a-new-long-password-1", confirm: "a-new-long-password-1" }));

  it(`20 in parallel: at most ${MAX_FAILED_LOGINS} are checked, then even the right one is refused`, async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({ id: "u1", email: "staff@example.com" } as never);
    const check = vi.mocked(changePassword).mockReset().mockImplementation(async () => { throw new UserRuleError("That current password is wrong."); });
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    await Promise.all(Array.from({ length: 20 }, async (_, i) => { await wait(Math.floor(i / 4) * 20); return change(); }));
    expect(check.mock.calls.length).toBeGreaterThan(0);
    expect(check.mock.calls.length).toBeLessThanOrEqual(MAX_FAILED_LOGINS);
    check.mockReset().mockResolvedValue(undefined);
    expect((await change()).message).toBe(TOO_MANY_TRIES);
    expect(check).not.toHaveBeenCalled();
    vi.mocked(getCurrentUser).mockResolvedValue(null);
  });
});

describe("N8: two-step guesses have their own count, which a correct password can't clear", () => {
  const secret = "JBSWY3DPEHPK3PXP"; // public sample base32 secret, not a real account
  const guess = (code: string) => verifyTwoFactor({}, form({ code }));
  const nowCode = () => totpCode(secret, Math.floor(Date.now() / 1000));
  const wrong = () => (nowCode() === "000000" ? "111111" : "000000");
  const setup = () => {
    h.users.set("u1", { id: "u1", email: "staff@example.com", active: true, totpSecret: encryptTotpSecret(secret), totpLastStep: null });
    h.pending = { userId: "u1", rememberMe: false };
  };
  /** What a correct password does in signIn: a success row for the email. */
  const passwordSucceeds = () => h.rows.push({ id: `r${++h.seq}`, email: "staff@example.com", ip: h.ip, success: true, createdAt: h.nextTime() });
  const reachedCodeCheck = () => h.rows.filter((r) => r.email === "staff@example.com" && !r.success).length;

  it(`signing in again with the password between guesses no longer buys more than ${MAX_FAILED_LOGINS}`, async () => {
    setup();
    for (let i = 0; i < MAX_FAILED_LOGINS; i++) {
      expect((await guess(wrong())).message).toMatch(/not right/);
      passwordSucceeds(); // the old reset point
    }
    expect((await guess(wrong())).message).toBe(TOO_MANY_TRIES);
    // Over the limit even the right code is not checked.
    expect((await guess(nowCode())).message).toBe(TOO_MANY_TRIES);
    expect(createSession).not.toHaveBeenCalled();
    expect(reachedCodeCheck()).toBe(MAX_FAILED_LOGINS);
  });

  it(`caps guesses per account at ${MAX_TWO_STEP_FAILURES_PER_ACCOUNT} across IPs`, async () => {
    setup();
    for (let i = 0; i < MAX_TWO_STEP_FAILURES_PER_ACCOUNT; i++) {
      h.ip = `198.51.100.${i}`;
      expect((await guess(wrong())).message).toMatch(/not right/);
    }
    h.ip = "198.51.100.200";
    expect((await guess(wrong())).message).toBe(TOO_MANY_TRIES);
  });

  it("a correct code clears the count", async () => {
    setup();
    // Real flow: each visit to the code step follows a correct password.
    passwordSucceeds();
    for (let i = 0; i < MAX_FAILED_LOGINS - 1; i++) expect((await guess(wrong())).message).toMatch(/not right/);
    await expect(guess(nowCode())).rejects.toThrow("REDIRECT");
    expect(h.rows.at(-1)).toMatchObject({ email: twoStepAttemptKey("u1"), success: true });
    passwordSucceeds();
    for (let i = 0; i < MAX_FAILED_LOGINS; i++) expect((await guess(wrong())).message).toMatch(/not right/);
    expect((await guess(wrong())).message).toBe(TOO_MANY_TRIES);
  });

  it(`20 parallel guesses in bursts: some reach the code check, never more than ${MAX_FAILED_LOGINS}`, async () => {
    setup();
    // Five bursts of four, 20 ms apart, so writes and counts interleave across bursts.
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const results = await Promise.all(Array.from({ length: 20 }, async (_, i) => { await wait(Math.floor(i / 4) * 20); return guess(wrong()); }));
    expect(reachedCodeCheck()).toBeGreaterThan(0);
    expect(reachedCodeCheck()).toBeLessThanOrEqual(MAX_FAILED_LOGINS);
    expect(results.filter((r) => /not right/.test(r.message ?? "")).length).toBe(reachedCodeCheck());
    expect(results.filter((r) => r.message === TOO_MANY_TRIES).length).toBe(20 - reachedCodeCheck());
  });

  /** Wrong codes from `ageMs` ago, one per IP so the short per-IP limit plays no part. */
  const oldFailures = (n: number, ageMs: number) => {
    for (let i = 0; i < n; i++) h.rows.push({ id: `old${++h.seq}`, email: twoStepAttemptKey("u1"), ip: `192.0.2.${i}`, success: false, createdAt: new Date(Date.now() - ageMs - i) });
  };
  const HOUR = 60 * 60 * 1000;

  it(`waiting out the short limit stops working after ${MAX_TWO_STEP_FAILURES_LONG} wrong codes, even for the right code`, async () => {
    setup();
    oldFailures(MAX_TWO_STEP_FAILURES_LONG - 1, HOUR);
    expect((await guess(wrong())).message).toMatch(/not right/); // number 30 is still checked
    expect((await guess(nowCode())).message).toBe(TWO_STEP_LOCKED);
    expect(createSession).not.toHaveBeenCalled();
  });

  it("a new password opens the code step again", async () => {
    setup();
    oldFailures(MAX_TWO_STEP_FAILURES_LONG, HOUR);
    expect((await guess(nowCode())).message).toBe(TWO_STEP_LOCKED);
    await clearTwoStepCount(db, "u1");
    await expect(guess(nowCode())).rejects.toThrow("REDIRECT");
  });

  it("wrong codes older than the long window, or before a correct code, don't count", async () => {
    setup();
    oldFailures(MAX_TWO_STEP_FAILURES_LONG, TWO_STEP_LONG_WINDOW_MS + HOUR);
    await expect(guess(nowCode())).rejects.toThrow("REDIRECT");
    h.users.get("u1")!.totpLastStep = null;
    oldFailures(MAX_TWO_STEP_FAILURES_LONG, HOUR); // all before the success just written
    await expect(guess(nowCode())).rejects.toThrow("REDIRECT");
  });

  it("the short limit ends 15 minutes after the last checked code", async () => {
    setup();
    oldFailures(MAX_TWO_STEP_FAILURES_PER_ACCOUNT, LOCKOUT_WINDOW_MS - 60_000);
    expect((await guess(nowCode())).message).toBe(TOO_MANY_TRIES);
    for (const r of h.rows) r.createdAt = new Date(r.createdAt.getTime() - 2 * 60_000);
    await expect(guess(nowCode())).rejects.toThrow("REDIRECT");
  });

  it("a blocked attempt writes no row", async () => {
    setup();
    oldFailures(MAX_TWO_STEP_FAILURES_LONG, HOUR);
    const before = h.rows.length;
    for (let i = 0; i < 5; i++) await guess(wrong());
    expect(h.rows).toHaveLength(before);
  });

  it("the tfa: key can't be typed as a sign-in email", () => {
    expect(isReservedKey(twoStepAttemptKey("u1"))).toBe(true);
    expect(twoStepAttemptKey("c".repeat(30)).length).toBeLessThanOrEqual(LOGIN_ATTEMPT_EMAIL_MAX);
  });
});
