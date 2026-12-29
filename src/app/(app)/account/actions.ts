"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { runAction } from "@/lib/actions";
import { getCurrentUser, requestMeta } from "@/lib/auth/current-user";
import { verifyPassword } from "@/lib/auth/password";
import { claimPasswordCheck, passwordChangeAttemptEmail, recordTwoStepSuccess, TOO_MANY_TRIES } from "@/lib/auth/rate-limit";
import { encryptTotpSecret, matchTotpStep } from "@/lib/auth/totp";
import { str, type FormState } from "@/lib/validation/forms";

const ALREADY_ON = "Two-step sign-in is already on. Turn it off first (this needs your password), then set it up again.";

/**
 * S-58: finish enrollment — the code must match the secret shown on the setup page.
 * Never replaces a secret that is already set: that would let anyone at an
 * unlocked screen move two-step to their own phone. Turning it off first asks
 * for the password.
 */
export async function setupTwoFactorAction(_prev: FormState, form: FormData): Promise<FormState> {
  return runAction(async () => {
    const user = await getCurrentUser();
    if (!user) redirect("/login");
    if (user.totpSecret) return { message: ALREADY_ON };
    const secret = str(form, "secret").trim().toUpperCase();
    const code = str(form, "code").trim();
    const step = secret ? matchTotpStep(secret, code) : null;
    if (step == null) {
      return { fieldErrors: { code: "That code does not match. Scan the QR again and enter the current code." } };
    }
    // N6: the enrolment code counts as used, so it can't also sign in.
    // The condition is in the update, so two parallel setups can't replace each other.
    const saved = await db.user.updateMany({
      where: { id: user.id, totpSecret: null },
      data: { totpSecret: encryptTotpSecret(secret), totpLastStep: step },
    });
    if (saved.count !== 1) return { message: ALREADY_ON };
    // Wrong codes against an earlier secret don't count against the new one.
    const { ip } = await requestMeta();
    await recordTwoStepSuccess(db, user.id, ip);
    revalidatePath("/account/two-step");
    return { ok: true, message: "Two-step sign-in is on. Your next sign-in will ask for a code." };
  });
}

/** S-58: turn two-step off again (password confirmation, so a brief unlocked screen is not enough). */
export async function disableTwoFactorAction(_prev: FormState, form: FormData): Promise<FormState> {
  return runAction(async () => {
    const user = await getCurrentUser();
    if (!user) redirect("/login");
    // Same count as the change-password form, so the two can't be used to double the guesses.
    const { ip } = await requestMeta();
    const key = passwordChangeAttemptEmail(user.email);
    if (await claimPasswordCheck(db, key, ip)) return { message: TOO_MANY_TRIES };
    const record = await db.user.findUnique({ where: { id: user.id } });
    if (!record || !(await verifyPassword(str(form, "password"), record.passwordHash))) {
      return { fieldErrors: { password: "That password is not right." } };
    }
    await db.loginAttempt.create({ data: { email: key, ip, success: true } });
    await db.user.update({ where: { id: user.id }, data: { totpSecret: null, totpLastStep: null } });
    revalidatePath("/account/two-step");
    return { ok: true, message: "Two-step sign-in is off." };
  });
}

/**
 * ERP adoption item 2 (hideable sidebar): remember the signed-in user's own
 * sidebar show/hide choice on their user record, so it survives reloads,
 * sign-ins and device changes (the ERP forgets it on reload). Called
 * fire-and-forget by the shell toggle; the (app) layout reads the value back
 * on the next full load. Signed out = nothing to save to, silently done.
 */
export async function setSidebarHiddenAction(hidden: boolean): Promise<void> {
  const user = await getCurrentUser();
  if (!user) return;
  await db.user.update({ where: { id: user.id }, data: { sidebarHidden: hidden } });
}
