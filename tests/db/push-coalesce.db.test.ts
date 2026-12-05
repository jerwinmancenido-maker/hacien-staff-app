// Step 5 task 2.2 (finding 1652): push fan-out coalescing (MySQL).
//
// Run 122 proved the defect with an injected counting sender: two
// concurrent notifyPushForSection fan-outs for the same section each
// delivered the same counts-only event, so every subscription got the
// same notification twice. Payloads are counts-only — the harm is
// duplicate staff notifications.
//
// The fix is single-flight + a short dedup window per section
// (PUSH_COALESCE_WINDOW_MS, 5 seconds): concurrent or near-simultaneous
// fan-outs for one section coalesce into one send; a fan-out that
// starts after the window still sends; different sections never
// coalesce into each other.
//
// These tests drive the clock through the injectable `now` dep so the
// window behaviour is exact, not sleep-based. Sends are captured by an
// injected counting sender; no live push service is touched.

import { afterAll, describe, expect, it, vi } from "vitest";
import { generateVAPIDKeys } from "web-push";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

import { db } from "@/lib/db";
import { getSettingsSnapshot } from "@/lib/settings";
import {
  notifyPushForSection,
  savePushSubscription,
  type PushSender,
} from "@/lib/services/push";
import { makeSupplier, makeUser, tag } from "./fixtures";

const pair = generateVAPIDKeys();
const vapidEnv = {
  VAPID_PUBLIC_KEY: pair.publicKey,
  VAPID_PRIVATE_KEY: pair.privateKey,
  VAPID_SUBJECT: "mailto:push-tests@example.com",
} as unknown as NodeJS.ProcessEnv;

// One fake clock for the whole file, advanced monotonically so each
// test can step clear of the previous test's dedup window.
let fakeNow = 1_700_000_000_000;
const now = () => fakeNow;
const WINDOW_MS = 5_000;
const deps = (sender: PushSender) => ({ sender, env: vapidEnv, now, coalesceWindowMs: WINDOW_MS });

describe.skipIf(!env.hasDb)("1652 push fan-out coalescing (MySQL)", () => {
  afterAll(async () => {
    await db.$disconnect();
  });

  it("C1: concurrent fan-outs for one section deliver exactly once per subscription", async () => {
    fakeNow += 60_000;
    const user = await makeUser("costs");
    const s = { endpoint: `https://push.example.com/c1-${tag()}`, p256dh: `pk-${tag()}`, auth: `au-${tag()}` };
    await savePushSubscription(user.id, s);
    const sent: string[] = [];
    const sender: PushSender = async (sub) => {
      // Hold each send open so the three fan-outs genuinely overlap.
      await new Promise((r) => setTimeout(r, 30));
      sent.push(sub.endpoint);
    };
    const results = await Promise.all([
      notifyPushForSection("collections", deps(sender)),
      notifyPushForSection("collections", deps(sender)),
      notifyPushForSection("collections", deps(sender)),
    ]);
    expect(sent.filter((e) => e === s.endpoint)).toHaveLength(1);
    // The coalesced callers share the single fan-out's outcome.
    expect(results[1]).toBe(results[0]);
    expect(results[2]).toBe(results[0]);
  });

  it("C2: a near-simultaneous repeat inside the window is coalesced; one after the window sends again", async () => {
    fakeNow += 60_000;
    const user = await makeUser("costs");
    const s = { endpoint: `https://push.example.com/c2-${tag()}`, p256dh: `pk-${tag()}`, auth: `au-${tag()}` };
    await savePushSubscription(user.id, s);
    const sent: string[] = [];
    const sender: PushSender = async (sub) => {
      sent.push(sub.endpoint);
    };
    const mine = () => sent.filter((e) => e === s.endpoint);

    const first = await notifyPushForSection("collections", deps(sender));
    expect(first.status).toBe("sent");
    expect(mine()).toHaveLength(1);

    // Same instant (well inside the 5s window): no second send.
    const repeat = await notifyPushForSection("collections", deps(sender));
    expect(repeat.status).toBe("skipped");
    expect(repeat.sent).toBe(0);
    expect(mine()).toHaveLength(1);

    // Still inside the window, just before it closes: no send.
    fakeNow += WINDOW_MS - 1;
    const lateRepeat = await notifyPushForSection("collections", deps(sender));
    expect(lateRepeat.status).toBe("skipped");
    expect(mine()).toHaveLength(1);

    // Past the window: a genuinely later event pushes again.
    fakeNow += 2;
    const later = await notifyPushForSection("collections", deps(sender));
    expect(later.status).toBe("sent");
    expect(mine()).toHaveLength(2);
  });

  it("C3: different sections do not coalesce into each other", async () => {
    fakeNow += 60_000;
    const user = await makeUser("costs");
    // Goods-received needs a posted receiving report in the feed, the
    // same fixture shape as the P3 case in push-notifications.
    const snap = await getSettingsSnapshot();
    const supplier = await makeSupplier();
    const po = await db.purchaseOrder.create({
      data: {
        number: `C1652PO-${tag()}`,
        supplierId: supplier.id,
        date: new Date(),
        settingsVersionId: snap.versionId,
        createdById: user.id,
        updatedById: user.id,
      },
    });
    await db.receivingReport.create({
      data: {
        number: `C1652RR-${tag()}`,
        purchaseOrderId: po.id,
        receivedDate: new Date(),
        receivedById: user.id,
        createdById: user.id,
        status: "POSTED",
      },
    });
    const s = { endpoint: `https://push.example.com/c3-${tag()}`, p256dh: `pk-${tag()}`, auth: `au-${tag()}` };
    await savePushSubscription(user.id, s);
    const sent: string[] = [];
    const sender: PushSender = async (sub, payload) => {
      await new Promise((r) => setTimeout(r, 20));
      sent.push(`${sub.endpoint}|${JSON.parse(payload).section as string}`);
    };
    await Promise.all([
      notifyPushForSection("collections", deps(sender)),
      notifyPushForSection("goods-received", deps(sender)),
      notifyPushForSection("collections", deps(sender)),
      notifyPushForSection("goods-received", deps(sender)),
    ]);
    expect(sent.filter((e) => e === `${s.endpoint}|collections`)).toHaveLength(1);
    expect(sent.filter((e) => e === `${s.endpoint}|goods-received`)).toHaveLength(1);
  });
});
