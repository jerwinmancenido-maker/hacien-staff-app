// Two-step follow-ups (Duet, 2026-12-30): a signed-in session can't replace an
// existing two-step secret, and turning two-step off limits password guesses.
import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.SESSION_SECRET = "test-secret-at-least-16-chars";

type Row = { email: string; ip: string; success: boolean; createdAt: Date };
type U = { id: string; email: string; passwordHash: string; totpSecret: string | null; totpLastStep: number | null };
const h = vi.hoisted(() => ({ rows: [] as Row[], last: 0, user: null as unknown as U, stale: null as U | null, checks: 0 }));

vi.mock("@/lib/db", () => {
  const tick = () => new Promise((r) => setTimeout(r, 0));
  return {
    db: {
      loginAttempt: {
        create: async ({ data }: { data: Omit<Row, "createdAt"> }) => {
          await tick();
          h.rows.push({ ...data, createdAt: new Date((h.last = Math.max(Date.now(), h.last + 1))) });
        },
        findMany: async ({ where }: { where: { email: string; createdAt: { gt: Date } } }) => {
          await tick();
          return h.rows.filter((r) => r.email === where.email && r.createdAt > where.createdAt.gt);
        },
      },
      user: {
        findUnique: async () => h.user,
        update: async ({ data }: { data: Partial<U> }) => Object.assign(h.user, data),
        updateMany: async ({ where, data }: { where: { totpSecret: null }; data: Partial<U> }) => {
          await tick();
          if (h.user.totpSecret !== where.totpSecret) return { count: 0 };
          Object.assign(h.user, data);
          return { count: 1 };
        },
      },
    },
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn(() => { throw new Error("REDIRECT"); }) }));
vi.mock("@/lib/actions", () => ({ runAction: (fn: () => unknown) => fn() }));
vi.mock("@/lib/auth/current-user", () => ({
  getCurrentUser: async () => ({ ...(h.stale ?? h.user) }),
  requestMeta: async () => ({ ip: "203.0.113.9", userAgent: "test" }),
}));
vi.mock("@/lib/auth/password", () => ({
  verifyPassword: async (p: string) => { h.checks++; return p === "right"; },
}));

import { disableTwoFactorAction, setupTwoFactorAction } from "@/app/(app)/account/actions";
import { MAX_FAILED_LOGINS, TOO_MANY_TRIES, twoStepAttemptKey } from "@/lib/auth/rate-limit";
import { decryptTotpSecret, encryptTotpSecret, totpCode } from "@/lib/auth/totp";

const OWN = "JBSWY3DPEHPK3PXP"; // public sample secrets, not real accounts
const OTHER = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const form = (f: Record<string, string>) => { const d = new FormData(); for (const [k, v] of Object.entries(f)) d.set(k, v); return d; };
const setUp = (secret: string) => setupTwoFactorAction({}, form({ secret, code: totpCode(secret, Math.floor(Date.now() / 1000)) }));
const turnOff = (password: string) => disableTwoFactorAction({}, form({ password }));

beforeEach(() => {
  h.rows = []; h.last = 0; h.checks = 0; h.stale = null;
  h.user = { id: "u1", email: "staff@example.com", passwordHash: "x", totpSecret: null, totpLastStep: null };
});

describe("setting two-step up", () => {
  it("works when it is off, and starts the code count afresh", async () => {
    expect((await setUp(OWN)).ok).toBe(true);
    expect(decryptTotpSecret(h.user.totpSecret!)).toBe(OWN);
    expect(h.rows.at(-1)).toMatchObject({ email: twoStepAttemptKey("u1"), success: true });
  });

  it("never replaces a secret that is already set, even with a valid code for the new one", async () => {
    h.user.totpSecret = encryptTotpSecret(OWN);
    const res = await setUp(OTHER);
    expect(res.ok).toBeUndefined();
    expect(res.message).toMatch(/already on/);
    expect(decryptTotpSecret(h.user.totpSecret)).toBe(OWN);
  });

  it("refuses when two-step was turned on after the session was read (the update checks again)", async () => {
    h.stale = { ...h.user };
    h.user.totpSecret = encryptTotpSecret(OWN);
    expect((await setUp(OTHER)).message).toMatch(/already on/);
    expect(decryptTotpSecret(h.user.totpSecret)).toBe(OWN);
  });
});

describe("turning two-step off", () => {
  beforeEach(() => { h.user.totpSecret = encryptTotpSecret(OWN); });

  it("the right password turns it off, and it can then be set up again", async () => {
    expect((await turnOff("right")).ok).toBe(true);
    expect(h.user.totpSecret).toBeNull();
    expect((await setUp(OTHER)).ok).toBe(true);
  });

  it(`checks at most ${MAX_FAILED_LOGINS} wrong passwords, then refuses even the right one`, async () => {
    for (let i = 0; i < MAX_FAILED_LOGINS; i++) expect((await turnOff("wrong")).fieldErrors?.password).toBeTruthy();
    expect((await turnOff("right")).message).toBe(TOO_MANY_TRIES);
    expect(h.checks).toBe(MAX_FAILED_LOGINS);
    expect(h.user.totpSecret).not.toBeNull();
  });

  it("parallel guesses can't race past the limit", async () => {
    await Promise.all(Array.from({ length: 20 }, () => turnOff("wrong")));
    expect(h.checks).toBeLessThanOrEqual(MAX_FAILED_LOGINS);
  });
});
