"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { runAction } from "@/lib/actions";
import { getCurrentUser } from "@/lib/auth/current-user";
import { verifyPassword } from "@/lib/auth/password";
import { encryptTotpSecret, matchTotpStep } from "@/lib/auth/totp";
import { str, type FormState } from "@/lib/validation/forms";

/** S-58: finish enrollment — the code must match the secret shown on the setup page. */
export async function setupTwoFactorAction(_prev: FormState, form: FormData): Promise<FormState> {
  return runAction(async () => {
    const user = await getCurrentUser();
    if (!user) redirect("/login");
    const secret = str(form, "secret").trim().toUpperCase();
    const code = str(form, "code").trim();
    const step = secret ? matchTotpStep(secret, code) : null;
    if (step == null) {
      return { fieldErrors: { code: "That code does not match. Scan the QR again and enter the current code." } };
    }
    // N6: the enrolment code counts as used, so it can't also sign in.
    await db.user.update({ where: { id: user.id }, data: { totpSecret: encryptTotpSecret(secret), totpLastStep: step } });
    revalidatePath("/account/two-step");
    return { ok: true, message: "Two-step sign-in is on. Your next sign-in will ask for a code." };
  });
}

/** S-58: turn two-step off again (password confirmation, so a brief unlocked screen is not enough). */
export async function disableTwoFactorAction(_prev: FormState, form: FormData): Promise<FormState> {
  return runAction(async () => {
    const user = await getCurrentUser();
    if (!user) redirect("/login");
    const record = await db.user.findUnique({ where: { id: user.id } });
    if (!record || !(await verifyPassword(str(form, "password"), record.passwordHash))) {
      return { fieldErrors: { password: "That password is not right." } };
    }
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
