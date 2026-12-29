"use server";

import { redirect } from "next/navigation";
import { after } from "next/server";
import { db } from "@/lib/db";
import { writeAudit } from "@/lib/audit";
import { changePasswordSchema, newPasswordSchema, verifyPassword } from "@/lib/auth/password";
import {
  checkLoginRateLimit,
  claimResetRequest,
  claimTwoStepAttempt,
  isReservedKey,
  passwordChangeAttemptEmail,
  recordTwoStepSuccess,
  TOO_MANY_TRIES,
  TWO_STEP_LOCKED,
} from "@/lib/auth/rate-limit";
import { createSession, currentTokenHash, destroyCurrentSession, idleRemainingMs as readIdleRemainingMs } from "@/lib/auth/session";
import { decryptTotpSecret, matchTotpStep } from "@/lib/auth/totp";
import { claimTotpStep } from "@/lib/auth/totp-claim";
import { clearPendingCookie, readPending, setPendingCookie } from "@/lib/auth/two-factor";
import { getCurrentUser, requestMeta } from "@/lib/auth/current-user";
import { UserRuleError, changePassword, requestPasswordReset, setPasswordWithToken } from "@/lib/services/users";
import { ACCOUNT_OFF, RESET_SENT, WRONG_CREDENTIALS } from "@/lib/auth/messages";
import { bool, str, zodFieldErrors, type FormState } from "@/lib/validation/forms";

export async function signIn(_prev: FormState, form: FormData): Promise<FormState> {
  const email = str(form, "email").trim().toLowerCase();
  const password = str(form, "password");
  const rememberMe = bool(form, "rememberMe");
  const values = { email };
  if (!email || !password) {
    return {
      values,
      fieldErrors: {
        ...(email ? {} : { email: "Enter your email." }),
        ...(password ? {} : { password: "Enter your password." }),
      },
    };
  }

  // "rst:" / "pwd:" are rate-limit keys, never real emails. Refuse them
  // before anything is recorded, so a failed login can't fill another
  // address's reset or password-change counter (Duet audit 2026-12-27).
  if (isReservedKey(email)) return { values, message: WRONG_CREDENTIALS };

  const { ip, userAgent } = await requestMeta();
  if (await checkLoginRateLimit(db, email, ip)) return { values, message: TOO_MANY_TRIES };

  const user = await db.user.findUnique({ where: { email } });
  const passwordOk = await verifyPassword(password, user?.passwordHash);

  const fail = async (reason: string) => {
    await db.$transaction(async (tx) => {
      await tx.loginAttempt.create({ data: { email, ip, success: false } });
      await writeAudit(tx, {
        userId: user?.id ?? null,
        entityType: "Session",
        entityId: user?.id ?? null,
        action: "login_failed",
        after: { email, reason },
        ip,
        diff: false,
      });
    });
  };

  if (!user || !passwordOk) {
    await fail("wrong credentials");
    return { values, message: WRONG_CREDENTIALS };
  }
  if (!user.active) {
    await fail("account turned off");
    return { values, message: ACCOUNT_OFF };
  }

  await db.loginAttempt.create({ data: { email, ip, success: true } });
  if (user.totpSecret) {
    // S-58: second step still needed — no session until the code is verified.
    await db.$transaction(async (tx) => {
      await writeAudit(tx, { userId: user.id, entityType: "Session", entityId: user.id, action: "login_2fa_pending", ip, diff: false });
    });
    await setPendingCookie(user.id, rememberMe);
    redirect("/login/verify");
  }
  await db.$transaction(async (tx) => {
    await writeAudit(tx, { userId: user.id, entityType: "Session", entityId: user.id, action: "login", ip, diff: false });
  });
  await createSession(user.id, { ip, userAgent }, { rememberMe });
  redirect("/");
}

/** S-58: second sign-in step — 6-digit code from the user's authenticator app. */
export async function verifyTwoFactor(_prev: FormState, form: FormData): Promise<FormState> {
  const code = str(form, "code").trim();
  if (!/^\d{6}$/.test(code)) return { fieldErrors: { code: "Enter the 6-digit code from your authenticator app." } };
  const pending = await readPending();
  if (!pending) return { message: "Your sign-in expired. Sign in again with your password." };
  const userId = pending.userId;
  const { ip, userAgent } = await requestMeta();
  const user = await db.user.findUnique({ where: { id: userId } });
  if (!user || !user.active || !user.totpSecret) return { message: "Your sign-in expired. Sign in again with your password." };
  if (await checkLoginRateLimit(db, user.email, ip)) return { message: TOO_MANY_TRIES };
  // N8 (Duet audit 2026-12-27): code guesses have their own count, which a
  // correct password can't clear. Recorded before the code is checked.
  const blocked = await claimTwoStepAttempt(db, user.id, ip);
  if (blocked) return { message: blocked === "long" ? TWO_STEP_LOCKED : TOO_MANY_TRIES };
  let secret: string;
  try {
    secret = decryptTotpSecret(user.totpSecret);
  } catch {
    return { message: "Two-step sign-in is not set up correctly. Ask an Admin to reset it." };
  }
  // N6 (Duet audit 2026-12-27): a code is accepted once. Match its 30-second
  // step, then claim the step with a conditional update that succeeds only
  // while the stored step is empty or older, so a replayed code (or two
  // parallel submits of the same code) is refused.
  const step = matchTotpStep(secret, code);
  const claimed = step != null && (await claimTotpStep(db, user.id, step));
  if (!claimed) {
    const reused = step != null;
    await db.$transaction(async (tx) => {
      await tx.loginAttempt.create({ data: { email: user.email, ip, success: false } });
      await writeAudit(tx, { userId: user.id, entityType: "Session", entityId: user.id, action: "login_failed", after: { email: user.email, reason: reused ? "reused two-step code" : "wrong two-step code" }, ip, diff: false });
    });
    return {
      message: reused
        ? "That code was already used. Wait for the next code in your authenticator app."
        : "That code is not right. Try the current code from your authenticator app.",
    };
  }
  await recordTwoStepSuccess(db, user.id, ip);
  await db.$transaction(async (tx) => {
    await writeAudit(tx, { userId: user.id, entityType: "Session", entityId: user.id, action: "login", ip, diff: false });
  });
  await clearPendingCookie();
  await createSession(user.id, { ip, userAgent }, { rememberMe: pending.rememberMe });
  redirect("/");
}

export async function signOut() {
  await destroyCurrentSession();
  redirect("/login");
}

/** Idle check for an open tab. Does not extend the deadline. */
export async function idleRemainingMs(): Promise<number> {
  return readIdleRemainingMs();
}

export async function forgotPassword(_prev: FormState, form: FormData): Promise<FormState> {
  const email = str(form, "email").trim().toLowerCase();
  if (!email) return { fieldErrors: { email: "Enter your email." } };
  // M6 (Duet audit 2026-12-27): the page is public, so limit how often one
  // address or one IP can trigger a reset mail. A blocked request gets the
  // same answer as any other, so the limit reveals nothing.
  const { ip } = await requestMeta();
  if (!(await claimResetRequest(db, email, ip))) return { ok: true, message: RESET_SENT };
  // Look up the user and send the mail after the response is sent, so a
  // real account and an unknown address take the same time to answer.
  // Trade-off: if the process dies after the response, this mail is lost
  // and the request still used one of the email's slots; the visitor can
  // ask again, and an Admin can resend the invite (a set-password link)
  // from Settings meanwhile.
  after(async () => {
    try {
      await requestPasswordReset(email);
    } catch (e) {
      // Don't reveal anything to the visitor; log for the admin.
      console.error("[forgot-password] could not send reset email", e);
    }
  });
  return { ok: true, message: RESET_SENT };
}

export async function resetPassword(_prev: FormState, form: FormData): Promise<FormState> {
  const token = str(form, "token");
  const parsed = newPasswordSchema.safeParse({ password: str(form, "password"), confirm: str(form, "confirm") });
  if (!parsed.success) return { fieldErrors: zodFieldErrors(parsed.error) };
  let ok = false;
  try {
    ok = await setPasswordWithToken(token, parsed.data.password);
  } catch {
    ok = false;
  }
  if (!ok) return { message: "This link has expired or was already used. Ask for a new one." };
  redirect("/login?reset=1");
}

export async function changePasswordAction(_prev: FormState, form: FormData): Promise<FormState> {
  const parsed = changePasswordSchema.safeParse({
    current: str(form, "current"),
    password: str(form, "password"),
    confirm: str(form, "confirm"),
  });
  if (!parsed.success) return { fieldErrors: zodFieldErrors(parsed.error), message: "Fix the fields marked below." };
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const { ip } = await requestMeta();
  const rateKey = passwordChangeAttemptEmail(user.email);
  if (await checkLoginRateLimit(db, rateKey, ip)) return { message: TOO_MANY_TRIES };

  try {
    await changePassword(user.id, parsed.data.current, parsed.data.password, await currentTokenHash());
  } catch (e) {
    if (e instanceof UserRuleError) {
      if (e.message === "That current password is wrong.") {
        await db.loginAttempt.create({ data: { email: rateKey, ip, success: false } });
      }
      return { message: e.message };
    }
    throw e;
  }
  await db.loginAttempt.create({ data: { email: rateKey, ip, success: true } });
  return { ok: true, message: "Password changed. Your other devices are signed out. This device stays signed in." };
}
