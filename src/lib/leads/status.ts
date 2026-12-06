// Lead status changes (connect-direct plan §2.3, PR 4). Every change —
// single or bulk — writes the new status, one LeadStatusEvent row and one
// audit row in ONE transaction: the public timeline reads the event rows,
// so a status change without its event would silently lie to the customer
// tracking their lead. Bulk changes run lead by lead (each its own
// transaction) so one stale row cannot roll back a whole spam-close batch;
// per-lead failures are reported back as skips.

import type { LeadStatus } from "@prisma/client";
import { writeAudit } from "../audit";
import { db } from "../db";
import { DocRuleError } from "../documents/common";
import { assertCan, type PermissionUser } from "../permissions";
import { LEAD_STATUS_LABELS } from "./views";

export type LeadStatusActor = PermissionUser & { id: string };

const LEAD_STATUSES = Object.keys(LEAD_STATUS_LABELS) as LeadStatus[];

export function isLeadStatus(value: string): value is LeadStatus {
  return (LEAD_STATUSES as string[]).includes(value);
}

export async function changeLeadStatus(id: string, next: LeadStatus, actor: LeadStatusActor) {
  assertCan(actor, "edit_data");
  const lead = await db.lead.findUnique({ where: { id }, select: { id: true, number: true, status: true } });
  if (!lead) throw new DocRuleError("Lead not found.");
  if (lead.status === next) {
    throw new DocRuleError(`This lead is already ${LEAD_STATUS_LABELS[next]}.`);
  }
  await db.$transaction(async (tx) => {
    await tx.lead.update({ where: { id }, data: { status: next } });
    await tx.leadStatusEvent.create({ data: { leadId: id, status: next, byUserId: actor.id } });
    await writeAudit(tx, {
      userId: actor.id,
      entityType: "Lead",
      entityId: id,
      action: "update",
      before: { status: lead.status },
      after: { number: lead.number, status: next },
      diff: false,
    });
  });
  return { status: next };
}

export async function bulkChangeLeadStatus(ids: string[], next: LeadStatus, actor: LeadStatusActor) {
  assertCan(actor, "edit_data");
  let changed = 0;
  const skipped: string[] = [];
  for (const id of ids) {
    try {
      await changeLeadStatus(id, next, actor);
      changed += 1;
    } catch {
      skipped.push(id);
    }
  }
  return { changed, skipped };
}
