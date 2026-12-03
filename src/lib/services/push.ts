// Web Push fan-out (Phase 3 P3-E, #64). The push twin of the email
// alert engine, with the same failure posture: fired AFTER the business
// transaction commits and NEVER throws — a dead push service is logged
// (error name only, never endpoint or key material) and the document
// stands.
//
// Privacy rules (settled, security-audit seat):
// - Payloads come only from buildPushPayload (section key + counts).
//   This module never reads a customer, an amount or a document to
//   build one — the feed supplies counts, nothing else.
// - Role matrix: a user is pushed a section only when that section is
//   present in their OWN notification feed — the feed already applies
//   the permission gates (approvals = approvers only, goods received =
//   everyone who can view). Collections has no feed section; the
//   Billing & Collections area is visible to every signed-in user
//   (its bell sections are ungated too), so any active opted-in user
//   may be pushed it. AR overdue and billings-due are never pushed.
// - Opt-in is the live subscription row itself: no live row, no push.
//   Turning phone alerts off REVOKES the row (revokedAt) — this app
//   never hard-deletes (src/lib/no-delete.ts), and a revoked row can
//   only come back by the user opting in again on that device.
// - Dead subscriptions (push service 404/410) are revoked on send.
//
// VAPID keys come from the environment only (VAPID_PUBLIC_KEY,
// VAPID_PRIVATE_KEY, VAPID_SUBJECT) — server-side, never committed,
// never logged. The pair is validated before first use by deriving
// the public key from the private key; a mismatch disables push.

import { createECDH } from "node:crypto";
import * as webpush from "web-push";
import { db } from "../db";
import { getNotifications } from "../notifications";
import { notificationUnreadTotal } from "../notification-types";
import { buildPushPayload, type PushSectionKey } from "../push-payload";

export type PushFanoutStatus = "sent" | "partial" | "failed" | "skipped" | "disabled";
export type PushFanoutResult = { status: PushFanoutStatus; sent: number; pruned: number; recipients: number };

export type PushSubscriptionInput = { endpoint: string; p256dh: string; auth: string };

/** Sends one payload to one subscription. Injectable for tests. */
export type PushSender = (sub: PushSubscriptionInput, payload: string) => Promise<void>;

type VapidConfig = { publicKey: string; privateKey: string; subject: string };

function base64UrlToBuffer(value: string): Buffer {
  return Buffer.from(value, "base64url");
}

/**
 * Derive the VAPID public key (uncompressed EC point, base64url) from
 * a base64url private key. Null when the private key is not a valid
 * P-256 scalar.
 */
export function deriveVapidPublicKey(privateKey: string): string | null {
  try {
    const ecdh = createECDH("prime256v1");
    ecdh.setPrivateKey(base64UrlToBuffer(privateKey));
    return ecdh.getPublicKey().toString("base64url");
  } catch {
    return null;
  }
}

/**
 * The configured VAPID pair, or null when push is not (validly) set
 * up: any value missing, or the public key does not match the private
 * key it is served with. A null here disables push silently — the
 * bell and every other channel keep working.
 */
export function readVapidConfig(env: NodeJS.ProcessEnv = process.env): VapidConfig | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  const subject = env.VAPID_SUBJECT?.trim();
  if (!publicKey || !privateKey || !subject) return null;
  if (deriveVapidPublicKey(privateKey) !== publicKey) return null;
  return { publicKey, privateKey, subject };
}

/** The public key the subscribe flow hands to the browser — null when push is off. */
export function vapidPublicKey(env: NodeJS.ProcessEnv = process.env): string | null {
  return readVapidConfig(env)?.publicKey ?? null;
}

function makeWebPushSender(vapid: VapidConfig): PushSender {
  return async (sub, payload) => {
    webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
    await webpush.sendNotification(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      payload,
      { TTL: 3600 },
    );
  };
}

/** Save (or refresh) this device's subscription for a user — the opt-in write. */
export async function savePushSubscription(userId: string, sub: PushSubscriptionInput): Promise<void> {
  await db.pushSubscription.upsert({
    where: { userId_endpoint: { userId, endpoint: sub.endpoint } },
    create: { userId, endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth },
    // Re-opting in on the same device revives its row with fresh keys.
    update: { p256dh: sub.p256dh, auth: sub.auth, revokedAt: null },
  });
}

/** Revoke this device's subscription for a user — the opt-out write. */
export async function revokePushSubscription(userId: string, endpoint: string): Promise<void> {
  await db.pushSubscription.updateMany({
    where: { userId, endpoint, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

/**
 * Whether THIS user holds a live (not revoked) row for an endpoint —
 * the server half of the bell toggle's on/off state (fix round F3).
 * The browser alone cannot answer it: its subscription says a device
 * is subscribed, never whose row is live for it.
 */
export async function hasLivePushSubscription(userId: string, endpoint: string): Promise<boolean> {
  const row = await db.pushSubscription.findFirst({
    where: { userId, endpoint, revokedAt: null },
    select: { id: true },
  });
  return row !== null;
}

/** Optional deps for notifyPushForSection. Callers pass none. */
export type PushFanoutDeps = {
  sender?: PushSender;
  env?: NodeJS.ProcessEnv;
  /** Clock override, for tests. Defaults to Date.now. */
  now?: () => number;
  /** Dedup-window override, for tests. Defaults to PUSH_COALESCE_WINDOW_MS. */
  coalesceWindowMs?: number;
};

/**
 * Finding 1652: the dedup window for push fan-outs, in milliseconds.
 * Five SECONDS — deliberately short. It exists to swallow the burst of
 * duplicate triggers one business event can fire (and double-click /
 * retry replays of it), never to suppress a genuinely new event: a
 * fan-out that starts five or more seconds after the previous one for
 * the same section always sends. Staff must not miss a real event
 * because an unrelated one happened a minute earlier, so this stays
 * in seconds, not minutes.
 */
export const PUSH_COALESCE_WINDOW_MS = 5_000;

/** The one in-flight fan-out per section (the single-flight slot). */
const pushInFlight = new Map<PushSectionKey, Promise<PushFanoutResult>>();
/** When the last fan-out per section STARTED (the dedup window anchor). */
const pushLastFanoutAt = new Map<PushSectionKey, number>();

/** Test-only: clear the coalescing state between test cases. */
export function resetPushCoalesceForTests(): void {
  pushInFlight.clear();
  pushLastFanoutAt.clear();
}

/**
 * Push one section event to every opted-in user who may see that
 * section. Called post-commit beside the email alert calls. Never
 * throws.
 *
 * Finding 1652 — coalescing: the fan-out itself carries no event
 * identity, so two triggers for the same section in the same moment
 * used to deliver the same counts-only event twice to every
 * subscription. This wrapper is the guard, and it is a single-flight
 * lock plus a dedup window, never check-then-act alone:
 * - a call that arrives while a fan-out for the same section is in
 *   flight JOINS that fan-out (same promise, same result) instead of
 *   starting a second one;
 * - a call that arrives within PUSH_COALESCE_WINDOW_MS of the previous
 *   fan-out's start for the same section is coalesced away (status
 *   "skipped", zero sends);
 * - sections never coalesce into each other, and a call after the
 *   window sends normally.
 * A "disabled" outcome (no valid VAPID pair) does NOT open a window:
 * push being off must not swallow the first event after it is fixed.
 */
export async function notifyPushForSection(
  section: PushSectionKey,
  deps: PushFanoutDeps = {},
): Promise<PushFanoutResult> {
  const inFlight = pushInFlight.get(section);
  if (inFlight) return inFlight;

  const now = deps.now ?? Date.now;
  const windowMs = deps.coalesceWindowMs ?? PUSH_COALESCE_WINDOW_MS;
  const startedAt = now();
  const last = pushLastFanoutAt.get(section);
  if (last !== undefined && startedAt - last < windowMs) {
    return { status: "skipped", sent: 0, pruned: 0, recipients: 0 };
  }
  pushLastFanoutAt.set(section, startedAt);

  const run = fanOutPushForSection(section, deps);
  pushInFlight.set(section, run);
  try {
    const result = await run;
    if (result.status === "disabled" && pushLastFanoutAt.get(section) === startedAt) {
      pushLastFanoutAt.delete(section);
    }
    return result;
  } finally {
    if (pushInFlight.get(section) === run) pushInFlight.delete(section);
  }
}

/** The fan-out itself, exactly as before the 1652 coalescing wrapper. */
async function fanOutPushForSection(
  section: PushSectionKey,
  deps: { sender?: PushSender; env?: NodeJS.ProcessEnv } = {},
): Promise<PushFanoutResult> {
  try {
    const vapid = readVapidConfig(deps.env ?? process.env);
    if (!vapid) return { status: "disabled", sent: 0, pruned: 0, recipients: 0 };
    const sender = deps.sender ?? makeWebPushSender(vapid);

    const rows = await db.pushSubscription.findMany({
      where: { revokedAt: null },
      include: {
        user: {
          select: { id: true, active: true, isAdmin: true, isApprover: true, isStaff: true, isViewer: true, canSeeCosts: true },
        },
      },
    });
    const byUser = new Map<string, { user: (typeof rows)[number]["user"]; subs: typeof rows }>();
    for (const row of rows) {
      const group = byUser.get(row.userId) ?? { user: row.user, subs: [] };
      group.subs.push(row);
      byUser.set(row.userId, group);
    }

    let sent = 0;
    let failed = 0;
    let pruned = 0;
    let recipients = 0;
    for (const { user, subs } of byUser.values()) {
      if (!user.active) continue;
      // The recipient's own feed is the role matrix AND the count
      // source — one source of truth, exactly like the bell.
      const feed = await getNotifications(user);
      let sectionCount: number | null = null;
      if (section === "collections") {
        // No feed section exists for collections; the area is visible
        // to every signed-in user, so an active opted-in user qualifies.
        sectionCount = 1;
      } else {
        const own = feed.find((s) => s.key === section);
        if (own) sectionCount = own.count;
      }
      if (sectionCount === null) continue; // section hidden from this user — never pushed
      recipients += 1;
      const payload = JSON.stringify(buildPushPayload(section, sectionCount, notificationUnreadTotal(feed)));
      for (const row of subs) {
        // Re-check the row is still live immediately before sending
        // (fix round F2): the rows were snapshotted at fan-out start,
        // and a user who turns phone alerts off mid-fan-out must not
        // receive this event on the device they just opted out.
        const live = await db.pushSubscription.findFirst({
          where: { id: row.id, revokedAt: null },
          select: { id: true },
        });
        if (!live) continue;
        try {
          await sender({ endpoint: row.endpoint, p256dh: row.p256dh, auth: row.auth }, payload);
          sent += 1;
        } catch (e) {
          const code = (e as { statusCode?: unknown } | null)?.statusCode;
          if (code === 404 || code === 410) {
            // The push service says this subscription is gone for
            // good — revoke it so later sends skip it.
            await db.pushSubscription
              .update({ where: { id: row.id }, data: { revokedAt: new Date() } })
              .catch(() => {});
            pruned += 1;
          } else {
            failed += 1;
          }
        }
      }
    }
    const status: PushFanoutStatus =
      sent === 0 && failed === 0 ? "skipped" : failed === 0 ? "sent" : sent === 0 ? "failed" : "partial";
    if (failed > 0) console.error(`[push] ${section} push: ${sent} sent, ${failed} failed, ${pruned} pruned.`);
    return { status, sent, pruned, recipients };
  } catch (e) {
    const name = e instanceof Error ? e.name : "Error";
    console.error(`[push] ${section} push failed name=${name}`);
    return { status: "failed", sent: 0, pruned: 0, recipients: 0 };
  }
}
