// N6 (Duet audit 2026-12-27): a two-step code is accepted once.
import type { Db } from "../db";

/**
 * Claim a matched 30-second TOTP step for this user. One conditional UPDATE:
 * it succeeds only while the stored step is empty or older, so a replayed
 * code, an older code after a newer one, or two parallel submits of the same
 * code cannot all pass (InnoDB re-checks the WHERE under the row lock).
 * Returns true when this call claimed the step.
 */
export async function claimTotpStep(db: Pick<Db, "user">, userId: string, step: number): Promise<boolean> {
  const res = await db.user.updateMany({
    where: { id: userId, OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }] },
    data: { totpLastStep: step },
  });
  return res.count === 1;
}
