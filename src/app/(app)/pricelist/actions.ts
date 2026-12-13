"use server";

// Freshness sweep, run by hand (§5.3's manual runbook): the same
// sweep the 06:00 cron calls, run from ERP admin. A manual run is
// a real run — it lands in the run log, demotes what the daily
// run would demote, and satisfies the failure safeguard for the
// day. The service re-checks the admin gate itself.

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireActionPermission } from "@/lib/auth/current-user";
import { pricelistSweep } from "@/lib/pricelist/sweep";
import { PricelistRuleError } from "@/lib/pricelist/errors";

export async function runSweepNowAction(): Promise<void> {
  const user = await requireActionPermission("manage_settings");
  try {
    const report = await pricelistSweep.runSweep(user, { trigger: "MANUAL" });
    revalidatePath("/pricelist");
    if (report.alreadyRunning) {
      redirect(`/pricelist?notice=${encodeURIComponent("A freshness sweep is already running — this run changed nothing.")}`);
    }
    redirect(
      `/pricelist?notice=${encodeURIComponent(
        report.status === "FAILED"
          ? "The freshness sweep ran but failed — see the banner and run log."
          : `Freshness sweep done: ${report.itemsChecked} product${report.itemsChecked === 1 ? "" : "s"} checked, ${report.itemsDemoted} demoted.`,
      )}`,
    );
  } catch (e) {
    if (e instanceof PricelistRuleError) {
      redirect(`/pricelist?error=${encodeURIComponent(e.message)}`);
    }
    throw e;
  }
}
