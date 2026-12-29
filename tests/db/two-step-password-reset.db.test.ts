// Two-step follow-ups (Duet, 2026-12-30), against real MySQL/MariaDB: the long
// limit on wrong codes locks the code step, and a password reset opens it.
import { describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

import { db } from "@/lib/db";
import { MAX_TWO_STEP_FAILURES_LONG, claimTwoStepAttempt, twoStepAttemptKey } from "@/lib/auth/rate-limit";
import { hashToken, randomToken } from "@/lib/auth/tokens";
import { hashPassword } from "@/lib/auth/password";
import { changePassword, setPasswordWithToken } from "@/lib/services/users";
import { makeUser } from "./fixtures";

describe.skipIf(!env.hasDb)("two-step long limit (MySQL)", () => {
  it("locks after the long limit, writes nothing more, and a password reset opens it", async () => {
    const user = await makeUser("staff");
    const email = twoStepAttemptKey(user.id);
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
    await db.loginAttempt.createMany({
      data: Array.from({ length: MAX_TWO_STEP_FAILURES_LONG }, (_, i) => ({ email, ip: `192.0.2.${i}`, success: false, createdAt: hourAgo })),
    });
    expect(await claimTwoStepAttempt(db, user.id, "203.0.113.9")).toBe("long");
    expect(await db.loginAttempt.count({ where: { email } })).toBe(MAX_TWO_STEP_FAILURES_LONG);

    const token = randomToken();
    await db.passwordResetToken.create({
      data: { userId: user.id, tokenHash: hashToken(token), purpose: "RESET", expiresAt: new Date(Date.now() + 60_000) },
    });
    expect(await setPasswordWithToken(token, "a-new-long-password-1")).toBe(true);
    expect(await claimTwoStepAttempt(db, user.id, "203.0.113.9")).toBeNull();
  });

  it("changing the password while signed in opens it too", async () => {
    const user = await makeUser("staff");
    await db.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword("the-old-password-1") } });
    await db.loginAttempt.createMany({
      data: Array.from({ length: MAX_TWO_STEP_FAILURES_LONG }, (_, i) => ({ email: twoStepAttemptKey(user.id), ip: `192.0.2.${i}`, success: false, createdAt: new Date(Date.now() - 60 * 60 * 1000) })),
    });
    expect(await claimTwoStepAttempt(db, user.id, "203.0.113.9")).toBe("long");
    await changePassword(user.id, "the-old-password-1", "a-new-long-password-1", null);
    expect(await claimTwoStepAttempt(db, user.id, "203.0.113.9")).toBeNull();
  });
});
