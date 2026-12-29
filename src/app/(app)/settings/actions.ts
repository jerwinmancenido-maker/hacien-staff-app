"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { API_BOT_EMAIL } from "@/lib/api/bot-user";
import { redirect } from "next/navigation";
import { requireActionPermission } from "@/lib/auth/current-user";
import { runAction } from "@/lib/actions";
import { ROLES, type Role } from "@/lib/permissions";
import { getSettingsSnapshot, saveSettings } from "@/lib/settings";
import { printSectionValueFromForm, settingsValueFromForm } from "@/lib/settings/form";
import { legacyClearDecision } from "@/lib/settings/quote-terms-migration";
import { writeAudit } from "@/lib/audit";
import { maskAccountLast4 } from "@/lib/print/account-number";
import { isSettingsKey, paymentTermPresetsSchema, settingsSections } from "@/lib/settings/schema";
import { saveWithholdingRates } from "@/lib/services/withholding";
import { saveBusiness, setBusinessActive } from "@/lib/services/businesses";
import { createUser, resendInvite, setUserActive, updateUser, userSchema } from "@/lib/services/users";
import { createApiKey, revokeApiKey } from "@/lib/api/keys-admin";
import { ApiError } from "@/lib/api/errors";
import { bool, formValues, str, zodFieldErrors, type FormState } from "@/lib/validation/forms";
import { clearUserSignature, saveUserSignature, SignatureError } from "@/lib/services/user-signature";

export async function saveSettingsAction(key: string, _prev: FormState, form: FormData): Promise<FormState> {
  const values = formValues(form);
  return runAction(async () => {
    const user = await requireActionPermission("manage_settings");
    if (!isSettingsKey(key)) return { message: "Unknown setting." };
    const baseVersionId = str(form, "baseVersionId");
    const value = settingsValueFromForm(key, (name) => {
      const all = form.getAll(name);
      const last = all[all.length - 1];
      return typeof last === "string" ? last : null;
    });
    const result = await saveSettings({ key, value, userId: user.id, baseVersionId });
    if (!result.ok) return { values, fieldErrors: result.fieldErrors, message: "Fix the fields marked below." };
    if (key === "quotes") {
      // PR 7 review fix: the first quotes save after the O4 relocation
      // makes the new home authoritative — when the save supersedes
      // the legacy print leaf, clear that leaf in the same change, so
      // a cleared home can never silently resurrect the old text (see
      // legacyClearDecision for the exact rule; a genuine conflict is
      // left for the operator migration). Best-effort: the quotes
      // save has landed either way, and a lost race just leaves the
      // fallback feeding prints until the next quotes save retries.
      const asTerms = (v: unknown): string => {
        const t = (v as { quoteTerms?: unknown } | null)?.quoteTerms;
        return typeof t === "string" ? t : "";
      };
      const snap = await getSettingsSnapshot();
      const legacyText = snap.settings.print.quoteTerms ?? "";
      // Delta re-review Minor: on a NO-OP save (result.changed false),
      // result.version is the latest stored version, whose before/after
      // belong to whatever section changed last — not to this quotes
      // value. A no-op means the home did not move, so read both sides
      // from the fresh snapshot on that path; a genuine home/legacy
      // conflict then survives a no-op save untouched.
      const currentHome = snap.settings.quotes.quoteTerms ?? "";
      const homeBefore = result.changed ? asTerms(result.version.before) : currentHome;
      const homeAfter = result.changed ? asTerms(result.version.after) : currentHome;
      if (legacyClearDecision({ legacyText, homeBefore, homeAfter })) {
        await saveSettings({
          key: "print",
          value: { ...snap.settings.print, quoteTerms: "" },
          userId: user.id,
          baseVersionId: snap.versionId,
        }).catch(() => undefined);
      }
    }
    revalidatePath("/", "layout");
    return { ok: true, message: result.changed ? `Saved as version ${result.version.version}. New documents use it from now on.` : "Nothing changed." };
  }, values);
}

/** Saves company letterhead + print options (and optional logo upload) as sequential settings versions. */
export async function savePrintCompanyAction(_prev: FormState, form: FormData): Promise<FormState> {
  const values = formValues(form);
  return runAction(async () => {
    const user = await requireActionPermission("manage_settings");
    let baseVersionId = str(form, "baseVersionId");
    const get = (name: string) => {
      const all = form.getAll(name);
      const last = all[all.length - 1];
      return typeof last === "string" ? last : null;
    };

    let logoStorageKey = get("logoStorageKey") ?? "";
    // F12: an explicit remove clears the saved logo; a new upload in the
    // same save still wins (the upload block below runs after this).
    if (get("removeLogo") === "1") logoStorageKey = "";
    const logo = form.get("logo");
    if (logo && typeof logo !== "string" && "arrayBuffer" in logo && logo.size > 0) {
      const { sniffLogoMime } = await import("@/lib/print/logo-sniff");
      const { newStorageKey, saveFile, discardUnreferencedFile } = await import("@/lib/business-docs/storage");
      const { uploadMaxBytes } = await import("@/lib/business-docs/sniff");
      const bytes = new Uint8Array(await logo.arrayBuffer());
      if (bytes.byteLength > uploadMaxBytes()) {
        return { values, fieldErrors: { logo: `The file is too big. The limit is ${Math.round(uploadMaxBytes() / 1024 / 1024)} MB.` }, message: "Fix the fields marked below." };
      }
      if (!sniffLogoMime(bytes.subarray(0, 16))) {
        return { values, fieldErrors: { logo: "Upload a PNG, JPEG or WebP logo." }, message: "Fix the fields marked below." };
      }
      const key = newStorageKey();
      try {
        await saveFile(key, bytes);
        logoStorageKey = key;
      } catch (err) {
        await discardUnreferencedFile(key);
        throw err;
      }
    }

    // PR 7: the print value is built against the stored section, so a
    // field the form no longer posts (the relocated quoteTerms leaf;
    // an unrevealed account's full number) is preserved, never wiped.
    const snap = await getSettingsSnapshot();

    const companyValue = {
      ...(settingsValueFromForm("company", get) as Record<string, unknown>),
      logoStorageKey,
    };
    const printValue = printSectionValueFromForm(get, snap.settings.print);

    // PR 7 scenario-hunt fix (1g): validate BOTH sections before
    // committing either. The two saves are separate transactions, so
    // validating only at save time let a print-side validation error
    // land AFTER the company half had already committed — a silent
    // partial save whose retry then died on the version pin the
    // first half had moved. The schemas and error mapping are the
    // service's own, so the errors shown are identical; the saves
    // below re-validate as before (a conflict can still occur, and
    // is reported as one).
    const companyCheck = settingsSections.company.safeParse(companyValue);
    if (!companyCheck.success) {
      return { values, fieldErrors: zodFieldErrors(companyCheck.error), message: "Fix the fields marked below." };
    }
    const printCheck = settingsSections.print.safeParse(printValue);
    if (!printCheck.success) {
      return { values, fieldErrors: zodFieldErrors(printCheck.error), message: "Fix the fields marked below." };
    }

    const companyResult = await saveSettings({ key: "company", value: companyValue, userId: user.id, baseVersionId });
    if (!companyResult.ok) return { values, fieldErrors: companyResult.fieldErrors, message: "Fix the fields marked below." };
    baseVersionId = companyResult.version.id;

    const printResult = await saveSettings({ key: "print", value: printValue, userId: user.id, baseVersionId });
    if (!printResult.ok) return { values, fieldErrors: printResult.fieldErrors, message: "Fix the fields marked below." };

    revalidatePath("/", "layout");
    const changed = companyResult.changed || printResult.changed;
    return {
      ok: true,
      message: changed
        ? `Saved as version ${printResult.version.version}. New documents use it from now on.`
        : "Nothing changed.",
    };
  }, values);
}

/**
 * ERP adoption item 10: save the payment-term presets. Presets live in the
 * settings "lists" section alongside the plain payment-terms options; this
 * action swaps only the presets, keeping the rest of the section as-is.
 * The save goes through saveSettings, so it is versioned and audited like
 * every other settings change. Presets are never deleted — untick Active.
 */
export async function savePaymentTermPresetsAction(_prev: FormState, form: FormData): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("manage_settings");
    let rows: unknown;
    try {
      rows = JSON.parse(str(form, "rows"));
    } catch {
      return { message: "Couldn't read the table. Reload the page and try again." };
    }
    const parsed = paymentTermPresetsSchema.safeParse(rows);
    if (!parsed.success) {
      const fieldErrors: Record<string, string> = {};
      for (const issue of parsed.error.issues) fieldErrors[issue.path.join(".") || "_"] ??= issue.message;
      return { fieldErrors, message: fieldErrors._ ?? "Fix the rows marked below." };
    }
    const snap = await getSettingsSnapshot();
    const result = await saveSettings({
      key: "lists",
      value: { ...snap.settings.lists, paymentTermPresets: parsed.data },
      userId: user.id,
      baseVersionId: str(form, "baseVersionId"),
    });
    if (!result.ok) return { fieldErrors: result.fieldErrors, message: "Fix the fields marked below." };
    revalidatePath("/settings");
    return {
      ok: true,
      message: result.changed
        ? `Saved as version ${result.version.version}. New documents use it from now on.`
        : "Nothing changed.",
    };
  });
}

/**
 * PR 7 (plan §4): reveal one stored full receiving-account number to a
 * settings manager, on demand. The number itself never rides the
 * settings page payload — the form holds only the masked form — so
 * this action is the single path that returns it, and every reveal is
 * audit-logged (who, when, which account — named by bank/provider and
 * last 4; the number itself is never written to the log).
 */
export async function revealAccountNumberAction(kind: "banks" | "eWallets", index: number): Promise<string | null> {
  const user = await requireActionPermission("manage_settings");
  const snap = await getSettingsSnapshot();
  const row = snap.settings.print[kind][index];
  const full = (row?.accountNumberFull ?? "").trim();
  if (!row || !full) return null;
  const label = kind === "banks" ? (row as { bankName: string }).bankName : (row as { provider: string }).provider;
  await writeAudit(db, {
    userId: user.id,
    entityType: "Settings",
    entityId: snap.versionId,
    action: "reveal",
    after: {
      field: `print.${kind}.${index}.accountNumberFull`,
      account: `${label} ${maskAccountLast4((row.accountLast4 ?? "").trim())}`,
    },
    diff: false,
  });
  return full;
}

export async function saveWithholdingAction(_prev: FormState, form: FormData): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("manage_settings");
    let rows: unknown;
    try {
      rows = JSON.parse(str(form, "rows"));
    } catch {
      return { message: "Couldn't read the table. Reload the page and try again." };
    }
    const result = await saveWithholdingRates(rows, user.id, str(form, "baseVersionId"));
    if (!result.ok) return { fieldErrors: result.fieldErrors, message: result.fieldErrors._ ?? "Fix the rows marked below." };
    revalidatePath("/settings");
    return { ok: true, message: result.changed ? `Saved as version ${result.version}. New quotes use these rates from now on.` : "Nothing changed." };
  });
}

/** S-70: optional signature image from the user form. Returns a field error, if any. */
async function maybeSaveSignature(userId: string, form: FormData, actorId: string): Promise<string | null> {
  const file = form.get("signature");
  if (!(file instanceof File) || file.size === 0) return null;
  try {
    await saveUserSignature(userId, { name: file.name, size: file.size, bytes: new Uint8Array(await file.arrayBuffer()) }, actorId);
    return null;
  } catch (e) {
    return e instanceof SignatureError ? e.message : "Couldn't save the signature image. Try again.";
  }
}

function userInput(form: FormData) {
  return userSchema.safeParse({
    name: str(form, "name"),
    email: str(form, "email"),
    roles: form.getAll("roles").filter((r): r is Role => typeof r === "string" && (ROLES as string[]).includes(r)),
    position: str(form, "position") || undefined,
    canSeeCosts: bool(form, "canSeeCosts"),
  });
}

export async function createUserAction(_prev: FormState, form: FormData): Promise<FormState> {
  const values = formValues(form);
  let createdId: string | null = null;
  const result = await runAction(async () => {
    const actor = await requireActionPermission("manage_users");
    const parsed = userInput(form);
    if (!parsed.success) return { values, fieldErrors: zodFieldErrors(parsed.error) };
    const user = await createUser(parsed.data, actor.id);
    createdId = user.id;
    const sigErr = await maybeSaveSignature(user.id, form, actor.id);
    if (sigErr) return { values, fieldErrors: { signature: sigErr } };
    revalidatePath("/settings");
    return { ok: true };
  }, values);
  if (createdId) redirect(`/settings/users/${createdId}?invited=1`);
  return result;
}

export async function updateUserAction(id: string, _prev: FormState, form: FormData): Promise<FormState> {
  const values = formValues(form);
  return runAction(async () => {
    const actor = await requireActionPermission("manage_users");
    const parsed = userInput(form);
    if (!parsed.success) return { values, fieldErrors: zodFieldErrors(parsed.error) };
    await updateUser(id, parsed.data, actor.id);
    // F12: an explicit remove clears the saved signature; a new upload in
    // the same save still wins (maybeSaveSignature runs after this).
    if (str(form, "removeSignature") === "1") await clearUserSignature(id, actor.id);
    const sigErr = await maybeSaveSignature(id, form, actor.id);
    if (sigErr) return { values, fieldErrors: { signature: sigErr } };
    revalidatePath("/settings");
    revalidatePath(`/settings/users/${id}`);
    return { ok: true, message: "Saved." };
  }, values);
}

export async function setUserActiveAction(id: string, active: boolean): Promise<FormState> {
  return runAction(async () => {
    const actor = await requireActionPermission("manage_users");
    await setUserActive(id, active, actor.id);
    revalidatePath("/settings");
    revalidatePath(`/settings/users/${id}`);
    return { ok: true };
  });
}

/** S-58: Admin clears a user's two-step secret (lost authenticator). The user re-enrolls from Two-step sign-in. */
export async function resetTwoFactorAction(id: string): Promise<FormState> {
  return runAction(async () => {
    await requireActionPermission("manage_users");
    const target = await db.user.findUnique({ where: { id }, select: { email: true } });
    if (target?.email === API_BOT_EMAIL) return { message: "The API bot can't be changed — it exists only so API keys have someone to act as." };
    await db.user.update({ where: { id }, data: { totpSecret: null, totpLastStep: null } });
    revalidatePath("/settings");
    revalidatePath(`/settings/users/${id}`);
    return { ok: true, message: "Two-step sign-in reset. The user can enroll again." };
  });
}

/** S-58: Admin records that user access was reviewed today (who can sign in, and with which roles). */
export async function markAccessReviewedAction(): Promise<FormState> {
  return runAction(async () => {
    const actor = await requireActionPermission("manage_settings");
    await db.accessReview.create({ data: { reviewedById: actor.id } });
    revalidatePath("/settings");
    return { ok: true, message: "Access review recorded for today." };
  });
}

export async function resendInviteAction(id: string): Promise<FormState> {
  return runAction(async () => {
    await requireActionPermission("manage_users");
    await resendInvite(id);
    return { ok: true, message: "Invite sent." };
  });
}

export type CreateApiKeyState = FormState & { token?: string; keyPrefix?: string };

const EXPIRY_DAYS: Record<string, number | null> = {
  none: null,
  "30": 30,
  "90": 90,
  "365": 365,
};

/** REQ-API-001 PR-B: create a /api/v1 key. The raw key is returned once, in this response only. */
export async function createApiKeyAction(_prev: CreateApiKeyState, form: FormData): Promise<CreateApiKeyState> {
  const values = formValues(form);
  try {
    return await runAction(async () => {
      const user = await requireActionPermission("manage_settings");
      const days = EXPIRY_DAYS[str(form, "expiry")] ?? null;
      const expiresAt = days ? new Date(Date.now() + days * 24 * 60 * 60 * 1000) : null;
      try {
        const made = await createApiKey({
          name: str(form, "name"),
          scopes: form.getAll("scopes").filter((v): v is string => typeof v === "string"),
          expiresAt,
          actorId: user.id,
        });
        revalidatePath("/settings");
        return { ok: true, message: "API key created. Copy it now — it will not be shown again.", token: made.token, keyPrefix: made.keyPrefix };
      } catch (e) {
        if (e instanceof ApiError) return { values, message: e.message };
        throw e;
      }
    }, values);
  } catch (e) {
    if (e instanceof ApiError) return { values, message: e.message };
    throw e;
  }
}

/** REQ-API-001 PR-B: revoke a /api/v1 key (immediate; the row is kept, never deleted). */
export async function revokeApiKeyAction(id: string): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("manage_settings");
    await revokeApiKey({ id, actorId: user.id });
    revalidatePath("/settings");
    return { ok: true, message: "API key revoked. It stops working immediately." };
  });
}

/** Businesses catalogue (Reconciliation Plan 2026-11-19): add / rename. */
export async function saveBusinessAction(_prev: FormState, form: FormData): Promise<FormState> {
  const values = formValues(form);
  return runAction(async () => {
    const user = await requireActionPermission("manage_settings");
    const id = str(form, "id");
    const row = await saveBusiness(
      { id: id || undefined, name: str(form, "name"), shortLabel: str(form, "shortLabel") },
      user,
    );
    revalidatePath("/settings", "page");
    return { ok: true, message: id ? `Saved ${row.name}.` : `Added ${row.name}. It can now be picked on new quotes.` };
  }, values);
}

/** Businesses catalogue: switch off / on (never a delete). */
export async function setBusinessActiveAction(_prev: FormState, form: FormData): Promise<FormState> {
  const values = formValues(form);
  return runAction(async () => {
    const user = await requireActionPermission("manage_settings");
    const id = str(form, "id");
    const active = bool(form, "active");
    await setBusinessActive(id, active, user);
    revalidatePath("/settings", "page");
    return { ok: true, message: active ? "Switched on." : "Switched off. Existing records keep the label." };
  }, values);
}
