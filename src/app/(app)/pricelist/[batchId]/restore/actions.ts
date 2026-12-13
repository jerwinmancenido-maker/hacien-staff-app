"use server";

// Review-and-restore action (§3.1.2). Builds one restore decision
// per ticked product: a filled price restores at that figure (the
// service applies the floor, freshness, readiness and committed
// gates and refuses the whole act, naming rows, when any row
// fails); a blank price clears the review flag only.

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireActionPermission } from "@/lib/auth/current-user";
import { pricelistRestore, type RestoreDecision } from "@/lib/pricelist/restore";
import { PricelistRuleError } from "@/lib/pricelist/errors";

export async function restoreItemsAction(batchId: string, form: FormData): Promise<void> {
  const user = await requireActionPermission("manage_settings");
  const itemIds = form.getAll("itemId").map((v) => String(v));
  const decisions: RestoreDecision[] = itemIds.map((itemId) => {
    const raw = String(form.get(`price-${itemId}`) ?? "").trim();
    return {
      itemId,
      price: raw === "" ? null : raw,
      firm: form.get(`firm-${itemId}`) != null,
    };
  });
  try {
    const result = await pricelistRestore.restore(batchId, decisions, user);
    revalidatePath("/pricelist");
    revalidatePath(`/pricelist/${batchId}/restore`);
    redirect(
      `/pricelist?notice=${encodeURIComponent(
        `Restored ${result.restored.length} product${result.restored.length === 1 ? "" : "s"} from the review queue.`,
      )}`,
    );
  } catch (e) {
    if (e instanceof PricelistRuleError) {
      redirect(`/pricelist/${batchId}/restore?error=${encodeURIComponent(e.message)}`);
    }
    throw e;
  }
}
