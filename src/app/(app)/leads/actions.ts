"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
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
  const params = new URLSearchParams();
  const filterStatus = String(formData.get("filterStatus") ?? "");
  const filterType = String(formData.get("filterType") ?? "");
  const filterTest = String(formData.get("filterTest") ?? "");
  if (filterStatus) params.set("status", filterStatus);
  if (filterType) params.set("type", filterType);
  if (filterTest) params.set("test", filterTest);
  if (isLeadStatus(status) && ids.length > 0) {
    // Surface the outcome: staff see how many changed, how many were
    // skipped and whether the batch hit the cap — never a silent apply.
    const result = await bulkChangeLeadStatus(ids, status, user);
    params.set("bulkChanged", String(result.changed));
    params.set("bulkSkipped", String(result.skipped.length));
    if (result.truncated > 0) params.set("bulkTruncated", String(result.truncated));
  }
  revalidatePath("/leads");
  const qs = params.toString();
  redirect(qs ? `/leads?${qs}` : "/leads");
}
