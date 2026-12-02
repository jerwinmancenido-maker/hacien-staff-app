// Phase 3 fix round (F3): the server half of the phone-alerts
// toggle's state — hasLivePushSubscription (MySQL).
//
// The toggle reconciles its on/off state with this read: true only
// when the SIGNED-IN user holds a live (revokedAt null) row for the
// endpoint. A revoked row, another user's row on the same endpoint,
// and an unknown endpoint all read false.

import { afterAll, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

import { db } from "@/lib/db";
import { hasLivePushSubscription, revokePushSubscription, savePushSubscription } from "@/lib/services/push";
import { makeUser, tag } from "./fixtures";

describe.skipIf(!env.hasDb)("Phase 3 fix round F3 push status read (MySQL)", () => {
  afterAll(async () => {
    await db.$disconnect();
  });

  it("answers per user and per endpoint, and follows save / revoke", async () => {
    const owner = await makeUser("staff");
    const other = await makeUser("staff");
    const endpoint = `https://push.example.com/status-${tag()}`;
    const sub = { endpoint, p256dh: `pk-${tag()}`, auth: `au-${tag()}` };

    // No row anywhere yet.
    expect(await hasLivePushSubscription(owner.id, endpoint)).toBe(false);

    await savePushSubscription(owner.id, sub);
    expect(await hasLivePushSubscription(owner.id, endpoint)).toBe(true);
    // The same endpoint under a different user is not this user's row.
    expect(await hasLivePushSubscription(other.id, endpoint)).toBe(false);
    // A different endpoint for the same user is not live either.
    expect(await hasLivePushSubscription(owner.id, `https://push.example.com/never-${tag()}`)).toBe(false);

    await revokePushSubscription(owner.id, endpoint);
    expect(await hasLivePushSubscription(owner.id, endpoint)).toBe(false);
  });
});
