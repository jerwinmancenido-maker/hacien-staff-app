import type { TokenPurpose, User } from "@prisma/client";
import { z } from "zod";
import { db, isUniqueViolation, type Tx } from "../db";
import { API_BOT_EMAIL, isApiBotEmail } from "../api/bot-user";
import { writeAudit } from "../audit";
import { appUrl, getMailer } from "../mailer";
import { accountEmailHtml } from "../email-templates";
import { getSettingsSnapshot } from "../settings";
import { DEFAULT_SETTINGS } from "../settings/defaults";
import { emailIdentity, type EmailIdentity } from "../settings/identity";
import { hashPassword, verifyPassword } from "../auth/password";
import { clearTwoStepCount } from "../auth/rate-limit";
import { hashToken, randomToken } from "../auth/tokens";
import { lastRoleGuard, roleFlags, ROLES, type Role } from "../permissions";

export const userSchema = z.object({
  name: z.string().trim().min(1, "Name is required.").max(120),
  // S-70: job position, shown under Prepared by on prints. Empty = none.
  position: z.string().trim().max(120).optional().transform((v) => v || null),
  email: z.email("Enter a valid email.").trim().toLowerCase().max(191),
  roles: z.array(z.enum(ROLES as [Role, ...Role[]])).min(1, "Pick at least one role."),
  canSeeCosts: z.boolean(),
});
export type UserInput = z.infer<typeof userSchema>;

const TOKEN_TTL_MS: Record<TokenPurpose, number> = {
  RESET: 60 * 60 * 1000, // 1 hour
  INVITE: 7 * 24 * 60 * 60 * 1000, // 7 days
};

export class UserRuleError extends Error {}

export const DUPLICATE_EMAIL = "A user with this email already exists.";

/** Public fields safe to put in an audit diff. */
function auditable(u: User) {
  const { passwordHash: _p, ...rest } = u;
  void _p;
  return rest;
}

/** Lock all user rows so the last-admin/approver check can't race. */
async function lockUsers(tx: Tx) {
  await tx.$queryRaw`SELECT id FROM \`User\` FOR UPDATE`;
  return tx.user.findMany({ select: { id: true, active: true, isAdmin: true, isApprover: true, isStaff: true, isViewer: true } });
}

/** New single-use link. Older unused links of the same kind for this user stop working. */
export async function issueToken(tx: Tx, userId: string, purpose: TokenPurpose, now = new Date()): Promise<string> {
  const token = randomToken();
  // Marked used (never deleted) so only the newest link works.
  await tx.passwordResetToken.updateMany({ where: { userId, purpose, usedAt: null }, data: { usedAt: now } });
  await tx.passwordResetToken.create({
    data: { userId, purpose, tokenHash: hashToken(token), expiresAt: new Date(now.getTime() + TOKEN_TTL_MS[purpose]) },
  });
  return token;
}

/** Account emails carry the CURRENT company profile — never a pinned version. */
async function currentEmailIdentity(): Promise<EmailIdentity> {
  try {
    return emailIdentity((await getSettingsSnapshot()).settings);
  } catch {
    return emailIdentity(DEFAULT_SETTINGS);
  }
}

async function sendInvite(email: string, name: string, token: string) {
  const url = appUrl(`/reset-password?token=${token}`);
  const identity = await currentEmailIdentity();
  await getMailer().send({
    to: email,
    subject: `You're invited to the ${identity.shortName} staff app`,
    text: `Hi ${name},\n\nAn account was made for you in the ${identity.shortName} staff app.\nSet your password here (link works for 7 days):\n\n${url}\n`,
    html: accountEmailHtml({
      name,
      heading: `You're invited to the ${identity.shortName} staff app`,
      intro: `An account was made for you in the ${identity.shortName} staff app.`,
      buttonLabel: "Set your password",
      url,
      expiryLine: "This link works for 7 days.",
      ignoreNote: "If you weren't expecting this invite, ignore this email.",
    }, identity),
  });
}

export async function createUser(input: UserInput, actorId: string) {
  let created: { user: User; token: string };
  try {
    created = await db.$transaction(async (tx) => {
      const existing = await tx.user.findUnique({ where: { email: input.email } });
      if (existing) throw new UserRuleError(DUPLICATE_EMAIL);
      const user = await tx.user.create({
        data: { name: input.name, email: input.email, position: input.position ?? null, canSeeCosts: input.canSeeCosts, ...roleFlags(input.roles) },
      });
      await writeAudit(tx, { userId: actorId, entityType: "User", entityId: user.id, action: "create", after: auditable(user) });
      const token = await issueToken(tx, user.id, "INVITE");
      return { user, token };
    });
  } catch (e) {
    // Two admins adding the same email at once: the unique index catches the second.
    if (isUniqueViolation(e)) throw new UserRuleError(DUPLICATE_EMAIL);
    throw e;
  }
  const { user, token } = created;
  await sendInvite(user.email, user.name, token);
  return user;
}

export async function resendInvite(userId: string) {
  const user = await db.user.findUniqueOrThrow({ where: { id: userId } });
  if (user.email === API_BOT_EMAIL) throw new UserRuleError("The API bot can't be invited — it exists only so API keys have someone to act as.");
  const token = await db.$transaction((tx) => issueToken(tx, userId, "INVITE"));
  await sendInvite(user.email, user.name, token);
}

export async function updateUser(id: string, input: UserInput, actorId: string) {
  try {
    return await db.$transaction(async (tx) => {
      const all = await lockUsers(tx);
      const before = await tx.user.findUniqueOrThrow({ where: { id } });
      if (before.email === API_BOT_EMAIL) throw new UserRuleError("The API bot can't be edited — it exists only so API keys have someone to act as.");
      const flags = roleFlags(input.roles);
      const err = lastRoleGuard(all, id, { active: before.active, ...flags });
      if (err) throw new UserRuleError(err);
      const clash = await tx.user.findFirst({ where: { email: input.email, NOT: { id } } });
      if (clash) throw new UserRuleError(DUPLICATE_EMAIL);
      const after = await tx.user.update({
        where: { id },
        data: { name: input.name, email: input.email, position: input.position ?? null, canSeeCosts: input.canSeeCosts, ...flags },
      });
      await writeAudit(tx, { userId: actorId, entityType: "User", entityId: id, action: "update", before: auditable(before), after: auditable(after) });
      return after;
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new UserRuleError(DUPLICATE_EMAIL);
    throw e;
  }
}

/** Turn off (blocks login, revokes sessions) or turn back on. Never deletes. */
export async function setUserActive(id: string, active: boolean, actorId: string) {
  return db.$transaction(async (tx) => {
    const all = await lockUsers(tx);
    const before = await tx.user.findUniqueOrThrow({ where: { id } });
      if (before.email === API_BOT_EMAIL) throw new UserRuleError("The API bot can't be edited — it exists only so API keys have someone to act as.");
    if (before.active === active) return before;
    const err = lastRoleGuard(all, id, { ...before, active });
    if (err) throw new UserRuleError(err);
    const after = await tx.user.update({
      where: { id },
      data: { active, archivedAt: active ? null : new Date() },
    });
    if (!active) {
      await tx.session.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
    }
    await writeAudit(tx, {
      userId: actorId,
      entityType: "User",
      entityId: id,
      action: active ? "restore" : "archive",
      before: auditable(before),
      after: auditable(after),
    });
    return after;
  });
}

/** Sends a reset link if the email belongs to an active user. Caller shows the same message either way. */
export async function requestPasswordReset(email: string) {
  const normalized = email.trim().toLowerCase();
  // The API bot can never hold a password — no reset link is ever issued
  // for it (silent, like an unknown address; PR #185 Bugbot round 2).
  if (isApiBotEmail(normalized)) return;
  const user = await db.user.findUnique({ where: { email: normalized } });
  if (!user || !user.active) return;
  const token = await db.$transaction((tx) => issueToken(tx, user.id, "RESET"));
  const url = appUrl(`/reset-password?token=${token}`);
  const identity = await currentEmailIdentity();
  await getMailer().send({
    to: user.email,
    subject: `Reset your ${identity.shortName} password`,
    text: `Hi ${user.name},\n\nSomeone asked to reset your ${identity.shortName} staff app password.\nIf it was you, set a new one here (link works for 1 hour):\n\n${url}\n\nIf it wasn't you, ignore this email.\n`,
    html: accountEmailHtml({
      name: user.name,
      heading: "Reset your password",
      intro: `Someone asked to reset your ${identity.shortName} staff app password.`,
      buttonLabel: "Reset password",
      url,
      expiryLine: "This link works for 1 hour.",
      ignoreNote: "If it wasn't you, ignore this email — your password stays the same.",
    }, identity),
  });
}

/** Look up a usable token (not used, not expired, user active). */
export async function findValidToken(token: string) {
  if (!token) return null;
  const row = await db.passwordResetToken.findUnique({ where: { tokenHash: hashToken(token) }, include: { user: true } });
  if (!row || row.usedAt || row.expiresAt < new Date() || !row.user.active) return null;
  // An invite/reset token for the API bot (e.g. issued before these guards)
  // can never be redeemed — the bot must never gain a password.
  if (isApiBotEmail(row.user.email)) return null;
  return row;
}

/**
 * Signed-in password change. Wrong current password is refused.
 * Other sessions are revoked. The session matching currentTokenHash stays.
 */
export async function changePassword(userId: string, currentPassword: string, nextPassword: string, currentTokenHash: string | null) {
  const user = await db.user.findUnique({ where: { id: userId } });
  if (!user || !user.active) throw new UserRuleError("Sign in again.");
  const ok = await verifyPassword(currentPassword, user.passwordHash);
  if (!ok) throw new UserRuleError("That current password is wrong.");
  const passwordHash = await hashPassword(nextPassword);
  await db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { passwordHash } });
    await clearTwoStepCount(tx, userId);
    await tx.session.updateMany({
      where: {
        userId,
        revokedAt: null,
        ...(currentTokenHash ? { NOT: { tokenHash: currentTokenHash } } : {}),
      },
      data: { revokedAt: new Date() },
    });
    await writeAudit(tx, {
      userId,
      entityType: "User",
      entityId: userId,
      action: "update",
      before: null,
      after: { password: "changed" },
      diff: false,
    });
  });
}

export async function setPasswordWithToken(token: string, password: string): Promise<boolean> {
  const row = await findValidToken(token);
  if (!row) return false;
  const passwordHash = await hashPassword(password);
  await db.$transaction(async (tx) => {
    // Mark used first; the conditional update makes the token single-use under races.
    const used = await tx.passwordResetToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
    if (used.count !== 1) throw new UserRuleError("This link was already used.");
    await tx.user.update({ where: { id: row.userId }, data: { passwordHash } });
    // Whoever was guessing two-step codes with the old password is locked out.
    await clearTwoStepCount(tx, row.userId);
    // Changing the password signs out other sessions.
    await tx.session.updateMany({ where: { userId: row.userId, revokedAt: null }, data: { revokedAt: new Date() } });
    await writeAudit(tx, {
      userId: row.userId,
      entityType: "User",
      entityId: row.userId,
      action: "update",
      before: null,
      after: { password: row.purpose === "INVITE" ? "set from invite" : "reset" },
      diff: false,
    });
  });
  return true;
}
