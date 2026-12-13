// Pricelist plan §5.3 — the daily freshness sweep (build item B6).
//
// The ERP has no scheduler, so the sweep is an authenticated,
// idempotent entry point that an external server cron calls at
// 06:00 PHT — the leads monitor pattern (§5.3's primary runtime):
// the API route in app/api/v1/pricelist/sweep, driven by
// scripts/pricelist-sweep-cron.sh. The admin page's "run now" act
// is the same sweep from a session (the manual runbook).
//
// Who may run it — the plan says "admin-scoped", and this codebase
// gives that phrase two doors, because every API key acts as the
// one API bot user whose permissions are locked to Staff level
// (REQ-API-001: a key can never do more than the bot could do, so
// no key could ever pass an admin-permission route):
//   - a session actor must be an admin (manage_settings), like
//     every other pricelist act — runSweep's gate;
//   - the API door accepts ONLY the API bot user, and only behind
//     the dedicated `pricelist:sweep` scope, which an admin grants
//     when creating the key (Settings → API Keys) and can revoke
//     at any time. The scope is the admin grant; the bot fence
//     keeps a staff session from borrowing the API door.
// The cron's credential lives in the calling server's env, never
// in a file in the repo or in chat.
//
// One run, in order:
//   SCOPE — every published catalogue record and every
//     review-flagged record (shelf-2 records carry no Item price
//     and are skipped), plus every in-force (APPLIED) import list.
//   STEP 1 (review-flag branch, checked FIRST, §5.3) — a flagged
//     Item whose price is showing is set to ON_QUOTATION in the
//     same shape as event demotion (B5): the price is set aside,
//     the act is audited, the change is stamped for the feed. The
//     sweep NEVER clears the flag — only a person's review does.
//     A flagged record that is not published keeps its stored
//     price, exactly as event demotion leaves it: the flag alone
//     carries the review duty (and the publish gate refuses to
//     publish a flagged record, B5's review_flag limb).
//   STEP 2 (per-Item §5.1) — the Item is re-classified as of the
//     run day through B5's classifier (loadItemFreshness — never a
//     fork). If the showing price stands ABOVE the classifier's
//     mapped ceiling (FIRM > INDICATIVE > ON_QUOTATION), it is
//     lowered to the ceiling: ON_QUOTATION sets the price aside;
//     a FIRM→INDICATIVE drop keeps the figure (the same price,
//     honestly labelled). Anything at or below the ceiling is
//     untouched — the sweep never promotes a price and never
//     unpublishes (demotion keeps the listing live, price-less).
//   LIST CHECK — an in-force list whose own records have gone
//     Aging or Stale raises the "request a fresh list" alert even
//     when none of its Items is published (§5.1: the list-level
//     check still alerts on the list). No writes.
//   FAIL-SAFE (AT-W5) — an Item that cannot be evaluated (its
//     classification throws) is set to ON_QUOTATION if a price is
//     showing, the error is recorded on the run, and the run goes
//     on. If EVERY Item that needed a classification failed to
//     get one, the run itself is FAILED — a broken sweep must
//     not satisfy the safeguard.
//
// Audit (§5.3): one PricelistSweepRun row per run — start/finish,
// trigger, counts, the demotion detail, the alerts, the errors.
// Running it twice changes nothing extra (AT-W1): the second run
// finds prices already at their ceilings and writes nothing —
// no demotion, no audit row, no sync stamp.
//
// The failure safeguard (§5.3) is a pure read over the run log,
// evaluated in PHT: no SUCCESS run for today by 06:30 → ALERT;
// still none by 08:00 → ESCALATE. A successful MANUAL run counts
// — running the sweep by hand is the runbook remedy, so it must
// clear the alert. The watchdog never fires alerts itself; the
// cron's watchdog calls and the pricelist banner read this state.
//
// Concurrency: a run row is opened (RUNNING) before any work. A
// second call while a run younger than 30 minutes is still open
// returns that run unchanged (alreadyRunning) instead of starting
// a competing one; an older open row is a crashed run and is
// closed as FAILED (superseded) before the new run proceeds. The
// external cron also flocks, so scheduled runs never overlap.
//
// Classification reads through B5's classifier with the run's
// instant, exactly as apply/restore do — the pricelist stack's one
// day convention, not a second one invented here.

import { Prisma, type PricelistSweepRun, type StoreCatalogueItem } from "@prisma/client";
import { writeAudit } from "../audit";
import { getApiBotUser } from "../api/bot-user";
import { db, type Tx } from "../db";
import { TIME_ZONE } from "../format";
import { can } from "../permissions";
import { lockCatalogueEntry, stampCatalogueChange } from "../store-catalogue/stamp";
import type { PricelistActor } from "./designations";
import { PricelistRuleError } from "./errors";
import { itemStateFor, loadItemFreshness, type ItemFreshness } from "./freshness";

export type SweepTrigger = "SCHEDULED" | "MANUAL";
export type SweepRunStatus = "RUNNING" | "SUCCESS" | "FAILED";
export type SweepDemotionReason =
  | "REVIEW_FLAGGED"
  | "STALE"
  | "AGING"
  | "UNPRICED"
  | "ORDER_BASIS"
  | "PAST_PRICE_VALID_UNTIL"
  | "FIRM_CEILING"
  | "EVALUATION_ERROR";

export interface SweepDemotion {
  catalogueItemId: string;
  itemId: string;
  fromPriceState: string;
  toPriceState: string;
  /** The price set aside by an ON_QUOTATION demotion; null when the
   * price figure survives (the FIRM→INDICATIVE ceiling drop). */
  priceSetAside: string | null;
  reason: SweepDemotionReason;
}

export interface SweepAlert {
  kind: "REVIEW" | "FRESH_LIST" | "RECONFIRM_PRICE" | "CEILING" | "ORDER_BASIS" | "EVALUATION_ERROR" | "LIST_FRESH_LIST";
  itemId?: string;
  batchId?: string;
  message: string;
}

export interface SweepError {
  itemId: string | null;
  message: string;
}

export interface SweepRunReport {
  runId: string;
  status: SweepRunStatus;
  alreadyRunning: boolean;
  trigger: SweepTrigger;
  itemsChecked: number;
  itemsDemoted: number;
  listsChecked: number;
  demotions: SweepDemotion[];
  alerts: SweepAlert[];
  errors: SweepError[];
}

// ---------------------------------------------------------------------------
// The failure safeguard — PHT wall clock, pure
// ---------------------------------------------------------------------------

export type SweepWatchdogState = "OK" | "ALERT" | "ESCALATE";

export interface SweepWatchdog {
  state: SweepWatchdogState;
  label: string;
}

const ALERT_MINUTES = 6 * 60 + 30; // 06:30 PHT
const ESCALATE_MINUTES = 8 * 60; // 08:00 PHT

/** The PHT (Asia/Manila) calendar day of an instant, "YYYY-MM-DD". */
export function phtDayKey(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

function phtMinutesOfDay(d: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(d);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24;
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return hour * 60 + minute;
}

/** §5.3's failure safeguard: no successful run logged by 06:30 PHT
 * alerts; not completed by 08:00 PHT escalates. `lastSuccessfulDayKey`
 * is the PHT day key of the latest SUCCESS run (its runDate), or null
 * when no run has ever succeeded. */
export function evaluateSweepWatchdog(now: Date, lastSuccessfulDayKey: string | null): SweepWatchdog {
  if (lastSuccessfulDayKey !== null && lastSuccessfulDayKey === phtDayKey(now)) {
    return { state: "OK", label: "A freshness sweep has completed today." };
  }
  const minutes = phtMinutesOfDay(now);
  if (minutes >= ESCALATE_MINUTES) {
    return { state: "ESCALATE", label: "No successful freshness sweep yet today — escalated (08:00 PHT)." };
  }
  if (minutes >= ALERT_MINUTES) {
    return { state: "ALERT", label: "No successful freshness sweep yet today (06:30 PHT alert)." };
  }
  return { state: "OK", label: "The freshness sweep is still inside its morning window." };
}

// ---------------------------------------------------------------------------
// The sweep
// ---------------------------------------------------------------------------

const PRICE_RANK: Record<string, number> = { FIRM: 2, INDICATIVE: 1, ON_QUOTATION: 0 };
const RUNNING_STALE_MS = 30 * 60_000;

function requireAdmin(actor: PricelistActor): void {
  if (!can(actor, "manage_settings")) {
    throw new PricelistRuleError("Only an admin can run the freshness sweep.");
  }
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function reasonForCeiling(freshness: ItemFreshness): SweepDemotionReason {
  switch (freshness.itemState) {
    case "STALE":
      return "STALE";
    case "AGING":
      return "AGING";
    case "UNPRICED":
      return "UNPRICED";
    case "ORDER_BASIS":
      return "ORDER_BASIS";
    default:
      // FRESH state with an ON_QUOTATION ceiling can only be the
      // K5 horizon: past price_valid_until (the flagged case never
      // reaches this function — step 1 handles it).
      return "PAST_PRICE_VALID_UNTIL";
  }
}

function alertFor(demotion: SweepDemotion): SweepAlert {
  const base = { itemId: demotion.itemId };
  switch (demotion.reason) {
    case "REVIEW_FLAGGED":
      return { ...base, kind: "REVIEW", message: "Flagged for review — the price stays on quotation until a person reviews it." };
    case "STALE":
      return { ...base, kind: "FRESH_LIST", message: "Request a fresh list — the governing list is stale." };
    case "AGING":
      return { ...base, kind: "FRESH_LIST", message: "Request a fresh list — the governing list is aging." };
    case "UNPRICED":
      return { ...base, kind: "FRESH_LIST", message: "Request a fresh list — no usable priced record governs this product." };
    case "ORDER_BASIS":
      return { ...base, kind: "ORDER_BASIS", message: "Order-basis list — quote only; the shown price was set aside." };
    case "PAST_PRICE_VALID_UNTIL":
      return { ...base, kind: "RECONFIRM_PRICE", message: "Re-confirm price — the price validity horizon has passed." };
    case "FIRM_CEILING":
      return { ...base, kind: "CEILING", message: "Price dropped to indicative — the governing records are no longer all committed." };
    case "EVALUATION_ERROR":
      return { ...base, kind: "EVALUATION_ERROR", message: "The sweep could not evaluate this product — its price was set aside." };
  }
}

interface ItemOutcome {
  checked: boolean;
  /** The Item needed a §5.1 classification to decide (a showing,
   * unflagged price) — the run's success is judged on these. */
  neededClassification: boolean;
  /** The classification itself failed (the fail-safe path). */
  classificationFailed: boolean;
  demotion?: SweepDemotion;
  alert?: SweepAlert;
  error?: SweepError;
}

export class PricelistSweepService {
  /** Run the sweep once, from a user session (the admin page's
   * "run now" act). Admin-gated like every pricelist act. */
  async runSweep(actor: PricelistActor, opts: { trigger?: SweepTrigger; now?: Date } = {}): Promise<SweepRunReport> {
    requireAdmin(actor);
    return this.executeRun(actor.id, opts.trigger ?? "SCHEDULED", opts.now ?? new Date());
  }

  /** Run the sweep once through the API door (the cron's entry
   * point). The route's guard has already checked the dedicated
   * `pricelist:sweep` scope; this fence adds the second half —
   * the caller must be the API bot user itself, so the door
   * cannot be borrowed by a staff session. See the module header
   * for why the API door is fenced this way. */
  async runSweepFromApi(actor: PricelistActor, opts: { trigger?: SweepTrigger; now?: Date } = {}): Promise<SweepRunReport> {
    const bot = await getApiBotUser();
    if (!bot || actor.id !== bot.id) {
      throw new PricelistRuleError("The sweep API entry point only accepts the API bot user.");
    }
    return this.executeRun(actor.id, opts.trigger ?? "SCHEDULED", opts.now ?? new Date());
  }

  /** The run itself. Idempotent in effect (AT-W1); see the module
   * header for the run's shape and the concurrency rule. */
  private async executeRun(actorId: string, trigger: SweepTrigger, now: Date): Promise<SweepRunReport> {

    const gate = await db.$transaction(async (tx) => {
      const open = await tx.pricelistSweepRun.findMany({
        where: { status: "RUNNING" },
        orderBy: { startedAt: "asc" },
      });
      const fresh = open.find((r) => now.getTime() - r.startedAt.getTime() < RUNNING_STALE_MS);
      if (fresh) return { blocked: fresh as PricelistSweepRun, run: null as PricelistSweepRun | null };
      for (const stale of open) {
        await tx.pricelistSweepRun.update({
          where: { id: stale.id },
          data: {
            status: "FAILED",
            finishedAt: now,
            errors: [
              { itemId: null, message: "Run never finished — superseded by a later run." },
            ] as unknown as Prisma.InputJsonValue,
          },
        });
      }
      const run = await tx.pricelistSweepRun.create({
        data: { runDate: phtDayKey(now), trigger, status: "RUNNING", startedAt: now, triggeredById: actorId },
      });
      return { blocked: null as PricelistSweepRun | null, run: run as PricelistSweepRun | null };
    });
    if (gate.blocked) {
      return {
        runId: gate.blocked.id,
        status: "RUNNING",
        alreadyRunning: true,
        trigger: gate.blocked.trigger as SweepTrigger,
        itemsChecked: gate.blocked.itemsChecked,
        itemsDemoted: gate.blocked.itemsDemoted,
        listsChecked: gate.blocked.listsChecked,
        demotions: [],
        alerts: [],
        errors: [],
      };
    }
    const run = gate.run as PricelistSweepRun;

    const demotions: SweepDemotion[] = [];
    const alerts: SweepAlert[] = [];
    const errors: SweepError[] = [];
    let itemsChecked = 0;
    let needed = 0;
    let failedClassifications = 0;
    let listsChecked = 0;
    try {
      const scoped = await db.storeCatalogueItem.findMany({
        where: { itemId: { not: null }, OR: [{ publishedAt: { not: null } }, { reviewFlag: true }] },
        select: { id: true },
        orderBy: { id: "asc" },
      });
      for (const { id } of scoped) {
        const outcome = await this.evaluateItem(run.id, id, actorId, now);
        if (!outcome.checked) continue;
        itemsChecked += 1;
        if (outcome.neededClassification) {
          needed += 1;
          if (outcome.classificationFailed) failedClassifications += 1;
        }
        if (outcome.demotion) {
          demotions.push(outcome.demotion);
          if (outcome.alert) alerts.push(outcome.alert);
        }
        if (outcome.error) errors.push(outcome.error);
      }
      const lists = await this.checkLists(now);
      listsChecked = lists.checked;
      alerts.push(...lists.alerts);
    } catch (e) {
      errors.push({ itemId: null, message: `Sweep run failed: ${errorMessage(e)}` });
      await this.finalise(run.id, "FAILED", { itemsChecked, itemsDemoted: demotions.length, listsChecked, demotions, alerts, errors });
      return {
        runId: run.id,
        status: "FAILED",
        alreadyRunning: false,
        trigger,
        itemsChecked,
        itemsDemoted: demotions.length,
        listsChecked,
        demotions,
        alerts,
        errors,
      };
    }

    // A run whose every needed classification failed is a broken
    // sweep, not a successful one — it must not satisfy the
    // safeguard. (Items decided without the classifier — flagged,
    // not showing — do not count either way.)
    const status: SweepRunStatus = needed > 0 && failedClassifications === needed ? "FAILED" : "SUCCESS";
    await this.finalise(run.id, status, { itemsChecked, itemsDemoted: demotions.length, listsChecked, demotions, alerts, errors });
    return {
      runId: run.id,
      status,
      alreadyRunning: false,
      trigger,
      itemsChecked,
      itemsDemoted: demotions.length,
      listsChecked,
      demotions,
      alerts,
      errors,
    };
  }

  /** The status read behind the banner (AT-W4) and the cron's
   * watchdog calls (AT-W3): live flagged count, the latest runs,
   * and the failure-safeguard state as of `now`. */
  async status(opts: { now?: Date } = {}): Promise<{
    todayKey: string;
    flaggedCount: number;
    lastRun: {
      id: string;
      status: SweepRunStatus;
      trigger: SweepTrigger;
      startedAt: Date;
      finishedAt: Date | null;
      itemsChecked: number;
      itemsDemoted: number;
    } | null;
    lastSuccessfulRunAt: Date | null;
    watchdog: SweepWatchdog;
  }> {
    const now = opts.now ?? new Date();
    const [flaggedCount, lastRun, lastSuccess] = await Promise.all([
      db.storeCatalogueItem.count({ where: { reviewFlag: true } }),
      db.pricelistSweepRun.findFirst({ orderBy: [{ startedAt: "desc" }, { id: "desc" }] }),
      db.pricelistSweepRun.findFirst({
        where: { status: "SUCCESS" },
        orderBy: [{ startedAt: "desc" }, { id: "desc" }],
      }),
    ]);
    return {
      todayKey: phtDayKey(now),
      flaggedCount,
      lastRun: lastRun
        ? {
            id: lastRun.id,
            status: lastRun.status as SweepRunStatus,
            trigger: lastRun.trigger as SweepTrigger,
            startedAt: lastRun.startedAt,
            finishedAt: lastRun.finishedAt,
            itemsChecked: lastRun.itemsChecked,
            itemsDemoted: lastRun.itemsDemoted,
          }
        : null,
      lastSuccessfulRunAt: lastSuccess?.startedAt ?? null,
      watchdog: evaluateSweepWatchdog(now, lastSuccess?.runDate ?? null),
    };
  }

  // -- internals -------------------------------------------------------------

  private async finalise(
    runId: string,
    status: SweepRunStatus,
    counts: {
      itemsChecked: number;
      itemsDemoted: number;
      listsChecked: number;
      demotions: SweepDemotion[];
      alerts: SweepAlert[];
      errors: SweepError[];
    },
  ): Promise<void> {
    await db.pricelistSweepRun.update({
      where: { id: runId },
      data: {
        status,
        finishedAt: new Date(),
        itemsChecked: counts.itemsChecked,
        itemsDemoted: counts.itemsDemoted,
        listsChecked: counts.listsChecked,
        demotions: counts.demotions as unknown as Prisma.InputJsonValue,
        alerts: counts.alerts as unknown as Prisma.InputJsonValue,
        errors: counts.errors as unknown as Prisma.InputJsonValue,
      },
    });
  }

  /** One scoped record: step 1 (flag), step 2 (ceiling), or the
   * fail-safe when evaluation throws. Each Item settles in its own
   * transaction so one bad Item can never roll back the run. */
  private async evaluateItem(runId: string, catalogueItemId: string, actorId: string, now: Date): Promise<ItemOutcome> {
    let classified = false;
    let itemIdSeen: string | null = null;
    try {
      return await db.$transaction(async (tx) => {
        await lockCatalogueEntry(tx, catalogueItemId);
        const record = await tx.storeCatalogueItem.findUnique({ where: { id: catalogueItemId } });
        if (!record || !record.itemId) return { checked: false, neededClassification: false, classificationFailed: false };
        itemIdSeen = record.itemId;
        const showing =
          record.publishedAt != null && record.sellingPrice != null && record.priceState !== "ON_QUOTATION";
        if (!record.publishedAt && !record.reviewFlag) {
          return { checked: true, neededClassification: false, classificationFailed: false };
        }
        if (record.reviewFlag) {
          if (!showing) return { checked: true, neededClassification: false, classificationFailed: false };
          classified = true; // step 1 decides without the classifier
          const demotion = await this.applyDemotion(tx, record, "ON_QUOTATION", "REVIEW_FLAGGED", actorId, runId);
          return { checked: true, neededClassification: false, classificationFailed: false, demotion, alert: alertFor(demotion) };
        }
        if (!showing) return { checked: true, neededClassification: false, classificationFailed: false };
        const loaded = await loadItemFreshness(tx, record.itemId, { today: now });
        classified = true;
        const mapped = loaded.freshness.mappedPriceState;
        if (mapped === "FIRM" || (PRICE_RANK[record.priceState] ?? 0) <= (PRICE_RANK[mapped] ?? 0)) {
          // A FIRM ceiling never demotes (nothing outranks it, and
          // the sweep never promotes); any ceiling at or above the
          // showing state leaves the price standing.
          return { checked: true, neededClassification: true, classificationFailed: false };
        }
        const reason: SweepDemotionReason = mapped === "INDICATIVE" ? "FIRM_CEILING" : reasonForCeiling(loaded.freshness);
        const demotion = await this.applyDemotion(tx, record, mapped, reason, actorId, runId);
        return { checked: true, neededClassification: true, classificationFailed: false, demotion, alert: alertFor(demotion) };
      });
    } catch (e) {
      const message = errorMessage(e);
      if (classified) {
        // The decision was made and the write failed (the whole
        // transaction rolled back). Record it; do not rewrite on
        // top of a half-known state — the next run re-checks.
        return { checked: true, neededClassification: true, classificationFailed: false, error: { itemId: itemIdSeen, message } };
      }
      // Fail-safe (AT-W5): the Item could not be evaluated, so its
      // price may not stand. A minimal second transaction — lock,
      // re-read, set aside if a price is still showing.
      try {
        const demotion = await db.$transaction(async (tx) => {
          await lockCatalogueEntry(tx, catalogueItemId);
          const record = await tx.storeCatalogueItem.findUnique({ where: { id: catalogueItemId } });
          if (!record || !record.itemId) return null;
          itemIdSeen = record.itemId;
          const showing =
            record.publishedAt != null && record.sellingPrice != null && record.priceState !== "ON_QUOTATION";
          if (!showing) return null;
          return this.applyDemotion(tx, record, "ON_QUOTATION", "EVALUATION_ERROR", actorId, runId);
        });
        return {
          checked: true,
          neededClassification: true,
          classificationFailed: true,
          demotion: demotion ?? undefined,
          alert: demotion ? alertFor(demotion) : undefined,
          error: { itemId: itemIdSeen, message },
        };
      } catch {
        return { checked: true, neededClassification: true, classificationFailed: true, error: { itemId: itemIdSeen, message } };
      }
    }
  }

  /** The demotion write itself — the event-demotion shape (B5):
   * price set aside on an ON_QUOTATION demotion, the figure kept
   * on a ceiling drop to INDICATIVE, an audit row, and the sync
   * stamp last (the stamp funnel's discipline). */
  private async applyDemotion(
    tx: Tx,
    record: StoreCatalogueItem,
    toState: "INDICATIVE" | "ON_QUOTATION",
    reason: SweepDemotionReason,
    actorId: string,
    runId: string,
  ): Promise<SweepDemotion> {
    const setAside = toState === "ON_QUOTATION" ? record.sellingPrice : null;
    const newPrice = toState === "ON_QUOTATION" ? null : record.sellingPrice;
    await tx.storeCatalogueItem.update({
      where: { id: record.id },
      data: { priceState: toState, sellingPrice: newPrice },
    });
    await writeAudit(tx, {
      userId: actorId,
      entityType: "StoreCatalogueItem",
      entityId: record.id,
      action: "update",
      before: { sellingPrice: record.sellingPrice?.toFixed(2) ?? null, priceState: record.priceState },
      after: {
        sellingPrice: newPrice?.toFixed(2) ?? null,
        priceState: toState,
        reason,
        sweepRunId: runId,
      },
    });
    await stampCatalogueChange(tx, record.id);
    return {
      catalogueItemId: record.id,
      itemId: record.itemId as string,
      fromPriceState: record.priceState,
      toPriceState: toState,
      priceSetAside: setAside?.toFixed(2) ?? null,
      reason,
    };
  }

  /** The list-level check (§5.3 scope): each in-force list is read
   * through the classifier's Item-layer rule over its own ACTIVE
   * records. Aging/Stale lists alert; no writes. A list whose
   * records have all been superseded governs nothing and is not
   * checked. */
  private async checkLists(now: Date): Promise<{ checked: number; alerts: SweepAlert[] }> {
    const batches = await db.pricelistImportBatch.findMany({
      where: { status: "APPLIED" },
      orderBy: { id: "asc" },
    });
    let checked = 0;
    const alerts: SweepAlert[] = [];
    for (const batch of batches) {
      const records = await db.itemCostRecord.findMany({ where: { batchId: batch.id, status: "ACTIVE" } });
      if (records.length === 0) continue;
      checked += 1;
      const state = itemStateFor(records, [batch], now);
      if (state === "AGING" || state === "STALE") {
        alerts.push({
          kind: "LIST_FRESH_LIST",
          batchId: batch.id,
          message: `Request a fresh list — ${batch.supplierCode} / ${batch.vendorBrand} is ${state === "AGING" ? "aging" : "stale"}.`,
        });
      }
    }
    return { checked, alerts };
  }
}

export const pricelistSweep = new PricelistSweepService();
