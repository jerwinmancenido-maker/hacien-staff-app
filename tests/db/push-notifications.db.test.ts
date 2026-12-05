// Phase 3 P3-E (#64/#65): Web Push fan-out rules (MySQL).
//
// P1 Opt-in round-trip: save creates a live row; re-saving the same
//    device refreshes its keys; revoke stamps revokedAt; opting in
//    again revives the row (this app revokes, never hard-deletes).
// P2 Role matrix: an approvals push reaches approvers only — staff and
//    viewers are never sent it, even with a quote waiting. The payload
//    carries no record data: the fixture customer's name and the quote
//    number never appear in it.
// P3 Goods received pushes every role; a collection pushes every
//    ACTIVE opted-in user; an inactive user is never pushed.
// P4 A 410 from the push service revokes the dead row; a 500 leaves
//    the row live for the next event.
// P5 A VAPID pair that does not match disables push — zero sends.
//
// Sends are captured by an injected stub sender; the VAPID pair is a
// throwaway generated in-process for this run only.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateVAPIDKeys } from "web-push";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

import { db } from "@/lib/db";
import { getSettingsSnapshot } from "@/lib/settings";
import { getNotifications } from "@/lib/notifications";
import { notificationUnreadTotal } from "@/lib/notification-types";
import {
  notifyPushForSection,
  resetPushCoalesceForTests,
  revokePushSubscription,
  savePushSubscription,
  type PushSender,
} from "@/lib/services/push";
import { makeCustomer, makeSupplier, makeUser, tag } from "./fixtures";
import type { DocActor } from "@/lib/services/quotes";

const pair = generateVAPIDKeys();
const vapidEnv = {
  VAPID_PUBLIC_KEY: pair.publicKey,
  VAPID_PRIVATE_KEY: pair.privateKey,
  VAPID_SUBJECT: "mailto:push-tests@example.com",
} as unknown as NodeJS.ProcessEnv;

type SentPush = { endpoint: string; payload: string };
const endpoint = (label: string) => `https://push.example.com/${label}-${tag()}`;

/** The payload of the first push to a list already asserted non-empty. */
function firstPayload(list: SentPush[]): string {
  const first = list[0];
  if (!first) throw new Error("expected at least one sent push");
  return first.payload;
}

describe.skipIf(!env.hasDb)("Phase 3 P3-E push fan-out (MySQL)", () => {
  // Finding 1652: fan-outs coalesce per section for 5s — each case here
  // is its own event, so clear the coalescing state before each one.
  beforeEach(() => {
    resetPushCoalesceForTests();
  });

  let approver: DocActor;
  let staff: DocActor;
  let viewer: DocActor;
  let customerName: string;
  let quoteNumber: string;

  const sub = (label: string) => ({ endpoint: endpoint(label), p256dh: `pk-${tag()}`, auth: `au-${tag()}` });

  beforeAll(async () => {
    approver = await makeUser("costs"); // Admin + Approver
    staff = await makeUser("staff");
    viewer = await makeUser("viewer");
    const customer = await makeCustomer();
    customerName = customer.name;
    const snap = await getSettingsSnapshot();
    quoteNumber = `PUSHQ-${tag()}`;
    await db.quote.create({
      data: {
        number: quoteNumber,
        customerId: customer.id,
        date: new Date(),
        validUntil: new Date(),
        status: "DRAFT",
        approvalStatus: "PENDING",
        settingsVersionId: snap.versionId,
        withholding: [],
        createdById: approver.id,
        updatedById: approver.id,
      },
    });
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  it("P1: save / refresh / revoke / revive round-trip", async () => {
    const s = sub("roundtrip");
    await savePushSubscription(staff.id, s);
    let row = await db.pushSubscription.findUnique({
      where: { userId_endpoint: { userId: staff.id, endpoint: s.endpoint } },
    });
    expect(row?.revokedAt).toBeNull();
    expect(row?.p256dh).toBe(s.p256dh);

    const refreshed = { ...s, p256dh: `pk2-${tag()}`, auth: `au2-${tag()}` };
    await savePushSubscription(staff.id, refreshed);
    row = await db.pushSubscription.findUnique({
      where: { userId_endpoint: { userId: staff.id, endpoint: s.endpoint } },
    });
    expect(row?.p256dh).toBe(refreshed.p256dh);
    expect(await db.pushSubscription.count({ where: { userId: staff.id, endpoint: s.endpoint } })).toBe(1);

    await revokePushSubscription(staff.id, s.endpoint);
    row = await db.pushSubscription.findUnique({
      where: { userId_endpoint: { userId: staff.id, endpoint: s.endpoint } },
    });
    expect(row?.revokedAt).not.toBeNull();

    await savePushSubscription(staff.id, s);
    row = await db.pushSubscription.findUnique({
      where: { userId_endpoint: { userId: staff.id, endpoint: s.endpoint } },
    });
    expect(row?.revokedAt).toBeNull();
  });

  it("P2: approvals push reaches approvers only, with a data-free payload", async () => {
    const aSub = sub("approver");
    const sSub = sub("staff");
    const vSub = sub("viewer");
    await savePushSubscription(approver.id, aSub);
    await savePushSubscription(staff.id, sSub);
    await savePushSubscription(viewer.id, vSub);

    const sent: SentPush[] = [];
    const sender: PushSender = async (s, payload) => {
      sent.push({ endpoint: s.endpoint, payload });
    };
    const result = await notifyPushForSection("approvals", { sender, env: vapidEnv });

    const to = (e: string) => sent.filter((m) => m.endpoint === e);
    expect(to(aSub.endpoint)).toHaveLength(1);
    expect(to(sSub.endpoint)).toHaveLength(0);
    expect(to(vSub.endpoint)).toHaveLength(0);
    expect(result.recipients).toBeGreaterThanOrEqual(1);

    const payload = JSON.parse(firstPayload(to(aSub.endpoint))) as Record<string, unknown>;
    expect(payload.title).toBe("Waiting for approval");
    expect(payload.url).toBe("/quotes");
    expect(String(payload.body)).toMatch(/^\d+ approvals? waiting$/);
    const feed = await getNotifications({
      id: approver.id,
      active: true,
      isAdmin: true,
      isApprover: true,
      isStaff: false,
      isViewer: false,
      canSeeCosts: true,
    });
    expect(payload.badge).toBe(notificationUnreadTotal(feed));
    // Privacy by construction: no record data anywhere in the payload.
    expect(firstPayload(to(aSub.endpoint))).not.toContain(customerName);
    expect(firstPayload(to(aSub.endpoint))).not.toContain(quoteNumber);
  });

  it("P3: goods received pushes every role; collections pushes active users only", async () => {
    const snap = await getSettingsSnapshot();
    const supplier = await makeSupplier();
    const po = await db.purchaseOrder.create({
      data: {
        number: `PUSHPO-${tag()}`,
        supplierId: supplier.id,
        date: new Date(),
        settingsVersionId: snap.versionId,
        createdById: approver.id,
        updatedById: approver.id,
      },
    });
    await db.receivingReport.create({
      data: {
        number: `PUSHRR-${tag()}`,
        purchaseOrderId: po.id,
        receivedDate: new Date(),
        receivedById: staff.id,
        createdById: staff.id,
        status: "POSTED",
      },
    });

    const t = tag();
    const inactive = await db.user.create({
      data: { email: `inactive-push-${t}@test.example.com`, name: `Inactive Push ${t}`, isStaff: true, active: false },
    });
    const iSub = sub("inactive");
    await savePushSubscription(inactive.id, iSub);
    const sSub = sub("staff-goods");
    await savePushSubscription(staff.id, sSub);

    const sent: SentPush[] = [];
    const sender: PushSender = async (s, payload) => {
      sent.push({ endpoint: s.endpoint, payload });
    };

    await notifyPushForSection("goods-received", { sender, env: vapidEnv });
    const goodsToStaff = sent.filter((m) => m.endpoint === sSub.endpoint);
    expect(goodsToStaff).toHaveLength(1);
    expect(JSON.parse(firstPayload(goodsToStaff)).url).toBe("/receiving");
    expect(sent.filter((m) => m.endpoint === iSub.endpoint)).toHaveLength(0);

    sent.length = 0;
    await notifyPushForSection("collections", { sender, env: vapidEnv });
    expect(sent.filter((m) => m.endpoint === sSub.endpoint)).toHaveLength(1);
    expect(sent.filter((m) => m.endpoint === iSub.endpoint)).toHaveLength(0);
    const collPayload = JSON.parse(firstPayload(sent.filter((m) => m.endpoint === sSub.endpoint))) as Record<string, unknown>;
    expect(collPayload.title).toBe("Collection recorded");
    expect(collPayload.url).toBe("/billing/collections");
  });

  it("P4: a 410 revokes the dead row; a 500 leaves it live", async () => {
    const dead = await makeUser("costs");
    const flaky = await makeUser("costs");
    const dSub = sub("gone410");
    const fSub = sub("fail500");
    await savePushSubscription(dead.id, dSub);
    await savePushSubscription(flaky.id, fSub);

    const sender: PushSender = async (s) => {
      if (s.endpoint === dSub.endpoint) throw Object.assign(new Error("gone"), { statusCode: 410 });
      if (s.endpoint === fSub.endpoint) throw Object.assign(new Error("oops"), { statusCode: 500 });
    };
    const result = await notifyPushForSection("collections", { sender, env: vapidEnv });
    expect(result.pruned).toBe(1);

    const deadRow = await db.pushSubscription.findUnique({
      where: { userId_endpoint: { userId: dead.id, endpoint: dSub.endpoint } },
    });
    expect(deadRow?.revokedAt).not.toBeNull();
    const flakyRow = await db.pushSubscription.findUnique({
      where: { userId_endpoint: { userId: flaky.id, endpoint: fSub.endpoint } },
    });
    expect(flakyRow?.revokedAt).toBeNull();
  });

  it("P6: a device revoked mid-fan-out is skipped, not sent (fix round F2)", async () => {
    const user = await makeUser("costs");
    const devA = sub("midfanout-a");
    const devB = sub("midfanout-b");
    await savePushSubscription(user.id, devA);
    await savePushSubscription(user.id, devB);

    const sentTo: string[] = [];
    const sender: PushSender = async (s) => {
      sentTo.push(s.endpoint);
      if (sentTo.length === 1) {
        // The user turns phone alerts off on their OTHER device while
        // this fan-out is between sends (the row snapshot at fan-out
        // start already holds both devices).
        const other = s.endpoint === devA.endpoint ? devB.endpoint : devA.endpoint;
        await revokePushSubscription(user.id, other);
      }
    };
    await notifyPushForSection("collections", { sender, env: vapidEnv });

    const mine = sentTo.filter((e) => e === devA.endpoint || e === devB.endpoint);
    expect(mine).toHaveLength(1);
  });

  it("P5: a mismatched VAPID pair disables push — zero sends", async () => {
    const other = generateVAPIDKeys();
    const badEnv = {
      VAPID_PUBLIC_KEY: other.publicKey,
      VAPID_PRIVATE_KEY: pair.privateKey,
      VAPID_SUBJECT: "mailto:push-tests@example.com",
    } as unknown as NodeJS.ProcessEnv;
    let calls = 0;
    const sender: PushSender = async () => {
      calls += 1;
    };
    const result = await notifyPushForSection("collections", { sender, env: badEnv });
    expect(result.status).toBe("disabled");
    expect(calls).toBe(0);
  });
});
