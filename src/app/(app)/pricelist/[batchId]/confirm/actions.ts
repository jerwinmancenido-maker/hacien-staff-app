"use server";

// Bulk-confirm actions (§3.1.1(a)(5)). The service enforces the
// admin gate and the exact-match rule; a refusal returns here as a
// plain-words error banner, never a raw failure.

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireActionPermission } from "@/lib/auth/current-user";
import { pricelistConfirm } from "@/lib/pricelist/confirm";
import { PricelistRuleError } from "@/lib/pricelist/errors";

export async function confirmMatchesAction(batchId: string, form: FormData): Promise<void> {
  const user = await requireActionPermission("manage_settings");
  const rowIds = form.getAll("rowId").map((v) => String(v));
  try {
    const result = await pricelistConfirm.confirmMatches(batchId, rowIds, user);
    revalidatePath("/pricelist");
    redirect(
      `/pricelist?notice=${encodeURIComponent(
        `Confirmed ${result.confirmedRowIds.length} match${result.confirmedRowIds.length === 1 ? "" : "es"} — the list is reviewed and ready to apply.`,
      )}`,
    );
  } catch (e) {
    if (e instanceof PricelistRuleError) {
      redirect(`/pricelist/${batchId}/confirm?error=${encodeURIComponent(e.message)}`);
    }
    throw e;
  }
}

export async function confirmAllMatchesAction(batchId: string): Promise<void> {
  const user = await requireActionPermission("manage_settings");
  try {
    const rows = await pricelistConfirm.listConfirmable(batchId);
    const rowIds = rows
      .filter((r) => r.exactMpn && r.classification !== "MATCHED_UNCHANGED")
      .map((r) => r.rowId);
    const result = await pricelistConfirm.confirmMatches(batchId, rowIds, user);
    revalidatePath("/pricelist");
    redirect(
      `/pricelist?notice=${encodeURIComponent(
        `Confirmed all ${result.confirmedRowIds.length} exact matches — the list is reviewed and ready to apply.`,
      )}`,
    );
  } catch (e) {
    if (e instanceof PricelistRuleError) {
      redirect(`/pricelist/${batchId}/confirm?error=${encodeURIComponent(e.message)}`);
    }
    throw e;
  }
}
