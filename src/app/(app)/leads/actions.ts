"use server";

import { revalidatePath } from "next/cache";
import { requireActionPermission } from "@/lib/auth/current-user";
import { runAction } from "@/lib/actions";
import { bulkChangeLeadStatus, changeLeadStatus, isLeadStatus } from "@/lib/leads/status";
import type { FormState } from "@/lib/validation/forms";

/**
 * Change one lead's status from its detail page (edit_data-gated). The
 * service writes the status, its LeadStatusEvent and the audit row in one
 * transaction — the public tracking read moves with it.
 */
export async function changeLeadStatusAction(id: string, status: string): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    if (!isLeadStatus(status)) return { message: "Pick a valid status." };
    await changeLeadStatus(id, status, user);
    revalidatePath("/leads");
    revalidatePath(`/leads/${id}`);
    return { ok: true };
  });
}

/**
 * Bulk status change from the list (the spam-flood defence): one status
 * applied to every ticked lead, one event + audit row per lead. Plain form
 * action — checkboxes post the lead ids, the select posts the status.
 */
export async function bulkChangeLeadStatusAction(formData: FormData): Promise<void> {
  const user = await requireActionPermission("edit_data");
  const status = String(formData.get("status") ?? "");
  const ids = formData.getAll("leadIds").map(String).filter(Boolean);
  if (isLeadStatus(status) && ids.length > 0) {
    await bulkChangeLeadStatus(ids, status, user);
  }
  revalidatePath("/leads");
}
