// Finding 1651 (Step 5 task 2.1) — claim-first order-text dedup against
// real MySQL (TEST_DATABASE_URL): the OrderTextSent.eventKey unique
// constraint is the single decision point, so concurrent claims for the
// same event yield exactly one winner, and a released claim can be
// claimed again (failed-send retry path).

import { describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

import { db } from "@/lib/db";
import {
  prismaOrderTextDedup,
  sendOrderText,
  type OrderTextSettings,
} from "@/lib/messaging/order-texts";

const ON: OrderTextSettings = {
  orderTextsEnabled: true,
  orderConfirmed: true,
  orderDelivered: true,
  orderPayment: true,
};

const recipient = {
  customerName: "Juan Dela Cruz",
  orderTextUpdates: true,
  contactName: "Juan Dela Cruz",
  contactPhone: "09171234567",
};

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
}

describe.skipIf(!env.hasDb)("order text claim-first dedup (DB, finding 1651)", () => {
  it("8 concurrent claims for one event produce exactly one winner", async () => {
    const sourceId = uniq("claim-src");
    const eventKey = `confirmed:${sourceId}`;
    const input = { eventKey, kind: "confirmed" as const, salesOrderId: "so-claim-test", sourceId };
    const results = await Promise.all(Array.from({ length: 8 }, () => prismaOrderTextDedup.claim(input)));
    expect(results.filter(Boolean)).toHaveLength(1);
    const rows = await db.orderTextSent.count({ where: { eventKey } });
    expect(rows).toBe(1);
    const row = await db.orderTextSent.findUnique({ where: { eventKey } });
    expect(row?.state).toBe("claimed");
  });

  it("an expired claim can be taken over exactly once; a live claim cannot", async () => {
    const sourceId = uniq("expire-src");
    const eventKey = `delivered:${sourceId}`;
    const input = { eventKey, kind: "delivered" as const, salesOrderId: "so-claim-test", sourceId };
    expect(await prismaOrderTextDedup.claim(input)).not.toBeNull();
    expect(await prismaOrderTextDedup.claim(input)).toBeNull();
    // Age the claim past the TTL, as a crashed process would leave it.
    await db.orderTextSent.updateMany({
      where: { eventKey },
      data: { claimedAt: new Date(Date.now() - 11 * 60 * 1000) },
    });
    const takeovers = await Promise.all([
      prismaOrderTextDedup.claim(input),
      prismaOrderTextDedup.claim(input),
      prismaOrderTextDedup.claim(input),
    ]);
    expect(takeovers.filter(Boolean)).toHaveLength(1);
  });

  it("8 concurrent sendOrderText triggers produce exactly one provider send", async () => {
    const sourceId = uniq("send-src");
    const eventKey = `confirmed:${sourceId}`;
    let sends = 0;
    const send = async () => {
      sends += 1;
      await new Promise((r) => setTimeout(r, 25));
      return { ok: true as const, status: "sent" as const, logId: `log-${sends}` };
    };
    const outcomes = await Promise.all(
      Array.from({ length: 8 }, () =>
        sendOrderText(
          {
            kind: "confirmed",
            salesOrderNumber: "SO-TEST-1",
            salesOrderId: "so-claim-test",
            sourceId,
            recipient,
          },
          { settings: ON, send },
        ),
      ),
    );
    expect(sends).toBe(1);
    expect(outcomes.filter((o) => o.status === "sent")).toHaveLength(1);
    expect(outcomes.filter((o) => o.status === "skipped")).toHaveLength(7);
    const row = await db.orderTextSent.findUnique({ where: { eventKey } });
    expect(row?.state).toBe("sent");
  });

  it("a failed send releases the DB claim, so a retry sends once", async () => {
    const sourceId = uniq("retry-src");
    const eventKey = `payment:${sourceId}`;
    const input = {
      kind: "payment" as const,
      salesOrderNumber: "SO-TEST-1",
      salesOrderId: "so-claim-test",
      sourceId,
      recipient,
    };
    let attempts = 0;
    const flakySend = async () => {
      attempts += 1;
      if (attempts === 1) {
        return { ok: false as const, status: "failed" as const, error: "Provider down.", logId: "log-fail" };
      }
      return { ok: true as const, status: "sent" as const, logId: `log-${attempts}` };
    };
    expect(await sendOrderText(input, { settings: ON, send: flakySend })).toMatchObject({ status: "failed" });
    // Claim released by state (never hard-deleted): the row stays, claimable again.
    const afterFail = await db.orderTextSent.findUnique({ where: { eventKey } });
    expect(afterFail?.state).toBe("released");
    expect(await sendOrderText(input, { settings: ON, send: flakySend })).toMatchObject({ status: "sent" });
    expect(await sendOrderText(input, { settings: ON, send: flakySend })).toMatchObject({ status: "skipped" });
    expect(attempts).toBe(2);
    const afterSent = await db.orderTextSent.findUnique({ where: { eventKey } });
    expect(afterSent?.state).toBe("sent");
  });

  it("stale owner's release cannot flip the new owner's live claim (release leg, fix round)", async () => {
    const sourceId = uniq("stale-rel-src");
    const eventKey = `confirmed:${sourceId}`;
    const input = { eventKey, kind: "confirmed" as const, salesOrderId: "so-claim-test", sourceId };
    // A claimed long ago; its provider call hung past the TTL. The row's
    // stamp is exactly A's stamp — only time has passed.
    const stampA = new Date(Date.now() - 11 * 60 * 1000);
    await db.orderTextSent.create({
      data: { eventKey, kind: "confirmed", salesOrderId: "so-claim-test", sourceId, state: "claimed", claimedAt: stampA },
    });
    // B takes over the expired claim and is in flight.
    const stampB = await prismaOrderTextDedup.claim(input);
    expect(stampB).toBeInstanceOf(Date);
    expect(stampB?.getTime()).not.toBe(stampA.getTime());
    // A's send finally fails and A's stale release fires. Fenced: it must
    // NOT flip B's live claim to released.
    await prismaOrderTextDedup.release(eventKey, stampA);
    const afterRelease = await db.orderTextSent.findUnique({ where: { eventKey } });
    expect(afterRelease?.state).toBe("claimed");
    expect(afterRelease?.claimedAt?.getTime()).toBe(stampB?.getTime());
    // A third trigger C cannot claim while B holds the claim: no duplicate.
    expect(await prismaOrderTextDedup.claim(input)).toBeNull();
    // B confirms: exactly one effective send path, final state sent.
    await prismaOrderTextDedup.confirm(eventKey, stampB as Date);
    const afterConfirm = await db.orderTextSent.findUnique({ where: { eventKey } });
    expect(afterConfirm?.state).toBe("sent");
  });

  it("stale owner's confirm cannot flip the new owner's claim; a later retry still sends (confirm leg, fix round)", async () => {
    const sourceId = uniq("stale-conf-src");
    const eventKey = `delivered:${sourceId}`;
    const input = { eventKey, kind: "delivered" as const, salesOrderId: "so-claim-test", sourceId };
    // A's send actually succeeded but A is slow to confirm; past the TTL.
    const stampA = new Date(Date.now() - 11 * 60 * 1000);
    await db.orderTextSent.create({
      data: { eventKey, kind: "delivered", salesOrderId: "so-claim-test", sourceId, state: "claimed", claimedAt: stampA },
    });
    // B takes over and is in flight.
    const stampB = await prismaOrderTextDedup.claim(input);
    expect(stampB).toBeInstanceOf(Date);
    // A's stale confirm fires. Fenced: B's live claim must stay claimed —
    // if it flipped to sent, B's result would be discarded and, on B's
    // failure, no retry could ever fire (a lost confirmation text).
    await prismaOrderTextDedup.confirm(eventKey, stampA);
    const afterConfirm = await db.orderTextSent.findUnique({ where: { eventKey } });
    expect(afterConfirm?.state).toBe("claimed");
    expect(afterConfirm?.claimedAt?.getTime()).toBe(stampB?.getTime());
    // B's send fails: B releases its own claim, and a retry CAN claim.
    await prismaOrderTextDedup.release(eventKey, stampB as Date);
    const afterRelease = await db.orderTextSent.findUnique({ where: { eventKey } });
    expect(afterRelease?.state).toBe("released");
    const stampC = await prismaOrderTextDedup.claim(input);
    expect(stampC).toBeInstanceOf(Date);
    await prismaOrderTextDedup.confirm(eventKey, stampC as Date);
    const final = await db.orderTextSent.findUnique({ where: { eventKey } });
    expect(final?.state).toBe("sent");
  });

  it("takeover keys on claimedAt, not on createdAt/updatedAt touches (fix round)", async () => {
    // Row touched just now (fresh createdAt) but its claim stamp is past
    // the TTL: still takeable — claimedAt is the claim-generation clock.
    const sourceId1 = uniq("clock-src");
    const eventKey1 = `confirmed:${sourceId1}`;
    await db.orderTextSent.create({
      data: {
        eventKey: eventKey1,
        kind: "confirmed",
        salesOrderId: "so-claim-test",
        sourceId: sourceId1,
        state: "claimed",
        createdAt: new Date(),
        claimedAt: new Date(Date.now() - 11 * 60 * 1000),
      },
    });
    expect(
      await prismaOrderTextDedup.claim({ eventKey: eventKey1, kind: "confirmed", salesOrderId: "so-claim-test", sourceId: sourceId1 }),
    ).not.toBeNull();
    // Fresh claim stamp but an old createdAt: NOT takeable.
    const sourceId2 = uniq("clock-src");
    const eventKey2 = `confirmed:${sourceId2}`;
    await db.orderTextSent.create({
      data: {
        eventKey: eventKey2,
        kind: "confirmed",
        salesOrderId: "so-claim-test",
        sourceId: sourceId2,
        state: "claimed",
        createdAt: new Date(Date.now() - 11 * 60 * 1000),
        claimedAt: new Date(),
      },
    });
    expect(
      await prismaOrderTextDedup.claim({ eventKey: eventKey2, kind: "confirmed", salesOrderId: "so-claim-test", sourceId: sourceId2 }),
    ).toBeNull();
  });

  it("a legacy row with NULL claimedAt counts as expired and is takeable (fix round)", async () => {
    const sourceId = uniq("legacy-src");
    const eventKey = `payment:${sourceId}`;
    await db.orderTextSent.create({
      data: {
        eventKey,
        kind: "payment",
        salesOrderId: "so-claim-test",
        sourceId,
        state: "claimed",
        claimedAt: null,
        createdAt: new Date(),
      },
    });
    const stamp = await prismaOrderTextDedup.claim({
      eventKey,
      kind: "payment",
      salesOrderId: "so-claim-test",
      sourceId,
    });
    expect(stamp).toBeInstanceOf(Date);
    const row = await db.orderTextSent.findUnique({ where: { eventKey } });
    expect(row?.state).toBe("claimed");
    expect(row?.claimedAt?.getTime()).toBe(stamp?.getTime());
  });
});
