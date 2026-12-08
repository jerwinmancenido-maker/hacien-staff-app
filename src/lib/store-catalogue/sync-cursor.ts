// The sync cursor (sync plan §3.2): an opaque, server-issued token the
// website stores verbatim and presents as `since` on the next pull. It
// encodes the sequence epoch, the pull mode, the pull's starting
// position, the window head pinned at the pull's first page, the last
// position examined, and whether the cursor closes a pull (a stored
// cursor) or continues one (a page cursor). Only this module reads it
// back; the website never parses, constructs, or compares cursors.
// Anything that does not decode to exactly this shape is unparseable
// and refused as cursor_expired — never a 400 leak about internals.

export type SyncCursorMode = "full" | "inc";

export type SyncCursor = {
  epoch: string;
  mode: SyncCursorMode;
  /** The position the pull started from (0 for a full sync). */
  start: bigint;
  /** The sequence head captured at the pull's first page; the window is pinned to it. */
  head: bigint;
  /** The last position examined in the window so far. */
  pos: bigint;
  /** True when this cursor closed a pull (hasMore was false): presenting
   * it starts a NEW incremental pull from `pos`. False while a pull is
   * still paging: presenting it continues that same pull. */
  done: boolean;
};

const DECIMAL = /^(0|[1-9][0-9]*)$/;

function parsePosition(value: unknown): bigint | null {
  if (typeof value !== "string" || !DECIMAL.test(value)) return null;
  try {
    return BigInt(value);
  } catch {
    return null;
  }
}

export function encodeSyncCursor(cursor: SyncCursor): string {
  const payload = {
    v: 1,
    e: cursor.epoch,
    m: cursor.mode,
    s: cursor.start.toString(),
    h: cursor.head.toString(),
    p: cursor.pos.toString(),
    d: cursor.done ? 1 : 0,
  };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function decodeSyncCursor(raw: string): SyncCursor | null {
  if (!raw || raw.length > 512) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const p = parsed as Record<string, unknown>;
  if (p.v !== 1) return null;
  if (typeof p.e !== "string" || p.e.length === 0 || p.e.length > 64) return null;
  if (p.m !== "full" && p.m !== "inc") return null;
  if (p.d !== 0 && p.d !== 1) return null;
  const start = parsePosition(p.s);
  const head = parsePosition(p.h);
  const pos = parsePosition(p.p);
  if (start === null || head === null || pos === null) return null;
  if (pos > head || start > pos) return null;
  if (p.m === "full" && start !== 0n) return null;
  return { epoch: p.e, mode: p.m, start, head, pos, done: p.d === 1 };
}
