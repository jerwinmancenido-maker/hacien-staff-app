// SKU-collision chip derivation (catalogue plan §3.4 delta round 4 m1,
// completed by delta round 6 m1; §4.2 list chip).
//
// The chip derives AT RENDER from the record's audit rows — never from a
// stored flag. Audit rows carry changed fields only, so the derivation
// walks the rows oldest-first while tracking the record's served state
// (publishedAt + availability) as it stood after each row.
//
// A served-set EXIT is a transition into the not-served state: a
// publishedAt clearing on a record that was in the set, or a hide applied
// while in the set. An action on a record already outside the set records
// no exit and supersedes nothing. A served-set ENTRY is the mirror
// transition (publish, or unhide while published).
//
// Item-active is deliberately NOT tracked here (review round 1, item 7):
// the one audit-row entry that could bypass it — an unhide while the Item
// is deactivated — is unreachable, because writeRecord's served-set-entry
// phase re-runs the FULL publishIssues list (item_inactive blocks) and
// rolls the unhide back, so no entry row is ever written for it. Pinned
// by the "chip edge evidence" DB test in store-catalogue-pr2.db.test.ts.
//
// The chip shows iff the most recent exit was a collision-unpublish (its
// `after` carries the `unpublishReason: "sku-collision"` discriminator)
// AND no served-set entry has occurred since it — so an ordinary field
// edit after the collision does not clear it, and re-publish (the only
// re-entry open to a collision-unpublished record) is its one clearing
// event.

export type AuditRowLike = {
  before: unknown;
  after: unknown;
};

export type CollisionChip = {
  /** The catalogue record that held the SKU at the collision (id only —
   * the display name is resolved from the id at render). */
  holderId: string | null;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Derive the collision chip from a record's audit rows, oldest first.
 * Returns the chip state, or null when no chip shows.
 */
export function deriveCollisionChip(rows: readonly AuditRowLike[]): CollisionChip | null {
  let chip: CollisionChip | null = null;
  // The record's served-state facts as of the last row walked. A create
  // row's `after` carries every field, which seeds both.
  let publishedAt: string | null = null;
  let availability: string | null = null;
  let seen = false;

  for (const row of rows) {
    const after = asRecord(row.after);
    if (!after) continue;
    const wasServed = seen && publishedAt != null && availability !== "HIDDEN";

    const nextPublishedAt: string | null = "publishedAt" in after ? (after.publishedAt as string | null) : publishedAt;
    const nextAvailability: string | null =
      typeof after.availability === "string" ? after.availability : availability;
    const nowServed = nextPublishedAt != null && nextAvailability !== "HIDDEN";

    if (!wasServed && nowServed) {
      // Served-set entry — the chip's clearing event.
      chip = null;
    } else if (wasServed && !nowServed) {
      // Served-set exit: a collision exit raises the chip; any other
      // in-set exit supersedes an older collision event.
      chip =
        after.unpublishReason === "sku-collision"
          ? { holderId: typeof after.skuCollisionHolderId === "string" ? after.skuCollisionHolderId : null }
          : null;
    }

    publishedAt = nextPublishedAt;
    availability = nextAvailability;
    seen = true;
  }
  return chip;
}
