import type { NextRequest } from "next/server";
import { withApi } from "@/lib/api/guard";
import { apiOk } from "@/lib/api/http";
import { pricelistSweep } from "@/lib/pricelist/sweep";

export const dynamic = "force-dynamic";

/**
 * Pricelist freshness sweep (plan §5.3, build item B6): the entry
 * point the external server cron calls — the leads-monitor pattern.
 * Bearer key with the dedicated `pricelist:sweep` scope. The guard
 * permission is `edit_data` (POST) / `view` (GET): every key acts
 * as the API bot user, whose ceiling is Staff level by the
 * REQ-API-001 decision, so an admin-permission route could never
 * be called by any key. The admin control is the dedicated scope
 * itself — an admin grants it when creating the key and can
 * revoke it at any time — and the service's API door additionally
 * fences the caller to the bot user. The admin page's "run now"
 * act stays on the session door, which requires manage_settings.
 * The credential lives in the calling server's env, never in a
 * file or in chat.
 *
 * POST runs the sweep once. The sweep is idempotent in effect
 * (AT-W1 — a second run changes nothing extra), so no
 * Idempotency-Key is read or honoured: a retried call is safe by
 * the sweep's own rule, and a call that lands while a run is open
 * reports that run instead of starting a competing one. The body
 * may carry { "trigger": "manual" }; anything else is a scheduled
 * run. The response is counts and states only — no prices, no
 * distributor data (the full run detail lives in the run log).
 *
 * GET is the status read the cron's watchdog calls at 06:30 and
 * 08:00 PHT make: the latest runs and the failure-safeguard state
 * (OK / ALERT / ESCALATE) as of now.
 */
export function POST(req: NextRequest) {
  return withApi(req, { scope: "pricelist:sweep", permission: "edit_data" }, async (ctx) => {
    const body = (ctx.body ?? {}) as { trigger?: unknown };
    const report = await pricelistSweep.runSweepFromApi(ctx.user, {
      trigger: body.trigger === "manual" ? "MANUAL" : "SCHEDULED",
    });
    return apiOk({
      run: {
        id: report.runId,
        status: report.status,
        alreadyRunning: report.alreadyRunning,
        trigger: report.trigger,
        itemsChecked: report.itemsChecked,
        itemsDemoted: report.itemsDemoted,
        listsChecked: report.listsChecked,
        demotions: report.demotions,
        alerts: report.alerts,
        errors: report.errors,
      },
    });
  });
}

export function GET(req: NextRequest) {
  return withApi(req, { scope: "pricelist:sweep", permission: "view" }, async () => {
    const status = await pricelistSweep.status();
    return apiOk({
      today: status.todayKey,
      flaggedCount: status.flaggedCount,
      lastRun: status.lastRun
        ? {
            id: status.lastRun.id,
            status: status.lastRun.status,
            trigger: status.lastRun.trigger,
            startedAt: status.lastRun.startedAt.toISOString(),
            finishedAt: status.lastRun.finishedAt?.toISOString() ?? null,
            itemsChecked: status.lastRun.itemsChecked,
            itemsDemoted: status.lastRun.itemsDemoted,
          }
        : null,
      lastSuccessfulRunAt: status.lastSuccessfulRunAt?.toISOString() ?? null,
      watchdog: status.watchdog,
    });
  });
}
