// The epoch witness (sync plan §3.2/§3.7): a small file holding the last
// (epoch, head position) pair the endpoint baselined from a completed
// full sync, with the time that pair was observed in the database. It
// lives in the app's upload storage (UPLOAD_DIR — outside the
// deploy-replaced app directory and outside the database), so no
// database restore can roll it back. On every cursor presentation the
// endpoint compares the database's current epoch and head against the
// witness; any disagreement — the epochs differ in either direction, the
// database head sits below the baselined head, or the witness is absent
// or unreadable — refuses every cursor 409 cursor_expired, and the
// website full-syncs. Full syncs are never refused: they are the
// recovery, and a completed one re-baselines the witness.
//
// The baseline write is compare-before-rename, serialised under an
// exclusive lockfile beside the witness: a completion replaces the
// stored pair only when the pair it observed is not OLDER — by
// observation time — than the stored one. Observation order is the
// comparison that satisfies both of the plan's cases at once: two full
// syncs completing out of order cannot regress the witness (the later
// completion observed a head at or above the earlier one's, the counter
// being monotonic within an incarnation, so a stale observation is
// skipped), and after a same-epoch restore the recovery full sync —
// which observes the restored, lower head LATER than the pre-restore
// baseline was observed — re-baselines the witness down to the restored
// head (leg 2b), so the endpoint actually recovers instead of refusing
// forever. A completion that cannot acquire the lock within a short
// bound skips its update entirely — the pull's response is never
// blocked — and the skip degrades to the same safe direction as a
// failed write (the disagreement persists and the next completed full
// sync retries). A lockfile older than a minute is abandoned by
// construction: no live section runs anywhere near that long, so a
// holder that died mid-section cannot wedge the witness.

import { promises as fs } from "node:fs";
import path from "node:path";
import { uploadDir } from "../business-docs/storage";

export type EpochWitness = { epoch: string; head: bigint; observedAt: string | null };

export const WITNESS_FILE_NAME = "store-catalog-epoch-witness.json";
export const WITNESS_LOCK_NAME = "store-catalog-epoch-witness.lock";

const LOCK_STALE_MS = 60_000;
const LOCK_WAIT_MS = 2_500;
const LOCK_POLL_MS = 100;
const DECIMAL = /^(0|[1-9][0-9]*)$/;

/** The directory the witness lives in: UPLOAD_DIR, resolved by the
 * business-docs storage module (which refuses public/build dirs). May
 * throw when the storage config is broken; callers treat that as an
 * absent witness — degraded, never wrong. */
export function witnessDir(): string {
  return uploadDir();
}

function witnessPath(dir: string): string {
  return path.join(dir, WITNESS_FILE_NAME);
}

function lockPath(dir: string): string {
  return path.join(dir, WITNESS_LOCK_NAME);
}

/** Read the witness. Absent, unreadable, or malformed all read as null —
 * an unreadable witness is treated as absent (§3.2). Never throws. */
export async function readWitness(dir: string): Promise<EpochWitness | null> {
  try {
    const text = await fs.readFile(witnessPath(dir), "utf8");
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object") return null;
    const p = parsed as Record<string, unknown>;
    if (typeof p.epoch !== "string" || p.epoch.length === 0 || p.epoch.length > 64) return null;
    if (typeof p.head !== "string" || !DECIMAL.test(p.head)) return null;
    const observedAt = typeof p.at === "string" && !Number.isNaN(Date.parse(p.at)) ? p.at : null;
    return { epoch: p.epoch, head: BigInt(p.head), observedAt };
  } catch {
    return null;
  }
}

/** The per-pull witness check: agreement means the witness exists, its
 * epoch equals the database's current epoch (equality only — epoch
 * values carry no ordering), and the database's current head is not
 * below the witness's baselined head. Anything else is a disagreement
 * and refuses every cursor. */
export async function witnessAgrees(dir: string, dbEpoch: string, dbHead: bigint): Promise<boolean> {
  const witness = await readWitness(dir);
  if (!witness) return false;
  if (witness.epoch !== dbEpoch) return false;
  if (dbHead < witness.head) return false;
  return true;
}

async function acquireLock(dir: string): Promise<string | null> {
  const target = lockPath(dir);
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      const handle = await fs.open(target, "wx");
      await handle.writeFile(`${process.pid} ${new Date().toISOString()}\n`);
      await handle.close();
      return target;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") return null;
      // Someone holds it. A lockfile older than a minute is abandoned by
      // construction — remove it and retry; otherwise poll briefly.
      try {
        const stat = await fs.stat(target);
        if (Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
          await fs.unlink(target).catch(() => undefined);
          continue;
        }
      } catch {
        continue; // Vanished between open and stat — retry at once.
      }
      if (Date.now() >= deadline) return null;
      await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
    }
  }
}

/**
 * Record a completed full sync's baseline: the (epoch, head) pair the
 * database held when the sync completed, stamped with its observation
 * time. Compare-before-rename under the witness lock — a completion
 * whose observation is older than the stored pair's observation does
 * not overwrite it — written to a temp file in the same directory and
 * renamed over the old witness, so a reader never sees a half-written
 * witness. Returns true when the witness now holds a pair at least as
 * new as the one offered. Never throws and never blocks for long: a
 * completion that cannot acquire the lock skips its update (returns
 * false).
 */
export async function recordWitnessBaseline(
  dir: string,
  epoch: string,
  head: bigint,
  observedAt: string = new Date().toISOString(),
): Promise<boolean> {
  let lock: string | null = null;
  try {
    await fs.mkdir(dir, { recursive: true });
    lock = await acquireLock(dir);
    if (!lock) return false;
    const current = await readWitness(dir);
    const shouldWrite =
      current === null || current.observedAt === null || observedAt >= current.observedAt;
    if (shouldWrite) {
      const tmp = path.join(dir, `${WITNESS_FILE_NAME}.tmp-${process.pid}-${Date.now()}`);
      await fs.writeFile(tmp, JSON.stringify({ epoch, head: head.toString(), at: observedAt }), "utf8");
      await fs.rename(tmp, witnessPath(dir));
    }
    return true;
  } catch {
    return false;
  } finally {
    if (lock) await fs.unlink(lock).catch(() => undefined);
  }
}
