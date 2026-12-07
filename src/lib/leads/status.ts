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
  await db.$transaction(async (tx) => {
    // Lock the lead row first, then read its status INSIDE the
    // transaction: two staff changing the same lead at once serialize on
    // the lock, so the second change sees the first's result (and
    // correctly refuses if it has become a no-op) instead of both acting
    // on a stale read — which would double-write events and record a
    // wrong "before" in the audit row.
    await tx.$queryRaw`SELECT \`id\` FROM \`Lead\` WHERE \`id\` = ${id} FOR UPDATE`;
    const lead = await tx.lead.findUnique({ where: { id }, select: { number: true, status: true } });
    if (!lead) throw new DocRuleError("Lead not found.");
    if (lead.status === next) {
      throw new DocRuleError(`This lead is already ${LEAD_STATUS_LABELS[next]}.`);
    }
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

/** Bulk cap: four list pages (LEAD_PAGE_SIZE 25 x 4) per submit. It
 * bounds one request's sequential per-lead transactions; ids past the
 * cap are reported back as truncated, never silently dropped. */
export const LEAD_BULK_MAX_IDS = 100;

export async function bulkChangeLeadStatus(ids: string[], next: LeadStatus, actor: LeadStatusActor) {
  assertCan(actor, "edit_data");
  const unique = [...new Set(ids)];
  const batch = unique.slice(0, LEAD_BULK_MAX_IDS);
  const truncated = unique.length - batch.length;
  let changed = 0;
  const skipped: string[] = [];
  for (const id of batch) {
    try {
      await changeLeadStatus(id, next, actor);
      changed += 1;
    } catch {
      skipped.push(id);
    }
  }
  return { changed, skipped, truncated };
}
