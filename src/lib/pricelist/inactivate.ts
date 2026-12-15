// Pricelist — the rollback-completion inactivation act (full-scope
// plan §8.1, slice P2-X).
//
// §8.1's completion checklist: after a rollback-all, every Item the
// live pass created (818 listings + 73 option Items) is left behind
// by the per-batch journal reversals — cost-record-less, never
// deleted (house rule), unpublished. This act dispositions them:
// each is set INACTIVE by an audited bulk act, with actor + reason,
// so a later re-attempt or January refresh starts from a clean
// matching surface instead of inheriting a silently polluted one.
//
// What inactivation means, in the shipped machinery's own terms:
// - An inactive Item exits every ACTIVE-only attach surface: the
//   Phase A G-2 pre-create index (apply.ts builds it from active
//   Items only), the Phase B option resolution index (likewise
//   active-only since this slice), and staging's G-1 name
//   suggestions (active Items only). A future list's row therefore
//   creates its own fresh product instead of attaching to — or
//   silently reviving — a dispositioned one.
// - What it does NOT change, deliberately: a person's reviewed
//   decision naming an Item (a staged match, an explicit attach)
//   still lands where the person pointed it — B3 settled that a
//   matched inactive Item may receive its cost record while its
//   catalogue side stays untouched. This act is not a general
//   Item-deactivation tool and grows no other door.
//
// The pre-publish fence (§8.1): this act REFUSES any Item whose
// catalogue record is in the published state (publishedAt set —
// the plan's own definition of "catalogue-published" for P2-X;
// §8.1's "has been published" sentence fences rollback-all's
// availability as a programme decision, not this act's predicate).
// It is a rollback tool, not a catalogue tool: inside the fence
// the refusal can never bite, because nothing the pass created is
// published; outside it, the refusal is the guard. Post-publish
// recovery is a plan amendment, never this act. The 73 option
// Items carry no catalogue record, so the refusal can only ever
// concern the 818 — an option Item inactivates cleanly.
//
// The fence is concurrency-honest: the act locks the named Item
// rows AND their catalogue entry rows (Item first, then catalogue
// entry — the order setItemActiveWithReport established) before
// reading either, so a publish racing the act serialises against
// it: publish takes the same catalogue row lock, and whichever
// act commits second sees the other's committed state — the
// publish refuses an inactive Item, the act refuses a published
// one. Neither can slip past the other.
//
// The act is all-or-nothing: the named set is validated whole
// (every id exists, none published) inside the transaction before
// any Item is written, so a refused act leaves the set exactly as
// it stood — and a mixed refusal names every cause at once, so
// the operator fixes the set in one pass. An Item already
// inactive is not an error — it is reported back as
// already-inactive and takes no second audit row (no change
// happened); the completion checklist can be re-run against its
// own output safely. Duplicate ids in the caller's set are folded
// to one entry each, and ids are trimmed (the set is hand-carried
// from the incident report; stray padding must not fail it). One
// act id stamps every audit row the act writes, so the trail
// reconstructs the run, not just the rows.

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { writeAudit } from "../audit";
import { can } from "../permissions";
import { db, type Tx } from "../db";
import type { PricelistActor } from "./designations";
import { PricelistRuleError } from "./errors";

const TX_OPTS = {
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
  timeout: 120_000,
  maxWait: 10_000,
} as const;

/** The reason rides audit rows and the CLI report; it is held to
 * the same bound as the schema's other recorded reasons
 * (VarChar(300), e.g. a designation's revokeReason). */
const MAX_REASON_CHARS = 300;

function requireAdmin(actor: PricelistActor): void {
  if (!can(actor, "manage_settings")) {
    throw new PricelistRuleError("Only an admin can inactivate items for a rollback completion.");
  }
}

class InactivationDryRunSentinel extends Error {
  constructor(public report: InactivateItemsResult) {
    super("pricelist inactivation dry run");
    this.name = "InactivationDryRunSentinel";
  }
}

export interface InactivateItemsResult {
  status: "INACTIVATED" | "DRY_RUN";
  /** This run's act id — stamped on every audit row it wrote. */
  actId: string;
  /** Items this act set inactive, in the caller's set order. */
  inactivatedItemIds: string[];
  /** Items in the set that already stood inactive — untouched,
   * no audit row written for them. */
  alreadyInactiveItemIds: string[];
  reason: string;
}

export class PricelistInactivationService {
  /** Set a named set of Items inactive, with the actor and the
   * reason recorded on each changed Item's audit row. Refuses the
   * whole act — writing nothing — when any named Item does not
   * exist or carries a published catalogue record. */
  async inactivateItems(
    itemIds: readonly string[],
    reason: string,
    actor: PricelistActor,
    opts: { dryRun?: boolean } = {},
  ): Promise<InactivateItemsResult> {
    requireAdmin(actor);
    const cleanReason = reason.trim();
    if (!cleanReason) {
      throw new PricelistRuleError("A reason is required — the completion record must say why these items were inactivated.", "reason");
    }
    if (cleanReason.length > MAX_REASON_CHARS) {
      throw new PricelistRuleError(`The reason is too long (${cleanReason.length} characters; the limit is ${MAX_REASON_CHARS}).`, "reason");
    }
    // The set is hand-carried (a file of ids at the CLI door); a
    // non-string entry is a malformed set, refused here in plain
    // words -- it must never reach the locking read, where it would
    // surface as a raw database error (or a lock wait).
    if (itemIds.some((id) => typeof id !== "string")) {
      throw new PricelistRuleError(
        "Every item id in the set must be a string -- correct the set and run the act again.",
        "items",
      );
    }
    const ids = [...new Set(itemIds.map((id) => id.trim()).filter((id) => id !== ""))];
    if (ids.length === 0) {
      throw new PricelistRuleError("No items were named — the act needs the rollback's named set of items.", "items");
    }
    const actId = randomUUID();
    try {
      return await db.$transaction(async (tx: Tx) => {
        // Serialise against a second run of the act (and any other
        // writer of these rows): lock the named Item rows in id
        // order, then read their true state under the lock.
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT \`id\` FROM \`Item\` WHERE \`id\` IN (${Prisma.join(ids)}) ORDER BY \`id\` FOR UPDATE`;
        const foundIds = new Set(locked.map((r) => r.id));
        const missing = ids.filter((id) => !foundIds.has(id));
        // The fence's second lock (see the header): the named
        // Items' catalogue entry rows, in id order, BEFORE the
        // published state is read — a racing publish holds or
        // waits on these same rows.
        await tx.$queryRaw<{ id: string }[]>`
          SELECT \`id\` FROM \`StoreCatalogueItem\` WHERE \`itemId\` IN (${Prisma.join(ids)}) ORDER BY \`id\` FOR UPDATE`;
        const items = await tx.item.findMany({
          where: { id: { in: ids } },
          select: {
            id: true,
            name: true,
            active: true,
            storeCatalogueItem: { select: { id: true, publishedAt: true } },
          },
        });
        const byId = new Map(items.map((it) => [it.id, it]));
        // The pre-publish fence: a published catalogue record
        // refuses the act for the whole set (§8.1). Both refusal
        // causes are gathered before throwing, so one refusal
        // names everything wrong with the set.
        const published = ids
          .filter((id) => byId.has(id))
          .map((id) => byId.get(id)!)
          .filter((it) => it.storeCatalogueItem?.publishedAt != null);
        if (missing.length > 0 || published.length > 0) {
          const parts: string[] = [];
          if (missing.length > 0) {
            parts.push(`the set names ${missing.length} item(s) that do not exist: ${missing.join(", ")}`);
          }
          if (published.length > 0) {
            parts.push(
              `this act is a rollback tool, not a catalogue tool — it refuses published products. ` +
                `Published in the set: ${published.map((it) => `${it.name} (${it.id})`).join(", ")}`,
            );
          }
          throw new PricelistRuleError(
            `Nothing was inactivated — ${parts.join("; ")}. Correct the set and run the act again` +
              (published.length > 0 ? "; post-publish recovery is a separate, reviewed decision." : "."),
            "items",
          );
        }
        const inactivatedItemIds: string[] = [];
        const alreadyInactiveItemIds: string[] = [];
        for (const id of ids) {
          const item = byId.get(id)!;
          if (!item.active) {
            alreadyInactiveItemIds.push(id);
            continue;
          }
          await tx.item.update({ where: { id }, data: { active: false } });
          await writeAudit(tx, {
            userId: actor.id,
            entityType: "Item",
            entityId: id,
            action: "update",
            // Stored as given: the before/after pair IS the diff
            // (the act keys exist only on the after side, as the
            // record of the act, its run, and its reason).
            diff: false,
            before: { active: true },
            after: {
              active: false,
              inactivationReason: cleanReason,
              inactivationAct: "pricelist-rollback-completion",
              inactivationActId: actId,
            },
          });
          inactivatedItemIds.push(id);
        }
        const report: InactivateItemsResult = {
          status: "INACTIVATED",
          actId,
          inactivatedItemIds,
          alreadyInactiveItemIds,
          reason: cleanReason,
        };
        if (opts.dryRun) throw new InactivationDryRunSentinel(report);
        return report;
      }, TX_OPTS);
    } catch (err) {
      if (err instanceof InactivationDryRunSentinel) return { ...err.report, status: "DRY_RUN" };
      throw err;
    }
  }
}

export const pricelistInactivation = new PricelistInactivationService();
