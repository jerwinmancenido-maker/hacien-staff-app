// N6 (Duet audit 2026-12-27): the TOTP step claim against real MySQL/MariaDB.
// Proves the conditional UPDATE lets exactly one of two parallel claims win,
// refuses the same and older steps, and accepts a newer one.
import { describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});
const hasDb = env.hasDb;

import { db } from "@/lib/db";
import { claimTotpStep } from "@/lib/auth/totp-claim";
import { makeUser } from "./fixtures";

describe.skipIf(!hasDb)("N6 TOTP step claim (MySQL)", () => {
  it("two parallel claims of the same step: exactly one wins", async () => {
    const user = await makeUser("staff");
    const results = await Promise.all([claimTotpStep(db, user.id, 60_000_000), claimTotpStep(db, user.id, 60_000_000)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const row = await db.user.findUnique({ where: { id: user.id }, select: { totpLastStep: true } });
    expect(row?.totpLastStep).toBe(60_000_000);
  });

  it("refuses the same and an older step, accepts a newer one", async () => {
    const user = await makeUser("staff");
    expect(await claimTotpStep(db, user.id, 60_000_010)).toBe(true);
    expect(await claimTotpStep(db, user.id, 60_000_010)).toBe(false);
    expect(await claimTotpStep(db, user.id, 60_000_009)).toBe(false);
    expect(await claimTotpStep(db, user.id, 60_000_011)).toBe(true);
  });
});
